import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Report } from '../types.js';
import { computeVerdict } from '../report/verdict.js';
import { formatTerminal } from '../report/terminal.js';
import { renderHtml } from '../report/html.js';
import { renderPackage } from '../action/comment.js';
import { collectSignals, type SignalContext, type SignalProducer } from './index.js';
import { cooldownSignals, humanAge } from './cooldown.js';
import { diffManifests, exportsSignals } from './exports.js';
import type { Signal } from './types.js';

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');
const sample = (): Report => JSON.parse(fs.readFileSync('examples/fixture-sample-report.json', 'utf8'));
const sig = (o: Partial<Signal> = {}): Signal => ({ kind: 'cooldown', level: 'review', package: 'p', version: '1.0.0', title: 'T', ...o });

describe('computeVerdict with signals', () => {
  it('block signal blocks, review signal reviews, info does nothing', () => {
    const b = computeVerdict([], [], { signals: [sig({ level: 'block', title: 'bad' })] });
    expect(b.level).toBe('BLOCK');
    expect(b.reasons).toContain('p@1.0.0: bad');
    expect(computeVerdict([], [], { signals: [sig()] }).level).toBe('REVIEW');
    const i = computeVerdict([], [], { signals: [sig({ level: 'info' })] });
    expect(i.level).toBe('GO');
    expect(i.reasons.join()).not.toContain('p@1.0.0');
  });
  it('applies in add mode too', () => {
    expect(computeVerdict([], [], { mode: 'add', signals: [sig()] }).level).toBe('REVIEW');
    expect(computeVerdict([], [], { mode: 'add', signals: [sig({ level: 'block' })] }).level).toBe('BLOCK');
  });
});

