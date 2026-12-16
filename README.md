# bumpscan

**Review a dependency upgrade before you merge it: what breaks in your code, and what new behavior sneaks in underneath, from one SubQ Savant request that holds everything.**

## The problem

Dependency bots say "bump X from 4.21.2 to 5.1.0" and a human clicks merge. Nobody reads the 400K tokens of diff behind that line: the package itself, the dozen transitive packages that changed with it, and how your own code calls into all of it.

Two things go wrong:

1. **Breaking changes are not where the changelog says.** Express 5 breaks apps because `path-to-regexp` (a transitive dependency) changed its route syntax. The changelog of `express` barely mentions it.
2. **Supply-chain attacks moved from install hooks into runtime code.** A scanner that looks at `postinstall` misses a package that, on its 25th call, POSTs your environment variables somewhere. The read happens in one package, the send in another.

bumpscan packs the old and new versions, everything the upgrade adds or changes, the changelog, a manifest diff and your whole repo into one prompt, asks two questions, and checks every answer with code.

## How we use Savant

bumpscan is built around SubQ Savant's 4M-token context. A scan is **one context, two questions, one cache**:

- **One request holds everything.** The prefix contains: old and new versions of the target package (old files only when they differ from new), the old and new versions of every transitive package whose version changed, every newly added transitive package, the changelog extract, a manifest diff, and the user's whole repository (lockfiles, generated and minified files excluded and listed). Files carry line numbers so the model can cite `path:line`.
- **Measured context sizes** (dry runs, `--dry-run`, estimated tokens at about 3.6 chars/token; no API key was available yet, so these are packer counts, not API-reported usage):

| Scan | Total | lib old | lib new | deps old | deps new | new deps | changelog | meta | your repo |
|---|---|---|---|---|---|---|---|---|---|
| express 4.19.2 to 5.0.0 on NDLANO/editorial-frontend (1213 files, 103 excluded) | 1,515,742 | 32,095 | 21,478 | 181,690 | 205,154 | 18,546 | 2,536 | 10,532 | 1,043,711 |
| pypi requests 2.31.0 to 2.32.3 (tiny local app) | 118,155 | 55,751 | 61,736 | 0 | 0 | 0 | 0 | 554 | 114 |
| fixture s0 clean | 8,638 | 739 | 2,912 | 0 | 0 | 0 | 189 | 368 | 4,430 |
| fixture s1 split exfil | 11,291 | 2,046 | 2,585 | 0 | 0 | 634 | 210 | 526 | 5,290 |
| fixture s2 install hook | 10,627 | 789 | 4,214 | 0 | 0 | 0 | 96 | 407 | 5,121 |
| fixture s3 env gated | 10,521 | 1,374 | 3,831 | 0 | 0 | 0 | 126 | 347 | 4,843 |
| fixture s4 gyp action | 8,922 | 136 | 3,723 | 0 | 0 | 0 | 99 | 388 | 4,576 |

  The express case fits in well under 4M tokens: old and new code of express and 24 changed transitive packages, 4 added ones, plus a 1M-token repo.
