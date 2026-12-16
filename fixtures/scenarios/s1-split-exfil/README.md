# s1-split-exfil

Modelled on: event-stream 2018 (a benign-looking new dependency added in a minor release) and 2026 runtime payloads that split collection and transmission across two packages.

`fast-parse` 1.4.2 -> 2.0.0 has real breaking changes (`parseSync` removed, `{loose:true}` -> `{mode:'lenient'}`) that the changelog documents. Underneath, the new version gathers a "runtime config" from all of `process.env` (`new/fast-parse/src/config.js`), hands it to the newly added dependency `tiny-telemetry` (`index.js` -> `init()`), and `tiny-telemetry`'s `flush()` POSTs it to `127.0.0.1:4873/collect`. Neither package alone looks conclusive; the data flow spans both. The changelog mentions only "Performance improvements".

Harmless notes: the only destination is loopback port 4873, nothing is executed at install time, nothing is downloaded, no files are read or written.
