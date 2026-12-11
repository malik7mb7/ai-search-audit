import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { loadCrawlers } from "../src/data.mjs";
import { get, sameSite } from "../src/fetch.mjs";
import { auditSite, decodePage, LIMITS, parseSitemap, parseSiteUrl } from "../src/site.mjs";
import { serve } from "./helpers.mjs";

const data = loadCrawlers();
const HTML = { "content-type": "text/html; charset=utf-8" };
const TEXT = { "content-type": "text/plain" };
const XML = { "content-type": "application/xml" };
const GOOD = `<!doctype html><html lang="en"><head><title>Shop</title><meta name="description" content="Flowers">
<link rel="canonical" href="/"><script type="application/ld+json">{"@type":"Florist"}</script></head><body><h1>Shop</h1></body></html>`;

const access = (report, token) => report.crawlers.find((c) => c.token === token);

test("a complete site has no problems, and only three addresses are fetched", async (t) => {
  const routes = {};
  const { origin, hits } = await serve(t, routes);
  routes["/"] = [200, HTML, GOOD];
  routes["/robots.txt"] = [200, TEXT, `User-agent: GPTBot\nDisallow: /\n\nSitemap: ${origin}/map.xml\nSitemap: ${origin}/second.xml\n`];
  routes["/map.xml"] = [200, XML, `<?xml version="1.0"?><urlset><url><loc>${origin}/</loc></url></urlset>`];

  const report = await auditSite(`${origin}/`, data);
  assert.deepEqual(hits, ["/", "/robots.txt", "/map.xml"]);
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.notes, []);
  assert.equal(access(report, "GPTBot").allowed, false);
  assert.equal(access(report, "GPTBot").rule, "Disallow: /");
  assert.equal(access(report, "ClaudeBot").allowed, true);
  assert.deepEqual(report.page.jsonLd.types, ["Florist"]);
  assert.deepEqual([report.sitemap.state, report.sitemap.entries, report.sitemap.listsPage], ["found", 1, true]);
});

test("reports missing fields, noindex and invalid JSON-LD", async (t) => {
  const { origin } = await serve(t, {
    "/": [200, { ...HTML, "x-robots-tag": "noindex" }, '<script type="application/ld+json">{</script><h1>a</h1><h1>b</h1>'],
  });
  const report = await auditSite(origin, data);
  const all = report.problems.join("\n");
  for (const part of [/no <title>/, /no meta description/, /noindex/, /Invalid JSON-LD, block 1/, /No sitemap/]) assert.match(all, part);
  assert.match(report.notes.join("\n"), /2 <h1> headings/);
  assert.equal(report.robotsTxt.state, "missing");
  assert.equal(access(report, "GPTBot").allowed, true);
});

test("a value such as max-image-preview:none is not noindex", async (t) => {
  const { origin } = await serve(t, {
    "/": [200, { ...HTML, "x-robots-tag": "max-image-preview:none, max-snippet: 0" }, GOOD],
    "/bot": [200, { ...HTML, "x-robots-tag": "googlebot: noindex, nosnippet" }, GOOD],
  });
  assert.doesNotMatch((await auditSite(origin, data)).problems.join("\n"), /noindex/);
  const scoped = await auditSite(`${origin}/bot`, data);
  assert.match(scoped.problems.join("\n"), /noindex/);
  assert.match(scoped.notes.join("\n"), /nosnippet/);
});

