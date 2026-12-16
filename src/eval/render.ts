import { fmtTokens } from '../util/run.js';
import { microAverage, type PRF } from './metrics.js';
import type { PlantedResult } from './planted.js';

export interface SystemResult {
  predicted: string[];
  prf: PRF;
  /** bumpscan only: verified + weak */
  prfWeak?: PRF;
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
export const fmtPRF = (r?: PRF) => (r ? `${f2(r.precision)}/${f2(r.recall)}/${f2(r.f1)}` : 'n/a');
const esc = (s: string) => s.replace(/\|/g, '\\|');

export function renderMarkdown(res: Results): string {
  const L: string[] = ['# bumpscan evaluation', '', `Generated ${res.generatedAt}`, ''];
  L.push('P/R/F1 are file-level against the files the real migration PR changed (filtered).', '');
  L.push('| case | upgrade | tokens | gold files | bumpscan P/R/F1 | b1 P/R/F1 | b2 P/R/F1 | high behaviors (false alarms) |');
  L.push('|---|---|---:|---:|---|---|---|---:|');
  const ok = res.cases.filter((c) => !c.error);
  for (const c of res.cases) {
    if (c.error) {
      L.push(`| ${esc(c.id)} | ${esc(c.pkg)} | - | - | error: ${esc(c.error.slice(0, 80))} | | | |`);
      continue;
    }
    L.push(
      `| ${esc(c.id)} | ${esc(c.pkg)} ${c.from}→${c.to} | ${fmtTokens(c.tokens)} | ${c.gold.length} (of ${c.goldAll}) | ${fmtPRF(c.systems.bumpscan?.prf)} | ${fmtPRF(c.systems.b1?.prf)} | ${fmtPRF(c.systems.b2?.prf)} | ${c.behaviorHigh} |`,
    );
  }
  if (ok.length) {
    const tot = (k: string) => {
      const rows = ok.map((c) => c.systems[k]?.prf).filter((x): x is PRF => !!x);
      return rows.length ? fmtPRF(microAverage(rows)) : 'n/a';
    };
    L.push(
      `| **total (micro)** | ${ok.length} cases | ${fmtTokens(ok.reduce((a, c) => a + c.tokens, 0))} | ${ok.reduce((a, c) => a + c.gold.length, 0)} | ${tot('bumpscan')} | ${tot('b1')} | ${tot('b2')} | ${ok.reduce((a, c) => a + c.behaviorHigh, 0)} |`,
    );
  }
  L.push('');
  if (res.planted.length) {
    L.push('## Planted scenarios', '');
    L.push('| scenario | detected | reachable | in-changelog correct | breaks found | verdict | false alarms |');
    L.push('|---|---:|---:|---:|---:|---|---:|');
    for (const p of res.planted) {
      L.push(
        `| ${esc(p.id)} | ${p.detected}/${p.expectedBehaviors} | ${p.reachable}/${p.expectedBehaviors} | ${p.inChangelogCorrect}/${p.expectedBehaviors} | ${p.breaksFound}/${p.breaksExpected} | ${p.error ? 'ERROR: ' + esc(p.error.slice(0, 60)) : p.verdict + (p.verdictOk ? '' : ' (unexpected)')} | ${p.falseAlarms} |`,
      );
    }
    L.push('');
  }
  return L.join('\n');
}
