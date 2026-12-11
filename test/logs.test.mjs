import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { loadCrawlers, loadRanges } from "../src/data.mjs";
import { createCounter, createIdentifier, MAX_KEYS, MAX_LINE, openLog, parseLine, parseTime, readLines } from "../src/logs.mjs";

const SAMPLE = fileURLToPath(new URL("../examples/access.log", import.meta.url));
const { crawlers } = loadCrawlers();

const RANGES = { fetched: "2026-01-01", lists: { "https://openai.com/gptbot.json": { prefixes: ["192.0.2.0/24", "2001:db8::/32"] } } };
const line = (ip, ua, { path = "/", time = "01/Dec/2026:10:00:00 +0300", status = 200 } = {}) =>
  `${ip} - - [${time}] "GET ${path} HTTP/1.1" ${status} 100 "-" "${ua}"`;
const count = (lines, options) => {
  const counter = createCounter(crawlers, RANGES);
  for (const l of lines) counter.add(l);
  return counter.report(options);
};

test("parses a combined line", () => {
  const hit = parseLine(line("192.0.2.1", "GPTBot/1.4", { path: "/a?q=secret" }));
  assert.deepEqual(hit, { ip: "192.0.2.1", time: Date.UTC(2026, 11, 1, 7), path: "/a", status: 200, userAgent: "GPTBot/1.4" });
});

test("parses vhost prefixes, IPv6, user names with spaces and escaped quotes", () => {
  assert.equal(parseLine(`example.com:443 ${line("192.0.2.9", "x")}`).ip, "192.0.2.9");
  assert.equal(parseLine(line("2001:db8::1", "x")).ip, "2001:db8::1");
  assert.equal(parseLine('192.0.2.1 - John Smith [01/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 1 "-" "a \\"b\\" GPTBot"').userAgent, 'a \\"b\\" GPTBot');
});

test("common format has no user agent; other text is not parsed", () => {
  assert.equal(parseLine('192.0.2.1 - - [01/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 200 1').userAgent, null);
  assert.equal(parseLine('{"ip":"192.0.2.1"}'), null);
});

test("converts time zones and rejects bad times", () => {
  assert.equal(parseTime("01/Jan/2026:01:00:00 +0300"), Date.UTC(2025, 11, 31, 22));
  assert.equal(parseTime("01/Jan/2026:01:00:00 -0130"), Date.UTC(2026, 0, 1, 2, 30));
  assert.equal(parseTime("01/Xyz/2026:01:00:00 +0000"), null);
  assert.equal(parseTime("yesterday"), null);
});

test("names a crawler only on a whole token", () => {
  const identify = createIdentifier(crawlers);
  assert.equal(identify("compatible; gptbot/1.4").token, "GPTBot");
  assert.equal(identify("Claude-User/1.0").token, "Claude-User");
  assert.equal(identify("Googlebot/2.1").token, "Googlebot");
  assert.equal(identify("Googlebot-Image/1.0"), null);
  assert.equal(identify("NotGPTBot/1.0"), null);
  assert.equal(identify("Mozilla/5.0 Chrome/131"), null);
});

test("knows every Meta crawler on Meta's page, including meta-externalads", () => {
  const identify = createIdentifier(crawlers);
  for (const token of ["meta-externalagent", "meta-externalfetcher", "meta-webindexer", "meta-externalads"]) {
    assert.equal(identify(`${token}/1.1 (+/documentation/sharing/webmasters/web-crawlers)`)?.token, token);
  }
});

test("verifies addresses only against a published list", () => {
  const report = count([
    line("192.0.2.5", "GPTBot"),
    line("2001:db8::5", "GPTBot"),
    line("198.51.100.1", "GPTBot"),
    line("crawler.example.net", "GPTBot"),
    line("192.0.2.5", "meta-externalagent/1.1"),
  ]);
  const gpt = report.crawlers.find((c) => c.token === "GPTBot");
  assert.deepEqual([gpt.visits, gpt.inRange, gpt.outOfRange, gpt.noAddress, gpt.noList], [4, 2, 1, 1, 0]);
  assert.deepEqual(gpt.outOfRangeAddresses, [{ ip: "198.51.100.1", visits: 1 }]);
  const meta = report.crawlers.find((c) => c.token === "meta-externalagent");
  assert.deepEqual([meta.inRange, meta.outOfRange, meta.noList], [0, 0, 1]);
});

