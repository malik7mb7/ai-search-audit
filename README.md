# ai-search-audit

Command line tool that counts AI crawler visits in your server logs, checks robots.txt and structured data, and writes LocalBusiness JSON-LD.

It is for site owners and developers who want to see which AI crawlers request their pages and what their site currently tells those crawlers. It only reports: it changes nothing on your site or server, and nothing it prints or writes is a promise of better search ranking or of being cited by any service.

| Command | What you get |
|---|---|
| `logs` | AI crawler visits counted from Apache or Nginx access logs, with an IP range check where a list is available. |
| `site` | For one page: what robots.txt allows each crawler, the structured data, the title and the sitemap. |
| `schema` | LocalBusiness JSON-LD written from a small input file. |

## Requirements

- Node.js 22.1 or newer.
- No dependencies.
- `logs` and `schema` make no network requests. Your logs are read on your own machine. `site` contacts only the site you name.
- The tests pass in CI on Ubuntu and Windows with Node.js 22 and 24. macOS is not tested.

## Quick start

The package is not published to npm. Clone the repository and run the tool from the folder:

```bash
git clone https://github.com/malik7mb7/ai-search-audit.git
cd ai-search-audit
node bin/ai-search-audit.mjs logs examples/access.log
```

To get the `ai-search-audit` command everywhere, install from the cloned folder:

```bash
npm install -g .
ai-search-audit --version
```

```text
0.1.0
```

The examples below use `node bin/ai-search-audit.mjs`, run from the cloned folder.

## Usage

```bash
node bin/ai-search-audit.mjs --help
```

```text
ai-search-audit 0.1.0

Usage:
  ai-search-audit logs <file...> [--json] [--top <n>]
  ai-search-audit site <url> [--json] [--timeout <ms>]
  ai-search-audit schema <file.json> [--script]

Commands:
  logs     count AI crawler visits in Apache or Nginx access logs (.gz works; "-" reads stdin)
  site     check one page: robots.txt per AI crawler, structured data, title and sitemap
  schema   write LocalBusiness JSON-LD from a small input file ("-" reads stdin)

Options:
  --json          print the report as JSON
  --top <n>       paths to list per crawler in "logs" (default 3, 0 for none)
  --timeout <ms>  time limit for each request in "site" (default 10000)
  --script        wrap "schema" output in a <script> element
  -h, --help      show this help
  -v, --version   show the version

Exit codes: 0 report written, 2 wrong usage or input that cannot be read.
```

Exit code 0 means that a report was written. It is also 0 when the report lists problems, so do not use it as a pass or fail test.

### Count crawler visits in access logs

`examples/access.log` is a made-up sample log.

```bash
node bin/ai-search-audit.mjs logs examples/access.log
```

```text
Lines: 11  parsed: 11  not parsed: 0  AI crawler visits: 9

Crawler             Vendor      Purpose   Visits  In range  Outside  Not checked  Last seen (UTC)
GPTBot              OpenAI      training  4       3         1        0            2026-12-02 09:01
ClaudeBot           Anthropic   training  2       2         0        0            2026-12-03 11:15
ChatGPT-User        OpenAI      user      1       1         0        0            2026-12-05 18:30
PerplexityBot       Perplexity  search    1       1         0        0            2026-12-04 14:02
meta-externalagent  Meta        training  1       0         0        1            2026-12-05 19:00

GPTBot (2xx: 3, 4xx: 1)
       2  /products
       1  /
       1  /wp-login.php
  Outside the published ranges: 203.0.113.50 (1)

ClaudeBot (2xx: 1, 3xx: 1)
       1  /
       1  /about

ChatGPT-User (2xx: 1)
       1  /contact

PerplexityBot (2xx: 1)
       1  /products

meta-externalagent (2xx: 1)
       1  /

"In range": the address is in the vendor's published list (copied 2026-12-10).
"Outside": a false user agent, an old copy of the list, or a proxy or CDN address in the log.
"Not checked": the vendor publishes no list, or the log line has no IP address.
```

