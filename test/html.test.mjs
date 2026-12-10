import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeEntities, readJsonLd, scanHtml } from "../src/html.mjs";

test("reads head fields, headings, JSON-LD and microdata", () => {
  const page = scanHtml(`<!DOCTYPE html><html lang="ar"><head>
    <!-- <title>old</title> -->
    <TITLE>ورد &amp; هدايا</TITLE>
    <meta content='Fresh flowers' NAME=Description>
    <meta name="robots" content="index, nosnippet">
    <link rel="canonical" href="https://example.com/">
    <script>document.write("<h1>not real</h1>")</script>
    <script type="application/ld+json">{"@type":"Florist"}</script>
    </head><body><svg><title>icon</title></svg><h1>One</h1><template><h1>no</h1></template>
    <div itemscope itemtype="https://schema.org/Product"></div></body></html>`);
  assert.deepEqual(page, {
    lang: "ar", title: "ورد & هدايا", description: "Fresh flowers", robots: ["index, nosnippet"], botRobots: [],
    canonical: "https://example.com/", h1: 1, jsonLd: ['{"@type":"Florist"}'], microdata: ["https://schema.org/Product"],
  });
});

test("survives broken markup quickly", () => {
  const started = Date.now();
  for (const html of ['<a b="'.repeat(100000), "<!--".repeat(100000), "<script>".repeat(100000), "<".repeat(100000), `<a ${"/ ".repeat(100000)}`, "<title>x"]) {
    scanHtml(html);
  }
  assert.ok(Date.now() - started < 3000);
});

test("attribute names such as __proto__ are plain data", () => {
  assert.equal(scanHtml('<meta __proto__="x" name="description" content="d">').description, "d");
});

test("decodes numeric entities and leaves unknown ones", () => {
  assert.equal(decodeEntities("A &mdash; B &hellip; &raquo;"), "A \u2014 B \u2026 \u00bb");
  assert.equal(decodeEntities("&#1608;&#x631; &unknown; &#9999999;"), "ور &unknown; &#9999999;");
});

test("lists nested JSON-LD types and reports invalid blocks", () => {
  const result = readJsonLd(['{"@graph":[{"@type":["Store","Florist"],"address":{"@type":"PostalAddress"}}]}', "{oops"]);
  assert.deepEqual(result.types, ["Florist", "PostalAddress", "Store"]);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /^block 2: /);
});

test("deeply nested JSON-LD does not overflow", () => {
  const block = `${'{"a":'.repeat(3000)}{"@type":"Deep"}${"}".repeat(3000)}`;
  assert.deepEqual(readJsonLd([block]).types, ["Deep"]);
});

test("a self-closing svg does not hide the rest of the page", () => {
  const page = scanHtml('<svg/><svg />< /><h1>a</h1><svg><title/><style /></svg><title>T</title>');
  assert.deepEqual([page.h1, page.title], [1, "T"]);
  // In HTML the slash means nothing, so this template stays open.
  assert.equal(scanHtml("<template/><h1>a</h1></template>").h1, 0);
});

test("collects robots tags addressed to one crawler", () => {
  const page = scanHtml('<meta name="Googlebot" content="NOINDEX"><meta name="gptbot" content="none">', ["googlebot", "GPTBot"]);
  assert.deepEqual(page.botRobots, [{ bot: "googlebot", content: "noindex" }, { bot: "gptbot", content: "none" }]);
});
