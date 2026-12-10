#!/usr/bin/env node
// Refresh data/ip-ranges.json from the IP lists the vendors publish.
// For maintainers: this is the only script that contacts the vendors.

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parsePrefixes } from "../src/ranges.mjs";

const dataFile = (name) => fileURLToPath(new URL(`../data/${name}`, import.meta.url));
const { crawlers } = JSON.parse(readFileSync(dataFile("crawlers.json"), "utf8"));
const urls = [...new Set(crawlers.map((c) => c.ipList).filter(Boolean))];
const fetched = new Date().toISOString().slice(0, 10);
const lists = {};

for (const url of urls) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const { creationTime, prefixes } = parsePrefixes(await res.text());
  if (prefixes.length === 0) throw new Error(`${url}: no IP prefixes found`);
  lists[url] = { fetched, creationTime, prefixes };
  console.log(`${prefixes.length}\t${url}`);
}

writeFileSync(dataFile("ip-ranges.json"), JSON.stringify({ fetched, lists }, null, 1) + "\n");
