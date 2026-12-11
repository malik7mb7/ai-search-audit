// Command line: argument parsing and text output.

import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadCrawlers, loadRanges } from "./data.mjs";
import { createCounter, MAX_KEYS, openLog, readLines } from "./logs.mjs";
import { buildLocalBusiness, formatJsonLd } from "./schema.mjs";
import { auditSite } from "./site.mjs";
import { clean, table } from "./text.mjs";
import { VERSION } from "./version.mjs";

export { VERSION };

export const HELP = `ai-search-audit ${VERSION}

Usage:
  ai-search-audit logs <file...> [--json] [--top <n>]
  ai-search-audit site <url> [--json] [--timeout <ms>]
  ai-search-audit schema <file.json> [--script]

Commands:
  logs     count AI crawler visits in Apache or Nginx access logs (.gz works; "-" reads stdin)
  site     check one page: robots.txt per AI crawler, structured data, title and sitemap
  schema   write LocalBusiness JSON-LD from a small input file ("-" reads stdin)

Options:
  --json          print the report as JSON
  --top <n>       paths to list per crawler in "logs" (default 3, 0 for none)
  --timeout <ms>  time limit for each request in "site" (default 10000)
  --script        wrap "schema" output in a <script> element
  -h, --help      show this help
  -v, --version   show the version

Exit codes: 0 report written, 2 wrong usage or input that cannot be read.`;

const OPTIONS = {
  json: { type: "boolean" },
  top: { type: "string" },
  timeout: { type: "string" },
  script: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "v" },
};
const ALLOWED = { logs: ["json", "top"], site: ["json", "timeout"], schema: ["script"] };

function wholeNumber(value, name, min, max, fallback) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min || n > max) throw new Error(`--${name} must be a whole number from ${min} to ${max}`);
  return n;
}

/**
 * JSON for the terminal. JSON.stringify escapes only U+0000-U+001F, so C1 controls
 * (U+009B starts an escape sequence in some terminals) and bidirectional overrides from
 * logs and web pages are escaped too. They can occur only inside strings, so the JSON stays valid.
 */
