// Published IP ranges: parse a vendor list and test whether an address is in it.

import { BlockList, isIP } from "node:net";

/** Return "addr/bits" for a valid address or CIDR block, otherwise null. */
export function toCidr(value) {
  const [address, bits, extra] = String(value).split("/");
  const family = isIP(address);
  if (!family || extra !== undefined) return null;
  const max = family === 4 ? 32 : 128;
  if (bits === undefined) return `${address}/${max}`;
  if (!/^\d{1,3}$/.test(bits)) return null;
  const n = Number(bits);
  // A /0 would match every address, so no real crawler list contains one.
  return n >= 1 && n <= max ? `${address}/${n}` : null;
}

/**
 * Read a published list. Works on the JSON feeds and on Amazon's HTML pages,
 * which carry the same JSON inside the page.
 */
export function parsePrefixes(text) {
  const prefixes = new Set();
  for (const m of text.matchAll(/"(?:ipv4Prefix|ipv6Prefix|ip_prefix|ipv6_prefix)"\s*:\s*"([^"]{1,64})"/g)) {
    const cidr = toCidr(m[1]);
    if (cidr) prefixes.add(cidr);
  }
  const created = text.match(/"creationTime"\s*:\s*"([^"]{1,40})"/);
  return { creationTime: created ? created[1] : null, prefixes: [...prefixes] };
}

/** Build a matcher for a list of CIDR blocks. */
export function buildMatcher(prefixes) {
  const list = new BlockList();
  for (const prefix of prefixes) {
    const cidr = toCidr(prefix);
    if (!cidr) continue;
    const [address, bits] = cidr.split("/");
    list.addSubnet(address, Number(bits), isIP(address) === 4 ? "ipv4" : "ipv6");
  }
  return (ip) => {
    const family = isIP(ip);
    return family !== 0 && list.check(ip, family === 4 ? "ipv4" : "ipv6");
  };
}