test("reports first and last visit, status classes and top paths", () => {
  const [bot] = count([
    line("192.0.2.1", "GPTBot", { path: "/b", time: "03/Dec/2026:00:00:00 +0000", status: 404 }),
    line("192.0.2.1", "GPTBot", { path: "/a", time: "01/Dec/2026:00:00:00 +0000" }),
    line("192.0.2.1", "GPTBot", { path: "/a?x=1", time: "02/Dec/2026:00:00:00 +0000" }),
  ], { topPaths: 1 }).crawlers;
  assert.equal(bot.first, "2026-12-01T00:00:00.000Z");
  assert.equal(bot.last, "2026-12-03T00:00:00.000Z");
  assert.deepEqual(bot.status, { "4xx": 1, "2xx": 2 });
  assert.deepEqual(bot.topPaths, [{ path: "/a", visits: 2 }]);
});

test("counts the sample log", async () => {
  const counter = createCounter(crawlers, loadRanges());
  await readLines(openLog(SAMPLE), counter);
  const report = counter.report();
  assert.deepEqual(report.totals, { lines: 11, parsed: 11, unparsed: 0, noUserAgent: 0, aiVisits: 9 });
  assert.equal(report.crawlers[0].token, "GPTBot");
});

test("reads gzip logs, CRLF endings and a last line without a newline", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "asa-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "access.log.1.gz");
  writeFileSync(file, gzipSync(readFileSync(SAMPLE, "utf8").trimEnd().replace(/\r?\n/g, "\r\n")));
  const counter = createCounter(crawlers, loadRanges());
  await readLines(openLog(file), counter);
  assert.equal(counter.report().totals.aiVisits, 9);
});

test("a damaged gzip file is an error", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "asa-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "bad.gz");
  writeFileSync(file, "not gzip at all");
  await assert.rejects(readLines(openLog(file), createCounter(crawlers, RANGES)));
});

test("drops lines that are too long, within one chunk or across chunks", async () => {
  const good = `${line("192.0.2.1", "GPTBot")}\n`;
  const long = "x".repeat(MAX_LINE + 10);
  for (const chunks of [[`${long}\n${good}`], [long, long, `tail\n${good}`], [good, long]]) {
    const counter = createCounter(crawlers, RANGES);
    await readLines(Readable.from(chunks.map((c) => Buffer.from(c))), counter);
    const { totals } = counter.report();
    assert.deepEqual([totals.lines, totals.unparsed, totals.aiVisits], [2, 1, 1]);
  }
});

test("a hostile line is handled quickly", () => {
  const started = Date.now();
  parseLine("a [".repeat(20000));
  parseLine(`x - - [t] "${"\\".repeat(60000)}`);
  assert.ok(Date.now() - started < 2000);
});

test("a crawler named only in another bot's information link is not counted", () => {
  const identify = createIdentifier(crawlers);
  assert.equal(identify("OtherBot/1.0 (+https://openai.com/gptbot)"), null);
  assert.equal(identify("OtherBot/1.0 (compatible; +example.com/GPTBot)"), null);
  assert.equal(identify("OtherBot/1.0 (see https://example.com/?like=CCBot)"), null);
  assert.equal(identify("OtherBot/1.0 (www.example.com/claudebot)"), null);
  assert.equal(identify("compatible; ClaudeBot/1.0; +https://example.com/GPTBot").token, "ClaudeBot");
});

test("a byte order mark and a user name with brackets do not break parsing", () => {
  assert.equal(parseLine(`\uFEFF${line("192.0.2.1", "x")}`).ip, "192.0.2.1");
  const hit = parseLine('192.0.2.7 - a[1] [x] [01/Dec/2026:10:00:00 +0000] "GET / HTTP/1.1" 401 1 "-" "GPTBot"');
  assert.deepEqual([hit.ip, hit.status, hit.userAgent], ["192.0.2.7", 401, "GPTBot"]);
});

test("counts visits that do not fit in the path and address lists", () => {
  const lines = [];
  for (let i = 0; i <= MAX_KEYS; i++) lines.push(line(`198.51.100.${i % 250}`, "GPTBot", { path: `/p${i}` }));
  lines.push(line("192.0.2.1", "GPTBot", { path: "/p0" }));
  const bot = count(lines).crawlers[0];
  assert.equal(bot.pathsNotCounted, 1);
  assert.equal(bot.addressesNotCounted, 0);
  assert.equal(count([line("192.0.2.1", "GPTBot")]).crawlers[0].pathsNotCounted, 0);
});