export function toJson(value) {
  return JSON.stringify(value, null, 2)
    .replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export function formatLogs(report) {
  const t = report.totals;
  const out = [`Lines: ${t.lines}  parsed: ${t.parsed}  not parsed: ${t.unparsed}  AI crawler visits: ${t.aiVisits}`];
  if (t.noUserAgent) out.push(`${t.noUserAgent} line(s) have no user agent (common log format), so no crawler can be named for them.`);
  if (report.crawlers.length === 0) {
    out.push("", "No known AI crawler was found.");
    return out.join("\n");
  }
  out.push("", table([
    ["Crawler", "Vendor", "Purpose", "Visits", "In range", "Outside", "Not checked", "Last seen (UTC)"],
    ...report.crawlers.map((c) => [
      c.token, c.vendor, c.purpose, c.visits, c.inRange, c.outOfRange, c.noList + c.noAddress,
      c.last ? c.last.slice(0, 16).replace("T", " ") : "-",
    ]),
  ]));
  for (const c of report.crawlers) {
    if (c.topPaths.length === 0 && c.outOfRangeAddresses.length === 0) continue;
    const status = Object.entries(c.status).sort().map(([k, v]) => `${k}: ${v}`).join(", ");
    out.push("", `${c.token} (${status})`);
    for (const p of c.topPaths) out.push(`  ${String(p.visits).padStart(6)}  ${clean(p.path, 120)}`);
    if (c.outOfRangeAddresses.length) {
      out.push(`  Outside the published ranges: ${c.outOfRangeAddresses.map((a) => `${clean(a.ip)} (${a.visits})`).join(", ")}`);
    }
  }
  const full = report.crawlers.filter((c) => c.pathsNotCounted || c.addressesNotCounted);
  if (full.length) {
    out.push("", `Only the first ${MAX_KEYS} different paths and outside addresses are kept for each crawler:`);
    for (const c of full) {
      if (c.pathsNotCounted) out.push(`  ${c.token}: ${c.pathsNotCounted} visit(s) to further paths are not in the path list.`);
      if (c.addressesNotCounted) out.push(`  ${c.token}: ${c.addressesNotCounted} visit(s) from further outside addresses are not in the address list.`);
    }
  }
  out.push(
    "",
    `"In range": the address is in the vendor's published list (copied ${report.rangesFetched}).`,
    '"Outside": a false user agent, an old copy of the list, or a proxy or CDN address in the log.',
    '"Not checked": the vendor publishes no list, or the log line has no IP address.',
  );
  return out.join("\n");
}

function access(c) {
  if (c.allowed === null) return "unknown";
  if (c.allowed) return "allowed";
  if (c.robotsTxt === "may-ignore") return "blocked (may ignore robots.txt)";
  if (c.robotsTxt === "not-stated") return "blocked (vendor does not say it obeys)";
  return "blocked";
}

export function formatSite(report) {
  const out = [`${clean(report.url, 300)}  HTTP ${report.status}`, "", `robots.txt: ${report.robotsTxt.state}`];
  out.push(table([
    ["Crawler", "Purpose", "Access", "Group", "Rule"],
    ...report.crawlers.map((c) => [c.token, c.purpose, access(c), clean(c.group ?? "-", 40), clean(c.rule ?? "-", 60)]),
  ]));
  if (report.page) {
    const p = report.page;
    const none = (v) => (v ? clean(v) : "(none)");
    out.push(
      "",
      `Title:        ${none(p.title)}`,
      `Description:  ${none(p.description)}`,
      `Language:     ${none(p.lang)}`,
      `Canonical:    ${none(p.canonical)}`,
      `H1 headings:  ${p.h1}`,
      `JSON-LD:      ${p.jsonLd.blocks} block(s)${p.jsonLd.types.length ? `: ${clean(p.jsonLd.types.join(", "))}` : ""}`,
      `Microdata:    ${p.microdata.length ? clean(p.microdata.join(", ")) : "(none)"}`,
    );
  }
  const s = report.sitemap;
  const detail = s.state === "found"
    ? `${s.type}, ${s.entries} ${s.entries === 1 ? "entry" : "entries"}${s.listsPage === null ? "" : s.listsPage ? ", lists this page" : ", does not list this page"}`
    : s.state;
  out.push("", `Sitemap:      ${clean(s.url, 300)} (${detail})`);
  for (const [heading, list] of [["Problems", report.problems], ["Notes", report.notes]]) {
    if (list.length) out.push("", `${heading}:`, ...list.map((item) => `  - ${clean(item, 400)}`));
  }
  return out.join("\n");
}

async function runLogs(files, values, { stdin, out }) {
  const topPaths = wholeNumber(values.top, "top", 0, 100, 3);
  const counter = createCounter(loadCrawlers().crawlers, loadRanges());
  for (const file of files) {
    try {
      await readLines(file === "-" ? stdin : openLog(file), counter);
    } catch (err) {
      throw new Error(`Cannot read ${file}: ${err.code ?? err.message}`);
    }
  }
  const report = counter.report({ topPaths });
  out(values.json ? toJson(report) : formatLogs(report));
}

async function runSite([url], values, { out }) {
  const timeoutMs = wholeNumber(values.timeout, "timeout", 1, 120_000, 10_000);
  const report = await auditSite(url, loadCrawlers(), { timeoutMs });
  out(values.json ? toJson(report) : formatSite(report));
}

async function runSchema([file], values, { stdin, out }) {
  let text = "";
  if (file === "-") for await (const chunk of stdin.setEncoding("utf8")) text += chunk;
  else text = readFileSync(file, "utf8");
  let input;
  try {
    input = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (err) {
    throw new Error(`The input is not valid JSON: ${err.message}`);
  }
  out(formatJsonLd(buildLocalBusiness(input), { script: values.script }));
}

const COMMANDS = { logs: runLogs, site: runSite, schema: runSchema };

/** Run one command and return the exit code. */
export async function run(argv, { stdin = process.stdin, out = console.log, err = console.error } = {}) {
  try {
    const { values, positionals } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
    if (values.help) return out(HELP), 0;
    if (values.version) return out(VERSION), 0;
    const [command, ...rest] = positionals;
    if (!command) return err(HELP), 2;
    if (!Object.hasOwn(COMMANDS, command)) throw new Error(`Unknown command: ${command}`);
    const extra = Object.keys(values).find((name) => !ALLOWED[command].includes(name));
    if (extra) throw new Error(`--${extra} does not apply to "${command}"`);
    if (rest.length === 0) throw new Error(`"${command}" needs ${command === "site" ? "a URL" : "a file"}`);
    if (command !== "logs" && rest.length > 1) throw new Error(`"${command}" takes one argument`);
    await COMMANDS[command](rest, values, { stdin, out });
    return 0;
  } catch (error) {
    // A message can span lines (one per input problem); each line is cleaned on its own.
    err(`Error: ${String(error.message).split("\n").map((line) => clean(line, 500)).join("\n")}`);
    return 2;
  }
}