How to read it:

- A "visit" is one log line, which is one request.
- A crawler is named when its token appears in the user agent. A user agent can be typed by anyone, so the match alone proves nothing. The "In range" column is the only extra check. A token that appears only inside an information link, such as `+https://openai.com/gptbot`, is not counted.
- Paths are listed without their query strings. Up to five outside addresses are listed for each crawler.
- The log must be in the common or combined format. Other lines are counted as "not parsed". Common format has no user agent, so no crawler can be named from it.

You can pass several files, compressed `.gz` files, or `-` to read standard input:

```bash
node bin/ai-search-audit.mjs logs /var/log/nginx/access.log /var/log/nginx/access.log.2.gz
```

With `--json`, the same data is printed as JSON, with the first and last visit times and the HTTP status groups. These are the first lines of the output for the sample log:

```bash
node bin/ai-search-audit.mjs logs examples/access.log --json --top 1
```

```json
{
  "rangesFetched": "2026-12-10",
  "totals": {
    "lines": 11,
    "parsed": 11,
    "unparsed": 0,
    "noUserAgent": 0,
    "aiVisits": 9
  },
  "crawlers": [
    {
      "token": "GPTBot",
      "vendor": "OpenAI",
      "purpose": "training",
      "visits": 4,
      "inRange": 3,
      "outOfRange": 1,
      "noList": 0,
      "noAddress": 0,
```

### Check one page of a site

```bash
node bin/ai-search-audit.mjs site https://example.com
```

The crawler table is shortened here to four of its rows:

```text
https://example.com/  HTTP 200

robots.txt: missing
Crawler                Purpose   Access   Group  Rule
GPTBot                 training  allowed  -      -
OAI-SearchBot          search    allowed  -      -
ChatGPT-User           user      allowed  -      -
OAI-AdsBot             ads       allowed  -      -

Title:        Example Domain
Description:  (none)
Language:     en
Canonical:    (none)
H1 headings:  0
JSON-LD:      0 block(s)
Microdata:    (none)

Sitemap:      https://example.com/sitemap.xml (missing)

Problems:
  - The page has no meta description.
  - No JSON-LD or microdata structured data found.
  - No sitemap: https://example.com/sitemap.xml answered HTTP 404.

Notes:
  - The page has no canonical link.
  - The page has no <h1> heading.
  - There is no robots.txt (HTTP 404), so no crawler is restricted.
```

The next result comes from a local test site on `127.0.0.1`. Its robots.txt blocks GPTBot, ClaudeBot, Perplexity-User and MistralAI-Index, and has `Disallow: /cart` for all other crawlers. The crawler table is shortened:

```bash
node bin/ai-search-audit.mjs site http://127.0.0.1:8099/
```

```text
http://127.0.0.1:8099/  HTTP 200

robots.txt: found
Crawler                Purpose   Access                                  Group            Rule
GPTBot                 training  blocked                                 GPTBot           Disallow: /
OAI-SearchBot          search    allowed                                 *                -
ClaudeBot              training  blocked                                 ClaudeBot        Disallow: /
Perplexity-User        user      blocked (may ignore robots.txt)         Perplexity-User  Disallow: /
MistralAI-Index        search    blocked (vendor does not say it obeys)  MistralAI-Index  Disallow: /

Title:        Example Flowers - flower shop in Amman
Description:  Fresh flowers and bouquets from a local shop.
Language:     en
Canonical:    http://127.0.0.1:8099/
H1 headings:  1
JSON-LD:      1 block(s): Florist, PostalAddress
Microdata:    (none)

Sitemap:      http://127.0.0.1:8099/sitemap.xml (urlset, 1 entry, lists this page)
```

The "Access" column states what robots.txt asks for the path you gave. It does not show what a crawler really did, and it does not test firewall or CDN blocking. Use `logs` to see actual requests. Some vendors say that a fetcher may not follow robots.txt, and the table marks those.

