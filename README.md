# bumpscan

**Review a dependency upgrade before you merge it, using one SubQ Savant request that holds the old and new package, everything that changed under it, and your whole repo.**

What it does:

- One request holds old and new package versions, every changed transitive dependency, the changelog, companion `@types`, and your whole repo.
- It answers two questions: what breaks in YOUR code (every affected site, with line citations), and what new behavior the upgrade brings (network, env access, install scripts).
- Every citation is checked deterministically against the files. The verdict is GO / REVIEW / BLOCK.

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

Useful flags: `--out DIR` (default `./bumpscan-out`), `--sarif`, `--patch` (ask for a diff, checked with `git apply --check` in a temp copy), `--typecheck`, `--effort low|high|max`, `--max-tokens N`, `--fail-on block|review` (exit code 2 when the verdict is at least that bad; 1 on errors). `bumpscan render report.json` rebuilds the HTML from a saved report. Responses are recorded under `.bumpscan/recordings` (override with `BUMPSCAN_RECORDINGS`) and replayed on identical requests.

Outputs: terminal summary, `report.html` (self-contained, with code snippets per citation), `report.sarif` (with `--sarif`), and `report.json` (always; includes dropped findings). See `examples/sample-report.json`.

GitHub Action: see [GitHub Action](#github-action) below.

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

- *The cause of a break often lives in a transitive dependency.* Express 5 makes `app.get("*")` throw, inside `path-to-regexp` 8. Retrieval keyed on the user's call site never fetches that package's source, so the model sees a plain route and no reason for it to fail.
- *Hidden behavior is split across files and packages.* In the planted scenario s1, `config.js` copies `process.env` into an object and a new dependency POSTs it. A chunk with only one half looks innocent. Spotting "new in new/, absent in old/" also needs both versions side by side.

**Caching.** Both questions send the same prefix and the same `prompt_cache_key` (`sha256(prefix)`, also sent as `x-session-id`). The section order is stable so the second call reuses the first call's cached prefix, with about 90% of the 2nd call cached. The report records input and cached tokens per call.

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

**Planted scenarios** (`fixtures/scenarios`, harmless): s0 clean, s1 split exfiltration across two packages, s2 install hook, s3 environment-gated behavior, s4 native build action.

Interim results (final table below is filled in from the full run):

- chalk 4 to 6: bumpscan 1.00 / 1.00 / 1.00 (P/R/F1) file level and 1.00 / 1.00 hunk level; b1 F1 0.29; b2 0.
- zod 3 to 4: bumpscan precision 1.00, recall 0.27; both baselines found nothing.
- Express 4 to 5 (NDLANO/editorial-frontend#2484): found all 3 `*` routes and traced each to the throwing line in path-to-regexp 8.4.2.

<!-- RESULTS_TABLE -->

<!-- PLANTED_TABLE -->

`src/eval/rescore.ts` rescores a saved run without new API calls; `src/eval/hunks.ts` computes the hunk metric. Without a key the pipeline is tested end to end against a mock Savant server (`src/scan.test.ts`).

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
                  terminal | report.html | report.sarif | report.json
```

Source map:

- `src/resolve`: npm, PyPI, local specs; `diff.ts` tree diff; `companion.ts` companion `@types` packages.
- `src/fetch`: integrity-checked download and extraction.
- `src/pack`: prefix packer.
- `src/llm`: prompts, schema, streaming Savant client.
- `src/verify`: `verifier.ts` citation checks, `imports.ts` in-repo import graph.
- `src/report`, `src/patch`, `src/action`: outputs, patch check, GitHub Action.
- `src/eval`: runner, `hunks.ts` hunk metric, `rescore.ts` offline rescoring, `baselines.ts` (b1, b2), `planted.ts`.
- `src/scan.ts`, `src/cli.ts`; fixtures in `fixtures/`; sample generator `scripts/make-sample.ts`.

## Roadmap

- Raise recall on large migrations (multi-pass listing of sites, per-break follow-up questions).
- A maintainer harness that scans a release candidate against its own dependents before publishing.
- More ecosystems beyond npm and PyPI.

## License

MIT
