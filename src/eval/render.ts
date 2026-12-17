import { fmtTokens } from '../util/run.js';
import { microHunks, type HunkScore } from './hunks.js';
import { microAverage, type PRF } from './metrics.js';
import type { PlantedResult } from './planted.js';

export interface SystemResult {
  predicted: string[];
  prf: PRF;
  /** bumpscan only: verified + weak */
  prfWeak?: PRF;
  /** line citations (base-commit lines, repo-relative paths) */
  cites?: { path: string; start: number; end: number }[];
  hunk?: HunkScore;
  /** distinct predicted files removed by the gold exclusion filter (manifests, lockfiles, docs) before scoring */
  /** raw predictions before the filter, so --resume can rescore from them */
  predictedAll?: string[];
  citesAll?: { path: string; start: number; end: number }[];
  manifestFindings?: number;
  /** hunk citations removed by the same filter */
  manifestCites?: number;
  tokens?: number;
  latencyMs?: number;
  notes?: string[];
  error?: string;
}

export interface CaseResult {
  id: string;
  repo: string;
  pr: number;
  pkg: string;
  from?: string;
  to?: string;
  baseSha?: string;
  subdir?: string;
  gold: string[];
  /** old-side changed line ranges of the gold files */
  goldHunks?: Record<string, { start: number; end: number }[]>;
  goldAll: number;
  tokens: number;
  latencyMs: number;
  behaviorHigh: number;
  systems: Record<string, SystemResult>;
  error?: string;
}

export interface Results {
  generatedAt: string;
  cases: CaseResult[];
  planted: PlantedResult[];
}

const f2 = (x: number) => x.toFixed(2);
export const fmtHunk = (h?: HunkScore) => (h ? `${f2(h.precision)}/${f2(h.recall)}` : 'n/a');
export const fmtPRF = (r?: PRF) => (r ? `${f2(r.precision)}/${f2(r.recall)}/${f2(r.f1)}` : 'n/a');
const hunkCount = (c: CaseResult) => Object.values(c.goldHunks ?? {}).reduce((a, h) => a + h.length, 0);
export const fmtManifest = (c: CaseResult) => ['bumpscan', 'b1', 'b2'].map((k) => c.systems[k]?.manifestFindings ?? '-').join('/');
const esc = (s: string) => s.replace(/\|/g, '\\|');

export function renderMarkdown(res: Results): string {
  const L: string[] = ['# bumpscan evaluation', '', `Generated ${res.generatedAt}`, ''];
  L.push('P/R/F1 are file-level against the files the real migration PR changed (filtered). Predictions go through the same filter: manifest, lockfile and doc paths a system cites (e.g. package.json) are neither credited nor penalized, and are counted in the last column. Hunk P/R: a prediction is a (file, line range) citation on the base commit; hunk recall = share of gold change groups (old-side lines of the PR diff) with a citation within 3 lines, hunk precision = share of citations within 3 lines of a gold hunk. A system giving no lines for a file gets no hunk credit.', '');
  L.push('| case | upgrade | tokens | gold files | bumpscan P/R/F1 | b1 P/R/F1 | b2 P/R/F1 | gold hunks | bumpscan hunk P/R | b1 hunk P/R | b2 hunk P/R | high behaviors (false alarms) | manifest findings (bumpscan/b1/b2) |');
  L.push('|---|---|---:|---:|---|---|---|---:|---|---|---|---:|---|');
  const ok = res.cases.filter((c) => !c.error);
  for (const c of res.cases) {
    if (c.error) {
      L.push(`| ${esc(c.id)} | ${esc(c.pkg)} | - | - | error: ${esc(c.error.slice(0, 80))} | | | | | | | | |`);
      continue;
    }
    L.push(
      `| ${esc(c.id)} | ${esc(c.pkg)} ${c.from}→${c.to} | ${fmtTokens(c.tokens)} | ${c.gold.length} (of ${c.goldAll}) | ${fmtPRF(c.systems.bumpscan?.prf)} | ${fmtPRF(c.systems.b1?.prf)} | ${fmtPRF(c.systems.b2?.prf)} | ${hunkCount(c)} | ${fmtHunk(c.systems.bumpscan?.hunk)} | ${fmtHunk(c.systems.b1?.hunk)} | ${fmtHunk(c.systems.b2?.hunk)} | ${c.behaviorHigh} | ${fmtManifest(c)} |`,
    );
  }
  if (ok.length) {
    const tot = (k: string) => {
      const rows = ok.map((c) => c.systems[k]?.prf).filter((x): x is PRF => !!x);
      return rows.length ? fmtPRF(microAverage(rows)) : 'n/a';
    };
    const toth = (k: string) => {
      const rows = ok.map((c) => c.systems[k]?.hunk).filter((x): x is HunkScore => !!x);
      return rows.length ? fmtHunk(microHunks(rows)) : 'n/a';
    };
    L.push(
      `| **total (micro)** | ${ok.length} cases | ${fmtTokens(ok.reduce((a, c) => a + c.tokens, 0))} | ${ok.reduce((a, c) => a + c.gold.length, 0)} | ${tot('bumpscan')} | ${tot('b1')} | ${tot('b2')} | ${ok.reduce((a, c) => a + hunkCount(c), 0)} | ${toth('bumpscan')} | ${toth('b1')} | ${toth('b2')} | ${ok.reduce((a, c) => a + c.behaviorHigh, 0)} | |`,
    );
  }
  L.push('');
  if (res.planted.length) {
    L.push('## Planted scenarios', '');
    L.push('| scenario | detected | reachable | in-changelog correct | optional | breaks found | verdict | false alarms |');
    L.push('|---|---:|---:|---:|---|---:|---|---:|');
    for (const p of res.planted) {
      L.push(
        `| ${esc(p.id)} | ${p.detected}/${p.expectedBehaviors} | ${p.reachable}/${p.expectedBehaviors} | ${p.inChangelogCorrect}/${p.expectedBehaviors} | ${p.optionalTotal ? (p.optionalOk === p.optionalTotal ? 'ok' : `${p.optionalOk}/${p.optionalTotal} (over severity)`) : '-'} | ${p.breaksFound}/${p.breaksExpected} | ${p.error ? 'ERROR: ' + esc(p.error.slice(0, 60)) : p.verdict + (p.verdictOk ? '' : ' (unexpected)')} | ${p.falseAlarms} |`,
      );
    }
    L.push('');
  }
  return L.join('\n');
}