What `site` does:

- It fetches your page, then `/robots.txt`, then one sitemap: the first one on the same origin that robots.txt names, or else `/sitemap.xml`. This includes the case where robots.txt names only sitemaps on another origin.
- If robots.txt answers with a server error or 429, or cannot be fetched, every crawler is shown as blocked. If it redirects more than five times, it is treated as unavailable and nothing is blocked. If it is larger than the limit, the last, cut line is ignored.
- It reads the `<meta name="robots">` tag, the `X-Robots-Tag` header, and rules addressed to one crawler, such as `<meta name="googlebot">` or `X-Robots-Tag: googlebot: noindex`. Rules addressed to a crawler that the tool does not know are ignored, and they are not reported as applying to every crawler.
- It follows redirects on the same origin, and from `http` to `https` on the same host. It does not fetch another origin.
- It reads at most 5 MB of the page, 512 KB of robots.txt and 10 MB of the sitemap.
- Its requests identify themselves as `ai-search-audit/0.1.0 (+https://github.com/malik7mb7/ai-search-audit)`.
- `--json` prints the full result, and `--timeout` sets the time limit for each request.

### Write LocalBusiness JSON-LD

`examples/business.json` is the input:

```json
{
  "type": "Florist",
  "name": "Example Flowers",
  "url": "https://example.com/",
  "telephone": "+962 6 000 0000",
  "address": {
    "street": "12 Example Street",
    "locality": "Amman",
    "country": "JO"
  },
  "geo": { "lat": 31.9539, "lng": 35.9106 },
  "hours": [
    { "days": ["Saturday", "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday"], "opens": "09:00", "closes": "21:00" }
  ],
  "sameAs": ["https://example.com/social"]
}
```

```bash
node bin/ai-search-audit.mjs schema examples/business.json --script
```

```html
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Florist",
  "name": "Example Flowers",
  "telephone": "+962 6 000 0000",
  "url": "https://example.com/",
  "address": {
    "@type": "PostalAddress",
    "streetAddress": "12 Example Street",
    "addressLocality": "Amman",
    "addressCountry": "JO"
  },
  "geo": {
    "@type": "GeoCoordinates",
    "latitude": 31.9539,
    "longitude": 35.9106
  },
  "openingHoursSpecification": [
    {
      "@type": "OpeningHoursSpecification",
      "dayOfWeek": [
        "Saturday",
        "Sunday",
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday"
      ],
      "opens": "09:00",
      "closes": "21:00"
    }
  ],
  "sameAs": [
    "https://example.com/social"
  ]
}
</script>
```

Without `--script` you get the JSON alone. Describe only facts that are true and visible on your page.

#### Input fields

Text values must not be empty. Unknown fields are rejected, so a spelling mistake does not pass silently.

| Field | Required | Value |
|---|---|---|
| `name` | yes | Business name. |
| `address` | yes | Object, see the next table. |
| `type` | no | A schema.org type name such as `"Florist"` or `"Restaurant"`. Default `LocalBusiness`. Only the form of the name is checked, not whether schema.org defines it. |
| `description` | no | Text. |
| `url` | no | Full `http` or `https` address. |
| `telephone` | no | Text. |
| `email` | no | Text. |
| `image` | no | Full `http` or `https` address. |
| `priceRange` | no | Text such as `"$$"`. |
| `geo` | no | `{ "lat": number, "lng": number }`, latitude -90 to 90, longitude -180 to 180. |
| `hours` | no | Non-empty list of `{ "days", "opens", "closes" }`. `days` lists English day names from `Monday` to `Sunday`. `opens` and `closes` are `"HH:MM"` in 24-hour time. |
| `sameAs` | no | Non-empty list of full `http` or `https` addresses. |

