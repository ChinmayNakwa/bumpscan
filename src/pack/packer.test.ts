import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SECTION_ORDER } from '../types.js';
import { analyzeFlags, dedupeBuilds, estimateTokens, extractChangelog, importNames, importsAny, pack, readLibDir } from './packer.js';

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bs-'));
}
function put(root: string, files: Record<string, string | Buffer>) {
  for (const [rel, c] of Object.entries(files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, c);
  }
  return root;
}

describe('importsAny', () => {
  it('detects JS forms', () => {
    const n = ['express'];
    expect(importsAny(`const e = require('express')`, n)).toBe(true);
    expect(importsAny(`import e from "express"`, n)).toBe(true);
    expect(importsAny(`import 'express/lib/x'`, n)).toBe(true);
    expect(importsAny(`const m = await import('express')`, n)).toBe(true);
    expect(importsAny(`export * from 'express'`, n)).toBe(true);
    expect(importsAny(`import x from 'express-session'`, n)).toBe(false);
    expect(importsAny(`import x from '@scope/express'`, n)).toBe(false);
    expect(importsAny(`import x from '@a/b/c'`, ['@a/b'])).toBe(true);
  });
  it('detects Python forms', () => {
    const n = ['six'];
    expect(importsAny('import six\n', n)).toBe(true);
    expect(importsAny('import os, six.moves as m\n', n)).toBe(true);
    expect(importsAny('from six import moves\n', n)).toBe(true);
    expect(importsAny('from six.moves import x\n', n)).toBe(true);
    expect(importsAny('from . import six\n', n)).toBe(false);
    expect(importsAny('import sixty\n', n)).toBe(false);
    expect(importsAny(`import six from 'x'`, n)).toBe(false);
  });
  it('importNames', async () => {
    expect(await importNames('npm', 'express', '/nope')).toEqual(['express']);
    expect(await importNames('pypi', 'My-Pkg.x', '/nope')).toEqual(['my_pkg_x']);
    const d = put(tmp(), { 'PyYAML-6.dist-info/top_level.txt': '_yaml\nyaml\n' });
    expect(await importNames('pypi', 'PyYAML', d)).toEqual(['_yaml', 'yaml']);
  });
});

describe('flags', () => {
  it('minified / obfuscated', () => {
    expect(analyzeFlags('a.js', 'a\nb\n')).toEqual([]);
    const min = 'var a=1;'.repeat(400);
    expect(analyzeFlags('a.js', min)).toContain('minified');
    const obf = Array.from({ length: 400 }, (_, i) => `var _0x${i.toString(16).padStart(4, '0')}=0;`).join('');
    expect(analyzeFlags('a.js', obf)).toEqual(['minified', 'obfuscated']);
  });
});

describe('lib filters + dedup', () => {
  it('filters and dedupes', async () => {
    const d = put(tmp(), {
      'package.json': '{"name":"x"}',
      'README.md': 'hi',
      'LICENSE': 'mit',
      'lib/a.js': 'a',
      'es/a.js': 'a',
      'dist/cjs/b.js': 'b',
      'dist/esm/b.js': 'b',
      'dist/esm/only.js': 'o',
      'c.js': 'c',
      'c.mjs': 'c',
      'c.d.ts': 'd',
      'c.d.mts': 'd',
      'k.js': 'k',
      'k.min.js': 'k',
      'test/t.js': 't',
      'x.js.map': '{}',
      'img.png': Buffer.from([1, 2, 3]),
      'bin.js': Buffer.from([65, 0, 66]),
      'binding.gyp': '{}',
      'big.js': 'x'.repeat(1_600_000),
      'x.dist-info/METADATA': 'Name: x',
      'x.dist-info/RECORD': 'r',
      'x.dist-info/entry_points.txt': '[console_scripts]',
      'p.pth': 'import x',
    });
    const got = [...(await readLibDir(d)).keys()].sort();
    expect(got).toEqual([
      'big.js', 'binding.gyp', 'c.d.ts', 'c.js', 'dist/cjs/b.js', 'dist/esm/only.js', 'k.js', 'lib/a.js', 'p.pth', 'package.json',
      'x.dist-info/METADATA', 'x.dist-info/entry_points.txt',
    ]);
  });
  it('dedupeBuilds standalone', () => {
    expect(dedupeBuilds(['a.js', 'a.mjs', 'e/x.d.ts', 'e/x.d.cts'])).toEqual(['a.js', 'e/x.d.ts']);
  });
});