describe('collectSignals', () => {
  const ctx = { opts: { log: vi.fn() } } as unknown as SignalContext;
  it('a failing producer is logged and does not fail the others', async () => {
    const ok: SignalProducer = async () => [sig()];
    const bad: SignalProducer = async () => {
      throw new Error('boom');
    };
    const r = await collectSignals(ctx, [bad, ok]);
    expect(r).toHaveLength(1);
    expect(ctx.opts.log).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

describe('cooldown', () => {
  const now = new Date('2026-01-10T12:00:00Z');
  const base = (o: Partial<SignalContext> = {}): SignalContext => ({
    spec: { eco: 'npm', name: 'cdt-a', from: '1.0.0', to: '1.1.0' },
    mode: 'upgrade',
    target: { eco: 'npm', name: 'cdt-a', from: '1.0.0', to: '1.1.0' },
    added: [],
    changed: [],
    now,
    opts: {},
    ...o,
  });
  afterEach(() => vi.unstubAllGlobals());
  const stub = (times: Record<string, Record<string, string>>) => {
    const f = vi.fn(async (url: string) => {
      const name = decodeURIComponent(String(url).split('/').slice(3).join('/'));
      const time = times[name];
      return time ? new Response(JSON.stringify({ time }), { status: 200 }) : new Response('{}', { status: 404, statusText: 'Not Found' });
    });
    vi.stubGlobal('fetch', f);
    return f;
  };

  it('humanAge uses hours under 2 days, then days', () => {
    expect(humanAge(5 * 3_600_000)).toBe('5 hours ago');
    expect(humanAge(47 * 3_600_000)).toBe('47 hours ago');
    expect(humanAge(3 * 86_400_000)).toBe('3 days ago');
    expect(humanAge(60_000)).toBe('less than an hour ago');
  });
  it('flags a young target', async () => {
    stub({ 'cdt-a': { '1.1.0': '2026-01-10T07:00:00Z' } });
    const r = await cooldownSignals(base());
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: 'cooldown', level: 'review', package: 'cdt-a', version: '1.1.0', title: 'Published 5 hours ago, younger than the 7-day minimum age' });
  });
  it('old target gives nothing; min-age 0 disables without a lookup', async () => {
    const f = stub({ 'cdt-b': { '1.1.0': '2025-01-01T00:00:00Z' } });
    expect(await cooldownSignals(base({ target: { eco: 'npm', name: 'cdt-b', from: '1.0.0', to: '1.1.0' } }))).toEqual([]);
    f.mockClear();
    expect(await cooldownSignals(base({ opts: { minAgeDays: 0 } }))).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });
  it('checks added and changed deps, and skips local', async () => {
    stub({
      'cdt-c': { '1.1.0': '2025-01-01T00:00:00Z' },
      'cdt-dep1': { '2.0.0': '2026-01-09T12:00:00Z' },
      'cdt-dep2': { '3.0.0': '2026-01-05T12:00:00Z' },
    });
    const r = await cooldownSignals(
      base({
        target: { eco: 'npm', name: 'cdt-c', from: '1.0.0', to: '1.1.0' },
        added: [{ name: 'cdt-dep1', version: '2.0.0' }],
        changed: [{ name: 'cdt-dep2', oldVersion: '2.0.0', newVersion: '3.0.0' }],
      }),
    );
    expect(r.map((s) => [s.package, s.title])).toEqual([
      ['cdt-dep1', 'Published 24 hours ago, younger than the 7-day minimum age'],
      ['cdt-dep2', 'Published 5 days ago, younger than the 7-day minimum age'],
    ]);
    const f = stub({});
    expect(await cooldownSignals(base({ target: { eco: 'local', name: 'x', from: '', to: '1' } }))).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });
  it('caps dependency lookups at 30', async () => {
    const f = stub({ 'cdt-d': { '1.1.0': '2025-01-01T00:00:00Z' } });
    const added = Array.from({ length: 50 }, (_, i) => ({ name: `cdt-many-${i}`, version: '1.0.0' }));
    await cooldownSignals(base({ target: { eco: 'npm', name: 'cdt-d', from: '1.0.0', to: '1.1.0' }, added }));
    expect(f).toHaveBeenCalledTimes(31);
  });
  it('a registry failure yields no signal', async () => {
    stub({});
    expect(await cooldownSignals(base({ target: { eco: 'npm', name: 'cdt-missing', from: '1', to: '2' } }))).toEqual([]);
  });
});

describe('exports', () => {
  const ids = (a: object, b: object) => diffManifests(a, b).map((x) => x.id);
  it('detects chalk 4 -> 5 style ESM switch', () => {
    const r = diffManifests({ main: 'source', types: 'index.d.ts' }, { type: 'module', exports: './source/index.js', types: './index.d.ts' });
    expect(r.map((x) => x.id)).toEqual(['type-module', 'main-removed', 'exports-added', 'esm-only']);
    expect(r.find((x) => x.id === 'esm-only')!.title).toBe("Now ESM-only: exports has no 'require' condition (require() will fail)");
  });
  it('dual package keeps require: no esm-only', () => {
    const old = { main: 'a.js', exports: { import: './a.mjs', require: './a.js' } };
    expect(ids(old, { ...old, version: '2' })).toEqual([]);
  });
  it('import + default without require: require() resolves default', () => {
    const old = { exports: { import: './a.mjs', require: './a.js' } };
    // default -> .cjs, or .js in a non-module package: not ESM-only
    expect(ids(old, { exports: { import: './a.mjs', default: './a.cjs' } })).toEqual([]);
    expect(ids(old, { exports: { import: './a.mjs', default: './a.js' } })).toEqual([]);
    expect(ids(old, { exports: { import: './a.mjs', node: './a.js' } })).toEqual([]);
    // default -> .js in a type=module package, or .mjs: ESM-only
    expect(ids(old, { type: 'module', exports: { import: './a.js', default: './a.js' } })).toContain('esm-only');
    expect(ids(old, { exports: { import: './a.mjs', default: './a.mjs' } })).toEqual(['esm-only']);
  });
  it('subpath set to null in the new exports counts as removed', () => {
    const old = { exports: { '.': './i.js', './a': './a.js' } };
    const r = diffManifests(old, { exports: { '.': './i.js', './a': null } });
    expect(r.map((x) => x.id)).toEqual(['exports-subpath-removed']);
    expect(r[0].title).toContain("'./a'");
  });
  it('removed subpaths, with wildcard coverage', () => {
    const old = { exports: { '.': './i.js', './a': './a.js', './b/*': './b/*.js' } };
    expect(ids(old, { exports: { '.': './i.js', './b/*': './x/*.js' } })).toEqual(['exports-subpath-removed']);
    expect(ids(old, { exports: { '.': './i.js', './a': './a.js', './b/*': './b/*.js' } })).toEqual([]);
    expect(diffManifests(old, { exports: { '.': './i.js' } })[0].title).toContain("'./a', './b/*'");
  });
  it('main changed and types removed', () => {
    expect(ids({ main: './a.js', types: 'a.d.ts' }, { main: 'b.js' })).toEqual(['main-changed', 'types-removed']);
    expect(ids({ main: './a.js' }, { main: 'a' })).toEqual([]);
    expect(ids({ main: 'lib/' }, { main: 'lib/index.js' })).toEqual([]);
    expect(ids({ main: 'lib' }, { main: 'lib/index.js' })).toEqual([]);
    expect(ids({ main: './index' }, { main: 'index.js' })).toEqual([]);
    expect(ids({ main: 'index.cjs' }, { main: 'index.mjs' })).toEqual(['main-changed']);
    expect(ids({ main: 'lib/a.js' }, { main: 'lib/b.js' })).toEqual(['main-changed']);
  });
  it('types condition inside exports counts as types', () => {
    expect(ids({ typings: 'a.d.ts', main: 'a.js' }, { main: 'a.js', exports: { types: './a.d.ts', require: './a.js' } })).toEqual(['exports-added']);
  });

  it('producer reads dirs; add mode with no old dir emits nothing', async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'bs-exp-'));
    try {
      const o = path.join(tmp, 'o');
      const n = path.join(tmp, 'n');
      await fsp.mkdir(o);
      await fsp.mkdir(n);
      await fsp.writeFile(path.join(o, 'package.json'), JSON.stringify({ main: 'i.js' }));
      await fsp.writeFile(path.join(n, 'package.json'), JSON.stringify({ type: 'module', exports: './i.js' }));
      const ctx = {
        spec: { eco: 'npm', name: 'pk', from: '1.0.0', to: '2.0.0' },
        mode: 'upgrade',
        target: { eco: 'npm', name: 'pk', from: '1.0.0', to: '2.0.0' },
        oldDir: o,
        newDir: n,
        added: [],
        changed: [],
        now: new Date(),
        opts: {},
      } as SignalContext;
      const r = await exportsSignals(ctx);
      expect(r.every((s) => s.kind === 'exports-changed' && s.level === 'review' && s.package === 'pk' && s.version === '2.0.0')).toBe(true);
      expect(r.length).toBeGreaterThan(0);
      expect(await exportsSignals({ ...ctx, mode: 'add', oldDir: undefined })).toEqual([]);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
});

describe('rendering', () => {
  const signals: Signal[] = [
    sig({ level: 'info', title: 'info one', package: 'zz' }),
    sig({ level: 'review', title: 'review one', id: 'min-age' }),
    sig({ level: 'block', title: 'block one', package: 'bb', id: 'MAL-1', url: 'https://osv.dev/vulnerability/MAL-1' }),
  ];
  it('terminal groups block, review, info and omits when empty', () => {
    const r = sample();
    r.signals = signals;
    const t = strip(formatTerminal(r));
    expect(t).toContain('Checks (deterministic)');
    expect(t.indexOf('block one')).toBeLessThan(t.indexOf('review one'));
    expect(t.indexOf('review one')).toBeLessThan(t.indexOf('info one'));
    expect(t).toContain('MAL-1 <https://osv.dev/vulnerability/MAL-1>');
    expect(strip(formatTerminal(sample()))).not.toContain('Checks (deterministic)');
  });
  it('comment caps rows and links ids', () => {
    const r = sample();
    r.signals = [...signals, ...Array.from({ length: 20 }, (_, i) => sig({ title: `extra ${i}` }))];
    const md = renderPackage(r, {});
    expect(md).toContain('**Checks (deterministic) (23)**');
    expect(md).toContain('[`MAL-1`](https://osv.dev/vulnerability/MAL-1)');
    expect(md).toContain('- +8 more');
    expect(md.indexOf('block one')).toBeLessThan(md.indexOf('review one'));
    expect(renderPackage(sample(), {})).not.toContain('Checks (deterministic)');
  });
  it('html embeds signals and the template renders the section', async () => {
    const r = sample();
    r.signals = signals;
    const html = await renderHtml(r);
    expect(html).toContain('block one');
    expect(html).toContain('Checks (deterministic)');
  });
});
