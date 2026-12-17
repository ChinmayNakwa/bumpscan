import { describe, expect, it } from 'vitest';
import type { BreakFinding, PackedContext, PackedFile, SectionKind } from '../types.js';
import { allSites } from '../types.js';
import { buildIndex } from './verifier.js';
import { verifyBreaks } from './verifier.js';
import { codePart, codeWords, expandBreaks, extractSymbols, tokenize } from './expand.js';

const mk = (section: SectionKind, path: string, text: string, importsTarget?: boolean): PackedFile => ({
  section, path, text, lines: text.split('\n').length, tokens: 1, flags: [], priority: 0, importsTarget,
});
const mkCtx = (files: PackedFile[]) =>
  ({ files, excluded: [], tokensBySection: {} as any, totalTokens: 0, prefix: '', prefixHash: '' }) as PackedContext;

const oldApp = mk('lib-old', 'old/lib/app.js', "app.del = deprecate(app.delete);\napp.param = function () {};\nres.json = function json() {};");
const baseFiles = [
  mk('repo', 'repo/src/a.js', "import lib from 'lib';\napp.del('/x', h);\nconst v = 1;", true),
  mk('repo', 'repo/src/b.js', "import lib from 'lib';\nrouter.del('/y', h);\n// app.del('/old') commented out\nres.json({ a: 1 });\nconst s = 'a.del(x)';", true),
  mk('repo', 'repo/src/c.js', "const x = 1;\napp.del('/z', h);", false),
  mk('repo', 'repo/src/d.js', "import { del } from './nowhere.js';\nrouter.del('/w', h);", false),
  mk('repo', 'repo/src/b.js.note', 'x'),
  oldApp,
  mk('changelog', 'changelog/lib.md', 'app.del removed'),
];
const ctx = mkCtx(baseFiles);

const brk = (over: Partial<BreakFinding> = {}): BreakFinding => ({
  title: '`app.del` removed', severity: 'high', confidence: 0.9, change_kind: 'removed',
  user_site: { path: 'repo/src/a.js', start: 2, end: 2, quote: "app.del('/x', h);" },
  cause: [{ path: 'old/lib/app.js', start: 1, end: 1, quote: 'app.del = deprecate(app.delete);' }],
  old_vs_new: '`app.del` was an alias of `app.delete`.', fix: 'use app.delete', ...over,
});

describe('tokenize / codeWords', () => {
  it('splits chains into member tokens with receivers and ignores string contents', () => {
    const t = tokenize("openai.ChatCompletion.create(a, 'x.y(z)')");
    expect(t.map((x) => [x.name, x.recv, x.call])).toEqual([
      ['openai', undefined, false], ['ChatCompletion', 'openai', false], ['create', 'ChatCompletion', true], ['a', undefined, false],
    ]);
  });
  it('finds imported names (JS and Python)', () => {
    expect(tokenize("import { useHistory, useParams as up } from 'rr';").filter((x) => x.imported).map((x) => x.name)).toEqual(['useHistory', 'useParams']);
    expect(tokenize('from pydantic import validator, root_validator').filter((x) => x.imported).map((x) => x.name)).toEqual(['validator', 'root_validator']);
  });
  it('codeWords takes backticks and code-like prose words only', () => {
    const w = codeWords('`app.del` removed; the useHistory hook and a plain request');
    expect(w.has('app') && w.has('del') && w.has('useHistory')).toBe(true);
    expect(w.has('plain') || w.has('request')).toBe(false);
  });
});

