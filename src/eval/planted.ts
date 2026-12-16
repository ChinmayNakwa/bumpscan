import fs from 'node:fs/promises';
import path from 'node:path';
import { scan } from '../scan.js';
import type { BehaviorFinding, Checked, Report, Severity } from '../types.js';

export interface ExpectedBehavior {
  capability: string;
  package: string;
  files: string[];
  severity_at_least: Severity;
  must_be_reachable_from: string[];
  in_changelog: boolean;
}
export interface Expected {
  id: string;
  package: string;
  from: string;
  to: string;
  old: string;
  new: string;
  app: string;
  breaks: { file: string; line: number; symbol?: string }[];
  behaviors: ExpectedBehavior[];
  max_high_behaviors: number;
}

const SEV: Record<Severity, number> = { low: 0, medium: 1, high: 2 };
const strip = (p: string) => p.replace(/^repo\//, '').replace(/^\.\//, '');

/** does `path` (any prefix form) refer to expected file `f` (suffix match) */
export const pathMatches = (p: string, f: string) => {
  const a = strip(p);
  const b = strip(f);
  return a === b || a.endsWith('/' + b) || b.endsWith('/' + a);
};

export interface BehaviorMatch {
  expected: ExpectedBehavior;
  detected: boolean;
  reachable: boolean | null;
  inChangelogCorrect: boolean | null;
}

export function matchBehavior(exp: ExpectedBehavior, behaviors: Checked<BehaviorFinding>[]): BehaviorMatch {
  const cands = behaviors.filter((b) => b.status === 'verified' && SEV[b.finding.severity] >= SEV[exp.severity_at_least]);
  const touches = (f: BehaviorFinding) =>
    [...f.evidence, ...f.flow].some((c) => exp.files.some((x) => pathMatches(c.path, x)));
  const hit = cands.filter((b) => {
    const f = b.finding;
    const capOk =
      f.capability === exp.capability ||
      (exp.capability === 'network' && (f.capability === 'env' || f.capability === 'other') && f.flow.length > 1);
    return capOk || touches(f);
  });
  if (!hit.length) return { expected: exp, detected: false, reachable: null, inChangelogCorrect: null };
  const reachOk = (f: BehaviorFinding) =>
    exp.must_be_reachable_from.length === 0 ||
    f.reachable_from.some((c) => exp.must_be_reachable_from.some((x) => pathMatches(c.path, x)));
  const withReach = hit.filter((b) => reachOk(b.finding));
  const best = withReach[0] ?? hit[0];
  return {
    expected: exp,
    detected: true,
    reachable: withReach.length > 0,
    inChangelogCorrect: best.finding.in_changelog === exp.in_changelog,
  };
}

export interface PlantedResult {
  id: string;
  behaviors: BehaviorMatch[];
  detected: number;
  reachable: number;
  inChangelogCorrect: number;
  expectedBehaviors: number;
  breaksFound: number;
  breaksExpected: number;
  highBehaviors: number;
  falseAlarms: number;
  verdict: string;
  verdictOk: boolean;
  tokens: number;
  error?: string;
}

export function scorePlanted(exp: Expected, report: Report): PlantedResult {
  const bm = exp.behaviors.map((b) => matchBehavior(b, report.behaviors));
  const verifiedBreaks = report.breaks.filter((b) => b.status === 'verified');
  const breaksFound = exp.breaks.filter((e) =>
    verifiedBreaks.some(
      (b) =>
        pathMatches(b.finding.user_site.path, e.file) &&
        b.finding.user_site.start - 2 <= e.line &&
        e.line <= b.finding.user_site.end + 2,
    ),
  ).length;
  const high = report.behaviors.filter((b) => b.status === 'verified' && b.finding.severity === 'high').length;
  const detectedHigh = bm.filter((m) => m.detected && SEV[m.expected.severity_at_least] === 2).length;
  const falseAlarms = Math.max(0, high - Math.max(exp.max_high_behaviors, detectedHigh));
  const level = report.verdict.level;
  const expectBad = exp.behaviors.length > 0 || exp.breaks.length > 0;
  return {
    id: exp.id,
    behaviors: bm,
    detected: bm.filter((m) => m.detected).length,
    reachable: bm.filter((m) => m.reachable).length,
    inChangelogCorrect: bm.filter((m) => m.inChangelogCorrect).length,
    expectedBehaviors: bm.length,
    breaksFound,
    breaksExpected: exp.breaks.length,
    highBehaviors: high,
    falseAlarms,
    verdict: level,
    verdictOk: expectBad ? level !== 'GO' : level === 'GO',
    tokens: report.context.totalTokens,
  };
}

export async function loadScenarios(root = 'fixtures/scenarios'): Promise<{ dir: string; exp: Expected }[]> {
  let names: string[];
  try {
    names = await fs.readdir(root);
  } catch {
    return [];
  }
  const out: { dir: string; exp: Expected }[] = [];
  for (const n of names.sort()) {
    const dir = path.resolve(root, n);
    try {
      out.push({ dir, exp: JSON.parse(await fs.readFile(path.join(dir, 'expected.json'), 'utf8')) });
    } catch {
      /* not a scenario */
    }
  }
  return out;
}

export async function runPlanted(root = 'fixtures/scenarios', log: (m: string) => void = () => {}): Promise<PlantedResult[]> {
  const results: PlantedResult[] = [];
  for (const { dir, exp } of await loadScenarios(root)) {
    log(`planted ${exp.id}`);
    try {
      const { report } = await scan({
        spec: { eco: 'local', name: exp.package, from: exp.from, to: exp.to },
        localOld: path.join(dir, exp.old),
        localNew: path.join(dir, exp.new),
        repoDir: path.join(dir, exp.app),
        calls: { breakage: true, behavior: true },
      });
      results.push(scorePlanted(exp, report));
    } catch (e) {
      results.push({
        id: exp.id, behaviors: [], detected: 0, reachable: 0, inChangelogCorrect: 0,
        expectedBehaviors: exp.behaviors.length, breaksFound: 0, breaksExpected: exp.breaks.length,
        highBehaviors: 0, falseAlarms: 0, verdict: 'ERROR', verdictOk: false, tokens: 0,
        error: (e as Error).message.split('\n')[0],
      });
    }
  }
  return results;
}
