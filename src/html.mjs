// A small, forgiving HTML scanner for the few things the "site" command reads.

// The names that show up in titles and descriptions; others are left as written.
const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "\u2013", mdash: "\u2014",
  hellip: "\u2026", lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d", laquo: "\u00ab",
  raquo: "\u00bb", middot: "\u00b7", bull: "\u2022", copy: "\u00a9", reg: "\u00ae", trade: "\u2122", times: "\u00d7",
};

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? whole;
    const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

// Elements whose content is text, not markup.
const RAW = new Set(["script", "style", "title", "textarea"]);

/**
 * Read attributes from position i. Returns them with the position after ">" and
 * whether the tag ends in "/>".
 */
function readAttributes(html, i) {
  const attrs = Object.create(null);
  const n = html.length;
  const isSpace = (c) => c === " " || c === "\n" || c === "\t" || c === "\r" || c === "\f";
  let slash = -1;
  while (i < n) {
    while (i < n && (isSpace(html[i]) || html[i] === "/")) {
      if (html[i] === "/") slash = i;
      i++;
    }
    if (html[i] === ">") return { attrs, end: i + 1, selfClosing: slash === i - 1 };
    let start = i;
    while (i < n && !isSpace(html[i]) && html[i] !== "/" && html[i] !== ">" && html[i] !== "=") i++;
    if (i === start) {
      i++;
      continue;
    }
    const name = html.slice(start, i).toLowerCase();
    while (i < n && isSpace(html[i])) i++;
    let value = "";
    if (html[i] === "=") {
      i++;
      while (i < n && isSpace(html[i])) i++;
      if (html[i] === '"' || html[i] === "'") {
        const close = html.indexOf(html[i], i + 1);
        value = html.slice(i + 1, close === -1 ? n : close);
        i = close === -1 ? n : close + 1;
      } else {
        start = i;
        while (i < n && !isSpace(html[i]) && html[i] !== ">") i++;
        value = html.slice(start, i);
      }
    }
    if (!(name in attrs)) attrs[name] = decodeEntities(value);
  }
  return { attrs, end: n, selfClosing: false };
}

/**
 * Collect title, meta tags, canonical link, headings, JSON-LD blocks and microdata types.
 * `botNames` are the crawler names to look for in <meta name="..."> robots tags.
 */
export function scanHtml(html, botNames = ["googlebot"]) {
  const page = {
    lang: null, title: null, description: null, robots: [], botRobots: [], canonical: null, h1: 0, jsonLd: [], microdata: [],
  };
  const bots = new Set(botNames.map((name) => name.toLowerCase()));
  const tag = /<(!--|!|\?|\/)?([A-Za-z][A-Za-z0-9:-]*)?/g;
  let svg = 0;
  let template = 0;
  let m;
  while ((m = tag.exec(html))) {
    const [, prefix, rawName] = m;
    if (prefix === "!--") {
      const end = html.indexOf("-->", m.index + 4);
      tag.lastIndex = end === -1 ? html.length : end + 3;
      continue;
    }
    if (prefix === "!" || prefix === "?") {
      const end = html.indexOf(">", m.index);
      tag.lastIndex = end === -1 ? html.length : end + 1;
      continue;
    }
    if (!rawName) continue;
    const name = rawName.toLowerCase();
    const { attrs, end, selfClosing } = readAttributes(html, tag.lastIndex);
    tag.lastIndex = end;
    if (prefix === "/") {
      if (name === "svg" && svg) svg--;
      if (name === "template" && template) template--;
      continue;
    }
    // "/>" closes an element only in SVG; HTML elements ignore the slash.
    const empty = selfClosing && (svg > 0 || name === "svg");
    let content = "";
    if (RAW.has(name) && !empty) {
      const close = new RegExp(`</${name}(?=[\\s/>])`, "gi");
      close.lastIndex = end;
      const found = close.exec(html);
      content = html.slice(end, found ? found.index : html.length);
      tag.lastIndex = found ? found.index : html.length;
    }
    if (name === "script") {
      if ((attrs.type ?? "").trim().toLowerCase() === "application/ld+json") page.jsonLd.push(content);
      continue;
    }
    if (name === "svg" && !empty) svg++;
    if (name === "template") template++;
    if (svg || template) continue;
    if (attrs.itemtype) page.microdata.push(...attrs.itemtype.trim().split(/\s+/));
    if (name === "html") page.lang ??= attrs.lang?.trim() || null;
    else if (name === "title") page.title ??= decodeEntities(content).replace(/\s+/g, " ").trim();
    else if (name === "h1") page.h1++;
    else if (name === "meta") {
      const key = (attrs.name ?? "").toLowerCase();
      if (key === "description") page.description ??= (attrs.content ?? "").replace(/\s+/g, " ").trim();
      if (key === "robots") page.robots.push((attrs.content ?? "").toLowerCase());
      else if (bots.has(key)) page.botRobots.push({ bot: key, content: (attrs.content ?? "").toLowerCase() });
    } else if (name === "link" && (attrs.rel ?? "").toLowerCase().split(/\s+/).includes("canonical")) {
      page.canonical ??= attrs.href?.trim() || null;
    }
  }
  return page;
}

/** Parse JSON-LD blocks and list every @type in them. */
export function readJsonLd(blocks) {
  const types = new Set();
  const errors = [];
  blocks.forEach((block, index) => {
    let data;
    try {
      data = JSON.parse(block.trim());
    } catch (err) {
      errors.push(`block ${index + 1}: ${err.message}`);
      return;
    }
    // A stack instead of recursion: deeply nested input must not crash the tool.
    const stack = [data];
    while (stack.length) {
      const node = stack.pop();
      if (!node || typeof node !== "object") continue;
      if (!Array.isArray(node)) {
        for (const type of [node["@type"]].flat()) if (typeof type === "string") types.add(type);
      }
      for (const value of Object.values(node)) stack.push(value);
    }
  });
  return { types: [...types].sort(), errors };
}