describe('extractSymbols', () => {
  const ix = buildIndex(ctx);
  const labels = (f: BreakFinding) => extractSymbols(f, ix).map((s) => s.label);
  it('uses member access forms, never the receiver', () => {
    expect(labels(brk())).toEqual(['.del(']);
  });
  it('requires evidence: identifiers absent from cause and title are ignored', () => {
    const f = brk({
      title: 'removed API', old_vs_new: '', fix: '',
      user_site: { path: 'repo/src/a.js', start: 2, end: 2, quote: "app.del('/x', other.thing(zzz));" },
    });
    expect(labels(f)).toEqual(['.del(']); // `del` is in the cause lines; thing/zzz are not
  });
  it('generic members are only used qualified by a concrete receiver', () => {
    const f = brk({
      title: '`res.json` changed', old_vs_new: '', fix: '',
      user_site: { path: 'repo/src/b.js', start: 4, end: 4, quote: 'res.json({ a: 1 });' },
      cause: [{ path: 'old/lib/app.js', start: 3, end: 3, quote: 'res.json = function json() {};' }],
    });
    expect(labels(f)).toEqual(['res.json']);
    const vague = { ...f, user_site: { ...f.user_site, quote: 'this.json({ a: 1 });' } };
    expect(labels(vague)).toEqual([]);
  });
  it('never uses stoplist names or short names alone', () => {
    const f = brk({
      title: '`get` and `use` and `fn` changed', user_site: { path: 'repo/src/a.js', start: 2, end: 2, quote: 'get(use(fn(x)));' },
      cause: [{ path: 'old/lib/app.js', start: 1, end: 3, quote: 'app.del = deprecate(app.delete);' }],
    });
    expect(labels(f)).toEqual([]);
  });
  it('model symbols are used as given (dotted, bare, generic-qualified)', () => {
    const f = brk({ title: 'x', old_vs_new: '', fix: '', symbols: ['app.del', 'req.param', 'res.json', 'useHistory', 'get'] });
    const l = labels({ ...f, user_site: { ...f.user_site, quote: 'nothing()' } });
    expect(l).toEqual(expect.arrayContaining(['.del', 'req.param', 'res.json', 'useHistory']));
    expect(l).not.toContain('get');
  });
});

describe('codePart', () => {
  it('drops whole-line comments and trailing comments', () => {
    expect(codePart('  // app.del(x)', 'a.js')).toBe('');
    expect(codePart(' * app.del(x)', 'a.js')).toBe('');
    expect(codePart('# app.del(x)', 'a.py')).toBe('');
    expect(codePart('app.del(x) // old', 'a.ts')).toBe('app.del(x)');
    expect(codePart('x = app.del(y)  # old', 'a.py')).toBe('x = app.del(y)');
    expect(codePart('#private = 1', 'a.js')).toBe('#private = 1');
  });
});

