# Changelog

All notable changes to bumpscan, newest first. Each release heading is `## <version> - <date>`; the GitHub release notes are taken from it.

## Unreleased

Nothing yet.

## 1.0.7 - 2026-12-19

- Install scripts for Windows (`install.ps1`) and macOS/Linux (`install.sh`), attached to each release.
- README: header image, diagrams and a table of contents.
- CI runs the tests on Linux and Windows for every push; releases are built, verified on Linux, Windows and macOS, and published from a tag.

## 1.0.6 - 2026-12-19

- New `bumpscan outdated`: lists your direct dependencies that have a newer release, with current and latest version, major/minor/patch, and a ready-to-run `bumpscan scan` command for each. Reads pins, lockfiles, `.venv` and `node_modules`. No API key needed. `--json` for scripts.
- New `--open` for `scan`, `add` and `render`: opens the HTML report in your default browser when done (Windows, macOS, Linux).
- The terminal summary now opens with the same headline and "What to do" list as the HTML report, without repeating the verdict reasons.
- Dates in the report and index read like "19 Dec 2026, 00:31".

## 1.0.5 - 2026-12-19

- bumpscan adds a `.gitignore` to `bumpscan-out/` (or your `--out` folder) and `.bumpscan/`, so reports and recorded model responses are not committed by accident. Existing `.gitignore` files are never changed, and `--out .` is skipped.
- Before the first model call, bumpscan prints the context size and number of requests, for example `sending ~3.40M tokens in 2 requests (second mostly from cache)`.
- While the model works, the status line shows the phase and elapsed time (`what breaks · reasoning · 2m 14s`). In CI logs it prints a progress line once a minute.

## 1.0.4 - 2026-12-19

- `bumpscan scan <pkg>` finds the current version from the installed package in `.venv`, `venv`, `env` or `node_modules` when lockfiles and pins give only a range. No code is run.
- A missing or rejected `SUBQ_API_KEY` now fails in seconds, before anything is downloaded or packed. `BUMPSCAN_NO_KEY_CHECK=1` skips the check.
- `bumpscan --version` (also `-v`, `version`).
- Test folders of transitive dependencies are left out of the context unless the package's own code imports them, which saves tokens on PyPI scans.
- The report headline counts only verified findings and mentions unverified notes separately.
- Rewritten README with install, quick start (Windows and macOS), options, privacy and how it works.

## 1.0.3 - 2026-12-19

- The HTML report is now a one-column memo: a plain-language headline, the verdict, and a "What to do" list built from the findings, followed by breaks (your code next to the cause), behaviors, advisories, dependencies and the patch.
- Informational advisories, the full dependency list, evidence and the context/excluded-files tables are folded into collapsible sections.
- Light and dark mode follow the system setting. No web fonts or network requests: reports work offline.
- index.html uses the same style.

## 1.0.2 - 2026-12-19

- Secret files in your repo (.env, .env.*, *.pem, *.key, id_rsa, .npmrc, .pypirc, .netrc, credentials.json, service-account*.json, *.tfvars, ...) are never read or sent; they are listed as excluded with reason "secret". .env.example and *.pub are still packed.
- .gitignore files above the scanned folder (up to the git root) are now honored, so scanning a subfolder like backend/ respects the repo's root .gitignore.
- When the context is over budget, your own code is now kept ahead of changed dependency files.
- Each run writes its own files: bumpscan-out/<name>_<from>-<to>_<date>_<time>.{html,json,sarif,patch} (add mode: add_<name>_<version>_...). Nothing is overwritten, and bumpscan-out/index.html lists every run with its verdict.

## 1.0.1 - 2026-12-19

Windows support: npm, uv and package managers now start correctly from PowerShell and cmd, paths with spaces are quoted, and a missing tool (such as uv for PyPI scans) gives a clear install hint instead of a stack trace. TOOL_VERSION now reads from package.json.

## 1.0.0 - 2026-12-17

First compiled release (Node 20 or later). Set `SUBQ_API_KEY` before running `bumpscan add` or `bumpscan scan`.
