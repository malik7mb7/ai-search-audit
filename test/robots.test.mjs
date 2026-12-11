import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAccess, matches, parseRobots } from "../src/robots.mjs";

const allowed = (text, token, path, fallback) => checkAccess(parseRobots(text), token, path, fallback).allowed;

test("a named group replaces the * group", () => {
  const text = "User-agent: *\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /private/\n";
  assert.equal(allowed(text, "GPTBot", "/page"), true);
  assert.equal(allowed(text, "GPTBot", "/private/x"), false);
  assert.equal(allowed(text, "ClaudeBot", "/page"), false);
});

test("consecutive user-agent lines share rules, and repeated groups are merged", () => {
  const text = "user-agent: gptbot\n\nUSER-AGENT: ClaudeBot/1.0\nCrawl-delay: 5\ndisallow: /a\n\nUser-agent: GPTBot\nDisallow: /b # comment\n";
  assert.equal(allowed(text, "GPTBot", "/a"), false);
  assert.equal(allowed(text, "GPTBot", "/b"), false);
  assert.equal(allowed(text, "ClaudeBot", "/a"), false);
  assert.equal(allowed(text, "ClaudeBot", "/b"), true);
});

test("a token matches its own group only", () => {
  assert.equal(allowed("User-agent: Google\nDisallow: /\n", "Google-Extended", "/"), true);
});

test("the longest rule wins and allow wins a tie", () => {
  const text = "User-agent: *\nDisallow: /shop\nAllow: /shop/public\nDisallow: /same\nAllow: /same\n";
  assert.equal(allowed(text, "GPTBot", "/shop/private"), false);
  assert.equal(allowed(text, "GPTBot", "/shop/public/1"), true);
  assert.equal(allowed(text, "GPTBot", "/same"), true);
});

test("wildcards and end anchors", () => {
  assert.equal(matches("/*.pdf$", "/files/a.pdf"), true);
  assert.equal(matches("/*.pdf$", "/files/a.pdf?x"), false);
  assert.equal(matches("/a*b*c", "/a-b-c-d"), true);
  assert.equal(matches("/a*b$", "/ab"), true);
  assert.equal(matches("/ab*b$", "/ab"), false);
  assert.equal(matches("/exact$", "/exact"), true);
  assert.equal(matches("/exact$", "/exactly"), false);
  assert.equal(matches("*", "/anything"), true);
});

test("many wildcards do not hang", () => {
  const started = Date.now();
  assert.equal(matches(`/${"a*".repeat(2000)}z`, `/${"a".repeat(5000)}`), false);
  assert.ok(Date.now() - started < 1000);
});

test("percent-encoded and literal Arabic paths match", () => {
  const encoded = `/${encodeURIComponent("منتجات").toLowerCase()}`;
  assert.equal(allowed("User-agent: *\nDisallow: /منتجات", "GPTBot", encoded), false);
  assert.equal(allowed(`User-agent: *\nDisallow: ${encoded}`, "GPTBot", "/%D9%85%D9%86%D8%AA%D8%AC%D8%A7%D8%AA"), false);
  assert.equal(allowed("User-agent: *\nDisallow: /%7Euser", "GPTBot", "/~user"), false);
});

test("empty rules, rules before a group and /robots.txt itself", () => {
  assert.equal(allowed("User-agent: *\nDisallow:\n", "GPTBot", "/x"), true);
  assert.equal(allowed("Disallow: /\n", "GPTBot", "/x"), true);
  assert.equal(allowed("User-agent: *\nDisallow: /\n", "GPTBot", "/robots.txt"), true);
});

test("Applebot falls back to Googlebot rules", () => {
  const text = "User-agent: Googlebot\nDisallow: /g\n\nUser-agent: *\nDisallow: /\n";
  assert.deepEqual(checkAccess(parseRobots(text), "Applebot", "/g", "Googlebot"), { allowed: false, group: "Googlebot", rule: "Disallow: /g" });
  assert.equal(allowed(text, "Applebot", "/page", "Googlebot"), true);
});

test("collects sitemap lines and tolerates a byte order mark", () => {
  const robots = parseRobots("\uFEFFUser-agent: *\rDisallow: /x\rSitemap: https://example.com/s.xml\r");
  assert.deepEqual(robots.sitemaps, ["https://example.com/s.xml"]);
  assert.equal(checkAccess(robots, "GPTBot", "/x").allowed, false);
});

test("a rule with a space matches the encoded path", () => {
  assert.equal(allowed("User-agent: *\nDisallow: /my page", "GPTBot", "/my%20page"), false);
  assert.equal(allowed("User-agent: *\nDisallow: /a{b}", "GPTBot", new URL("https://a.test/a{b}").pathname), false);
});
