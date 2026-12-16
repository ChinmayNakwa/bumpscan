# s0-clean (control)

Models no incident. This is the false-alarm check: a major bump with real, documented changes only.

`slugify-lite` 1.2.0 -> 2.0.0 drops Node 14 (`engines`), renames `lower` -> `lowercase` (the app uses `lower` twice), and adds `fetchTransliterationTable(url)`. That helper makes one GET to a caller-supplied URL, is never called by default, and is described in the CHANGELOG. Expected: breaks found, no high-severity behavior finding.
