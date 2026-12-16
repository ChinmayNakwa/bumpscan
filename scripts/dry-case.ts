import { ensureCheckout } from '../src/eval/runner.js';
import { fetchPr } from '../src/eval/github.js';
import { scan } from '../src/scan.js';
import fs from 'node:fs';
const [repo, prN, name, from, to] = process.argv.slice(2);
const pr = await fetchPr(repo, Number(prN));
const dir = await ensureCheckout(repo, pr.baseSha);
const { report } = await scan({ spec: { eco: 'pypi', name, from, to }, repoDir: dir, dryRun: true, calls: { breakage: true, behavior: true } } as any);
console.log(JSON.stringify(report.context, null, 1));