describe('extractChangelog', () => {
  it('picks versions in range', async () => {
    const d = put(tmp(), {
      'CHANGELOG.md': '# Changelog\n\n## [2.0.0] - 2024\n### Breaking\n- gone\n\n## 1.5.0\n- feat\n\n## 1.0.0\n- init\n',
    });
    const t = (await extractChangelog(d, '1.0.0', '2.0.0'))!;
    expect(t).toContain('gone');
    expect(t).toContain('feat');
    expect(t).not.toContain('init');
    expect(await extractChangelog(d, '2.0.0', '2.0.0')).toBeNull();
  });
  it('handles express-style date lines and prereleases', async () => {
    const d = put(tmp(), {
      'History.md': '5.1.0 / 2025-03-31\n==================\n\n  * feat a\n\n5.0.0 / 2024-09-10\n==================\n\n  * breaking b\n\n5.0.0-beta.1 / 2024-01-01\n===\n  * beta c\n\n4.21.2 / 2024-12-01\n===\n  * old d\n',
    });
    const t = (await extractChangelog(d, '4.21.2', '5.1.0'))!;
    expect(t).toContain('feat a');
    expect(t).toContain('breaking b');
    expect(t).toContain('beta c');
    expect(t).not.toContain('old d');
    const d2 = put(tmp(), { 'HISTORY.md': '1.2.3 / 2020-01-01\n * x\n1.2.2 / 2019-01-01\n * y\n' });
    const t2 = (await extractChangelog(d2, '1.2.2', '1.2.3'))!;
    expect(t2).toContain('x');
    expect(t2).not.toContain('y');
  });
  it('falls back to whole file and handles missing', async () => {
    const d = put(tmp(), { 'changes.txt': 'nothing versioned here' });
    expect(await extractChangelog(d, '1.0.0', '2.0.0')).toContain('nothing versioned');
    expect(await extractChangelog(tmp(), '1.0.0', '2.0.0')).toBeNull();
  });
});

