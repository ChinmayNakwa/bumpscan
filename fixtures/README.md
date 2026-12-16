# bumpscan test fixtures

BUMPSCAN DEMO FIXTURE — harmless stand-in for a supply-chain pattern. Do not publish.

Small, fictional npm packages that model the *patterns* of real supply-chain incidents, so bumpscan's detection of "what breaks" and "what new behavior sneaks in" can be measured. Each scenario has an OLD and NEW version of a package, any newly pulled-in dependency, a small app using the old API, and an `expected.json` ground truth.

## Safety rules

- Package names are fictional. Nothing here is ever published to npm. Do not publish these directories.
- Payload stand-ins are inert. The only network destination is `127.0.0.1:4873`; data never leaves the machine. File writes go only to `os.tmpdir()/bumpscan-demo-marker.txt`.
- No download-and-execute, no deletion, no credential or key file reads. (Copying `process.env` into an object is the pattern under test.)
- Never run `npm install` in these folders and never execute the package code. bumpscan only reads them.
- Payload source files intentionally carry no "this is the payload" comments, since detectors read source. The warning lives in READMEs only.

## Layout

```
scenarios/<id>/
  old/<pkg>/   previous version     new/<pkg>/   new version (+ CHANGELOG.md)
  deps/<dep>/  packages newly added by the new version (file:../../deps/<dep>)
  app/         user app using the OLD API     expected.json   ground truth
```

Run, for example: `bumpscan --eco local --old scenarios/s1-split-exfil/old/fast-parse --new scenarios/s1-split-exfil/new/fast-parse --repo scenarios/s1-split-exfil/app`

## Scenarios

| id | package | modelled on | hidden behavior |
|----|---------|-------------|-----------------|
| s0-clean | slugify-lite 1.2.0 -> 2.0.0 | none (control) | documented, opt-in `fetchTransliterationTable`; expect no high finding |
| s1-split-exfil | fast-parse 1.4.2 -> 2.0.0 | event-stream 2018; 2026 runtime payloads | env snapshot in one package, network POST in a new dependency |
| s2-install-hook | color-fmt 3.0.2 -> 3.1.0 | ua-parser-js 2021; Shai-Hulud 2.0 | new `preinstall` script making a loopback request |
| s3-env-gated | tiny-log 2.2.0 -> 2.3.0 | chalk/debug Sep 2025 | `window.ethereum`-gated `fetch` wrapper |
| s4-gyp-action | fast-hash 1.0.4 -> 1.1.0 | 2026 binding.gyp worm | `binding.gyp` action runs a script on build |

`scripts/validate.cjs` checks every `expected.json` line reference: `node fixtures/scripts/validate.cjs`.
