import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { formatLogs, run, VERSION } from "../src/cli.mjs";
import { USER_AGENT } from "../src/fetch.mjs";
import { clean } from "../src/text.mjs";
import { serve } from "./helpers.mjs";

const file = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));

async function cli(args, input = "") {
  const out = [];
  const err = [];
  const code = await run(args, {
    stdin: Readable.from([Buffer.from(input)]),
    out: (s) => out.push(s),
    err: (s) => err.push(s),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("help and version", async () => {
  assert.match((await cli(["--help"])).out, /Usage:/);
  assert.equal((await cli(["-v"])).out, VERSION);
  assert.equal((await cli([])).code, 2);
  assert.equal(JSON.parse(readFileSync(file("package.json"), "utf8")).version, VERSION);
  assert.ok(USER_AGENT.startsWith(`ai-search-audit/${VERSION} `));
});

test("usage errors exit with 2", async () => {
  for (const args of [["nope"], ["logs"], ["site"], ["schema", "a", "b"], ["logs", "x.log", "--script"], ["--bogus"], ["logs", "x", "--top", "-1"], ["logs", "x", "--top=abc"], ["site", "x", "--timeout", "0"], ["toString"]]) {
    const result = await cli(args);
    assert.equal(result.code, 2, args.join(" "));
    assert.match(result.err, /^Error: /);
  }
});

test("a missing log file is named in the error", async () => {
  const result = await cli(["logs", "no-such-file.log"]);
  assert.equal(result.code, 2);
  assert.match(result.err, /Cannot read no-such-file\.log: ENOENT/);
});

test("logs: text, JSON and stdin", async () => {
  const text = await cli(["logs", file("examples/access.log")]);
  assert.equal(text.code, 0);
  assert.match(text.out, /GPTBot +OpenAI +training +4 +3 +1 +0/);
  const json = await cli(["logs", "-", "--json", "--top", "0"], readFileSync(file("examples/access.log"), "utf8"));
  const report = JSON.parse(json.out);
  assert.equal(report.totals.aiVisits, 9);
  assert.deepEqual(report.crawlers[0].topPaths, []);
  assert.match((await cli(["logs", "-"], "junk\n")).out, /No known AI crawler/);
});

test("terminal escape codes from a log are not printed", async () => {
  const hostile = '192.0.2.1 - - [01/Dec/2026:00:00:00 +0000] "GET /\u001b[2J\u202e HTTP/1.1" 200 1 "-" "GPTBot"\n';
  const result = await cli(["logs", "-"], hostile);
  assert.ok(!result.out.includes("\u001b") && !result.out.includes("\u202e"));
  assert.match(result.out, /\/\?\[2J\?/);
  assert.equal(clean("a\u009bb\nc"), "a?b?c");
});

test("schema: file, stdin, --script and errors", async () => {
  assert.equal(JSON.parse((await cli(["schema", file("examples/business.json")])).out).name, "Example Flowers");
  const piped = await cli(["schema", "-", "--script"], '\uFEFF{"name":"X","address":{"locality":"Amman","country":"JO"}}');
  assert.match(piped.out, /^<script type="application\/ld\+json">/);
  const bad = await cli(["schema", "-"], "{}");
  assert.equal(bad.code, 2);
  assert.ok(bad.err.split("\n").length > 1);
  assert.match((await cli(["schema", "-"], "nope")).err, /not valid JSON/);
});

test("site: text and JSON from a local server", async (t) => {
  const { origin } = await serve(t, {
    "/": [200, { "content-type": "text/html" }, "<title>A\u001b[31m</title>"],
    "/robots.txt": [200, { "content-type": "text/plain" }, "User-agent: *\nDisallow: /"],
  });
  const text = await cli(["site", origin]);
  assert.equal(text.code, 0);
  assert.match(text.out, /GPTBot +training +blocked/);
  assert.match(text.out, /ChatGPT-User +user +blocked \(may ignore robots\.txt\)/);
  assert.ok(!text.out.includes("\u001b"));
  assert.equal(JSON.parse((await cli(["site", origin, "--json"])).out).robotsTxt.state, "found");
});

test("--json escapes C1 controls and bidirectional overrides from remote text", async (t) => {
  const { origin } = await serve(t, {
    "/": [200, { "content-type": "text/html" }, "<title>A\u009b31m\u202eB\u2066C</title>"],
  });
  const site = await cli(["site", origin, "--json"]);
  assert.ok(!/[\u009b\u202e\u2066]/.test(site.out), "no raw control or override character");
  assert.equal(JSON.parse(site.out).page.title, "A\u009b31m\u202eB\u2066C", "the JSON still holds the exact text");
  const hostile = '192.0.2.1 - - [01/Dec/2026:00:00:00 +0000] "GET /\u009b2J\u202e HTTP/1.1" 200 1 "-" "GPTBot"\n';
  const logs = await cli(["logs", "-", "--json"], hostile);
  assert.ok(!/[\u009b\u202e]/.test(logs.out));
  assert.equal(JSON.parse(logs.out).crawlers[0].topPaths[0].path, "/\u009b2J\u202e");
});

test("git does not ignore the sample log", () => {
  const rules = readFileSync(file(".gitignore"), "utf8").split(/\r?\n/);
  assert.ok(rules.indexOf("!examples/access.log") > rules.indexOf("*.log"));
});

test("the installed command runs", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [file("bin/ai-search-audit.mjs"), "--version"]);
  assert.equal(stdout.trim(), VERSION);
});

test("the version is written only in package.json", () => {
  const { version } = JSON.parse(readFileSync(file("package.json"), "utf8"));
  for (const name of ["src/cli.mjs", "src/fetch.mjs", "src/version.mjs"]) {
    let text = "";
    try { text = readFileSync(file(name), "utf8"); } catch {}
    assert.ok(!text.includes(version), `${name} repeats the version ${version}`);
  }
  assert.equal(USER_AGENT, `ai-search-audit/${version} (+https://github.com/malik7mb7/ai-search-audit)`);
});

test("logs: says when a path list is full", () => {
  const report = {
    rangesFetched: "2026-12-10",
    totals: { lines: 1, parsed: 1, unparsed: 0, noUserAgent: 0, aiVisits: 1 },
    crawlers: [{
      token: "GPTBot", vendor: "OpenAI", purpose: "training", visits: 1, inRange: 1, outOfRange: 0, noList: 0, noAddress: 0,
      first: null, last: null, status: { "2xx": 1 }, topPaths: [], outOfRangeAddresses: [], pathsNotCounted: 7, addressesNotCounted: 2,
    }],
  };
  const text = formatLogs(report);
  assert.match(text, /GPTBot: 7 visit\(s\) to further paths are not in the path list/);
  assert.match(text, /GPTBot: 2 visit\(s\) from further outside addresses/);
});
