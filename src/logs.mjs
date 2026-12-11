// Count AI crawler visits in Apache and Nginx access logs (common/combined format).

import { createReadStream } from "node:fs";
import { isIP } from "node:net";
import { pipeline } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { createGunzip } from "node:zlib";
import { buildMatcher } from "./ranges.mjs";

export const MAX_LINE = 64 * 1024;
/** Different paths and outside addresses kept per crawler. Later new ones are only counted. */
export const MAX_KEYS = 10_000;

// prefix [time] "request" status size "referer" "user agent"
// The prefix ends at the first real timestamp, so a user name may contain brackets.
const LINE = /^(.{1,1024}?) \[(\d{2}\/[A-Za-z]{3}\/\d{4}:\d{2}:\d{2}:\d{2} [+-]\d{4})\] "((?:[^"\\]|\\.)*)" (\d{3}) \S+(?: "(?:[^"\\]|\\.)*" "((?:[^"\\]|\\.)*)")?/;
const TIME = /^(\d{2})\/([A-Z][a-z]{2})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function parseTime(text) {
  const m = TIME.exec(text);
  if (!m) return null;
  const month = MONTHS.indexOf(m[2]);
  if (month < 0) return null;
  const offset = (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  const ms = Date.UTC(+m[3], month, +m[1], +m[4], +m[5], +m[6]) - offset * 60_000;
  return Number.isFinite(ms) ? ms : null;
}

/** Parse one line. Returns null when it is not a common or combined log line. */
export function parseLine(line) {
  const m = LINE.exec(line.replace(/^\uFEFF/, ""));
  if (!m) return null;
  const parts = m[1].split(" ");
  // Some formats start with "host:port" before the client address.
  const ip = !isIP(parts[0]) && parts.length > 1 && isIP(parts[1]) ? parts[1] : parts[0];
  const target = m[3].split(" ")[1] ?? m[3];
  const query = target.indexOf("?");
  return {
    ip,
    time: parseTime(m[2]),
    path: query === -1 ? target : target.slice(0, query),
    status: Number(m[4]),
    userAgent: m[5] ?? null,
  };
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Information links such as "+https://openai.com/gptbot" can name another crawler.
const INFO_URL = /(?:\+|https?:\/\/)[^\s;,)]*/gi;

/** Return a function that finds the crawler named in a user agent string. */
export function createIdentifier(crawlers) {
  const patterns = [...crawlers]
    .sort((a, b) => b.token.length - a.token.length)
    .map((crawler) => ({ crawler, re: new RegExp(`(?<![A-Za-z0-9/])${escapeRegExp(crawler.token)}(?![A-Za-z0-9-])`, "i") }));
  return (userAgent) => {
    const names = userAgent.replace(INFO_URL, " ");
    return patterns.find((p) => p.re.test(names))?.crawler ?? null;
  };
}

/** Returns false when the key is new and the map is full, so the visit is not listed. */
const bump = (map, key) => {
  if (map.has(key)) map.set(key, map.get(key) + 1);
  else if (map.size < MAX_KEYS) map.set(key, 1);
  else return false;
  return true;
};
const top = (map, n) => [...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, n);

export function createCounter(crawlers, ranges) {
  const identify = createIdentifier(crawlers);
  const matchers = new Map();
  const stats = new Map();
  const totals = { lines: 0, parsed: 0, unparsed: 0, noUserAgent: 0, aiVisits: 0 };

  function check(crawler, ip) {
    const list = crawler.ipList && ranges.lists[crawler.ipList];
    if (!list) return "noList";
    if (!isIP(ip)) return "noAddress";
    if (!matchers.has(crawler.ipList)) matchers.set(crawler.ipList, buildMatcher(list.prefixes));
    return matchers.get(crawler.ipList)(ip) ? "inRange" : "outOfRange";
  }

  function add(line) {
    if (!line.trim()) return;
    totals.lines++;
    const hit = parseLine(line);
    if (!hit) return void totals.unparsed++;
    totals.parsed++;
    if (hit.userAgent === null) return void totals.noUserAgent++;
    const crawler = identify(hit.userAgent);
    if (!crawler) return;
    totals.aiVisits++;
    let s = stats.get(crawler.token);
    if (!s) {
      s = {
        crawler, visits: 0, inRange: 0, outOfRange: 0, noList: 0, noAddress: 0,
        first: null, last: null, status: {}, paths: new Map(), outside: new Map(),
        pathsNotCounted: 0, addressesNotCounted: 0,
      };
      stats.set(crawler.token, s);
    }
    s.visits++;
    const verdict = check(crawler, hit.ip);
    s[verdict]++;
    if (verdict === "outOfRange" && !bump(s.outside, hit.ip)) s.addressesNotCounted++;
    if (hit.time !== null) {
      if (s.first === null || hit.time < s.first) s.first = hit.time;
      if (s.last === null || hit.time > s.last) s.last = hit.time;
    }
    const group = `${Math.floor(hit.status / 100)}xx`;
    s.status[group] = (s.status[group] ?? 0) + 1;
    if (!bump(s.paths, hit.path)) s.pathsNotCounted++;
  }

  /** A line longer than MAX_LINE is counted and dropped. */
  function skip() {
    totals.lines++;
    totals.unparsed++;
  }

  function report({ topPaths = 3 } = {}) {
    const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());
    return {
      rangesFetched: ranges.fetched,
      totals: { ...totals },
      crawlers: [...stats.values()]
        .sort((a, b) => b.visits - a.visits || (a.crawler.token < b.crawler.token ? -1 : 1))
        .map((s) => ({
          token: s.crawler.token,
          vendor: s.crawler.vendor,
          purpose: s.crawler.purpose,
          visits: s.visits,
          inRange: s.inRange,
          outOfRange: s.outOfRange,
          noList: s.noList,
          noAddress: s.noAddress,
          first: iso(s.first),
          last: iso(s.last),
          status: s.status,
          topPaths: top(s.paths, topPaths).map(([path, visits]) => ({ path, visits })),
          outOfRangeAddresses: top(s.outside, 5).map(([ip, visits]) => ({ ip, visits })),
          pathsNotCounted: s.pathsNotCounted,
          addressesNotCounted: s.addressesNotCounted,
        })),
    };
  }

  return { add, skip, report };
}

/** Feed a stream to the counter line by line without holding long lines in memory. */
export async function readLines(stream, counter) {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  let dropping = false;
  const emit = (line) => (line.length > MAX_LINE ? counter.skip() : counter.add(line.replace(/\r$/, "")));
  const feed = (text) => {
    let start = 0;
    for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n", start)) {
      if (dropping) dropping = false;
      else emit(rest + text.slice(start, end));
      rest = "";
      start = end + 1;
    }
    if (dropping) return;
    rest += text.slice(start);
    if (rest.length > MAX_LINE) {
      counter.skip();
      rest = "";
      dropping = true;
    }
  };
  for await (const chunk of stream) feed(typeof chunk === "string" ? chunk : decoder.write(chunk));
  feed(decoder.end());
  if (rest && !dropping) emit(rest);
}

/** Open a log file, decompressing it when the name ends in .gz. */
export function openLog(path) {
  const file = createReadStream(path);
  if (!/\.gz$/i.test(path)) return file;
  return pipeline(file, createGunzip(), () => {});
}
