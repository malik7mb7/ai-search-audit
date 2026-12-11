// GET one URL with a time limit, a size limit and no redirects to other hosts.

import { VERSION } from "./version.mjs";

export const USER_AGENT = `ai-search-audit/${VERSION} (+https://github.com/malik7mb7/ai-search-audit)`;

/** Redirects may stay on the same origin or move the same host from http to https. */
export function sameSite(from, to) {
  if (from.origin === to.origin) return true;
  return from.protocol === "http:" && to.protocol === "https:" && from.hostname === to.hostname && !from.port && !to.port;
}

async function readBody(response, maxBytes) {
  const chunks = [];
  let size = 0;
  let truncated = false;
  if (response.body) {
    for await (const chunk of response.body) {
      if (size + chunk.length > maxBytes) {
        chunks.push(chunk.subarray(0, maxBytes - size));
        truncated = true;
        break; // Leaving the loop cancels the download.
      }
      chunks.push(chunk);
      size += chunk.length;
    }
  }
  return { body: Buffer.concat(chunks), truncated };
}

/**
 * @returns {Promise<{ url: URL, status: number, headers: Headers, body: Buffer,
 *   truncated: boolean, leftSite: string|null }>}
 * `leftSite` holds the target of a redirect that was not followed.
 */
export async function get(start, { timeoutMs = 10_000, maxBytes, maxRedirects = 5 }) {
  // One timer covers all redirects and the whole body.
  const signal = AbortSignal.timeout(timeoutMs);
  let url = new URL(start);
  try {
    for (let hop = 0; ; hop++) {
      const response = await fetch(url, {
        redirect: "manual",
        signal,
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/xml,text/plain,*/*" },
      });
      const location = response.headers.get("location");
      const result = { url, status: response.status, headers: response.headers, body: Buffer.alloc(0), truncated: false, leftSite: null };
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        const next = new URL(location, url);
        next.hash = "";
        if (!sameSite(url, next) || next.username || next.password) return { ...result, leftSite: next.href };
        if (hop >= maxRedirects) throw Object.assign(new Error(`more than ${maxRedirects} redirects`), { tooManyRedirects: true });
        url = next;
        continue;
      }
      return { ...result, ...(await readBody(response, maxBytes)) };
    }
  } catch (err) {
    const reason = err.name === "TimeoutError" ? `no complete answer within ${timeoutMs} ms` : (err.cause?.message || err.cause?.code || err.message);
    throw Object.assign(new Error(`${url.href}: ${reason}`), { tooManyRedirects: err.tooManyRedirects === true });
  }
}
