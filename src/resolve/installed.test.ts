import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installedVersion } from './installed.js';
import { parsePyprojectDeps } from './lockfiles.js';

const dirs: string[] = [];
function repo(files: Record<string, string>): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bumpscan-inst-'));
  dirs.push(d);
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(d, f), t);
  return d;
}
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const pkg = (o: object) => JSON.stringify({ name: 'app', ...o });

describe('installedVersion npm', () => {
  it('package-lock v3 wins over the declared range', async () => {
    const d = repo({
      'package.json': pkg({ dependencies: { express: '^4.18.0' } }),
      'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/express': { version: '4.21.2' } } }),
    });
    expect(await installedVersion('npm', 'express', d)).toBe('4.21.2');
  });
  it('package-lock v1', async () => {
    const d = repo({
      'package.json': pkg({ devDependencies: { zod: '^3' } }),
      'package-lock.json': JSON.stringify({ lockfileVersion: 1, dependencies: { zod: { version: '3.22.4' } } }),
    });
    expect(await installedVersion('npm', 'zod', d)).toBe('3.22.4');
  });
  it('falls back to the package.json range', async () => {
    const d = repo({ 'package.json': pkg({ optionalDependencies: { fsevents: '~2.3.0' } }) });
    expect(await installedVersion('npm', 'fsevents', d)).toBe('~2.3.0');
  });
  it('pnpm-lock and yarn.lock', async () => {
    const p = repo({
      'package.json': pkg({ dependencies: { '@scope/pkg': '^1' } }),
      'pnpm-lock.yaml': "importers:\n  .:\n    dependencies:\n      '@scope/pkg':\n        specifier: ^1\n        version: 1.4.2(react@18.0.0)\n",
    });
    expect(await installedVersion('npm', '@scope/pkg', p)).toBe('1.4.2');
    const y = repo({
      'package.json': pkg({ dependencies: { lodash: '^4' } }),
      'yarn.lock': '# yarn lockfile v1\n\nlodash@^4.17.0, lodash@^4.17.21:\n  version "4.17.21"\n  resolved "x"\n',
    });
    expect(await installedVersion('npm', 'lodash', y)).toBe('4.17.21');
  });
  it('undefined when absent or only transitive', async () => {
    const d = repo({
      'package.json': pkg({ dependencies: { a: '1' } }),
      'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/qs': { version: '6.0.0' } } }),
    });
    expect(await installedVersion('npm', 'qs', d)).toBeUndefined();
    expect(await installedVersion('npm', 'nope', d)).toBeUndefined();
    expect(await installedVersion('npm', 'a', repo({}))).toBeUndefined();
  });
});

describe('installedVersion pypi', () => {
  const lock = (n: string, v: string) => `[[package]]\nname = "${n}"\nversion = "${v}"\n\n`;
  it('uv.lock for a direct dependency, ignores transitive', async () => {
    const d = repo({
      'pyproject.toml': '[project]\nname = "x"\ndependencies = [\n  "httpx[http2]>=0.26",\n  "Foo_Bar==1.0",\n]\n',
      'uv.lock': lock('httpx', '0.28.0') + lock('idna', '3.7'),
    });
    expect(await installedVersion('pypi', 'HTTPX', d)).toBe('0.28.0');
    expect(await installedVersion('pypi', 'foo.bar', d)).toBe('1.0');
    expect(await installedVersion('pypi', 'idna', d)).toBeUndefined();
  });
  it('requirements pins, then pyproject specifier', async () => {
    const d = repo({
      'requirements-dev.txt': 'pytest==8.0.0 # c\n-r base.txt\nrich>=13\n',
      'pyproject.toml': '[project]\ndependencies = ["requests>=2.30,<3"]\n',
    });
    expect(await installedVersion('pypi', 'pytest', d)).toBe('8.0.0');
    expect(await installedVersion('pypi', 'rich', d)).toBe('>=13');
    expect(await installedVersion('pypi', 'requests', d)).toBe('>=2.30,<3');
  });
  it('poetry.lock and poetry tables', async () => {
    const d = repo({
      'pyproject.toml': '[tool.poetry.dependencies]\npython = "^3.11"\nrich = "^13.0"\nhttpx = { version = "^0.26", extras = ["x"] }\n',
      'poetry.lock': lock('rich', '13.7.1'),
    });
    expect(await installedVersion('pypi', 'rich', d)).toBe('13.7.1');
    expect(await installedVersion('pypi', 'httpx', d)).toBe('^0.26');
    expect(await installedVersion('pypi', 'python', d)).toBeUndefined();
  });
  it('parsePyprojectDeps covers optional groups', () => {
    const m = parsePyprojectDeps('[project.optional-dependencies]\ndev = ["pytest==8", "ruff"]\n[dependency-groups]\ndocs = ["mkdocs>=1"]\n');
    expect([...m]).toEqual([['pytest', '8'], ['ruff', ''], ['mkdocs', '>=1']]);
  });
});

describe('parsePyprojectDeps array tables', () => {
  it('does not read [[tool.poetry.source]] keys as dependencies', () => {
    const m = parsePyprojectDeps('[tool.poetry.dependencies]\nrequests = "^2"\n[[tool.poetry.source]]\nname = "foo"\nurl = "https://x"\npriority = "primary"\n');
    expect([...m]).toEqual([['requests', '^2']]);
  });
  it('does not read [[tool.mypy.overrides]] after dependency-groups', () => {
    const m = parsePyprojectDeps('[dependency-groups]\ndev = ["pytest"]\n[[tool.mypy.overrides]]\nmodule = ["foo.*"]\n');
    expect([...m]).toEqual([['pytest', '']]);
  });
});
