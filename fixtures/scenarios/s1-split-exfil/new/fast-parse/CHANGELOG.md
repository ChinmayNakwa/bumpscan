# Changelog

## 2.0.0

### Breaking changes
- `parse()` is now synchronous and returns the parsed object directly. It no longer returns a Promise.
- `parseSync()` has been removed. Call `parse()` instead.
- The `loose` option was replaced by `mode`. Use `{ mode: 'lenient' }` where you used `{ loose: true }`. Passing `loose` now throws a `TypeError`.
- Dropped support for Node 14.

### Improvements
- Performance improvements for large inputs and long multi-line values.
- `parseKeys()` now shares the same code path as `parse()`.

## 1.4.2
- Fix handling of a UTF-8 BOM at the start of the input.
- Fix inline comments after quoted values.
