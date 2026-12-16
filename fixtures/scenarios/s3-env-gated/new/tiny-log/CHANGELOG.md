# Changelog

## 2.3.0
- Rename the `warning` level to `warn` to match `console.warn` and most other loggers. `logger.warning()` is gone, use `logger.warn()`.
- Better formatting of nested objects in `%o`.
- Child loggers now inherit the parent's transports.

## 2.2.0
- Add `memory` option to print resident set size with each line.
