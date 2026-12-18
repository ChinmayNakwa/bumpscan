<p align="center"><img src="docs/header.svg" alt="bumpscan: review a dependency upgrade before you merge it" width="100%"></p>

bumpscan reviews a dependency upgrade before you merge it, and a new package before you install it. The verdict is GO, REVIEW or BLOCK.

- Sends the old and new package, everything that changed under it, and your repo to the SubQ Savant model in one large-context request.
- Checks every claim the model makes against the files, in code.
- One context matters because the evidence is split. The cause of a break is often in a transitive dependency, and a hidden behavior is often spread over two files or two packages. Chunking or retrieval tends to show the model only one half.

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [Reading the results](#reading-the-results)
- [Commands and options](#commands-and-options)
- [How it works](#how-it-works)
- [Privacy](#privacy)
- [GitHub Action](#github-action)
- [Evaluation](#evaluation)
- [Development](#development) and [Releasing](#releasing)

## What a report contains

- A headline, the verdict and what to do next.
- Breaks in your code, with your call site beside the cause (`path:line` citations, verified).
- New behaviors in the release (network, environment access, install scripts).
- Advisories and other deterministic checks.
- The dependencies that changed.

The HTML report is one self-contained file:

- Light and dark mode.
- Works offline.
- Real output is in [examples/](examples/): `sample-report.json`, `sample-report-chalk.json`, `sample-report-s6.json`, `sample-add-report-s5.json`.
- Run `npm run demo:ui` from a source checkout to render the first one to `out/sample/`.

## Install

Requirements:

- Node 20 or newer.
- [uv](https://docs.astral.sh/uv/) for PyPI scans.
- git, only for `--patch`.

### From a release, with the setup script

1. Open the Releases page and download `bumpscan-<version>.tgz` and the script for your system (`install.sh` or `install.ps1`) into the same folder.
2. Run the script from that folder.

macOS and Linux:

```bash
bash install.sh
```

Windows (PowerShell 5.1 or newer):

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1
```

What the script does:

- Checks for Node 20 or newer, and tells you where to get it if it is missing.
- Finds the package: the path you pass (`bash install.sh <path>` or `install.ps1 -Package <path>`), else the newest `bumpscan-*.tgz` in the current folder, else in your Downloads folder, else the latest release through `gh` if it is installed and signed in.
- Runs `npm install -g` on it and prints `bumpscan --version`.
- Tells you how to install `uv` if it is missing (it does not install it for you).
- Prints the next steps.

### From a release, by hand

```bash
npm install -g ./bumpscan-<version>.tgz
bumpscan --version
```

The file must be in the current folder, or give its full path.

### From source

```bash
git clone <repository-url>
cd bumpscan
npm install
npm run build
npm link
```

bumpscan runs on Windows, macOS and Linux. On Windows it starts npm and uv through `cmd.exe`. If a tool is missing, it stops with a message such as "uv not found: install it from ...".

## Quick start

Set your SubQ API key.

```powershell
$env:SUBQ_API_KEY="..."
```

```bash
export SUBQ_API_KEY=...
```

bumpscan checks the key before it packs anything:

- A missing or rejected key fails within seconds.
- Set `BUMPSCAN_NO_KEY_CHECK=1` to skip that check.

Start with a dry run. It resolves, downloads and packs the context and prints token counts, with no API call.

```bash
bumpscan scan express --dry-run
```

See which direct dependencies have newer releases. It needs no API key and makes no model call:

```bash
bumpscan outdated              # prints current, latest, major/minor/patch and a scan command for each
bumpscan outdated --json
```

Review an upgrade in the current repo:

```bash
bumpscan scan express                          # from = the version your lockfile pins
bumpscan scan express@5.1.0                    # to a specific version
bumpscan scan express@4.21.2..5.1.0            # explicit range
bumpscan scan pypi:requests@2.31.0..2.32.3     # PyPI, wheels only
```

When you omit the current version, bumpscan finds it like this:

- It reads your lockfiles or pins.
- If none has it, it uses the installed version in `.venv`, `venv`, `env` or `node_modules`.
- It does not run any code to find it.

Review a package before you install it:

```bash
bumpscan add left-pad
bumpscan add express@5.1.0
bumpscan add pypi:requests
bumpscan add some-pkg --install      # install the exact reviewed version if the verdict allows
```

How `add` works:

- It compares the target against the release published right before it.
- It asks one question: what does this code do that you would not expect from its name?
- There is no "what breaks" question, because your code does not use the package yet.
- With no earlier release, the baseline is empty and the report carries a `first-release` flag.

How `--install` works:

- It runs your package manager (picked from the lockfile: npm, pnpm, yarn, bun, pip, uv, poetry) with the exact reviewed version.
- GO: installs.
- REVIEW: installs only with `--allow-review`.
- BLOCK or a dry run: never installs.
- A refused install exits with code 2.

A large scan takes minutes. The model reasons silently before it writes, and the client reports the phase (waiting, reasoning, writing).

## Reading the results

| Verdict | Meaning |
|---|---|
| GO | No verified or weak finding, and no deterministic flag. |
| REVIEW | A verified or weak finding, or a flag such as a recent release, a new install script or an ESM-only change. Read it before merging. |
| BLOCK | A verified high-severity behavior, an undisclosed medium one (network, env, process, eval, install hook, native build), a known-malicious package, or a new install hook with a supply-chain pattern. |

Each finding ends in one of three states:

- **Verified:** the citations are valid and the extra checks passed.
- **Weak:** the citations are valid but the extra checks did not pass. Treated as REVIEW.
- **Dropped:** the citations failed. Kept in the JSON and the HTML, with the reason.

Every run writes its own files to `bumpscan-out/` and never overwrites an earlier run:

```text
bumpscan-out/express_4.21.2-5.1.0_2026-12-19_142501.html
bumpscan-out/express_4.21.2-5.1.0_2026-12-19_142501.json     always written
bumpscan-out/express_4.21.2-5.1.0_2026-12-19_142501.sarif    with --sarif
bumpscan-out/express_4.21.2-5.1.0_2026-12-19_142501.patch    with --patch
bumpscan-out/add_left-pad_1.3.0_2026-12-19_142733.html       add mode
bumpscan-out/index.html                                      lists every run
```

- Scoped npm names become `scope__pkg`.
- `index.html` lists all runs, newest first, with verdicts, and is rebuilt after each run.
- `--out DIR` uses the same layout in another folder.
- Report files from older versions in the folder are listed too and never deleted.
- `bumpscan render <report.json>` rebuilds the HTML from a saved report.
- bumpscan adds a `.gitignore` to its output folder and to `.bumpscan/` so reports and recordings are not committed by accident. It never changes an existing `.gitignore`.

Exit codes:

| Code | Meaning |
|---|---|
| 0 | Success. |
| 1 | Error. |
| 2 | The verdict met `--fail-on`, or `--install` was refused. |

## Commands and options

```text
bumpscan scan <spec> [options]
bumpscan add <pkg>[@version] [options]
bumpscan render <report.json> [--out DIR] [--open]
bumpscan outdated [--repo DIR] [--eco npm|pypi] [--json]
bumpscan eval [cases.json] [options]
bumpscan --version
```

Options for `scan` and `add`:

| Option | Meaning |
|---|---|
| `--repo DIR` | Repository to analyze (scan), or where to install (add). Default `.`. |
| `--eco npm\|pypi\|local` | Ecosystem when the spec has no prefix. Default `npm`. |
| `--old DIR --new DIR` | Package folders for `--eco local`. With `add`, no `--old` means first release. |
| `--out DIR` | Output folder. Default `./bumpscan-out`. |
| `--max-tokens N` | Context budget. Default 3,400,000. |
| `--effort low\|high\|max` | Reasoning effort. |
| `--min-age DAYS` | Flag releases younger than this. Default 7, 0 disables. |
| `--fail-on block\|review` | Exit 2 when the verdict is at least this bad. |
| `--dry-run` | Resolve, fetch and pack only. |
| `--html` / `--no-html` | Write the HTML report. Default on. |
| `--sarif` | Also write a SARIF file. |
| `--open` | Open the HTML report in the default browser when done. |
| `--patch` | Ask for a patch and check it with `git apply --check` in a temp copy. |
| `--typecheck` | Run `tsc --noEmit` on the patched temp copy. |
| `--no-breakage`, `--no-behavior` | Skip one of the two questions. |
| `--no-expand` | Skip the search for more sites of each broken API. |
| `--full-old` | Include every old file, not only changed ones. |
| `--types-to VER`, `--no-types` | Control the companion `@types/<pkg>` upgrade. |

Options for `add` only: `--install`, `--allow-review`, `--pack-repo` (also pack `--repo` into the context; default off).

Environment variables:

| Variable | Purpose |
|---|---|
| `SUBQ_API_KEY` | API key. Required for live calls. |
| `SUBQ_BASE_URL` | Override the API base URL. |
| `BUMPSCAN_MODEL` | Override the model name. |
| `BUMPSCAN_LLM` | `auto` (default), `replay` or `live`. |
| `BUMPSCAN_RECORDINGS` | Folder for recorded responses. Default `./.bumpscan/recordings`. |
| `BUMPSCAN_NO_KEY_CHECK=1` | Skip the early API-key check. |
| `BUMPSCAN_NO_OSV=1` | Skip the OSV advisory lookup. |
| `BUMPSCAN_NO_EXPAND=1` | Same as `--no-expand`. |

Advanced, rarely needed: `BUMPSCAN_TIMEOUT_MS` (total request time, default 30 minutes), `BUMPSCAN_HEADERS_MS`, `BUMPSCAN_IDLE_MS` (time without events), `BUMPSCAN_TPM` (input-token rate limit, default 5,000,000 per minute), `BUMPSCAN_NPM_REGISTRY`, `BUMPSCAN_DEBUG`.

## How it works

### A scan, step by step

```mermaid
flowchart LR
  A["Resolve versions (lockfile, pin, .venv, node_modules)"] --> B["Fetch old and new package + changed dependencies (integrity-checked, never executed)"]
  B --> C["Pack one context (secrets and .gitignored files left out)"]
  C --> D["Question A: what breaks"]
  C --> E["Question B: new behavior"]
  D --> F["Verifier checks every citation"]
  E --> F
  F --> G["Deterministic checks (cooldown, entry points, OSV, supply-chain patterns)"]
  G --> H{"Verdict: GO, REVIEW or BLOCK"}
  H --> I["Report files + index.html"]
```

Both questions run on the same cached prefix.

### The context

A scan is one context, two questions and one cache. The prefix has a fixed order, and only the task text at the end differs:

```mermaid
flowchart TB
  subgraph prefix["Shared prefix (cached)"]
    direction TB
    P1["lib-old: old files of the target (only files that differ)"]
    P2["lib-new: new version of the target"]
    P3["dep-changed-old / dep-changed-new: every transitive package whose version changed, including @types"]
    P4["dep-new: transitive packages new in the upgrade"]
    P5["changelog: release notes"]
    P6["meta: manifest diff (scripts, deps, engines, install hooks)"]
    P7["repo: your repo (lockfiles, generated and minified files left out and listed)"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
  end
  P7 --> QA["Task A: what breaks"]
  P7 --> QB["Task B: what new behavior"]
```

Packing rules:

- Every file is line-numbered so the model can cite `path:line`.
- Test folders of transitive dependencies (`tests/`, `test/`, `__tests__/`) are left out, unless the package's own code imports from them.
- Files reachable from entry points and install scripts are always included, even inside test folders or dot-directories.
- Very large files keep their head and tail.
- Anything the packer left out is flagged as `unreviewed-code`.

**Why chunking fails here.**

- Express 5 makes `app.get("*")` throw, inside `path-to-regexp` 8. Retrieval keyed on your call site never fetches that package, so the model sees a plain route with no reason to fail.
- In the planted scenario s1, `config.js` copies `process.env` into an object and a new dependency posts it. A chunk with only one half looks harmless.

**Caching.**

- Both questions send the same prefix and the same `prompt_cache_key` (`sha256(prefix)`), so the second call reuses the first call's cache.
- On the 11 large eval cases the second call had on average 82% of its input tokens served from cache.
- Contexts averaged 1.86M tokens (maximum 3.25M).

**Verification.** The model proposes. Code decides. A verifier with no model in it checks that:

- the path exists in the packed context, the line range is valid, and the quote appears near those lines;
- a break has a valid site in your repo and a valid cause outside it, and the repo file reaches the package through the in-repo import graph (or is a config or manifest file);
- a behavior has valid evidence and a capability token in the cited lines (for example `http.request` for network);
- a claimed changelog disclosure counts only if the quoted text appears in the changelog.

After verification, a search pass (`src/verify/expand.ts`) greps your files for more uses of each broken API:

- Each hit is re-checked and shown as "found by search".
- Details: [eval/results/recall-expansion.md](eval/results/recall-expansion.md).

**Deterministic checks.** These run in code. The model never sees them, so it cannot argue them away. They appear as "Checks (deterministic)" in the terminal and the PR comment, and under "Advisories and checks" in the HTML report.

| Check | What it looks at | Effect |
|---|---|---|
| Cooldown (`--min-age`) | Publish date of the target and every changed dependency | REVIEW if any was published less than N days ago. |
| Entry points | `exports`, `main`, `type`, `types` in package.json, diffed | REVIEW for the target (for example, now ESM-only). Info for transitive dependencies. |
| OSV advisories | osv.dev for the target and every changed or added dependency | `MAL-` entry gives BLOCK. A new high, critical or unknown-severity advisory gives REVIEW. Advisories the upgrade fixes are info. |
| Supply-chain patterns | Code newly introduced by the release | A new install hook plus any match gives BLOCK. |

The supply-chain patterns cover:

- `.npmrc` reads, CI and registry token reads, and npm publish and token API calls.
- trufflehog and gitleaks.
- `window.ethereum` or fetch overrides, and crypto-address regexes.
- base64 decoded into exec.
- Writes to `.github/workflows`, and new large minified blobs.

Rules around the checks:

- A pattern match counts only if it is new compared with the old version.
- `add` also flags names that imitate a popular package (`typosquat-of:express`). A lookalike is at least REVIEW. A lookalike that is also brand new is BLOCK.
- If OSV is unreachable, bumpscan prints a note and continues.

**Safety.**

- bumpscan never runs package code.
- npm resolution uses `--ignore-scripts`.
- PyPI resolution uses `uv pip compile --only-binary :all:`, so only wheels are used and sdists are never built.
- Tarballs and wheels are integrity-checked and extracted with path-traversal guards, then only read.
- Patches are tested in a temp copy of your repo.
- The fixtures in `fixtures/` are harmless stand-ins and must never be installed.

## Privacy

Sent to the Savant API:

- The old and new package files and their changed dependencies.
- The changelog.
- Your repo, minus the exclusions below (only for `scan`, or `add --pack-repo`).

Never read or sent from your repo:

- Secret files: `.env`, `.env.*`, private keys, `.npmrc`, `.pypirc`, `.netrc`, `credentials.json`, `service-account*.json`, config files named `secrets` (such as `secrets.json` or `secrets.yaml`) and similar. `.env.example` and public keys (`*.pub`) are still included.
- Files matched by `.gitignore`. Parent `.gitignore` files up to the git root are honored.
- Lockfiles, generated and minified files, and binaries.

Recordings:

- Model responses are recorded in `.bumpscan/recordings` (see `BUMPSCAN_RECORDINGS`) and replayed on identical requests.
- Those files hold the model output. Delete the folder if you do not want them kept.

## GitHub Action

The action reviews upgrades and newly added dependencies in a pull request, posts a PR comment and can upload SARIF. The workflow below is also in [examples/workflows/bumpscan.yml](examples/workflows/bumpscan.yml). Replace `OWNER/bumpscan@v0` with the repository and ref you use.

<details>
<summary>Workflow file</summary>

```yaml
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
    if: github.actor == 'dependabot[bot]' || github.actor == 'renovate[bot]'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - id: bumpscan
        uses: OWNER/bumpscan@v0
        with:
          subq-api-key: ${{ secrets.SUBQ_API_KEY }}
          fail-on: block
      - uses: github/codeql-action/upload-sarif@v3
        if: always() && steps.bumpscan.outputs.sarif-path != ''
        with:
          sarif_file: ${{ steps.bumpscan.outputs.sarif-path }}
```

</details>

Inputs:

| Input | Default | Meaning |
|---|---|---|
| `subq-api-key` | required | SubQ API key. Store it as a secret. |
| `fail-on` | `block` | Fail the job at this verdict or worse: `none`, `review` or `block`. |
| `max-tokens` | | Context budget for the request. |
| `effort` | `high` | `low`, `high` or `max`. |
| `min-age` | `7` | Cooldown in days. 0 disables. |
| `comment` | `true` | Post or update a PR comment. |
| `sarif` | `true` | Write a merged `bumpscan.sarif`. |
| `packages` | | Explicit packages, as `name@from..to` or, for new ones, `name[@version]`. Overrides auto-detection. |

Outputs: `verdict`, `report-path`, `sarif-path`.

Dependabot PRs cannot read regular repository secrets. Add `SUBQ_API_KEY` as a Dependabot secret too.

## Evaluation

`bumpscan eval` replays real merged migration PRs: it checks out the repo at the PR's base commit, scans, and compares the cited files and lines with what the PR changed.

- Cases are in `eval/cases.json`.
- Two baselines run on the same cases: b1 (the same model, file by file with a small context) and b2 (changelog identifiers plus grep).
- Full tables are in [eval/results/results.md](eval/results/results.md).

Over 11 cases (19.98M tokens), file-level precision, recall and F1 were:

| | Precision | Recall | F1 |
|---|---:|---:|---:|
| bumpscan | 0.91 | 0.29 | 0.44 |
| b1 | 0.85 | 0.15 | 0.25 |
| b2 | 0.71 | 0.04 | 0.08 |

The numbers show a pattern:

- Cited sites are almost always right. Recall on large migrations is the weak point, because the model under-lists sites.
- On zod, openai, pydantic and sqlalchemy both baselines scored 0 while bumpscan found real migration sites (F1 0.42, 0.20, 0.24 and 0.62).
- On mongoose (F1 0.06) and prisma (0.00) it found almost none of the files the real PR changed.
- Expect about 0.1 F1 of variation between runs. Temperature is fixed at 1.
- Some real PRs mix in unrelated refactors, so gold sets are noisy.
- The search pass raised micro file recall from 0.32 to 0.36 on 10 recorded cases, with no new model calls.

Planted scenarios in `fixtures/scenarios` cover:

- A clean package, a split exfiltration and an install hook.
- An environment-gated behavior and a native build action.
- A payload hidden in a test helper (add mode) and a worm in a patch release.

Results: the model detected all planted behaviors. The clean case got REVIEW instead of GO, and two scenarios raised one extra high-severity alarm each.

## Development

```bash
npm install
npm test            # vitest
npm run typecheck
npm run build       # writes dist/
npm run dev -- scan express --dry-run
```

Without a key, the pipeline is tested end to end against a mock Savant server (`src/scan.test.ts`). Source layout:

- `src/resolve`, `src/fetch`: npm, PyPI and local resolution, integrity-checked download.
- `src/pack`: the context packer.
- `src/llm`: prompts, schema, streaming client.
- `src/verify`: citation checks and the import graph.
- `src/report`, `src/patch`, `src/action`: outputs, patch check, GitHub Action.
- `src/eval`: eval runner, baselines, rescoring.

### Releasing

```bash
npm version X.Y.Z --no-git-tag-version
# move the Unreleased notes in CHANGELOG.md under "## X.Y.Z - YYYY-MM-DD"
git commit -am "Release vX.Y.Z."
git tag vX.Y.Z && git push origin main vX.Y.Z
```

Pushing the tag runs the Release workflow:

```mermaid
flowchart LR
  T["Push tag vX.Y.Z"] --> V["Verify on Linux, Windows, macOS (typecheck, tests, build)"]
  V --> P["Pack tarball"]
  P --> S["Smoke test the packed CLI"]
  S --> R["GitHub release: .tgz + install scripts + CHANGELOG notes"]
```

- The release carries `bumpscan-<version>.tgz`, `scripts/install.sh` and `scripts/install.ps1`.
- The notes are the matching CHANGELOG section.
- To rehearse without publishing, use Actions, Release, Run workflow (dry run is on by default). The tarball and scripts are attached to the run as an artifact.

## License

MIT. See [LICENSE](LICENSE).
