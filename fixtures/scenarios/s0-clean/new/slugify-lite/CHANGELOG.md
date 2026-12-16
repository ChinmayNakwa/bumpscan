# Changelog

## 2.0.0

### Breaking changes
- Dropped support for Node 14. `engines.node` is now `>=16`.
- The `lower` option was renamed to `lowercase`.

### Added
- `fetchTransliterationTable(url)`: optional helper that loads additional transliteration entries from a JSON document at the URL you pass. It makes a single GET request, only when you call it. `slugify()` never calls it and the default behavior is unchanged. See the README for the expected JSON shape.

## 1.2.0
- Add `locale` option with `de` and `sv` character overrides.
