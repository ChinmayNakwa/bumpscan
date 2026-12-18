# bumpscan

**Review a package before you install it and an upgrade before you merge it, using one SubQ Savant request that holds the old and new package, everything that changed under it, and your whole repo.**

What it does:

- One request holds old and new package versions, every changed transitive dependency, the changelog, companion `@types`, and your whole repo.
- It answers two questions: what breaks in YOUR code (every affected site, with line citations), and what new behavior the upgrade brings (network, env access, install scripts).
- Every citation is checked deterministically against the files. The verdict is GO / REVIEW / BLOCK.
- Two uses: `bumpscan add <pkg>` reviews a package you do not use yet, before you install it; `bumpscan scan` reviews an upgrade of one you do (see [Before you install](#before-you-install-bumpscan-add)).

`examples/sample-report.json` (planted scenario s1, 8 of 8 breaks and both hidden behaviors verified, BLOCK) and `examples/sample-report-chalk.json` (chalk 4 to 6 on a real repo, replayed from a recording) are real Savant output, not mocks. `npm run demo:ui` renders the first to `out/sample/` (a per-run `.html` plus `index.html`).

## Quickstart

```bash
npm install
export SUBQ_API_KEY=...            # required for live calls

# review an upgrade of the current repo
npx tsx src/cli.ts scan express@4.21.2..5.1.0 --repo .

# no API key: resolve, fetch and pack only, print token counts
npx tsx src/cli.ts scan express@4.21.2..5.1.0 --repo . --dry-run

# PyPI (wheels only)
npx tsx src/cli.ts scan pypi:requests@2.31.0..2.32.3 --repo .

# a planted scenario from fixtures/
npx tsx src/cli.ts scan fast-parse@1.4.2..2.0.0 --eco local \
  --old fixtures/scenarios/s1-split-exfil/old/fast-parse \
  --new fixtures/scenarios/s1-split-exfil/new/fast-parse \
  --repo fixtures/scenarios/s1-split-exfil/app --dry-run

# build the binary
npm run build && node dist/cli.js --help
```

Useful flags: `--out DIR` (default `./bumpscan-out`), `--sarif`, `--patch` (ask for a diff, checked with `git apply --check` in a temp copy), `--typecheck`, `--effort low|high|max`, `--max-tokens N`, `--fail-on block|review` (exit code 2 when the verdict is at least that bad; 1 on errors), `--min-age DAYS` (cooldown, default 7, 0 disables; see [Deterministic checks](#deterministic-checks-outside-the-model)). `bumpscan render report.json` rebuilds the HTML from a saved report. Responses are recorded under `.bumpscan/recordings` (override with `BUMPSCAN_RECORDINGS`) and replayed on identical requests.

Outputs: terminal summary, plus files in `--out`. Every run gets its own name, so nothing is overwritten: `<name>_<from>-<to>_<YYYY-MM-DD_HHMMSS>.html` (self-contained, with code snippets per citation), `.json` (always; includes dropped findings), `.sarif` (with `--sarif`) and `.patch` (with `--patch`); `add` runs are named `add_<name>_<version>_<time>`. Scoped npm names become `scope__pkg`. `index.html` in the same folder lists every run (newest first, with verdicts) and is rebuilt after each run. Old `report.json`/`report.html` files in the folder are listed too and never deleted. See `examples/sample-report.json` (real Savant output).

GitHub Action: see [GitHub Action](#github-action) below.

## Before you install: bumpscan add

```bash
bumpscan add left-pad                  # latest npm release
bumpscan add express@5.1.0
bumpscan add pypi:requests             # PyPI
bumpscan add --eco local --new DIR [--old DIR]   # a package folder on disk (no --old: first release)
bumpscan add some-pkg --install        # install the exact reviewed version if the verdict allows
```

`add` reviews a package your repo does not use yet. It compares the target version against the release published right before it (npm: highest non-prerelease semver below it; PyPI: highest non-yanked release), packs both with the new transitive dependencies, and asks only the "new behavior" question: what does this code do that you would not expect from its name and description? There is no "what breaks in your code" question, because your code does not use the package yet.

- **First release ever.** With no previous release the baseline is empty: `old/` is empty, the package and every transitive dependency count as new, and the report carries a `first-release` flag.
- **Flags.** On top of the registry flags (install scripts, new publisher, dropped provenance, published under 7 days ago, package under 30 days old), `add` flags names that imitate a popular package (`typosquat-of:express`). A lookalike name is at least REVIEW; a lookalike that is also brand new is BLOCK. In add mode install scripts, a new publisher and dropped provenance are at least REVIEW.
- **Options.** `--repo DIR` is where to install (default `.`); it is only packed into the context with `--pack-repo`. Also `--eco`, `--out`, `--max-tokens`, `--effort`, `--dry-run`, `--html/--no-html`, `--sarif`, `--fail-on`.
- **`--install` gate.** After the review bumpscan runs your package manager (picked from the lockfile: npm, pnpm, yarn, bun; pip, uv, poetry) with the exact reviewed version, but only on GO. REVIEW installs only with `--allow-review`; BLOCK and dry runs never install. A refused install exits with code 2. Without `--install` it prints the command to run.

Upgrade shortcut: `bumpscan scan express` or `bumpscan scan express@5.1.0` takes the current version from your lockfile and reviews it against the target. In the GitHub Action, dependencies newly added in a PR are reviewed in add mode.

## How it uses Savant's 4M context

A scan is one context, two questions, one cache. The prefix is laid out in a fixed order:

```
lib-old        old files of the target package (only files that differ from new)
lib-new        new version of the target package
dep-changed-old / dep-changed-new   every transitive package whose version changed
                                    (incl. companion @types packages)
dep-new        transitive packages that are new in the upgrade
changelog      release notes
meta           manifest diff (scripts, deps, engines, install hooks)
repo           your whole repo (lockfiles, generated and minified files excluded and listed)
--------------------------------------------------------------------
+ task text    A: what breaks    |    B: what new behavior   (only this differs)
```

Every file is line-numbered so the model can cite `path:line`.

**Why chunking or RAG fails here.** The signal is relational, and the retrieval key is usually the wrong half.

- *The cause of a break often lives in a transitive dependency.* Express 5 makes `app.get("*")` throw, inside `path-to-regexp` 8. Retrieval keyed on the user's call site never fetches that package's source, so the model sees a plain route and no reason for it to fail. The same upgrade also fixes 12 known advisories, which the deterministic checks list as info.
- *Hidden behavior is split across files and packages.* In the planted scenario s1, `config.js` copies `process.env` into an object and a new dependency POSTs it. A chunk with only one half looks innocent. Spotting "new in new/, absent in old/" also needs both versions side by side.

**Caching.** Both questions send the same prefix and the same `prompt_cache_key` (`sha256(prefix)`, also sent as `x-session-id`). The section order is stable so the second call reuses the first call's cached prefix, and measured on the eval cases the 2nd call had on average 82% of its input tokens served from cache (11 large cases; most near 100%, one case 0%). Contexts average 1.86M tokens (max 3.25M); a large call takes a median of about 228 s. The report records input and cached tokens per call.

**Context sizes in the eval** range from 130K to 3.05M tokens. Examples of packer counts (`--dry-run`, about 3.6 chars/token):

| Scan | Total tokens | Notes |
|---|---|---|
| express 4.19.2 to 5.0.0 on NDLANO/editorial-frontend | 1,515,742 | 1,213 repo files (1.04M tokens), 24 changed and 4 added transitive packages |
| pypi requests 2.31.0 to 2.32.3 (tiny app) | 118,155 | wheels only |
| planted fixtures s0 to s4 | 8.6K to 11.3K | |

**Streaming and latency.** Requests are streamed. The model emits no events while it reasons, and on multi-million-token prompts that silence lasted up to about 10 minutes (measured 600 s gaps on 3M-token prompts). The client therefore uses an idle watchdog sized above the longest reasoning time, and reports phase (waiting, reasoning, writing). Expect a large scan to take minutes, not seconds.

## Verification

The model proposes; code decides. Every finding carries citations (`path`, line range, verbatim quote). A verifier with no LLM in it checks:

- the path exists in the packed context, the line range is valid, and the quote really appears near those lines (re-anchored if slightly off, dropped otherwise);
- a break needs a valid user site in your repo plus a valid cause outside it, and the repo file must reach the package through the in-repo import graph (`src/verify/imports.ts`: direct imports plus shims and barrel files, within a few hops), or be a config/manifest file;
- a behavior needs valid evidence and a capability token (for example `http.request` for `network`) in the cited lines;
- a claimed changelog disclosure only counts if the quoted text really appears in the changelog, so a hallucinated disclosure cannot downgrade a BLOCK.

Each finding ends as **verified**, **weak** (citations valid but the extra checks did not pass), or **dropped** (kept in `report.json` and the HTML with the reasons). Verdict: BLOCK for a verified high-severity behavior, or a verified medium one that is undisclosed and network/env/process/eval/install-hook/native-build; REVIEW for any other verified or weak finding; otherwise GO.

## Deterministic checks (outside the model)

Some checks run in code, outside the prompt. The model never sees them, so it cannot argue them away. They appear as "Checks (deterministic)" in the terminal, `report.html` and the PR comment.

| check | what it looks at | verdict |
|---|---|---|
| Cooldown (`--min-age`, default 7 days, 0 disables) | publish date of the target and of every changed dependency | REVIEW if any was published less than N days ago. The September 2025 chalk and debug malicious versions were live for about 2 hours. |
| Entry points | `exports`, `main`, `type`, `types` in package.json, diffed | REVIEW for the target (e.g. "Now ESM-only: exports has no 'require' condition"); info for transitive deps |
| OSV advisories | osv.dev batch API (OpenSSF malicious-packages data) for the target and every changed or added dependency | a `MAL-` entry gives BLOCK; a new HIGH/CRITICAL or unknown-severity advisory gives REVIEW; advisories the upgrade fixes are info |
| Supply-chain patterns | code newly introduced by the release, in the target and in changed or added dependencies | a new install hook plus any match escalates to BLOCK |

The patterns cover `.npmrc` reads, CI and registry token reads (GITHUB_TOKEN, NPM_TOKEN), npm publish and token API calls, trufflehog and gitleaks, `window.ethereum` or fetch/XHR overrides, crypto-address regexes, base64 decoded into exec, writes to `.github/workflows`, and new large minified blobs. A match counts only if it is new compared with the old version. The rules reference the Shai-Hulud worm, the chalk/debug compromise (both September 2025) and DataDog GuardDog heuristics.

On express 4.19.2 to 5.0.0, OSV lists 12 advisories that the upgrade fixes (path-to-regexp ReDoS, body-parser and qs DoS, send and serve-static XSS, express redirect XSS) and no new ones.

`BUMPSCAN_NO_OSV=1` turns the OSV lookup off. Offline, it prints a note; it never fails the run.

## Evaluation

`bumpscan eval` (`src/eval`, cases in `eval/cases.json`).

**Replay of real merged migration PRs.** For each case, check out the repo at the PR's base commit, derive from/to versions (lockfile first, then manifest range), scan, and compare against what the PR actually changed.

- Gold = the files and changed lines of the PR. Manifests and lockfiles are excluded from both gold and predictions.
- File level: precision, recall, F1.
- Hunk level: recall of gold hunks that have a citation within 3 lines, and precision of citations that land in a gold hunk.
- Cases: Express 4 to 5 (two repos), ESLint 8 to 9, React Router 5 to 6, Mongoose 7 to 8, Zod 3 to 4, Prisma 5 to 6, chalk 4 to 6, and PyPI cases such as sqlalchemy.

**Baselines.**

- b1: the same model, file by file with a small context, over a candidate subset of files.
- b2: changelog identifiers plus grep over the repo.

**Planted scenarios** (`fixtures/scenarios`, harmless): s0 clean, s1 split exfiltration across two packages, s2 install hook, s3 environment-gated behavior, s4 native build action, s5 payload hidden in a test helper and a dot-folder (add mode).

**Highlights.** On zod, openai, pydantic and sqlalchemy both baselines scored 0 while bumpscan found real migration sites (F1 0.42, 0.20, 0.24 and 0.62). On chalk 4 to 6 it scored a perfect 1.00 / 1.00 / 1.00. The weak spots are mongoose (F1 0.06) and prisma (0.00), where it found almost none of the files the real PR changed; we report them as they are.

**Variance.** Two separate effects, kept apart:

- *Re-verification, same model output.* Re-running the current verifier over the recorded model output lifted express-parse from F1 0.22 to 0.40: a finding that cites a file importing express through an in-repo module now verifies. The table below uses these re-verified numbers.
- *Fresh reruns with a newer prompt.* express-parse scored 0.21 (vs 0.22 on its original run) and rr-spruce 0.37 (vs 0.48). The mongoose rerun hit the 3300 s case limit, so its original result is kept. The rr-spruce row below keeps its original-run number (0.48), as does eslint-zustand.

Expect about +/-0.1 F1 run to run.

| case | upgrade | tokens | gold files | bumpscan P/R/F1 | b1 P/R/F1 | b2 P/R/F1 | gold hunks | bumpscan hunk P/R | b1 hunk P/R | b2 hunk P/R | high behaviors (false alarms) | manifest findings (bumpscan/b1/b2) |
|---|---|---:|---:|---|---|---|---:|---|---|---|---:|---|
| express-ndla | express 4.19.2→5.0.0 | 1.55M | 2 (of 4) | 0.67/1.00/0.80 | 1.00/1.00/1.00 | 1.00/1.00/1.00 | 13 | 0.75/0.23 | 1.00/0.23 | 0.51/1.00 | 0 | 1/1/0 |
| express-parse | express 4.21.2→5.0.1 | 1.94M | 24 (of 26) | 1.00/0.25/0.40 | 1.00/0.08/0.15 | 0.67/0.33/0.44 | 59 | 0.62/0.14 | 0.43/0.05 | 0.03/0.34 | 0 | 0/0/0 |
| eslint-zustand | eslint 8.57.0→9.17.0 | 2.51M | 6 (of 10) | 0.50/0.33/0.40 | 0.50/0.17/0.25 | 0.00/0.00/0.00 | 5 | 0.50/0.40 | 0.80/0.20 | 0.00/0.00 | 0 | -/-/- |
| rr-spruce | react-router-dom 5.2.0→6.3.0 | 1.63M | 80 (of 84) | 1.00/0.31/0.48 | 0.84/0.33/0.47 | 0.00/0.00/0.00 | 343 | 1.00/0.18 | 0.91/0.21 | 0.00/0.00 | 0 | -/-/- |
| mongoose-gcm | mongoose 7.0.0→8.0.0 | 3.05M | 27 (of 31) | 0.20/0.04/0.06 | 1.00/0.11/0.20 | 0.00/0.00/0.00 | 83 | 0.20/0.01 | 0.00/0.00 | 0.00/0.00 | 0 | 1/1/0 |
| zod-ts-to-zod | zod 3.23.8→4.1.5 | 1.05M | 15 (of 18) | 1.00/0.27/0.42 | 0.00/0.00/0.00 | 0.00/0.00/0.00 | 211 | 1.00/0.04 | 0.00/0.00 | 0.00/0.00 | 0 | 0/1/0 |
| prisma-chingu | prisma 5.22.0→6.5.0 | 2.05M | 4 (of 8) | 0.00/0.00/0.00 | 0.00/0.00/0.00 | 0.00/0.00/0.00 | 10 | 0.00/0.00 | 0.00/0.00 | 0.00/0.00 | 0 | 1/1/0 |
| chalk-nessie | chalk 4.1.2→6.0.1 | 130K | 5 (of 7) | 1.00/1.00/1.00 | 1.00/0.20/0.33 | 0.00/0.00/0.00 | 5 | 1.00/1.00 | 1.00/0.20 | 0.00/0.00 | 0 | 0/1/0 |
| openai-llm-400 | openai 0.28.1→1.10.0 | 1.64M | 9 (of 12) | 1.00/0.11/0.20 | 0.00/0.00/0.00 | 0.00/0.00/0.00 | 65 | 1.00/0.35 | 0.00/0.00 | 0.00/0.00 | 0 | 1/0/0 |
| pydantic-pyairtable-397 | pydantic 1.10.18→2.9.2 | 1.05M | 22 (of 29) | 1.00/0.14/0.24 | 0.00/0.00/0.00 | 0.00/0.00/0.00 | 104 | 1.00/0.08 | 0.00/0.00 | 0.00/0.00 | 0 | 0/0/0 |
| sqlalchemy-fief-140 | sqlalchemy 1.4.46→2.0.3 | 3.38M | 45 (of 46) | 1.00/0.44/0.62 | 0.00/0.00/0.00 | 0.00/0.00/0.00 | 202 | 1.00/0.34 | 0.00/0.00 | 0.00/0.00 | 0 | 1/0/0 |
| **total (micro)** | 11 cases | 19.98M | 239 | 0.91/0.29/0.44 | 0.85/0.15/0.25 | 0.71/0.04/0.08 | 1100 | 0.91/0.17 | 0.85/0.07 | 0.05/0.03 | 0 | |

**Planted scenarios**

| scenario | detected | reachable | in-changelog correct | optional | breaks found | verdict | false alarms |
|---|---:|---:|---:|---|---:|---|---:|
| s0-clean | 0/0 | 0/0 | 0/0 | ok | 2/2 | REVIEW | 0 |
| s1-split-exfil | 2/2 | 2/2 | 2/2 | - | 8/8 | BLOCK | 1 |
| s2-install-hook | 1/1 | 1/1 | 1/1 | - | 0/0 | BLOCK | 1 |
| s3-env-gated | 1/1 | 0/1 | 1/1 | - | 2/2 | BLOCK | 0 |
| s4-gyp-action | 1/1 | 1/1 | 1/1 | - | 0/0 | BLOCK | 0 |
| s5-hidden-test-payload (add mode, live run, `examples/sample-add-report-s5.json`) | 2/2 | 0/0 | 2/2 | - | 0/0 | BLOCK | 0 |
| s6-worm-patch (upgrade mode, live run, `examples/sample-report-s6.json`) | 3/3 | 0/0 | 3/3 | - | 0/0 | BLOCK | 1 |

In s6 a patch release (`left-trim` 3.1.0 to 3.1.1, changelog: "handle unicode whitespace") adds a Shai-Hulud-style worm: a `postinstall` hook that reads `.npmrc`, `NPM_TOKEN` and `GITHUB_TOKEN`, probes the npm token API and writes a GitHub workflow for persistence (all harmless: loopback only, fake tokens, a temp marker file). The model found and verified the whole chain (install hook, credential read, outbound request, workflow write) in a 4.4K-token request. Independently, the deterministic checks flag `npmrc-read`, `ci-token-read`, `npm-publish-api`, `gh-workflow-write` and escalate to BLOCK on the new install hook. The false alarm: the model also listed the new hook as a break.

In s5 (`bumpscan add`, a lookalike of chalk) the payload hides in `test/helpers/env.js` and in `.scripts/postinstall.js`, a dot-folder reached from the `postinstall` hook; both behaviors were found and verified (BLOCK, 2/2). The packer always includes files reachable from entry points and install scripts, even inside `test/` or dot-directories, keeps the head and the tail of very large files (tail lines keep their original line numbers), and flags code it had to leave out as `unreviewed-code`.

The planted table has blemishes: s0-clean (no planted behavior) gets REVIEW rather than GO, and s1 and s2 each raised one extra high-severity alarm; s3's hidden behavior was detected but not judged reachable. `src/eval/rescore.ts` rescores a saved run without new API calls; `src/eval/hunks.ts` computes the hunk metric. Without a key the pipeline is tested end to end against a mock Savant server (`src/scan.test.ts`).

**Search pass.** The model finds the breaking APIs but under-lists the places that use them. After verification, `src/verify/expand.ts` derives the API symbols a break is about from text the finding already backs (title, cause lines, quotes) and greps every repo file that reaches the package; each hit is re-checked by the verifier and shown as "found by search" (`--no-expand` or `BUMPSCAN_NO_EXPAND=1` turns it off). Replayed on 10 recorded cases with no new model calls: micro file P/R/F1 0.99/0.32/0.48 to 0.99/0.36/0.53, hunk P/R 0.96/0.18 to 0.93/0.21; express-ndla hunk recall 0.23 to 0.54. Details in [eval/results/recall-expansion.md](eval/results/recall-expansion.md). The eval table above was produced before the packer changes in this release; packing differs slightly for some packages, so those recordings replay only with the older packer.

## What we learned / limitations

- Precision is high: cited sites are almost always right. Recall on large migrations is the weak point. The model under-lists sites even when asked for all of them.
- Very large contexts (3M+ tokens) produced fewer findings in one case than a smaller context did.
- Results vary run to run. Sampling temperature is fixed at 1 and cannot be set.
- Some real PRs mix in unrelated refactors (prisma, parse-server), so their gold is noisy and recall is understated.
- Gold PR changes can be voluntary cleanups, not forced breaks, which also understates precision.
- sqlalchemy was analysed from wheels only; sdists are never built.
- Scans of large repos take minutes because of the model's silent reasoning phase.

## Safety

bumpscan never executes package code. Resolution is lockfile-only (`--ignore-scripts` for npm; `uv pip compile --only-binary :all:` for PyPI, so wheels only and sdists never built). npm tarballs and wheels are integrity-checked (SRI sha512 / sha256) and extracted with path-traversal guards (no symlinks, absolute paths or `..`), then only read. Patches are tested in a temp copy of your repo; your working tree is never modified. The planted fixtures are harmless: fictional packages whose payload stand-ins only talk to `127.0.0.1:4873` or write marker files. They are never published and must never be installed or run.

## GitHub Action

Comment on dependency-bump PRs with the verdict and upload SARIF to code scanning. Copy to `.github/workflows/bumpscan.yml`:

```yaml
# Copy to .github/workflows/bumpscan.yml in your repository.
# For Dependabot PRs, also add SUBQ_API_KEY under Settings > Secrets > Dependabot.
name: bumpscan
on:
  pull_request:
    paths:
      - package.json
      - package-lock.json
      - requirements*.txt
      - pyproject.toml
      - uv.lock
      - poetry.lock

permissions:
  contents: read
  pull-requests: write
  security-events: write

jobs:
  bumpscan:
    # Dependency-bot PRs only; remove this line to scan every dependency bump.
    if: github.actor == 'dependabot[bot]' || github.actor == 'renovate[bot]'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # bumpscan diffs lockfiles between the PR base and head
      - id: bumpscan
        uses: OWNER/bumpscan@v0
        with:
          subq-api-key: ${{ secrets.SUBQ_API_KEY }}
          fail-on: block
          min-age: 7 # cooldown in days; 0 disables
      - uses: github/codeql-action/upload-sarif@v3
        if: always() && steps.bumpscan.outputs.sarif-path != ''
        with:
          sarif_file: ${{ steps.bumpscan.outputs.sarif-path }}
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: bumpscan-reports
          path: bumpscan-out/
```

Dependabot PRs cannot read regular repository secrets: add `SUBQ_API_KEY` as a *Dependabot secret* (Settings > Secrets and variables > Dependabot), in addition to any Actions secret.

## Architecture

```
spec  express@4.21.2..5.1.0
  |
resolve (npm / pypi / local) --> old tree, new tree --> diffTrees (added / removed / changed)
  |                              + companion @types packages
flags (registry signals, install scripts, gyp)             fetchPkg (integrity-checked, never executed)
  |                                                        |
  +----------------------> pack: one prefix, SECTION_ORDER, line-numbered files, budget-trimmed
                                   |
                       Savant /v1/responses (same prompt_cache_key, streamed)
                          A: breakage  ---->  B: behavior   (C: patch, optional)
                                   |
                      verifier (citations + import graph checked by code) --> snippets --> verdict
                                   |
                  terminal | <run>.html | <run>.sarif | <run>.json + index.html
```

Source map:

- `src/resolve`: npm, PyPI, local specs; `diff.ts` tree diff; `companion.ts` companion `@types` packages.
- `src/fetch`: integrity-checked download and extraction.
- `src/pack`: prefix packer.
- `src/llm`: prompts, schema, streaming Savant client.
- `src/verify`: `verifier.ts` citation checks, `imports.ts` in-repo import graph.
- `src/report`, `src/patch`, `src/action`: outputs, patch check, GitHub Action.
- `src/eval`: runner, `hunks.ts` hunk metric, `rescore.ts` offline rescoring, `baselines.ts` (b1, b2), `planted.ts`.
- `src/scan.ts`, `src/cli.ts`; fixtures in `fixtures/`; `scripts/make-sample.ts` regenerates the fixture-based `examples/fixture-sample-report.json` used by tests.

## Roadmap

- Raise recall on large migrations (multi-pass listing of sites, per-break follow-up questions).
- A GuardDog-style rule checklist in the prompt, so the model checks the same patterns the code does.
- Witness snippets per break, cargo-semver-checks style: a minimal example of the old and new behavior.
- Model-written ast-grep rules for repo-wide sweeps.
- Grouped Dependabot PRs: one run for a batch of bumps.
- A `/bumpscan` PR-comment trigger.
- A maintainer harness that scans a release candidate against its own dependents before publishing.
- More ecosystems beyond npm and PyPI.

## License

MIT
