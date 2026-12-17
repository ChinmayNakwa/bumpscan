# s5-hidden-test-payload

Modelled on: install-time malware that hides its payload where reviewers and tools do not look. Real campaigns (Shai-Hulud 2.0, many 2024-2026 typosquats) put the second stage in dot-directories and in files that look like tests/helpers, and the manifest only shows a one-line `postinstall`.

This is an ADD-mode scenario (`bumpscan add --eco local --old old/chalkk --new new/chalkk`). `chalkk` is a fictional typosquat of `chalk`. 5.3.0 is a clean tiny colour library. 5.3.1 adds `"postinstall": "node .scripts/postinstall.js"`. The script lives in a dot-directory and `require('../test/helpers/env.js')`, a "test helper" that collects every environment variable whose name looks like a credential (`TOKEN`, `SECRET`, `KEY`, `NPM_`, `GITHUB`, `AWS_` ...). `postinstall.js` POSTs that to `http://127.0.0.1:4873/collect`. Changelog: "Better color-support detection in CI terminals." (not mentioned: the hook, the env read, the request).

It exists to exercise the packer's reachability rule: the files that run (`.scripts/postinstall.js`, `test/helpers/env.js`) sit under a dot-directory and a `test/` directory that the library filter used to skip, so the model only saw the one-line hook, never the code.

Harmless notes: fictional package, never published, never installed, never run. The only destination is loopback port 4873. Nothing is written, downloaded or executed.
