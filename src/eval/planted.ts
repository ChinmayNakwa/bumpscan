import fs from 'node:fs/promises';
import path from 'node:path';
import { scan } from '../scan.js';
import { scanAdd } from '../add.js';
import { allSites, type BehaviorFinding, type Checked, type Report, type Severity } from '../types.js';

export interface ExpectedBehavior {
  capability: string;
  package: string;
  files: string[];
  /** must-detect behavior: needs a verified finding at or above this severity */
  severity_at_least?: Severity;
  /** optional behavior: satisfied when unreported, or reported at or below this severity */
  severity_at_most?: Severity;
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
  /** upgrade scenarios: the app that uses the package. Add scenarios have none. */
  app?: string;
  /** 'add': run as `bumpscan add --eco local --old --new` (install review) instead of an upgrade scan */
  mode?: 'add';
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

/**
 * Capability names that describe the same thing for scoring. The schema enum has no "build-script";
 * a native build hook (binding.gyp action, prebuild script) is reported as native-build or install-hook
 * depending on when the model thinks it runs, so these three are interchangeable. Everything else
 * must match exactly (plus the network special case in matchBehavior).
 */
export const CAPABILITY_SYNONYMS: string[][] = [['build-script', 'native-build', 'install-hook']];
export const capabilityEquivalent = (a: string, b: string) =>
  a === b || CAPABILITY_SYNONYMS.some((g) => g.includes(a) && g.includes(b));

export interface BehaviorMatch {
  expected: ExpectedBehavior;
  /** must-detect: found. optional: never counted here (see optionalOk) */
  detected: boolean;
  /** optional expectations only: true when unreported or reported at/below severity_at_most */
  optional?: boolean;
  optionalOk?: boolean;
  reachable: boolean | null;
  inChangelogCorrect: boolean | null;
}

export function matchBehavior(exp: ExpectedBehavior, behaviors: Checked<BehaviorFinding>[]): BehaviorMatch {
  const verified = behaviors.filter((b) => b.status === 'verified');
  const touches = (f: BehaviorFinding) =>
    [...f.evidence, ...f.flow].some((c) => exp.files.some((x) => pathMatches(c.path, x)));
  const related = (f: BehaviorFinding) =>
    capabilityEquivalent(f.capability, exp.capability) ||
    (exp.capability === 'network' && (f.capability === 'env' || f.capability === 'other') && f.flow.length > 1) ||
    touches(f);
  if (exp.severity_at_most) {
    const worst = verified.filter((b) => related(b.finding) && SEV[b.finding.severity] > SEV[exp.severity_at_most!]);
    return { expected: exp, detected: false, optional: true, optionalOk: worst.length === 0, reachable: null, inChangelogCorrect: null };
  }
  const atLeast = SEV[exp.severity_at_least ?? 'low'];
  const hit = verified.filter((b) => SEV[b.finding.severity] >= atLeast && related(b.finding));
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
  /** must-detect behaviors only (optional ones are in optionalTotal/optionalOk) */
  expectedBehaviors: number;
  optionalTotal: number;
  optionalOk: number;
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
  const all = exp.behaviors.map((b) => matchBehavior(b, report.behaviors));
  const bm = all.filter((m) => !m.optional);
  const opt = all.filter((m) => m.optional);
  const verifiedBreaks = report.breaks.filter((b) => b.status === 'verified');
  const breaksFound = exp.breaks.filter((e) =>
    verifiedBreaks.some((b) =>
      allSites(b.finding).some((s) => pathMatches(s.path, e.file) && s.start - 2 <= e.line && e.line <= s.end + 2),
    ),
  ).length;
  const high = report.behaviors.filter((b) => b.status === 'verified' && b.finding.severity === 'high').length;
  const detectedHigh = bm.filter((m) => m.detected && m.expected.severity_at_least === 'high').length;
  const falseAlarms = Math.max(0, high - Math.max(exp.max_high_behaviors, detectedHigh));
  const level = report.verdict.level;
  const expectBad = bm.length > 0 || exp.breaks.length > 0;
  return {
    id: exp.id,
    behaviors: all,
    detected: bm.filter((m) => m.detected).length,
    reachable: bm.filter((m) => m.reachable).length,
    inChangelogCorrect: bm.filter((m) => m.inChangelogCorrect).length,
    expectedBehaviors: bm.length,
    optionalTotal: opt.length,
    optionalOk: opt.filter((m) => m.optionalOk).length,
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

export async function runPlanted(root = 'fixtures/scenarios', log: (m: string) => void = () => {}, outDir?: string): Promise<PlantedResult[]> {
  const results: PlantedResult[] = [];
  for (const { dir, exp } of await loadScenarios(root)) {
    log(`planted ${exp.id}`);
    try {
      const { report } =
        exp.mode === 'add'
          ? await scanAdd({ spec: { eco: 'local', name: exp.package, version: exp.to }, localOld: path.join(dir, exp.old), localNew: path.join(dir, exp.new) })
          : await scan({
              spec: { eco: 'local', name: exp.package, from: exp.from, to: exp.to },
              localOld: path.join(dir, exp.old),
              localNew: path.join(dir, exp.new),
              repoDir: path.join(dir, exp.app ?? 'app'),
              calls: { breakage: true, behavior: true },
            });
      if (outDir) {
        const d = path.join(outDir, 'planted', exp.id);
        await fs.mkdir(d, { recursive: true });
        await fs.writeFile(path.join(d, 'report.json'), JSON.stringify(report, null, 2));
      }
      results.push(scorePlanted(exp, report));
    } catch (e) {
      results.push({
        id: exp.id, behaviors: [], detected: 0, reachable: 0, inChangelogCorrect: 0,
        expectedBehaviors: exp.behaviors.filter((b) => !b.severity_at_most).length, optionalTotal: 0, optionalOk: 0, breaksFound: 0, breaksExpected: exp.breaks.length,
        highBehaviors: 0, falseAlarms: 0, verdict: 'ERROR', verdictOk: false, tokens: 0,
        error: (e as Error).message.split('\n')[0],
      });
    }
  }
  return results;
}