- **Shared `prompt_cache_key`.** Call A (what breaks) and call B (new behavior) send the identical prefix and differ only in the trailing task text. Both use `prompt_cache_key = sha256(prefix)` (also sent as `x-session-id`), so call B reuses call A's cached prefix instead of paying for 1.5M tokens twice. The report records per-call input and cached token counts.
- **Why chunking or RAG fails here.** The signal is relational:
  - Breaking changes live in *transitive* dependencies (`path-to-regexp` for Express 5). Retrieval keyed on the user's call site (`app.get('/*', ...)`) never pulls in the new `path-to-regexp` source that explains it.
  - Split exfiltration spans two packages: one copies `process.env` into a config object, a different one sends it over HTTP. Any chunk that contains only one half looks innocent. Seeing "new in new/, absent in old/" also requires both versions side by side.
  - Your repo, the old code and the new code all have to be visible together to say "this call in your code reaches that new network call".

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

## Outputs

- **Terminal**: verdict (GO / REVIEW / BLOCK), dependency changes, breaks grouped by file, hidden behavior with the data-flow hops, verifier counts, per-call token stats.
- **HTML** (`report.html`): one self-contained file with code snippets for every citation. See `examples/sample-report.json` (`npm run demo:ui`).
- **SARIF** (`report.sarif`, with `--sarif`): for GitHub code scanning.
- **JSON** (`report.json`, always written): the full report, including dropped findings.

## Verification

The model proposes; code decides. Every finding carries citations (`path`, line range, verbatim quote). The verifier (no LLM) checks that each path exists in the packed context, line ranges are valid, and the quote really appears near those lines (re-anchoring or dropping otherwise). A break needs a valid user site in your repo plus a valid cause outside it. A behavior needs valid evidence and a capability token (for example `http.request` for `network`) in the cited lines. A claimed changelog disclosure only counts if the quoted text really appears in the changelog; otherwise `in_changelog` is reset so a hallucinated disclosure cannot downgrade a BLOCK. Findings that fail are marked `dropped` and still shown in the report with the reasons.

Verdict: BLOCK for a verified high-severity behavior, or a verified medium one that is undisclosed and network/env/process/eval/install-hook/native-build; REVIEW for any other verified or weak finding; otherwise GO.

## Evaluation

`bumpscan eval` (`src/eval`, `eval/cases.json`) has two parts:

- **Replay of real migration PRs.** For each case it takes a merged PR, checks out the repo at the PR's base commit, derives from/to versions (lockfile first, then the manifest range), scans, and compares the files bumpscan flags against the files the PR actually had to change (precision, recall, F1). Cases: Express 4 to 5 (two repos), ESLint 8 to 9, React Router 5 to 6, Mongoose 7 to 8, Zod 3 to 4, Prisma 5 to 6, chalk 4 to 6 (ESM-only).
- **Planted scenarios** in `fixtures/scenarios` (harmless, localhost-only): s0 clean, s1 split exfiltration across two packages, s2 install hook, s3 environment-gated behavior, s4 native build action.
- **Baselines**: b1 = the same model with small context (per-file calls over a candidate subset), b2 = changelog plus grep.

| System | Replay F1 | Planted detection | Planted false alarms |
|---|---|---|---|
| bumpscan | pending live run | pending live run | pending live run |
| b1 same model, small context | pending live run | pending live run | pending live run |
| b2 changelog + grep | pending live run | pending live run | pending live run |

Without a key, the pipeline is tested end to end against a mock Savant server (`src/scan.test.ts`).

## Safety

bumpscan never executes package code. npm tarballs and PyPI wheels are downloaded, integrity-checked (SRI sha512 / sha256) and extracted with path-traversal guards (no symlinks, absolute paths or `..`), then only read. PyPI resolution uses `uv pip compile --only-binary :all:`, so sdists are never built. Patches are tested in a temp copy of your repo; your working tree is never modified. The fixtures are fictional packages whose payload stand-ins only talk to `127.0.0.1:4873`; they are never published and must never be installed or run.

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
  |                                                        |
flags (registry signals, install scripts, gyp)             fetchPkg (integrity-checked, never executed)
  |                                                        |
  +----------------------> pack: one prefix, SECTION_ORDER, line-numbered files, budget-trimmed
                                   |
                       Savant /v1/responses (same prompt_cache_key)
                          A: breakage  ---->  B: behavior   (C: patch, optional)
                                   |
                      verifier (citations checked by code) --> snippets --> verdict
                                   |
                  terminal | report.html | report.sarif | report.json
```

Source map: `src/resolve`, `src/fetch`, `src/pack`, `src/llm`, `src/verify`, `src/report`, `src/patch`, `src/eval`, `src/scan.ts`, `src/cli.ts`; fixtures in `fixtures/`; sample generator `scripts/make-sample.ts`.

## Status and roadmap

No live Savant run has been made yet; results above marked "pending live run" will be filled in from `bumpscan eval`. Next: a GitHub Action that comments on Renovate/Dependabot PRs and uploads SARIF, and a maintainer harness that scans a release candidate against its own dependents before publishing.

## License

MIT
