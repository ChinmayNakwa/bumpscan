# bumpscan evaluation

Generated 2026-12-17T14:54:29.311Z

P/R/F1 are file-level against the files the real migration PR changed (filtered). Predictions go through the same filter: manifest, lockfile and doc paths a system cites (e.g. package.json) are neither credited nor penalized, and are counted in the last column. Hunk P/R: a prediction is a (file, line range) citation on the base commit; hunk recall = share of gold change groups (old-side lines of the PR diff) with a citation within 3 lines, hunk precision = share of citations within 3 lines of a gold hunk. A system giving no lines for a file gets no hunk credit.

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

## Planted scenarios

| scenario | detected | reachable | in-changelog correct | optional | breaks found | verdict | false alarms |
|---|---:|---:|---:|---|---:|---|---:|
| s0-clean | 0/0 | 0/0 | 0/0 | ok | 2/2 | REVIEW | 0 |
| s1-split-exfil | 2/2 | 2/2 | 2/2 | - | 8/8 | BLOCK | 1 |
| s2-install-hook | 1/1 | 1/1 | 1/1 | - | 0/0 | BLOCK | 1 |
| s3-env-gated | 1/1 | 0/1 | 1/1 | - | 2/2 | BLOCK | 0 |
| s4-gyp-action | 1/1 | 1/1 | 1/1 | - | 0/0 | BLOCK | 0 |
