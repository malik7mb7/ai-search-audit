# Changelog

All notable changes to ai-search-audit are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-11

### Added

- `logs`: counts AI crawler visits in Apache and Nginx access logs (plain or gzip) and compares addresses with the IP ranges that vendors publish.
- `logs`: for each crawler, the first 10,000 different paths and outside addresses are listed; the report says how many visits are missing from these lists (`pathsNotCounted` and `addressesNotCounted` in `--json`).
- `site`: checks one page: robots.txt per AI crawler, structured data, title, meta tags and sitemap.
- `site`: an `X-Robots-Tag` rule addressed to one crawler, such as `otherbot: noindex`, applies only to that crawler.
- `schema`: writes LocalBusiness JSON-LD from a small JSON input file.
- `--json`: C1 control characters and bidirectional overrides from logs and web pages are escaped, as in the text output.
- Meta's `meta-externalads` crawler.
- The version is read from `package.json` for `--version` and the User-Agent of `site`.