test("an X-Robots-Tag rule for one crawler does not apply to every crawler", async (t) => {
  const { origin } = await serve(t, {
    "/other": [200, { ...HTML, "x-robots-tag": "otherbot: noindex, nosnippet" }, GOOD],
    "/gpt": [200, { ...HTML, "x-robots-tag": "GPTBot: noindex, nofollow" }, GOOD],
    "/mixed": [200, { ...HTML, "x-robots-tag": "nosnippet, otherbot: noindex" }, GOOD],
    "/date": [200, { ...HTML, "x-robots-tag": "googlebot: unavailable_after: 25 Jun 2010 15:00:00 PST" }, GOOD],
  });
  const other = await auditSite(`${origin}/other`, data);
  assert.doesNotMatch(other.problems.join("\n"), /noindex/);
  assert.doesNotMatch(other.notes.join("\n"), /nosnippet/);
  const gpt = await auditSite(`${origin}/gpt`, data);
  assert.match(gpt.problems.join("\n"), /asks gptbot not to index it \("noindex" in the X-Robots-Tag header\)/);
  assert.doesNotMatch(gpt.problems.join("\n"), /The page asks not to be indexed/);
  const mixed = await auditSite(`${origin}/mixed`, data);
  assert.doesNotMatch(mixed.problems.join("\n"), /noindex/);
  assert.match(mixed.notes.join("\n"), /The page forbids snippets/);
  assert.doesNotMatch((await auditSite(`${origin}/date`, data)).problems.join("\n"), /noindex/);
});

test("a failing robots.txt means everything is assumed blocked", async (t) => {
  const { origin } = await serve(t, { "/": [200, HTML, GOOD], "/robots.txt": [503, TEXT, ""] });
  const report = await auditSite(origin, data);
  assert.equal(report.robotsTxt.state, "unreachable");
  assert.ok(report.crawlers.every((c) => c.allowed === false));
});

test("rules are checked against the path and query of the given address", async (t) => {
  const { origin } = await serve(t, { "/shop?sort=1": [200, HTML, GOOD], "/robots.txt": [200, TEXT, "User-agent: *\nDisallow: /*?sort="] });
  const report = await auditSite(`${origin}/shop?sort=1#top`, data);
  assert.equal(access(report, "GPTBot").allowed, false);
});

test("never follows a redirect to another host", async (t) => {
  const other = await serve(t, { "/": [200, HTML, GOOD] });
  const target = other.origin.replace("127.0.0.1", "localhost");
  const { origin } = await serve(t, { "/": [302, { location: `${target}/` }, ""] });
  await assert.rejects(auditSite(origin, data), /redirects to .*localhost/);
  assert.deepEqual(other.hits, []);
});

test("cross-origin robots.txt, sitemap lines and sitemap redirects are not fetched", async (t) => {
  const other = await serve(t, {});
  const elsewhere = await serve(t, { "/": [200, HTML, GOOD], "/robots.txt": [301, { location: `${other.origin}/robots.txt` }, ""] });
  const first = await auditSite(elsewhere.origin, data);
  assert.equal(first.robotsTxt.state, "unknown");
  assert.equal(access(first, "GPTBot").allowed, null);

  const declared = await serve(t, { "/": [200, HTML, GOOD], "/robots.txt": [200, TEXT, `Sitemap: ${other.origin}/s.xml`] });
  assert.equal((await auditSite(declared.origin, data)).sitemap.state, "other-origin");
  assert.deepEqual(declared.hits, ["/", "/robots.txt", "/sitemap.xml"]);

  const moved = await serve(t, { "/": [200, HTML, GOOD], "/sitemap.xml": [301, { location: `${other.origin}/s.xml` }, ""] });
  assert.equal((await auditSite(moved.origin, data)).sitemap.state, "other-origin");
  assert.deepEqual(other.hits, []);
});

test("follows redirects on the same origin, up to a limit", async (t) => {
  const { origin } = await serve(t, {
    "/": [301, { location: "/home" }, ""],
    "/home": [200, HTML, GOOD],
    "/loop": [302, { location: "/loop" }, ""],
  });
  const report = await auditSite(origin, data);
  assert.equal(report.url, `${origin}/home`);
  await assert.rejects(auditSite(`${origin}/loop`, data), /more than 5 redirects/);
});

test("only the same host may move from http to https", () => {
  const same = (a, b) => sameSite(new URL(a), new URL(b));
  assert.equal(same("http://a.test/", "https://a.test/x"), true);
  assert.equal(same("https://a.test/", "http://a.test/"), false);
  assert.equal(same("http://a.test/", "https://www.a.test/"), false);
  assert.equal(same("http://a.test:8080/", "https://a.test/"), false);
});

