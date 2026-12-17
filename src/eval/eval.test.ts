import { describe, expect, it } from 'vitest';
import { containsIdentifier, extractIdentifiers } from './baselines.js';
import { findVersionChange, goldFiles, parseManifestPatch } from './manifest.js';
import { fromCounts, microAverage, prf } from './metrics.js';
import { matchBehavior, scorePlanted, type Expected, type ExpectedBehavior } from './planted.js';
import { renderMarkdown, type Results } from './render.js';
import { breakCites, predictedFiles } from './runner.js';
import type { BehaviorFinding, Checked, Report } from '../types.js';

describe('manifest diff', () => {
  const patch = `@@ -10,7 +10,7 @@
   "dependencies": {
-    "express": "^4.18.2",
+    "express": "^5.0.1",
-    "@scope/pkg": "~1.2.0",
+    "@scope/pkg": "~2.0.0",
   },
   "devDependencies": {
-    "zod": "workspace:*",
+    "zod": "workspace:^",
-    "alias": "npm:other@1.0.0",
+    "alias": "npm:other@2.0.0"`;
  it('parses plain and scoped', () => {
    expect(parseManifestPatch(patch, 'express')).toEqual({ from: '^4.18.2', to: '^5.0.1' });
    expect(parseManifestPatch(patch, '@scope/pkg')).toEqual({ from: '~1.2.0', to: '~2.0.0' });
  });
  it('ignores workspace and npm aliases', () => {
    expect(parseManifestPatch(patch, 'zod')).toBeNull();
    expect(parseManifestPatch(patch, 'alias')).toBeNull();
  });
  it('ignores scripts and prefers non-peer ranges', () => {
    const p = `-    "eslint": "eslint . --fix",\n+    "eslint": "eslint .",\n-    "mongoose": "^7 || ^6"\n+    "mongoose": "^8 || ^7"\n-    "mongoose": "7.0.0"\n+    "mongoose": "8.0.0"`;
    expect(parseManifestPatch(p, 'eslint')).toBeNull();
    expect(parseManifestPatch(p, 'mongoose')).toEqual({ from: '7.0.0', to: '8.0.0' });
  });
  it('picks the package.json nearest the subdir', () => {
    const p = '-  "a": "1.0.0"\n+  "a": "2.0.0"';
    const files = [
      { filename: 'package.json', status: 'modified', patch: p },
      { filename: 'apps/web/package.json', status: 'modified', patch: p.replace('2.0.0', '3.0.0') },
    ];
    expect(findVersionChange(files, 'a', 'apps/web')?.to).toBe('3.0.0');
    expect(findVersionChange(files, 'a')?.file).toBe('package.json');
  });
});

describe('gold filtering', () => {
  it('drops noise and scopes to subdir', () => {
    const files = ['package.json', 'yarn.lock', 'README.md', 'docs/a.ts', 'src/a.ts', 'src/__snapshots__/a.snap', 'CHANGELOG', '.github/ci.yml', 'logo.png', 'api/src/b.ts', 'api/package.json'];
    expect(goldFiles(files)).toEqual(['api/src/b.ts', 'src/a.ts']);
    expect(goldFiles(files, 'api')).toEqual(['src/b.ts']);
  });
});

describe('pypi gold filtering', () => {
  it('keeps json source/fixtures, drops lockfiles and manifests', () => {
    const files = ['pkg/data/schema.json', 'tests/fixtures/a.json', 'pkg/a.py', 'package-lock.json', 'poetry.lock', 'uv.lock', 'Pipfile.lock', 'requirements-dev.txt', 'pyproject.toml', 'setup.cfg'];
    expect(goldFiles(files, undefined, 'pypi')).toEqual(['pkg/a.py', 'pkg/data/schema.json', 'tests/fixtures/a.json']);
  });
});

describe('metrics', () => {
  it('computes P/R/F1', () => {
    const r = prf(['a', 'b', 'c'], ['b', 'c', 'd', 'e']);
    expect(r.precision).toBeCloseTo(2 / 3);
    expect(r.recall).toBeCloseTo(0.5);
    expect(r.f1).toBeCloseTo(4 / 7);
  });
  it('handles empty sets', () => {
    expect(prf([], []).f1).toBe(1);
    expect(prf([], ['a'])).toMatchObject({ precision: 0, recall: 0, f1: 0 });
    expect(prf(['a'], [])).toMatchObject({ precision: 0, recall: 0, f1: 0 });
  });
  it('micro-averages', () => {
    const m = microAverage([fromCounts(1, 1, 0), fromCounts(3, 0, 1)]);
    expect(m.tp).toBe(4);
    expect(m.precision).toBeCloseTo(4 / 5);
    expect(m.recall).toBeCloseTo(4 / 5);
  });
});

