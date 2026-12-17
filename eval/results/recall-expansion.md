# Recall expansion: before/after (replay, no model calls)

Method. Every case replays its recorded Savant output (`BUMPSCAN_LLM=replay`, `BUMPSCAN_LEGACY_PROMPT=1` so the recorded prompt text matches, 276 recordings in `.bumpscan/recordings`) through the current packer and verifier, once with the search pass off (`--no-expand`) and once on, via `bumpscan eval --reverify --baselines "" --no-planted`. Scoring is the standard harness: file-level P/R/F1 against the files the real migration PR changed, hunk P/R against its changed line groups (within 3 lines), verified breaks only (`allSites` now includes `expanded`). Symbols are derived from the recorded findings (quote, cause lines, title), so no new model output is needed.

The OFF column reproduces the README numbers within noise (README micro 0.91/0.29/0.44 with mongoose-gcm, which is skipped here: its recording no longer matches the packed context, 3,054,980 vs 3,054,933 tokens, so 10 of 11 cases are scored; eslint-zustand moved from 0.50 to 1.00 precision since the README run because of later verifier fixes).

| case | upgrade | OFF file P/R/F1 | ON file P/R/F1 | OFF hunk P/R | ON hunk P/R | sites added |
|---|---|---|---|---|---|---:|
| express-ndla | express 4.19.2→5.0.0 | 0.67/1.00/0.80 | 0.67/1.00/0.80 | 0.75/0.23 | 0.60/0.54 | +6 |
| express-parse | express 4.21.2→5.0.1 | 1.00/0.25/0.40 | 1.00/0.25/0.40 | 0.62/0.14 | 0.57/0.14 | +1 |
| eslint-zustand | eslint 8.57.0→9.17.0 | 1.00/0.33/0.50 | 1.00/0.33/0.50 | 1.00/0.40 | 1.00/0.40 | +0 |
| rr-spruce | react-router-dom 5.2.0→6.3.0 | 1.00/0.31/0.48 | 1.00/0.40/0.57 | 1.00/0.18 | 0.98/0.23 | +39 |
| mongoose-gcm | mongoose 7.0.0→8.0.0 | skipped (no matching recording) | skipped | - | - | - |
| zod-ts-to-zod | zod 3.23.8→4.1.5 | 1.00/0.27/0.42 | 1.00/0.33/0.50 | 1.00/0.04 | 0.92/0.06 | +5 |
| prisma-chingu | prisma 5.22.0→6.5.0 | 0.00/0.00/0.00 | 0.00/0.00/0.00 | 0.00/0.00 | 0.00/0.00 | +0 |
| chalk-nessie | chalk 4.1.2→6.0.1 | 1.00/1.00/1.00 | 1.00/1.00/1.00 | 1.00/1.00 | 1.00/1.00 | +0 |
| openai-llm-400 | openai 0.28.1→1.10.0 | 1.00/0.11/0.20 | 1.00/0.11/0.20 | 1.00/0.35 | 0.93/0.35 | +1 |
| pydantic-pyairtable-397 | pydantic 1.10.18→2.9.2 | 1.00/0.14/0.24 | 1.00/0.14/0.24 | 1.00/0.08 | 1.00/0.08 | +0 |
| sqlalchemy-fief-140 | sqlalchemy 1.4.46→2.0.3 | 1.00/0.44/0.62 | 1.00/0.44/0.62 | 1.00/0.34 | 1.00/0.34 | +0 |
| **micro (10 cases)** | | **0.99/0.32/0.48** | **0.99/0.36/0.53** | **0.96/0.18** | **0.93/0.21** | +52 |

Micro file counts: OFF tp/fp/fn 68/1/144, ON 76/1/136. Hunk citations: OFF 154, ON 206.

## Design as built

`src/verify/expand.ts`, called from `scan()` right after `verifyBreaks` (disable with `--no-expand` or `BUMPSCAN_NO_EXPAND=1`). Per verified or weak break whose `change_kind` is removed, renamed, signature, type, module-format, config, behavior or other (never `default`/`peer`, unless the model supplied `symbols`):

1. Symbols = identifiers in the user_site/more_sites quotes that the finding itself backs: named in the title, or named as code in old_vs_new and present in the cited cause lines; fall back to cause-only identifiers only when nothing stronger exists (and then only distinctive ones). Member access becomes `\.name\b`, generic members (`get`, `json`, `body`, ...) only qualified by a concrete receiver (`res.json`), receivers (`app` in `app.del(`) are never symbols, stoplist and length < 3 excluded. Model `symbols` (BUMPSCAN_SYMBOLS_PROMPT=1) are added as given.
2. Search repo files that reach the package (importsTarget or the shim-following reach set; config files too for config breaks), skipping comment lines, trailing comments, string literal contents and lines with no code punctuation.
3. Each hit is a one-line `Citation` re-checked with the verifier's `checkCitation`; hits already claimed by a model site or an earlier break are dropped. Stored in `BreakFinding.expanded`; `allSites()` includes it, so eval scoring, headline, SARIF and the patch prompt see it. Terminal, GitHub comment, SARIF and HTML label them "found by search".
4. Guardrails: a symbol with more than 60 hits, or whose hits span more than 40% of the reaching files (when at least 10 reach), is skipped and a `search:` problem note says so; at most 8 symbols per break.

## Trade-off explored (same recordings)

| variant | file P/R/F1 | hunk P/R | notes |
|---|---|---|---|
| OFF | 0.99/0.32/0.48 | 0.96/0.18 | |
| first cut: any quote identifier that also appears in cause or prose, all kinds | 0.82/0.44/0.57 | 0.64/0.29 | precision drop 0.17: `history`, `replace`, `pathname`, `Task`, `.task` ... |
| evidence tiers (title/code words strong, cause-only distinctive), all kinds | 0.95/0.38/0.55 | 0.82/0.21 | the rest of the loss is `req.query` after a default change: half the hits are files the PR did not touch |
| + exclude `default`/`peer` kinds, strip strings, JSX text filter, fix-code qualification of generic members (chosen) | 0.99/0.36/0.53 | 0.93/0.21 | |
| loose evidence (fix text counts as strong) | 0.86/0.36/0.51 | 0.79/0.23 | rejected |

The chosen setting keeps micro precision within 0.01 of baseline for +0.04 recall and +0.04 F1 (8 more correct files out of 212 gold, 1 false positive unchanged). Gains come from `useHistory`/`Route`/`Router` and similar removed APIs in rr-spruce (+7 files), `z.record(` in zod (+1) and `router.get`/`app.get` hunks in express-ndla (hunk recall 0.23 to 0.54). Most gold changes are not name-reachable (changed arguments, response shapes, tests that construct values), so the ceiling of this pass is low; the remaining recall needs the model.

## Planted scenarios (replay)

Identical with the pass on and off (and to the README): s0 REVIEW, s1 BLOCK 8/8 breaks, s2 BLOCK, s3 BLOCK 2/2, s4 BLOCK; no new false alarms.