describe('pack', () => {
  const setup = () => {
    const oldDir = put(tmp(), { 'package.json': '{"name":"lib","version":"1.0.0","main":"index.js"}', 'index.js': 'old', 'same.js': 'same', 'gone.js': 'gone' });
    const newDir = put(tmp(), {
      'package.json': '{"name":"lib","version":"2.0.0","main":"index.js","scripts":{"postinstall":"node x"}}',
      'index.js': 'new', 'same.js': 'same', 'added.js': 'added', 'CHANGELOG.md': '## 2.0.0\n- big\n',
      'big.js': Array.from({ length: 30000 }, (_, i) => `var line${i} = ${i};`).join('\n'),
    });
    const dOld = put(tmp(), { 'package.json': '{"name":"d"}', 'a.js': '1', 'b.js': 'b' });
    const dNew = put(tmp(), { 'package.json': '{"name":"d"}', 'a.js': '2', 'b.js': 'b' });
    const add = put(tmp(), { 'package.json': '{"name":"n","scripts":{"install":"node-gyp rebuild"}}', 'binding.gyp': '{}', 'i.js': 'i' });
    const repo = put(tmp(), {
      '.gitignore': 'ignored.js\nsub/nested.js\n',
      'src/app.js': "const l = require('lib')\n",
      'src/other.js': 'x',
      'ignored.js': 'x',
      'package.json': '{}',
      'package-lock.json': '{}',
      'node_modules/q/index.js': 'q',
      'sub/.gitignore': 'inner.js\n',
      'sub/inner.js': 'x',
      'sub/keep.js': 'x',
      'logo.png': Buffer.from([0, 1]),
      'dist/o.js': 'x',
      'x.min.js': 'a;'.repeat(5000),
      'test/a.test.js': 'x',
    });
    return {
      target: { eco: 'npm' as const, name: 'lib', from: '1.0.0', to: '2.0.0' },
      oldDir, newDir,
      changed: [{ name: 'd', oldVersion: '1.0.0', newVersion: '2.0.0', oldDir: dOld, newDir: dNew }],
      added: [{ name: 'n', version: '1.0.0', dir: add }],
      repoDir: repo, maxTokens: 3_400_000, flags: [{ name: 'n', version: '1.0.0', flags: ['install-script'] }],
    };
  };

  it('builds sections, diffs and format', async () => {
    const ctx = await pack(setup());
    const paths = ctx.files.map((f) => f.path);
    expect(paths).toContain('old/lib/index.js');
    expect(paths).toContain('old/lib/gone.js');
    expect(paths).not.toContain('old/lib/same.js');
    expect(paths).toContain('new/lib/same.js');
    expect(paths).toContain('depold/d@1.0.0/a.js');
    expect(paths).not.toContain('depold/d@1.0.0/b.js');
    expect(paths).toContain('depnew/d@2.0.0/a.js');
    expect(paths).not.toContain('depnew/d@2.0.0/b.js');
    expect(paths).toContain('dep/n@1.0.0/binding.gyp');
    expect(paths).toContain('changelog/lib.md');
    expect(paths).toContain('meta/manifest-diff.json');
    expect(paths).toContain('repo/src/app.js');
    expect(paths).toContain('repo/sub/keep.js');
    for (const bad of ['repo/ignored.js', 'repo/sub/inner.js', 'repo/package-lock.json', 'repo/node_modules/q/index.js', 'repo/dist/o.js']) {
      expect(paths).not.toContain(bad);
    }
    expect(ctx.files.find((f) => f.path === 'repo/src/app.js')).toMatchObject({ importsTarget: true, priority: 95 });
    expect(ctx.files.find((f) => f.path === 'repo/src/other.js')).toMatchObject({ importsTarget: false, priority: 75 });
    expect(ctx.files.find((f) => f.path === 'repo/test/a.test.js')!.priority).toBe(65);
    expect(ctx.files.find((f) => f.path === 'repo/package.json')!.priority).toBe(92);
    expect(ctx.excluded.map((e) => [e.path, e.reason])).toEqual(
      expect.arrayContaining([['repo/logo.png', 'binary'], ['repo/x.min.js', 'minified']]),
    );
    for (const k of SECTION_ORDER) expect(ctx.tokensBySection[k]).toBeGreaterThanOrEqual(0);
    expect(Object.keys(ctx.tokensBySection).length).toBe(SECTION_ORDER.length);
    expect(ctx.prefix).toContain('<file path="new/lib/index.js" section="lib-new" lines="1">\n1| new\n</file>');
    expect(ctx.prefix.indexOf('section="lib-old"')).toBeLessThan(ctx.prefix.indexOf('section="lib-new"'));
    expect(ctx.prefix.indexOf('section="lib-new"')).toBeLessThan(ctx.prefix.indexOf('section="repo"'));
    const meta = JSON.parse(ctx.files.find((f) => f.section === 'meta')!.text);
    expect(meta.main.new.installHooks.postinstall).toBe('node x');
    expect(meta.addedDeps[0].summary.hasBindingGyp).toBe(true);
    expect(meta.flags[0].flags).toEqual(['install-script']);
    const big = ctx.files.find((f) => f.path === 'new/lib/big.js')!;
    expect(big.flags).toContain('truncated');
    expect(big.text).toMatch(/\n\[bumpscan: truncated \d+ tokens\]\n/);
    expect(big.text.endsWith('var line29999 = 29999;')).toBe(true);
    expect(big.lines).toBe(30000);
    expect(ctx.totalTokens).toBe(SECTION_ORDER.reduce((n, k) => n + ctx.tokensBySection[k], 0));
  });

  it('is deterministic and fullOld includes everything', async () => {
    const s = setup();
    const a = await pack(s);
    const b = await pack(s);
    expect(a.prefixHash).toBe(b.prefixHash);
    const full = await pack({ ...s, fullOld: true });
    expect(full.files.map((f) => f.path)).toContain('old/lib/same.js');
  });

  it('drops lowest priority first on budget', async () => {
    const s = setup();
    const full = await pack(s);
    const ctx = await pack({ ...s, maxTokens: full.totalTokens - 5000 });
    expect(ctx.totalTokens).toBeLessThanOrEqual(full.totalTokens - 5000);
    const budget = ctx.excluded.filter((e) => e.reason === 'budget');
    expect(budget.length).toBeGreaterThan(0);
    const paths = ctx.files.map((f) => f.path);
    expect(paths).toContain('meta/manifest-diff.json');
    expect(paths).toContain('repo/src/app.js');
    expect(estimateTokens('abcd')).toBe(2);
  });
});