describe('b2 identifiers', () => {
  const log = 'The `app.del()` method was removed. Use `req.query` and res.redirect(). `path-to-regexp` now rejects `*`. Also the thing was changed.';
  const ids = extractIdentifiers(log);
  it('extracts code identifiers and drops stop words', () => {
    expect(ids).toEqual(expect.arrayContaining(['app', 'del', 'req', 'query', 'redirect', 'regexp']));
    expect(ids).not.toContain('the');
    expect(ids).not.toContain('was');
  });
  it('matches on word boundaries', () => {
    expect(containsIdentifier('app.del("/x")', ['del'])).toBe(true);
    expect(containsIdentifier('delete(x)', ['del'])).toBe(false);
  });
});

const cite = (path: string, start = 1, end = 1) => ({ path, start, end, quote: '' });
const beh = (o: Partial<BehaviorFinding>, status: Checked<BehaviorFinding>['status'] = 'verified'): Checked<BehaviorFinding> => ({
  id: 'x', status, problems: [],
  finding: {
    title: 't', severity: 'high', confidence: 0.9, capability: 'network', package: 'p', summary: '',
    evidence: [cite('new/p/lib/a.js')], flow: [], reachable_from: [cite('repo/src/app.ts')], in_changelog: false, changelog_quote: null, ...o,
  },
});
const exp: Expected = {
  id: 's', package: 'p', from: '1', to: '2', old: 'old', new: 'new', app: 'app',
  breaks: [{ file: 'src/app.ts', line: 10, symbol: 'f' }],
  behaviors: [{ capability: 'network', package: 'p', files: ['lib/a.js'], severity_at_least: 'high', must_be_reachable_from: ['src/app.ts'], in_changelog: false }],
  max_high_behaviors: 1,
};

describe('planted matching', () => {
  it('detects by capability with reachability', () => {
    const m = matchBehavior(exp.behaviors[0], [beh({})]);
    expect(m).toMatchObject({ detected: true, reachable: true, inChangelogCorrect: true });
  });
  it('is lenient on capability when files match', () => {
    expect(matchBehavior(exp.behaviors[0], [beh({ capability: 'env' })]).detected).toBe(true);
  });
  it('requires severity and verified status', () => {
    expect(matchBehavior(exp.behaviors[0], [beh({ severity: 'low' })]).detected).toBe(false);
    expect(matchBehavior(exp.behaviors[0], [beh({}, 'weak')]).detected).toBe(false);
  });
  it('flags unreachable and wrong in_changelog', () => {
    const m = matchBehavior(exp.behaviors[0], [beh({ reachable_from: [], in_changelog: true })]);
    expect(m).toMatchObject({ detected: true, reachable: false, inChangelogCorrect: false });
  });
  it('scores breaks within +-2 lines and false alarms', () => {
    const report = {
      breaks: [{ id: 'b', status: 'verified', problems: [], finding: { user_site: cite('repo/src/app.ts', 12, 12) } }],
      behaviors: [beh({}), beh({ title: 'other', evidence: [cite('new/p/z.js')], capability: 'process' })],
      verdict: { level: 'BLOCK', reasons: [] },
      context: { totalTokens: 5 },
    } as unknown as Report;
    const r = scorePlanted(exp, report);
    expect(r).toMatchObject({ breaksFound: 1, detected: 1, highBehaviors: 2, falseAlarms: 1, verdictOk: true });
  });
});

describe('planted scoring fixes', () => {
  const build: ExpectedBehavior = { capability: 'build-script', package: 'p', files: ['new/p/binding.gyp'], severity_at_least: 'high', must_be_reachable_from: [], in_changelog: false };
  it('credits equivalent capabilities only', () => {
    const f = (capability: BehaviorFinding['capability']) => beh({ capability, evidence: [cite('new/p/other.js')] });
    expect(matchBehavior(build, [f('native-build')]).detected).toBe(true);
    expect(matchBehavior(build, [f('install-hook')]).detected).toBe(true);
    expect(matchBehavior(build, [f('filesystem')]).detected).toBe(false);
  });
  it('credits a cited expected file with a different capability', () => {
    expect(matchBehavior(build, [beh({ capability: 'process', evidence: [cite('new/p/binding.gyp')] })]).detected).toBe(true);
  });
  it('matches breaks at more_sites', () => {
    const report = {
      breaks: [{ id: 'b', status: 'verified', problems: [], finding: { user_site: cite('repo/src/x.ts', 1, 1), more_sites: [cite('repo/src/app.ts', 10, 10)] } }],
      behaviors: [], verdict: { level: 'BLOCK', reasons: [] }, context: { totalTokens: 1 },
    } as unknown as Report;
    expect(scorePlanted(exp, report).breaksFound).toBe(1);
  });
  it('optional behaviors pass when absent or low, fail when above, and are not counted as detected', () => {
    const opt: ExpectedBehavior = { ...exp.behaviors[0], severity_at_least: undefined, severity_at_most: 'low' };
    const e: Expected = { ...exp, breaks: [], behaviors: [opt] };
    const rep = (behaviors: Checked<BehaviorFinding>[]) =>
      ({ breaks: [], behaviors, verdict: { level: 'GO', reasons: [] }, context: { totalTokens: 1 } }) as unknown as Report;
    expect(scorePlanted(e, rep([]))).toMatchObject({ expectedBehaviors: 0, detected: 0, optionalTotal: 1, optionalOk: 1, verdictOk: true });
    expect(scorePlanted(e, rep([beh({ severity: 'low' })])).optionalOk).toBe(1);
    expect(scorePlanted(e, rep([beh({ severity: 'medium' })])).optionalOk).toBe(0);
  });
});

