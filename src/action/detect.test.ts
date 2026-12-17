import { describe, expect, it } from 'vitest';
import { detectChangesFromFiles, detectFromFiles, parseRequirements, parseTomlPackages, rankAndCap } from './detect.js';

const lock = (v: Record<string, string>) =>
  JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { name: 'app' },
      ...Object.fromEntries(Object.entries(v).map(([n, ver]) => [`node_modules/${n}`, { version: ver }])),
      'node_modules/zod/node_modules/inner': { version: '1.0.0' },
    },
  });
const pkg = (deps: Record<string, string>) => JSON.stringify({ name: 'app', dependencies: deps });

describe('detect', () => {
  it('npm lock v3: only top-level deps', () => {
    const base = { 'package.json': pkg({ express: '^4' }), 'package-lock.json': lock({ express: '4.21.2', qs: '6.0.0' }) };
    const head = { 'package.json': pkg({ express: '^5' }), 'package-lock.json': lock({ express: '5.1.0', qs: '6.1.0' }) };
    expect(detectFromFiles(base, head)).toEqual([{ eco: 'npm', name: 'express', from: '4.21.2', to: '5.1.0' }]);
  });

  it('package.json only: range changes', () => {
    const specs = detectFromFiles({ 'package.json': pkg({ zod: '^3.22.0' }) }, { 'package.json': pkg({ zod: '^4.0.0' }) });
    expect(specs).toEqual([{ eco: 'npm', name: 'zod', from: '^3.22.0', to: '^4.0.0' }]);
  });

  it('requirements.txt pins', () => {
    const base = { 'requirements.txt': 'openai==0.28.1  # sdk\nRequests[security]==2.0.0 ; python_version>"3"\n-r other.txt\n' };
    const head = { 'requirements.txt': 'openai==1.3.0\nrequests==2.0.0\n' };
    expect(detectFromFiles(base, head)).toEqual([{ eco: 'pypi', name: 'openai', from: '0.28.1', to: '1.3.0' }]);
    expect(parseRequirements('Foo_Bar==1.0')).toEqual(new Map([['foo-bar', '1.0']]));
  });

  it('uv.lock and poetry.lock', () => {
    const t = (n: string, v: string) => `[[package]]\nname = "${n}"\nversion = "${v}"\nsource = { registry = "x" }\n\n`;
    const base = { 'uv.lock': t('httpx', '0.26.0') + t('idna', '3.0'), 'pyproject.toml': 'dependencies = ["httpx>=0.26"]' };
    const head = { 'uv.lock': t('httpx', '0.28.0') + t('idna', '3.7'), 'pyproject.toml': 'dependencies = ["httpx>=0.26"]' };
    expect(detectFromFiles(base, head)).toEqual([{ eco: 'pypi', name: 'httpx', from: '0.26.0', to: '0.28.0' }]);
    expect(parseTomlPackages(t('a', '1') + t('b', '2')).size).toBe(2);
    const p = { 'poetry.lock': t('rich', '13.0.0') };
    expect(detectFromFiles(p, { 'poetry.lock': t('rich', '14.0.0') })).toHaveLength(1);
  });

  it('grouped PR: caps at 5, biggest jump first', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const bd = Object.fromEntries(names.map((n) => [n, '1.0.0']));
    const hd = Object.fromEntries(names.map((n, i) => [n, i === 6 ? '3.0.0' : i === 0 ? '1.0.1' : `1.${i}.0`]));
    const specs = detectFromFiles(
      { 'package.json': pkg(bd), 'package-lock.json': lock(bd) },
      { 'package.json': pkg(bd), 'package-lock.json': lock(hd) },
    );
    expect(specs).toHaveLength(5);
    expect(specs[0].name).toBe('g');
    expect(specs.map((s) => s.name)).not.toContain('a');
  });

  it('nothing bumped', () => {
    const f = { 'package.json': pkg({ a: '1' }), 'package-lock.json': lock({ a: '1.0.0' }) };
    expect(detectFromFiles(f, f)).toEqual([]);
    expect(rankAndCap([])).toEqual([]);
  });
});