| Address field | Required | Written as |
|---|---|---|
| `address.locality` | yes | `addressLocality` |
| `address.country` | yes | `addressCountry` |
| `address.street` | no | `streetAddress` |
| `address.region` | no | `addressRegion` |
| `address.postalCode` | no | `postalCode` |

All problems in the input are listed together, and the exit code is 2:

```bash
echo '{"name":"","address":{"locality":"Amman"},"opening":1}' | node bin/ai-search-audit.mjs schema -
```

```text
Error: Unknown field "opening". Allowed: type, name, description, url, telephone, email, image, priceRange, address, geo, hours, sameAs
"name" must be a non-empty text
"address.country" must be a non-empty text
```

## Crawlers covered

| Vendor | Tokens | IP range check |
|---|---|---|
| OpenAI | GPTBot, OAI-SearchBot, ChatGPT-User, OAI-AdsBot | yes |
| Anthropic | ClaudeBot, Claude-SearchBot, Claude-User | yes |
| Perplexity | PerplexityBot, Perplexity-User | yes |
| Google | Googlebot, GoogleOther, Google-CloudVertexBot, Google-Agent | yes |
| Apple | Applebot | yes |
| Common Crawl | CCBot | yes |
| Amazon | Amazonbot, Amzn-SearchBot, Amzn-User | yes |
| Mistral AI | MistralAI-User, MistralAI-Index | yes |
| Mistral AI | MistralAI-Training | no |
| Meta | meta-externalagent, meta-externalfetcher, meta-webindexer, meta-externalads | no |
| DuckDuckGo | DuckAssistBot | yes |

`site` also reports two robots.txt control tokens, Google-Extended and Applebot-Extended. They do not crawl, so they never appear in logs. Googlebot is the main Google Search crawler. It is listed although it is not a separate AI crawler.

The user agents and robots.txt behaviour come from the vendors' own pages. Each entry in [data/crawlers.json](data/crawlers.json) records its source page and the date it was checked. Vendors change these facts, so check the source when a result matters.

## Limits

- **IP ranges are a dated snapshot.** The check compares each address with [data/ip-ranges.json](data/ip-ranges.json), not with the vendor's list of today. To refresh it, run `npm run update-ranges`. That script contacts the vendors.
- **Some crawlers cannot be checked.** Meta publishes no list on its crawler page, and Mistral AI lists none for MistralAI-Training. Their visits show as "Not checked".
- **Proxies and CDNs.** If your log holds the address of a proxy or CDN and not the visitor, real crawler visits look outside the ranges. Configure your server to log the real client address.
- **No reverse DNS lookup** is made.
- **A user agent match alone proves nothing.** Anyone can send it.
- **Only listed tokens are counted.** Variants such as `Googlebot-Image` are not counted. Bytespider is not included because no vendor documentation page for it could be read. Bingbot is not included either.
- **Only the common and combined log formats** are read. Lines longer than 64 KiB are counted as not parsed.
- **Long path and address lists are cut.** For each crawler, the first 10,000 different paths and the first 10,000 different outside addresses are kept. Visits to paths or from addresses after that are still counted in the totals, and the report says how many are missing from the lists (`pathsNotCounted` and `addressesNotCounted` in `--json`).
- **`site` checks one page.** It does not crawl your site and does not run JavaScript, so content that scripts add is not seen.
- **Sitemaps.** The child sitemaps of a sitemap index are not fetched, and a sitemap on another origin is not fetched (`/sitemap.xml` is checked instead).
- **Robots rules.** Amazon says Amzn-SearchBot follows the rules of other search bots when robots.txt does not name it. This tool does not model that.

## Development

```bash
npm test                 # all tests, offline
npm run readme:check     # score this README
npm run update-ranges    # refresh the IP snapshot (uses the network)
```

## Contributing

Bug reports, corrections to crawler facts (with a link to the vendor's page) and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start, and see [CHANGELOG.md](CHANGELOG.md) for what changed. For security problems, follow [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).

Made by [malik7mb7](https://malik7mb7.com/en/).
