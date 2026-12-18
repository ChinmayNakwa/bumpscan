import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectOutdated, formatOutdated, scanCommand, type LatestLookup } from './outdated.js';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bumpscan-outdated-'));
  dirs.push(d);
  return d;
}
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function put(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const table = (m: Record<string, string>): LatestLookup => async (_e, n) => {
  if (!(n in m)) throw new Error('offline');
  return m[n];
};

function npmProject(): string {
  const d = tmp();
  put(path.join(d, 'package.json'), JSON.stringify({ dependencies: { express: '^4.18.0', zed: '^1.0.0', alpha: '^1.0.0', lonely: '^1.0.0' }, devDependencies: { vitest: '^1.0.0', same: '^2.0.0', flaky: '^1.0.0' } }));
  for (const [n, v] of Object.entries({ express: '4.21.2', zed: '1.2.0', alpha: '1.2.3', vitest: '1.0.0', same: '2.0.0', flaky: '1.0.0' })) {
    put(path.join(d, 'node_modules', n, 'package.json'), JSON.stringify({ name: n, version: v }));
  }
  return d;
}

describe('outdated npm', () => {
  it('classifies, sorts, marks dev, handles unknown, up to date and failed lookups', async () => {
    const d = npmProject();
    const r = await collectOutdated(d, { lookup: table({ express: '5.1.0', zed: '1.3.0', alpha: '1.2.4', vitest: '2.0.0', same: '2.0.0', lonely: '9.0.0' }) });
    expect(r.total).toBe(7);
    expect(r.rows.map((x) => [x.name, x.jump])).toEqual([['express', 'major'], ['vitest', 'major'], ['zed', 'minor'], ['alpha', 'patch']]);
    expect(r.rows.find((x) => x.name === 'vitest')!.dev).toBe(true);
    expect(r.rows[0].command).toBe('bumpscan scan express@4.21.2..5.1.0');
    expect(r.upToDate).toBe(1);
    expect(r.unknownCurrent).toEqual([{ eco: 'npm', name: 'lonely' }]);
    expect(r.failed.map((f) => f.name)).toEqual(['flaky']);
    const text = formatOutdated(r, false);
    expect(text).toContain('[bumpscan] 7 direct dependencies, 4 have newer releases');
    expect(text).toMatch(/flaky\s+1\.0\.0\s+\?/);
    expect(text).toContain('current version unknown: lonely (install it or pin with ==)');
    expect(text).toContain('up to date: 1');
  });

  it('adds --repo to commands only when not "."', () => {
    expect(scanCommand('npm', 'a', '1.0.0', '2.0.0', '.')).toBe('bumpscan scan a@1.0.0..2.0.0');
    expect(scanCommand('npm', 'a', '1.0.0', '2.0.0', 'sub/dir')).toBe('bumpscan scan a@1.0.0..2.0.0 --repo sub/dir');
  });

  it('errors without a manifest', async () => {
    await expect(collectOutdated(tmp(), { lookup: table({}) })).rejects.toThrow(/no package\.json, requirements\*\.txt or pyproject\.toml/);
  });

  it('json rows have the documented shape', async () => {
    const r = await collectOutdated(npmProject(), { lookup: table({ express: '5.1.0' }) });
    expect(Object.keys(r.rows[0]).sort()).toEqual(['command', 'current', 'dev', 'eco', 'jump', 'latest', 'name']);
  });
});

describe('outdated pypi', () => {
  it('uses pins and the venv, leaves bare ranges unknown, prefixes commands', async () => {
    const d = tmp();
    put(path.join(d, 'requirements.txt'), 'requests==2.31.0\npandas>=2.0.0\nnumpy>=1.0\n');
    put(path.join(d, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
    put(path.join(d, '.venv', 'lib', 'python3.12', 'site-packages', 'numpy-1.26.4.dist-info', 'METADATA'), 'Name: numpy\nVersion: 1.26.4\n');
    const r = await collectOutdated(d, { lookup: table({ requests: '2.32.3', pandas: '3.0.1', numpy: '1.26.9' }) });
    expect(r.rows.map((x) => [x.name, x.jump, x.command])).toEqual([
      ['requests', 'minor', 'bumpscan scan pypi:requests@2.31.0..2.32.3'],
      ['numpy', 'patch', 'bumpscan scan pypi:numpy@1.26.4..1.26.9'],
    ]);
    expect(r.unknownCurrent).toEqual([{ eco: 'pypi', name: 'pandas' }]);
  });

  it('groups both ecosystems when both manifests exist', async () => {
    const d = npmProject();
    put(path.join(d, 'requirements.txt'), 'requests==2.0.0\n');
    const r = await collectOutdated(d, { lookup: table({ requests: '3.0.0', express: '5.0.0' }) });
    expect(new Set(r.rows.map((x) => x.eco))).toEqual(new Set(['npm', 'pypi']));
    expect(formatOutdated(r, true)).toContain('pypi:requests');
    const only = await collectOutdated(d, { eco: 'pypi', lookup: table({ requests: '3.0.0' }) });
    expect(only.total).toBe(1);
  });
});