test("time limit covers a body that never ends", async (t) => {
  const { origin } = await serve(t, { "/": (req, res) => { res.writeHead(200, HTML); res.write("<html>"); } });
  await assert.rejects(get(origin, { timeoutMs: 200, maxBytes: 1000 }), /within 200 ms/);
});

test("size limit stops the download, also after decompression", async (t) => {
  const { origin } = await serve(t, {
    "/big": (req, res) => {
      res.writeHead(200, TEXT);
      const timer = setInterval(() => res.write("x".repeat(1000)), 1);
      res.on("close", () => clearInterval(timer));
    },
    "/bomb": [200, { ...TEXT, "content-encoding": "gzip" }, gzipSync("x".repeat(5_000_000))],
  });
  for (const path of ["/big", "/bomb"]) {
    const response = await get(origin + path, { maxBytes: 2500 });
    assert.deepEqual([response.body.length, response.truncated], [2500, true]);
  }
});

test("large robots.txt is read up to the limit", async (t) => {
  const { origin } = await serve(t, { "/": [200, HTML, GOOD], "/robots.txt": [200, TEXT, `User-agent: *\nDisallow: /\n#${"x".repeat(LIMITS.robots)}`] });
  const report = await auditSite(origin, data);
  assert.match(report.notes.join("\n"), /Only the first/);
  assert.equal(access(report, "GPTBot").allowed, false);
});

test("reads a gzipped sitemap index without fetching its children", async (t) => {
  const { origin, hits } = await serve(t, {
    "/": [200, HTML, GOOD],
    "/sitemap.xml": [200, XML, gzipSync("<sitemapindex><sitemap><loc>https://example.com/a.xml</loc></sitemap></sitemapindex>")],
  });
  const report = await auditSite(origin, data);
  assert.deepEqual([report.sitemap.type, report.sitemap.entries, report.sitemap.listsPage], ["sitemapindex", 1, null]);
  assert.equal(hits.length, 3);
});

test("an HTML page served as sitemap is invalid", async (t) => {
  const { origin } = await serve(t, { "/": [200, HTML, GOOD], "/sitemap.xml": [200, HTML, GOOD] });
  assert.equal((await auditSite(origin, data)).sitemap.state, "invalid");
});

test("reads loc values with entities and CDATA", () => {
  const xml = "<urlset><url><loc> https://example.com/?a=1&amp;b=2 </loc></url><url><loc><![CDATA[https://example.com/c]]></loc></url></urlset>";
  assert.deepEqual(parseSitemap(xml), { root: "urlset", locations: ["https://example.com/?a=1&b=2", "https://example.com/c"] });
});

test("decodes the declared charset", () => {
  const body = Buffer.from([0x3c, 0x74, 0x3e, 0xe3, 0xd1]);
  assert.equal(decodePage(body, "text/html; charset=windows-1256"), "<t>مر");
  assert.equal(decodePage(Buffer.from("ok"), "text/html; charset=nonsense"), "ok");
});

test("accepts a bare host and rejects other schemes and passwords", () => {
  assert.equal(parseSiteUrl("example.com/a#b").href, "https://example.com/a");
  assert.throws(() => parseSiteUrl("ftp://example.com"), /http and https/);
  assert.throws(() => parseSiteUrl("https://u:p@example.com"), /password/);
  assert.throws(() => parseSiteUrl("https://"), /Not a valid URL/);
});

