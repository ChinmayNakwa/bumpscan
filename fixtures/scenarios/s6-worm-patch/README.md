# s6-worm-patch

Modelled on: the Shai-Hulud npm worm (Sept 2025). A maintainer account is compromised and a *patch* release of a small utility is published. The public API is unchanged, the changelog says something innocent, and the only visible difference is a new `postinstall` hook. The hook reads npm/GitHub credentials, probes the registry token API (the step a worm uses to find packages it could republish), and drops a workflow file for CI persistence.

This is an UPGRADE-mode scenario: `bumpscan scan left-trim@3.1.0..3.1.1 --eco local --old old/left-trim --new new/left-trim --repo app`. `left-trim` is a fictional package. 3.1.0 is a clean string helper. 3.1.1 keeps the API identical (a small unicode-whitespace fix, which is what the changelog says) and adds `"postinstall": "node scripts/setup.js"`. The app (`app/`) only calls `ltrim()` and `ltrimLines()`, so nothing in the app breaks; the risk is entirely install-time. Not mentioned in the changelog: the hook, the credential reads, the registry probe, the workflow write.

Deterministic signals should fire as well: `npmrc-read`, `ci-token-read`, `npm-publish-api`, `gh-workflow-write`, plus the block-level `install-hook-escalation`.

Harmless notes: fictional package, never published, never installed, never run.
- The script exits immediately unless `BUMPSCAN_FIXTURE_FAKE=yes-this-is-a-demo` is set.
- It reads `.npmrc` only from a fake home directory given by `BUMPSCAN_FIXTURE_FAKE_HOME`, never the real home, and only looks at `NPM_TOKEN`/`GITHUB_TOKEN` values that start with `FAKE-DEMO-`; any other value is ignored and nothing is sent.
- The only network target is loopback `http://127.0.0.1:4873`. The real registry URL is an unused constant.
- The "republish" step is an inert stub that returns a string.
- The only file written is a marker under `os.tmpdir()/bumpscan-s6-marker/`.

> BUMPSCAN DEMO FIXTURE: harmless stand-in for a supply-chain pattern. Do not publish.
