// Check one page of a site: robots.txt per AI crawler, structured data, title and sitemap.

import { gunzipSync } from "node:zlib";
import { get } from "./fetch.mjs";
import { decodeEntities, readJsonLd, scanHtml } from "./html.mjs";
import { checkAccess, normalizePath, parseRobots } from "./robots.mjs";

export const LIMITS = { page: 5 * 1024 * 1024, robots: 512 * 1024, sitemap: 10 * 1024 * 1024 };

export function parseSiteUrl(input) {
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`Not a valid URL: ${input}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Only http and https URLs are supported");
  if (url.username || url.password) throw new Error("Remove the user name and password from the URL");
  url.hash = "";
  return url;
}

/** Decode a page with the charset it declares (Arabic sites are not always UTF-8). */
export function decodePage(body, contentType) {
  const label = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType ?? "")?.[1]
    ?? /<meta[^>]{0,200}?charset\s*=\s*["']?([\w.:-]+)/i.exec(body.subarray(0, 4096).toString("latin1"))?.[1];
  try {
    return new TextDecoder(label ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

// Directives that carry a value after a colon. Any other "name:" prefix names a crawler.
const VALUED = /^(max-snippet|max-image-preview|max-video-preview|unavailable_after)\s*:/;

/** Split robots meta and X-Robots-Tag values into directive names. */
export function robotsDirectives(values) {
  return new Set(values.join(",").toLowerCase().split(",")
    .map((part) => part.trim())
    .filter((part) => !VALUED.test(part))
    .map((part) => part.replace(/^[a-z0-9_-]+\s*:\s*/, "")));
}

/**
 * Split an X-Robots-Tag value into directives for every crawler and directives for one.
 * "otherbot: noindex, nofollow" applies both directives to otherbot only; a name prefix
 * covers the directives after it until the next prefix. Several headers arrive joined
 * with commas, so a later header without a prefix is read as part of the prefixed list.
 */
export function xRobotsTag(value) {
  const all = new Set();
  const byBot = new Map();
  let bot = null;
  for (const raw of (value ?? "").toLowerCase().split(",")) {
    let part = raw.trim();
    if (!part || VALUED.test(part)) continue;
    const prefix = /^([a-z0-9_-]+)\s*:\s*(.*)$/.exec(part);
    if (prefix) {
      bot = prefix[1];
      part = prefix[2];
      if (!part || VALUED.test(part)) continue;
    }
    if (bot === null) all.add(part);
    else {
      if (!byBot.has(bot)) byBot.set(bot, new Set());
      byBot.get(bot).add(part);
    }
  }
  return { all, byBot };
}

function analyzePage(response, botNames, problems, notes) {
  const type = response.headers.get("content-type") ?? "";
  if (response.status !== 200) {
    problems.push(`The page answered HTTP ${response.status}; its content was not checked.`);
    return null;
  }
  if (type && !/html/i.test(type)) {
    problems.push(`The page is not HTML (${type}); its content was not checked.`);
    return null;
  }
  const page = scanHtml(decodePage(response.body, type), botNames);
  const structured = readJsonLd(page.jsonLd);
  const header = xRobotsTag(response.headers.get("x-robots-tag"));
  const directives = new Set([...robotsDirectives(page.robots), ...header.all]);

  if (response.truncated) notes.push(`Only the first ${LIMITS.page} bytes of the page were read.`);
  if (!page.title) problems.push("The page has no <title>.");
  else if (page.title.length > 70) notes.push(`The title is ${page.title.length} characters; search results often cut long titles.`);
  if (!page.description) problems.push("The page has no meta description.");
  if (!page.lang) notes.push('The <html> element has no "lang" attribute.');
  if (!page.canonical) notes.push("The page has no canonical link.");
  if (page.h1 === 0) notes.push("The page has no <h1> heading.");
  if (page.h1 > 1) notes.push(`The page has ${page.h1} <h1> headings.`);
  if (directives.has("noindex") || directives.has("none")) problems.push('The page asks not to be indexed ("noindex").');
  if (directives.has("nosnippet")) notes.push('The page forbids snippets ("nosnippet").');
  for (const { bot, content } of page.botRobots) {
    const own = robotsDirectives([content]);
    if (own.has("noindex") || own.has("none")) problems.push(`The page asks ${bot} not to index it ("noindex" in <meta name="${bot}">).`);
    if (own.has("nosnippet")) notes.push(`The page forbids ${bot} to show snippets ("nosnippet" in <meta name="${bot}">).`);
  }
  const known = new Set(botNames.map((name) => name.toLowerCase()));
  for (const [bot, own] of header.byBot) {
    if (!known.has(bot)) continue;
    if (own.has("noindex") || own.has("none")) problems.push(`The page asks ${bot} not to index it ("noindex" in the X-Robots-Tag header).`);
    if (own.has("nosnippet")) notes.push(`The page forbids ${bot} to show snippets ("nosnippet" in the X-Robots-Tag header).`);
  }
  for (const error of structured.errors) problems.push(`Invalid JSON-LD, ${error}`);
  if (page.jsonLd.length === 0 && page.microdata.length === 0) problems.push("No JSON-LD or microdata structured data found.");

  return {
    title: page.title,
    description: page.description,
    lang: page.lang,
    canonical: page.canonical,
    h1: page.h1,
    jsonLd: { blocks: page.jsonLd.length, types: structured.types, errors: structured.errors },
    microdata: [...new Set(page.microdata)].sort(),
  };
}

async function readRobots(origin, options, problems, notes) {
  let response;
  try {
    response = await get(new URL("/robots.txt", origin), { ...options, maxBytes: LIMITS.robots });
  } catch (err) {
    if (err.tooManyRedirects) {
      notes.push("robots.txt redirects too many times. RFC 9309 lets a crawler treat it as unavailable, so no crawler is restricted.");
      return { state: "unavailable", status: null, robots: parseRobots("") };
    }
    problems.push(`robots.txt could not be fetched (${err.message}). Crawlers that follow RFC 9309 then assume everything is blocked.`);
    return { state: "unreachable", status: null, robots: null };
  }
  const { status } = response;
  if (response.leftSite) {
    notes.push(`robots.txt redirects to ${response.leftSite}, which was not fetched; crawler access is unknown.`);
    return { state: "unknown", status, robots: null };
  }
  if (status >= 500) {
    problems.push(`robots.txt answered HTTP ${status}. Crawlers that follow RFC 9309 then assume everything is blocked.`);
    return { state: "unreachable", status, robots: null };
  }
  if (status === 429) {
    problems.push("robots.txt answered HTTP 429 (too many requests). A crawler may then treat the whole site as blocked.");
    return { state: "unreachable", status, robots: null };
  }
  if (status !== 200) {
    notes.push(`There is no robots.txt (HTTP ${status}), so no crawler is restricted.`);
    return { state: "missing", status, robots: parseRobots("") };
  }
  if (/html/i.test(response.headers.get("content-type") ?? "")) {
    problems.push("robots.txt is served as HTML; check that the address returns a plain text file.");
  }
  let text = response.body.toString("utf8");
  if (response.truncated) {
    notes.push(`Only the first ${LIMITS.robots} bytes of robots.txt were read.`);
    // A cut line could turn "Disallow: /private" into "Disallow: /".
    text = text.slice(0, Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r")) + 1);
  }
  return { state: "found", status, robots: parseRobots(text) };
}

function crawlerAccess(data, result, path) {
  const one = (token, fallback) => {
    if (result.state === "unknown") return { allowed: null, group: null, rule: null };
    if (result.state === "unreachable") return { allowed: false, group: null, rule: null };
    return checkAccess(result.robots, token, path, fallback);
  };
  return [
    ...data.crawlers.map((c) => ({
      token: c.token, vendor: c.vendor, purpose: c.purpose, robotsTxt: c.robotsTxt, ...one(c.token, c.robotsFallback),
    })),
    ...data.robotsOnlyTokens.map((c) => ({
      token: c.token, vendor: c.vendor, purpose: "control", robotsTxt: "follows", ...one(c.token),
    })),
  ];
}

/** Read the <loc> values of a sitemap without a full XML parser. */
export function parseSitemap(xml) {
  const root = /<(urlset|sitemapindex)[\s>]/.exec(xml)?.[1] ?? null;
  const locations = [];
  let at = xml.indexOf("<loc>");
  while (at !== -1) {
    const end = xml.indexOf("</loc>", at + 5);
    if (end === -1) break;
    const raw = xml.slice(at + 5, end).trim();
    const cdata = raw.startsWith("<![CDATA[") && raw.endsWith("]]>");
    locations.push(cdata ? raw.slice(9, -3).trim() : decodeEntities(raw));
    at = xml.indexOf("<loc>", end + 6);
  }
  return { root, locations };
}

/** One spelling for equivalent addresses (percent-encoding case differs between tools). */
const sameAddress = (url) => normalizePath(url.href);

async function checkSitemap(pageUrl, declared, options, problems, notes) {
  // "Sitemap:" should hold a full address; a relative one is resolved against the site.
  const lines = declared.map((value) => ({ value, url: URL.parse(value, pageUrl.origin) })).filter((l) => l.url);
  const own = lines.find((l) => l.url.origin === pageUrl.origin && !l.url.username && !l.url.password);
  const elsewhere = own ? null : lines[0]?.url;
  if (own && !URL.canParse(own.value)) notes.push('The "Sitemap:" line in robots.txt should be a full address.');
  if (elsewhere) notes.push(`robots.txt names a sitemap on another origin (${elsewhere.href}), which was not fetched.`);

  const address = own?.url ?? new URL("/sitemap.xml", pageUrl.origin);
  const report = { url: address.href, declared: Boolean(own), state: "missing" };
  // When the declared sitemap is elsewhere, /sitemap.xml is only a bonus: its absence is not a problem.
  const notFetched = elsewhere && { url: elsewhere.href, declared: true, state: "other-origin" };
  let response;
  try {
    response = await get(address, { ...options, maxBytes: LIMITS.sitemap });
  } catch (err) {
    if (notFetched) return notFetched;
    problems.push(`The sitemap could not be fetched (${err.message}).`);
    return { ...report, state: "unreachable" };
  }
  if (response.leftSite) {
    notes.push(`The sitemap redirects to ${response.leftSite}, which was not fetched.`);
    return { ...report, state: "other-origin" };
  }
  if (response.status !== 200) {
    if (notFetched) return notFetched;
    problems.push(`No sitemap: ${address.href} answered HTTP ${response.status}.`);
    return report;
  }
  let body = response.body;
  if (body[0] === 0x1f && body[1] === 0x8b) {
    try {
      body = gunzipSync(body, { maxOutputLength: LIMITS.sitemap });
    } catch {
      problems.push("The compressed sitemap is damaged or too large to read.");
      return { ...report, state: "invalid" };
    }
  }
  const { root, locations } = parseSitemap(body.toString("utf8"));
  if (!root) {
    if (notFetched) return notFetched;
    problems.push(`${address.href} is not an XML sitemap.`);
    return { ...report, state: "invalid" };
  }
  if (response.truncated) notes.push(`Only the first ${LIMITS.sitemap} bytes of the sitemap were read.`);
  if (!lines.length) notes.push('robots.txt has no "Sitemap:" line.');
  const index = root === "sitemapindex";
  const wanted = sameAddress(pageUrl);
  const listed = index ? null : locations.some((l) => {
    const url = URL.parse(l);
    return url !== null && sameAddress(url) === wanted;
  });
  if (locations.length === 0) problems.push("The sitemap lists no URLs.");
  else if (listed === false && !response.truncated) notes.push("The sitemap does not list this page.");
  if (index) notes.push("The sitemap is an index; the sitemaps it lists were not fetched.");
  return { ...report, state: "found", type: root, entries: locations.length, listsPage: listed };
}

export async function auditSite(input, data, { timeoutMs = 10_000 } = {}) {
  const options = { timeoutMs };
  const requested = parseSiteUrl(input);
  const problems = [];
  const notes = [];

  const response = await get(requested, { ...options, maxBytes: LIMITS.page });
  if (response.leftSite) {
    throw new Error(`${requested.href} redirects to ${response.leftSite}. Only the site you give is checked; run the command again with the new address.`);
  }
  const pageUrl = response.url;
  if (pageUrl.href !== requested.href) notes.push(`The address redirects to ${pageUrl.href}.`);
  const botNames = ["googlebot-news", "bingbot", ...data.crawlers.map((c) => c.token)];
  const page = analyzePage(response, botNames, problems, notes);

  const robots = await readRobots(pageUrl.origin, options, problems, notes);
  const crawlers = crawlerAccess(data, robots, pageUrl.pathname + pageUrl.search);
  const sitemap = await checkSitemap(pageUrl, robots.robots?.sitemaps ?? [], options, problems, notes);

  return {
    url: pageUrl.href,
    status: response.status,
    robotsTxt: { state: robots.state, status: robots.status },
    crawlers,
    page,
    sitemap,
    problems,
    notes,
  };
}