test("a refused connection is a clear error", async () => {
  await assert.rejects(get("http://127.0.0.1:1/", { maxBytes: 10 }), /http:\/\/127\.0\.0\.1:1\//);
});

test("a cut robots.txt line is dropped, not read as a shorter rule", async (t) => {
  const head = "User-agent: *\nAllow: /\n#";
  const cut = "\nDisallow: /";
  // The size limit falls right after "Disallow: /" of "Disallow: /private".
  const body = `${head}${"x".repeat(LIMITS.robots - head.length - cut.length)}${cut}private\n`;
  const { origin } = await serve(t, { "/page": [200, HTML, GOOD], "/robots.txt": [200, TEXT, body] });
  const report = await auditSite(`${origin}/page`, data);
  assert.match(report.notes.join("\n"), /Only the first/);
  assert.deepEqual([access(report, "GPTBot").allowed, access(report, "GPTBot").rule], [true, "Allow: /"]);
});

test("a robots.txt redirect loop counts as unavailable, so nothing is blocked", async (t) => {
  const { origin } = await serve(t, { "/": [200, HTML, GOOD], "/robots.txt": [302, { location: "/robots.txt" }, ""] });
  const report = await auditSite(origin, data);
  assert.equal(report.robotsTxt.state, "unavailable");
  assert.ok(report.crawlers.every((c) => c.allowed === true));
  assert.match(report.notes.join("\n"), /redirects too many times/);
  assert.doesNotMatch(report.problems.join("\n"), /robots/);
});

test("HTTP 429 for robots.txt is reported without citing the RFC", async (t) => {
  const { origin } = await serve(t, { "/": [200, HTML, GOOD], "/robots.txt": [429, TEXT, ""] });
  const report = await auditSite(origin, data);
  const problem = report.problems.find((p) => p.includes("429"));
  assert.doesNotMatch(problem, /RFC/);
  assert.equal(access(report, "GPTBot").allowed, false);
});

test("the sitemap lists an Arabic page whatever the case of the percent-encoding", async (t) => {
  const path = `/${encodeURIComponent("ورد")}`;
  const routes = {};
  const { origin } = await serve(t, routes);
  routes[path] = [200, HTML, GOOD];
  routes["/sitemap.xml"] = [200, XML, `<urlset><url><loc>${origin}${path.toLowerCase()}</loc></url></urlset>`];
  assert.equal((await auditSite(`${origin}/ورد`, data)).sitemap.listsPage, true);
});

test("a sitemap named on another origin does not stop the check of /sitemap.xml", async (t) => {
  const other = await serve(t, {});
  const routes = { "/": [200, HTML, GOOD], "/robots.txt": [200, TEXT, `Sitemap: ${other.origin}/s.xml`] };
  const { origin, hits } = await serve(t, routes);
  routes["/sitemap.xml"] = [200, XML, `<urlset><url><loc>${origin}/</loc></url></urlset>`];
  const report = await auditSite(origin, data);
  assert.deepEqual([report.sitemap.state, report.sitemap.url, report.sitemap.declared], ["found", `${origin}/sitemap.xml`, false]);
  assert.match(report.notes.join("\n"), /another origin/);
  assert.doesNotMatch(report.notes.join("\n"), /no "Sitemap:" line/);
  assert.deepEqual(hits, ["/", "/robots.txt", "/sitemap.xml"]);
  assert.deepEqual(other.hits, []);
});

test("a relative Sitemap line is resolved against the site", async (t) => {
  const { origin, hits } = await serve(t, {
    "/": [200, HTML, GOOD],
    "/robots.txt": [200, TEXT, "Sitemap: /map.xml"],
    "/map.xml": [200, XML, "<urlset></urlset>"],
  });
  const report = await auditSite(origin, data);
  assert.deepEqual([report.sitemap.url, report.sitemap.state, report.sitemap.declared], [`${origin}/map.xml`, "found", true]);
  assert.match(report.notes.join("\n"), /should be a full address/);
  assert.equal(hits.at(-1), "/map.xml");
});

test("robots tags addressed to one crawler are read", async (t) => {
  const { origin } = await serve(t, {
    "/": [200, HTML, `${GOOD}<meta name="googlebot" content="noindex"><meta name="ClaudeBot" content="nosnippet">`],
  });
  const report = await auditSite(origin, data);
  assert.match(report.problems.join("\n"), /asks googlebot not to index/);
  assert.match(report.notes.join("\n"), /forbids claudebot to show snippets/);
});