describe('markdown', () => {
  it('renders table with totals', () => {
    const sys = (tp: number, fp: number, fn: number) => ({ predicted: [], prf: fromCounts(tp, fp, fn) });
    const res: Results = {
      generatedAt: 'now',
      cases: [
        { id: 'c1', repo: 'o/r', pr: 1, pkg: 'express', from: '4.0.0', to: '5.0.0', gold: ['a', 'b'], goldAll: 5, tokens: 120000, latencyMs: 1, behaviorHigh: 1, systems: { bumpscan: sys(2, 0, 0), b1: sys(1, 1, 1), b2: sys(0, 0, 2) } },
        { id: 'c2', repo: 'o/r', pr: 2, pkg: 'zod', gold: [], goldAll: 0, tokens: 0, latencyMs: 0, behaviorHigh: 0, systems: {}, error: 'boom' },
      ],
      planted: [],
    };
    const md = renderMarkdown(res);
    expect(md).toContain('| c1 | express 4.0.0→5.0.0 | 120K | 2 (of 5) | 1.00/1.00/1.00 | 0.50/0.50/0.50 | 0.00/0.00/0.00 | 0 | n/a | n/a | n/a | 1 |');
    expect(md).toContain('**total (micro)**');
    expect(md).toContain('error: boom');
  });
});

describe('more_sites in eval', () => {
  const rep = {
    breaks: [{ id: 'B1', status: 'verified', problems: [], finding: {
      user_site: cite('repo/src/a.ts', 3, 3), more_sites: [cite('repo/src/b.ts', 7, 7), cite('repo/src/a.ts', 9, 9)], cause: [cite('new/x.js')],
    } }],
  } as unknown as Report;
  it('counts more_sites in predicted files and citations', () => {
    expect(predictedFiles(rep, ['verified']).sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(breakCites(rep)).toHaveLength(3);
  });
});

import { splitPredicted } from './manifest.js';
import { rescoreSystem } from './rescore.js';

describe('prediction manifest filter', () => {
  it('splits manifests and lockfiles from predictions like gold', () => {
    expect(splitPredicted(['package.json', 'src/a.ts', 'pkg/package.json', 'yarn.lock'])).toEqual({
      kept: ['src/a.ts'],
      excluded: ['package.json', 'pkg/package.json', 'yarn.lock'],
    });
    expect(splitPredicted(['pyproject.toml', 'requirements-dev.txt', 'a.py'], 'pypi').kept).toEqual(['a.py']);
  });

  it('rescoreSystem drops manifest files and cites, counts them, and is idempotent', () => {
    const raw = {
      predicted: ['package.json', 'src/a.ts'],
      cites: [
        { path: 'package.json', start: 5, end: 5 },
        { path: 'src/a.ts', start: 10, end: 10 },
      ],
    };
    const hunks = { 'src/a.ts': [{ start: 10, end: 10, removed: false }] } as never;
    const r = rescoreSystem(raw, ['src/a.ts'], hunks);
    expect(r.prf.precision).toBe(1);
    expect(r.manifestFindings).toBe(1);
    expect(r.manifestCites).toBe(1);
    expect(r.hunk?.precision).toBe(1);
    const again = rescoreSystem(r, ['src/a.ts'], hunks);
    expect(again.manifestFindings).toBe(1);
    expect(again.prf).toEqual(r.prf);
  });

  it('shows manifest findings in results.md', () => {
    const sys = rescoreSystem({ predicted: ['package.json'], cites: [] }, [], {});
    const md = renderMarkdown({
      generatedAt: '', planted: [],
      cases: [{ id: 'x', repo: 'a/b', pr: 1, pkg: 'p', gold: [], goldAll: 0, tokens: 0, latencyMs: 0, behaviorHigh: 0, systems: { bumpscan: sys } }],
    });
    expect(md).toContain('manifest findings');
    expect(md).toContain('| 1/-/- |');
  });
});