describe('expandBreaks', () => {
  const run = (raw: BreakFinding[], c = ctx, opts = {}) => {
    const checked = verifyBreaks(raw, c);
    const stats = expandBreaks(checked, c, opts);
    return { checked, stats };
  };
  it('adds other uses in files that reach the package, skipping comments and strings', () => {
    const { checked } = run([brk()]);
    const ex = checked[0].finding.expanded!;
    expect(ex.map((c) => `${c.path}:${c.start}`)).toEqual(['repo/src/b.js:2']); // c.js and d.js do not reach lib; comment+string skipped
    expect(ex[0].quote).toBe("router.del('/y', h);");
    expect(allSites(checked[0].finding)).toHaveLength(2);
    expect(checked[0].problems.join('\n')).toMatch(/search: 1 more site found for \.del\(/);
  });
  it('follows in-repo shims (reach set)', () => {
    const files = [
      ...baseFiles.filter((f) => f.path !== 'repo/src/d.js'),
      mk('repo', 'repo/src/d.js', "import { del } from './b.js';\nrouter.del('/w', h);", false),
    ];
    const { checked } = run([brk()], mkCtx(files));
    expect(checked[0].finding.expanded!.map((c) => c.path)).toEqual(['repo/src/b.js', 'repo/src/d.js']);
  });
  it('does not duplicate model sites and a site belongs to the first break that claims it', () => {
    const a = brk({ more_sites: [{ path: 'repo/src/b.js', start: 2, end: 2, quote: "router.del('/y', h);" }] });
    const b = brk({ title: '`app.del` removed again', user_site: { path: 'repo/src/b.js', start: 2, end: 2, quote: "router.del('/y', h);" } });
    const { checked } = run([a, b]);
    expect(checked[0].finding.expanded).toEqual([]); // b.js:2 is a model site of both
    const c = brk(); // same symbol as another break with no model claim on b.js:2
    const r2 = run([c, brk({ title: '`app.del` x' })]);
    expect(r2.checked[0].finding.expanded).toHaveLength(1);
    expect(r2.checked[1].finding.expanded).toHaveLength(0);
  });
  it('treats a symbol with too many hits as too generic and adds nothing', () => {
    const many = Array.from({ length: 70 }, (_, i) => `router.del('/p${i}', h);`).join('\n');
    const files = [...baseFiles, mk('repo', 'repo/src/many.js', `import lib from 'lib';\n${many}`, true)];
    const { checked, stats } = run([brk()], mkCtx(files));
    expect(checked[0].finding.expanded).toEqual([]);
    expect(checked[0].problems.join('\n')).toMatch(/too-generic symbol: \.del\(/);
    expect(stats.tooGeneric).toBe(1);
    // a higher cap lets them through
    expect(run([brk()], mkCtx(files), { maxHits: 100 }).checked[0].finding.expanded!.length).toBe(71);
  });
  it('treats a symbol hitting more than 40% of the reaching files as too generic', () => {
    const files = [
      ...Array.from({ length: 12 }, (_, i) => mk('repo', `repo/src/f${i}.js`, `import lib from 'lib';\nrouter.del('/p${i}', h);`, true)),
      oldApp,
      mk('repo', 'repo/src/a.js', "import lib from 'lib';\napp.del('/x', h);", true),
    ];
    const { checked } = run([brk()], mkCtx(files));
    expect(checked[0].finding.expanded).toEqual([]);
    expect(checked[0].problems.join('\n')).toMatch(/too-generic/);
  });
  it('skips behavior-only kinds without model symbols, expands with them', () => {
    expect(run([brk({ change_kind: 'default' })]).checked[0].finding.expanded).toEqual([]);
    expect(run([brk({ change_kind: 'default', symbols: ['app.del'] })]).checked[0].finding.expanded).toHaveLength(1);
    expect(run([brk({ change_kind: 'behavior' })]).checked[0].finding.expanded).toEqual([]);
    expect(run([brk({ change_kind: 'behavior', symbols: ['app.del'] })]).checked[0].finding.expanded).toHaveLength(1);
  });
  it('accepts model symbols written with call parens', () => {
    const files = [mk('repo', 'repo/src/h.js', "import lib from 'lib';\nuseHistory();", true), mk('repo', 'repo/src/h2.js', "import lib from 'lib';\nuseHistory();", true), ...baseFiles.slice(5)];
    const user_site = { path: 'repo/src/h.js', start: 2, end: 2, quote: 'useHistory();' };
    const r = run([brk({ change_kind: 'default', user_site, symbols: ['useHistory()'] })], mkCtx(files));
    expect(r.checked[0].finding.expanded!.map((c) => c.path)).toEqual(['repo/src/h2.js']);
  });
  it('expands weak breaks too, never dropped ones, and every added site re-verifies', () => {
    const weak = brk({ cause: [{ path: 'changelog/lib.md', start: 1, end: 1, quote: 'nonsense' }], title: '`app.del` gone' });
    const dropped = brk({ user_site: { path: 'repo/nope.js', start: 1, end: 1, quote: 'x' } });
    const { checked } = run([weak, dropped]);
    expect(checked[0].status).toBe('weak');
    expect(checked[0].finding.expanded).toHaveLength(1);
    expect(checked[1].status).toBe('dropped');
    expect(checked[1].finding.expanded).toBeUndefined();
    // integration: feeding the expanded sites back through the verifier as more_sites keeps all of them
    const again = verifyBreaks([{ ...checked[0].finding, more_sites: checked[0].finding.expanded }], ctx);
    expect(again[0].finding.more_sites).toHaveLength(1);
  });
});

describe('expandBreaks on head+tail (truncated) files', () => {
  // original file has 100 lines: head = 1-3, tail = 98-100 (kept with original numbers), marker in between
  const text = ["import lib from 'lib';", "router.del('/head', h);", 'const a = 1;', "[bumpscan: truncated 900 tokens] router.del('/marker', h);", "router.del('/tail', h);", 'const z = 1;', 'export {};'].join('\n');
  const truncated: PackedFile = {
    section: 'repo', path: 'repo/src/big.js', text, lines: 100, tokens: 10, flags: ['truncated'], priority: 0, importsTarget: true,
    lineNumbers: [1, 2, 3, 0, 98, 99, 100],
  };
  const c2 = mkCtx([baseFiles[0], truncated, oldApp, baseFiles[6]]);
  it('cites ORIGINAL line numbers for tail hits, never the marker, and every cited site verifies', () => {
    const checked = verifyBreaks([brk()], c2);
    expandBreaks(checked, c2);
    const ex = checked[0].finding.expanded!;
    expect(ex.map((c) => `${c.path}:${c.start}`)).toEqual(['repo/src/big.js:2', 'repo/src/big.js:98']);
    expect(ex.some((c) => c.quote?.includes('marker'))).toBe(false);
    const again = verifyBreaks([{ ...checked[0].finding, more_sites: ex }], c2);
    expect(again[0].finding.more_sites).toHaveLength(2);
    expect(again[0].status).not.toBe('dropped');
  });
});

describe('reports show expanded sites', () => {
  it('terminal, comment, sarif and html label them as found by search', async () => {
    const { readFileSync } = await import('node:fs');
    const { formatTerminal } = await import('../report/terminal.js');
    const { buildComment } = await import('../action/comment.js');
    const { toSarif } = await import('../report/sarif.js');
    const { renderHtml } = await import('../report/html.js');
    const r = JSON.parse(readFileSync('examples/sample-report.json', 'utf8'));
    const f = r.breaks[0].finding;
    const before = allSites(f).length;
    f.expanded = [
      { path: f.user_site.path, start: 99, end: 99, quote: 'found.byThe(search)' },
      { path: f.user_site.path, start: 100, end: 100, quote: 'found.again()' },
    ];
    expect(allSites(f)).toHaveLength(before + 2);
    expect(formatTerminal(r).replace(/\x1b\[[0-9;]*m/g, '')).toContain('+2 sites found by search');
    expect(buildComment([{ name: 'x', report: r }], { repository: 'a/b', headSha: 's', serverUrl: 'https://github.com' })).toContain('(+2 found by search)');
    expect((toSarif(r) as any).runs[0].results[0].properties.foundBySearch).toBe(2);
    const html = await renderHtml(r);
    expect(html).toContain('found by search');
    expect(() => new Function(html.match(/<script>([\s\S]*)<\/script>/)![1])).not.toThrow();
  });
});

describe('symbols prompt flag', () => {
  it('adds exactly one rule line only with BUMPSCAN_SYMBOLS_PROMPT=1', async () => {
    const { breakageTask } = await import('../llm/prompts.js');
    const t = { eco: 'npm', name: 'x', from: '1.0.0', to: '2.0.0' };
    const saved = process.env.BUMPSCAN_SYMBOLS_PROMPT;
    try {
      delete process.env.BUMPSCAN_SYMBOLS_PROMPT;
      const off = breakageTask(t);
      process.env.BUMPSCAN_SYMBOLS_PROMPT = '1';
      const on = breakageTask(t);
      const added = on.split('\n').filter((l) => !off.split('\n').includes(l));
      expect(added).toEqual(['- symbols: the exact API identifiers whose change causes this break (e.g. "app.del", "req.param"), as they appear in the user\'s code; used to find every other call site.']);
    } finally {
      if (saved === undefined) delete process.env.BUMPSCAN_SYMBOLS_PROMPT;
      else process.env.BUMPSCAN_SYMBOLS_PROMPT = saved;
    }
  });
});
