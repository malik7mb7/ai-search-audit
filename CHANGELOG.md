# Changelog

All notable changes to ai-search-audit are listed here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `logs`: counts AI crawler visits in Apache and Nginx access logs (plain or gzip) and compares addresses with the IP ranges that vendors publish.
- `site`: checks one page: robots.txt per AI crawler, structured data, title, meta tags and sitemap.
- `schema`: writes LocalBusiness JSON-LD from a small JSON input file.