describe('pack companion types', () => {
  it('packs @types as flagged depold/depnew sections in a stable order', async () => {
    const mk = (v: string) => put(tmp(), { 'package.json': JSON.stringify({ name: 'x', version: v }), 'index.js': `module.exports = ${JSON.stringify(v)}` });
    const typesOld = put(tmp(), { 'package.json': '{"name":"@types/x","version":"1.0.0"}', 'index.d.ts': 'export function h(a: string): void;\n' });
    const typesNew = put(tmp(), { 'package.json': '{"name":"@types/x","version":"2.0.0"}', 'index.d.ts': 'export function h(a: number): Promise<void>;\n' });
    const repo = put(tmp(), { 'a.ts': "import { h } from 'x';\nh('s');\n" });
    const ctx = await pack({
      target: { eco: 'npm', name: 'x', from: '1.0.0', to: '2.0.0' },
      oldDir: mk('1.0.0'), newDir: mk('2.0.0'),
      changed: [{ name: '@types/x', oldVersion: '1.0.0', newVersion: '2.0.0', oldDir: typesOld, newDir: typesNew, companion: true }],
      added: [], repoDir: repo, maxTokens: 1_000_000, flags: [],
    });
    const old = ctx.files.find((f) => f.path === 'depold/@types/x@1.0.0/index.d.ts')!;
    const nw = ctx.files.find((f) => f.path === 'depnew/@types/x@2.0.0/index.d.ts')!;
    expect(old.section).toBe('dep-changed-old');
    expect(nw.section).toBe('dep-changed-new');
    expect(nw.flags).toContain('companion-types');
    expect(ctx.prefix).toContain('companion type definitions');
    expect(ctx.prefix).toMatch(/<file path="depnew\/@types\/x@2\.0\.0\/index\.d\.ts"[^>]*flags="companion-types"/);
    const idx = (s: string) => ctx.prefix.indexOf(`SECTION ${s}:`);
    const order = SECTION_ORDER.filter((s) => idx(s) >= 0).map((s) => idx(s));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // without a companion the header carries no companion note
    const plain = await pack({
      target: { eco: 'npm', name: 'x', from: '1.0.0', to: '2.0.0' },
      oldDir: mk('1.0.0'), newDir: mk('2.0.0'), changed: [], added: [], repoDir: repo, maxTokens: 1_000_000, flags: [],
    });
    expect(plain.prefix).not.toContain('companion');
  });
});

describe('repo walk: secrets, ancestor .gitignore, priority', () => {
  const base = (repoDir: string, extra: Record<string, unknown> = {}) => ({
    target: { eco: 'npm' as const, name: 'lib', from: '1.0.0', to: '2.0.0' },
    oldDir: put(tmp(), { 'package.json': '{"name":"lib","version":"1.0.0"}', 'index.js': 'old' }),
    newDir: put(tmp(), { 'package.json': '{"name":"lib","version":"2.0.0"}', 'index.js': 'new' }),
    changed: [], added: [], repoDir, maxTokens: 3_400_000, flags: [], ...extra,
  });

  it('never packs secret files but packs templates', async () => {
    const repo = put(tmp(), {
      '.env': 'KEY=supersecret', '.env.local': 'K=1', '.env.example': 'KEY=', 'a.pem': 'x', 'SERVER.PEM': 'x',
      'id_rsa': 'x', 'id_rsa.pub': 'ssh-rsa AAA', '.npmrc': '//t', 'src/credentials.json': '{}', 'src/ok.js': 'x',
    });
    const ctx = await pack(base(repo) as any);
    const paths = ctx.files.map((f) => f.path);
    expect(paths).toContain('repo/.env.example');
    expect(paths).toContain('repo/id_rsa.pub');
    expect(paths).toContain('repo/src/ok.js');
    for (const p of ['.env', '.env.local', 'a.pem', 'SERVER.PEM', 'id_rsa', '.npmrc', 'src/credentials.json']) {
      expect(paths).not.toContain(`repo/${p}`);
      expect(ctx.excluded).toContainEqual({ path: `repo/${p}`, reason: 'secret', tokens: 0 });
    }
    expect(ctx.prefix).not.toContain('supersecret');
  });

  it('honors .gitignore files above the scanned dir up to the git root', async () => {
    const root = put(tmp(), {
      '.gitignore': 'secret.txt\nbackend/ignored/\n', '.git/HEAD': 'ref',
      'backend/secret.txt': 'x', 'backend/ignored/a.py': 'x', 'backend/keep.py': 'x', 'backend/sub/secret.txt': 'x',
    });
    const ctx = await pack(base(path.join(root, 'backend')) as any);
    const paths = ctx.files.map((f) => f.path);
    expect(paths).toContain('repo/keep.py');
    expect(paths).not.toContain('repo/secret.txt');
    expect(paths).not.toContain('repo/ignored/a.py');
    expect(paths).not.toContain('repo/sub/secret.txt');
  });

  it('trims dependency files before non-importing repo files', async () => {
    const repo = put(tmp(), { 'src/mine.js': 'x'.repeat(300) });
    const dOld = put(tmp(), { 'package.json': '{"name":"d"}', 'a.js': 'a'.repeat(30000) });
    const dNew = put(tmp(), { 'package.json': '{"name":"d"}', 'a.js': 'b'.repeat(30000) });
    const s = base(repo, { changed: [{ name: 'd', oldVersion: '1.0.0', newVersion: '2.0.0', oldDir: dOld, newDir: dNew }] });
    const full = await pack(s as any);
    const ctx = await pack({ ...s, maxTokens: full.totalTokens - 2000 } as any);
    expect(ctx.files.map((f) => f.path)).toContain('repo/src/mine.js');
    expect(ctx.excluded.some((e) => e.reason === 'budget' && e.path.startsWith('dep'))).toBe(true);
  });
});