describe('detectChangesFromFiles', () => {
  const pk = (o: object) => JSON.stringify({ name: 'app', ...o });
  it('new npm dep: locked version, else range, else latest; skips non-registry specs', () => {
    const base = { 'package.json': pk({ dependencies: { a: '1' } }) };
    const head = {
      'package.json': pk({
        dependencies: { a: '1', 'left-pad': '^1.3.0', local: 'file:../x', gitdep: 'github:o/r', star: '*' },
        devDependencies: { zod: '^3' },
      }),
      'package-lock.json': lock({ a: '1.0.0', zod: '3.22.4' }),
    };
    const { upgrades, adds } = detectChangesFromFiles(base, head);
    expect(upgrades).toEqual([]);
    expect(adds).toEqual([
      { eco: 'npm', name: 'left-pad', version: '^1.3.0' },
      { eco: 'npm', name: 'star', version: 'latest' },
      { eco: 'npm', name: 'zod', version: '3.22.4' },
    ]);
  });

  it('dev -> prod move is not an add; add and bump are independent', () => {
    const base = { 'package.json': pk({ devDependencies: { zod: '^3' }, dependencies: { a: '1' } }), 'package-lock.json': lock({ zod: '3.0.0', a: '1.0.0' }) };
    const head = {
      'package.json': pk({ dependencies: { zod: '^3', a: '2', b: '1' } }),
      'package-lock.json': lock({ zod: '3.0.0', a: '2.0.0', b: '1.0.0' }),
    };
    const { upgrades, adds } = detectChangesFromFiles(base, head);
    expect(adds).toEqual([{ eco: 'npm', name: 'b', version: '1.0.0' }]);
    expect(upgrades).toEqual([{ eco: 'npm', name: 'a', from: '1.0.0', to: '2.0.0' }]);
  });

  it('pypi adds from pyproject, requirements and uv.lock; moves between files are not adds', () => {
    const t = (n: string, v: string) => `[[package]]\nname = "${n}"\nversion = "${v}"\nsource = { registry = "x" }\n\n`;
    const root = (deps: string[]) =>
      `[[package]]\nname = "app"\nversion = "0"\nsource = { virtual = "." }\ndependencies = [${deps.map((d) => `{ name = "${d}" }`).join(', ')}]\n\n`;
    const base = { 'requirements.txt': 'requests==2.0.0\n', 'pyproject.toml': '[project]\ndependencies = ["httpx"]\n' };
    const head = {
      'requirements.txt': 'Requests==2.0.0\nrich==13.0.0\n',
      'pyproject.toml': '[project]\ndependencies = ["httpx>=0.26", "Pydantic>=2", "requests"]\n',
      'uv.lock': root(['httpx', 'pydantic', 'tqdm']) + t('pydantic', '2.9.0') + t('tqdm', '4.66.0'),
    };
    const { adds } = detectChangesFromFiles(base, head);
    expect(adds).toEqual([
      { eco: 'pypi', name: 'pydantic', version: '2.9.0' },
      { eco: 'pypi', name: 'rich', version: '13.0.0' },
      { eco: 'pypi', name: 'tqdm', version: '4.66.0' },
    ]);
  });

  it('cap spans both lists, adds first', () => {
    const bd = { a: '1', b: '1', c: '1' };
    const base = { 'package.json': pk({ dependencies: bd }), 'package-lock.json': lock({ a: '1.0.0', b: '1.0.0', c: '1.0.0' }) };
    const head = {
      'package.json': pk({ dependencies: { ...bd, x: '1', y: '1' } }),
      'package-lock.json': lock({ a: '2.0.0', b: '2.0.0', c: '2.0.0', x: '1.0.0', y: '1.0.0' }),
    };
    const r = detectChangesFromFiles(base, head, 3);
    expect(r.adds.map((a) => a.name)).toEqual(['x', 'y']);
    expect(r.upgrades).toHaveLength(1);
    expect(detectChangesFromFiles(base, head, 1)).toMatchObject({ adds: [{ name: 'x' }], upgrades: [] });
    expect(detectFromFiles(base, head)).toHaveLength(3);
  });

  it('nothing new', () => {
    const f = { 'package.json': pk({ dependencies: { a: '1' } }) };
    expect(detectChangesFromFiles(f, f)).toEqual({ upgrades: [], adds: [] });
  });
});
