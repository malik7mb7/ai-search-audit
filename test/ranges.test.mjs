import assert from "node:assert/strict";
import { test } from "node:test";
import { loadCrawlers, loadRanges } from "../src/data.mjs";
import { buildMatcher, parsePrefixes, toCidr } from "../src/ranges.mjs";

test("normalizes addresses and rejects nonsense", () => {
  assert.equal(toCidr("192.0.2.1"), "192.0.2.1/32");
  assert.equal(toCidr("2001:db8::/32"), "2001:db8::/32");
  for (const bad of ["", "x", "192.0.2.1/33", "0.0.0.0/0", "192.0.2.1/", "192.0.2.1/2/3", "::/129"]) assert.equal(toCidr(bad), null, bad);
});

test("reads a JSON feed and an HTML page that carries one", () => {
  const feed = '{"creationTime":"2026-01-02T00:00:00","prefixes":[{"ipv4Prefix":"192.0.2.0/24"},{"ipv6Prefix":"2001:db8::/32"}]}';
  assert.deepEqual(parsePrefixes(feed), { creationTime: "2026-01-02T00:00:00", prefixes: ["192.0.2.0/24", "2001:db8::/32"] });
  const html = '<script>ipAddress: "203.0.113.9"</script><pre>{ "ip_prefix": "198.51.100.7/32", "ipv4Prefix": "198.51.100.8" }</pre>';
  assert.deepEqual(parsePrefixes(html).prefixes, ["198.51.100.7/32", "198.51.100.8/32"]);
});

test("matches inside a block only", () => {
  const match = buildMatcher(["192.0.2.0/28", "2001:db8::/32"]);
  assert.equal(match("192.0.2.15"), true);
  assert.equal(match("192.0.2.16"), false);
  assert.equal(match("2001:db8:1::1"), true);
  assert.equal(match("::ffff:192.0.2.1"), true);
  assert.equal(match("2001:db9::1"), false);
  assert.equal(match("host.example.com"), false);
});

test("every crawler entry is complete and its list is in the snapshot", () => {
  const data = loadCrawlers();
  const { lists } = loadRanges();
  const tokens = new Set();
  for (const c of [...data.crawlers, ...data.robotsOnlyTokens]) {
    assert.ok(!tokens.has(c.token.toLowerCase()), c.token);
    tokens.add(c.token.toLowerCase());
    assert.match(c.source, /^https:\/\//, c.token);
    assert.match(c.checked, /^\d{4}-\d{2}-\d{2}$/, c.token);
  }
  for (const c of data.crawlers) {
    assert.ok(["follows", "may-ignore", "not-stated"].includes(c.robotsTxt), c.token);
    if (c.userAgent) assert.ok(c.userAgent.includes(c.token), c.token);
    if (!c.ipList) continue;
    assert.ok(lists[c.ipList]?.prefixes.length > 0, c.token);
    for (const prefix of lists[c.ipList].prefixes) assert.equal(toCidr(prefix), prefix, `${c.token} ${prefix}`);
  }
});
