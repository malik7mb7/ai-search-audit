// robots.txt parsing and matching, following RFC 9309.

const encoder = new TextEncoder();

/** Bring a path or rule to one form so that equivalent percent-encodings match. */
export function normalizePath(path) {
  return path
    // Characters that a URL carries percent-encoded, so a rule may hold them literally.
    .replace(/(?:[\u0000-\u0020"<>`{}|^]|[^\u0000-\u007f])+/g, (run) =>
      [...encoder.encode(run)].map((b) => `%${b.toString(16).padStart(2, "0")}`).join(""))
    .replace(/%([0-9a-fA-F]{2})/g, (_, hex) => {
      const char = String.fromCharCode(parseInt(hex, 16));
      return /[A-Za-z0-9._~-]/.test(char) ? char : `%${hex.toUpperCase()}`;
    });
}

export function parseRobots(text) {
  const groups = [];
  const sitemaps = [];
  let group = null;
  let collectingAgents = false;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const line = raw.split("#", 1)[0];
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!collectingAgents) {
        group = { agents: [], rules: [] };
        groups.push(group);
        collectingAgents = true;
      }
      const agent = value.startsWith("*") ? "*" : (value.match(/^[A-Za-z0-9_-]+/)?.[0] ?? "").toLowerCase();
      if (agent) group.agents.push(agent);
    } else if (key === "allow" || key === "disallow") {
      collectingAgents = false;
      // An empty rule matches nothing; rules before any user-agent line are ignored.
      if (group && value) group.rules.push({ allow: key === "allow", path: value });
    } else if (key === "sitemap" && value) {
      sitemaps.push(value);
    }
  }
  return { groups, sitemaps };
}

/** Match a rule pattern ("*" wildcard, "$" end anchor) against a path. */
export function matches(pattern, path) {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0])) return false;
  let at = parts[0].length;
  if (parts.length === 1) return !anchored || at === path.length;
  const last = parts.length - 1;
  for (let i = 1; i < last; i++) {
    const found = path.indexOf(parts[i], at);
    if (found === -1) return false;
    at = found + parts[i].length;
  }
  if (anchored) return path.length - parts[last].length >= at && path.endsWith(parts[last]);
  return path.indexOf(parts[last], at) !== -1;
}

/**
 * Decide whether a crawler may fetch a path.
 * @returns {{ allowed: boolean, group: string|null, rule: string|null }}
 */
export function checkAccess(robots, token, path, fallback) {
  const rulesFor = (agent) => {
    const found = robots.groups.filter((g) => g.agents.includes(agent));
    return found.length ? found.flatMap((g) => g.rules) : null;
  };
  let group = null;
  let rules = null;
  for (const agent of [token, fallback, "*"]) {
    if (!agent) continue;
    rules = rulesFor(agent.toLowerCase());
    if (rules) {
      group = agent;
      break;
    }
  }
  const target = normalizePath(path);
  let best = null;
  for (const rule of rules ?? []) {
    const pattern = normalizePath(rule.path);
    if (!matches(pattern, target)) continue;
    // The longest rule wins; on a tie, "allow" wins.
    if (!best || pattern.length > best.length || (pattern.length === best.length && rule.allow)) {
      best = { allow: rule.allow, length: pattern.length, path: rule.path };
    }
  }
  if (target === "/robots.txt") best = null;
  return {
    allowed: best ? best.allow : true,
    group,
    rule: best ? `${best.allow ? "Allow" : "Disallow"}: ${best.path}` : null,
  };
}
