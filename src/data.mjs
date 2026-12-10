// Load the crawler list and the IP range snapshot shipped with the tool.

import { readFileSync } from "node:fs";

const read = (name) => JSON.parse(readFileSync(new URL(`../data/${name}`, import.meta.url), "utf8"));

export const loadCrawlers = () => read("crawlers.json");
export const loadRanges = () => read("ip-ranges.json");
