import fs from 'node:fs/promises';
import { fetchPr } from './github.js';
import { findVersionChange, goldFiles } from './manifest.js';
import type { EvalCase } from './cases.js';

const cases: EvalCase[] = JSON.parse(await fs.readFile('eval/cases.json', 'utf8'));
console.log('id | base sha | files | gold | merged | manifest | from -> to (ranges)');
for (const c of cases) {
  try {
    const pr = await fetchPr(c.repo, c.pr);
    const vc = findVersionChange(pr.files, c.pkg, c.subdir);
    const gold = goldFiles(pr.files.map((f) => f.filename), c.subdir, c.eco);
    console.log(
      `${c.id} | ${pr.baseSha.slice(0, 10)} | ${pr.files.length} | ${gold.length} | ${pr.mergedAt?.slice(0, 10) ?? 'NOT MERGED'} | ${vc?.file ?? '-'} | ${vc ? `${vc.from} -> ${vc.to}` : c.from && c.to ? `explicit ${c.from} -> ${c.to}` : 'NOT PARSED'}`,
    );
  } catch (e) {
    console.log(`${c.id} | ERROR ${(e as Error).message}`);
  }
}
