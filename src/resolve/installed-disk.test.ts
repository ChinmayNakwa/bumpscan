import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installedOnDisk, installedWithFallback } from './installed.js';
import { EXACT } from './shortcut.js';

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bumpscan-disk-'));
  dirs.push(d);
  return d;
}
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function put(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function venv(root: string, name: string, layout: 'win' | 'posix', dist: string, version: string, metaVersion = version) {
  put(path.join(root, name, 'pyvenv.cfg'), 'home = /usr/bin\n');
  const sp = layout === 'win' ? path.join(root, name, 'Lib', 'site-packages') : path.join(root, name, 'lib', 'python3.12', 'site-packages');
  put(path.join(sp, `${dist}-${version}.dist-info`, 'METADATA'), `Metadata-Version: 2.1\nName: x\nVersion: ${metaVersion}\n`);
}

describe('installedOnDisk pypi', () => {
  it('reads a Windows-layout venv', async () => {
    const d = tmp();
    venv(d, '.venv', 'win', 'pandas', '2.2.3');
    expect(await installedOnDisk('pypi', 'pandas', d)).toEqual({ version: '2.2.3', source: '.venv' });
  });
  it('reads a POSIX-layout venv', async () => {
    const d = tmp();
    venv(d, 'venv', 'posix', 'pandas', '2.2.3');
    expect((await installedOnDisk('pypi', 'Pandas', d))?.version).toBe('2.2.3');
  });
  it('normalizes names (langchain-google-genai -> langchain_google_genai)', async () => {
    const d = tmp();
    venv(d, '.venv', 'posix', 'langchain_google_genai', '4.2.7');
    expect((await installedOnDisk('pypi', 'langchain-google-genai', d))?.version).toBe('4.2.7');
    expect((await installedOnDisk('pypi', 'Langchain.Google_Genai', d))?.version).toBe('4.2.7');
  });
  it('prefers METADATA over the directory name', async () => {
    const d = tmp();
    venv(d, '.venv', 'posix', 'pandas', '2.2.3', '2.2.3.post1');
    expect((await installedOnDisk('pypi', 'pandas', d))?.version).toBe('2.2.3.post1');
  });
  it('finds a venv in an ancestor up to the git root, not beyond', async () => {
    const d = tmp();
    venv(d, '.venv', 'posix', 'pandas', '1.0.0'); // above the git root: must be ignored
    const root = path.join(d, 'proj');
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    const sub = path.join(root, 'services', 'api');
    fs.mkdirSync(sub, { recursive: true });
    expect(await installedOnDisk('pypi', 'pandas', sub)).toBeUndefined();
    venv(root, '.venv', 'win', 'pandas', '2.2.3');
    expect((await installedOnDisk('pypi', 'pandas', sub))?.version).toBe('2.2.3');
  });
  it('ignores a folder without pyvenv.cfg and an absent package', async () => {
    const d = tmp();
    venv(d, '.venv', 'posix', 'numpy', '2.0.0');
    expect(await installedOnDisk('pypi', 'pandas', d)).toBeUndefined();
  });
});

describe('installedOnDisk npm', () => {
  it('reads node_modules, including scoped names', async () => {
    const d = tmp();
    put(path.join(d, 'node_modules', 'express', 'package.json'), JSON.stringify({ version: '4.21.2' }));
    put(path.join(d, 'node_modules', '@types', 'node', 'package.json'), JSON.stringify({ version: '22.1.0' }));
    expect((await installedOnDisk('npm', 'express', d))?.version).toBe('4.21.2');
    expect(await installedOnDisk('npm', '@types/node', d)).toEqual({ version: '22.1.0', source: 'node_modules' });
    expect(await installedOnDisk('npm', 'left-pad', d)).toBeUndefined();
  });
});

describe('fallback ordering helper', () => {
  it('EXACT accepts pins and rejects specifiers', () => {
    expect(EXACT.test('2.2.3')).toBe(true);
    expect(EXACT.test('>=2.2.0')).toBe(false);
    expect(EXACT.test('latest')).toBe(false);
    expect(EXACT.test('^4.18.0')).toBe(false);
  });
});

describe('installedWithFallback', () => {
  it('>= requirement falls back to the venv', async () => {
    const d = tmp();
    put(path.join(d, 'requirements.txt'), 'pandas>=2.2.0\n');
    venv(d, '.venv', 'posix', 'pandas', '2.2.3');
    expect(await installedWithFallback('pypi', 'pandas', d)).toEqual({ version: '2.2.3', source: '.venv' });
  });
  it('an exact == pin wins over the venv', async () => {
    const d = tmp();
    put(path.join(d, 'requirements.txt'), 'pandas==2.1.0\n');
    venv(d, '.venv', 'posix', 'pandas', '2.2.3');
    expect(await installedWithFallback('pypi', 'pandas', d)).toEqual({ version: '2.1.0' });
  });
  it('keeps the declared range when nothing is installed', async () => {
    const d = tmp();
    put(path.join(d, 'requirements.txt'), 'pandas>=2.2.0\n');
    expect((await installedWithFallback('pypi', 'pandas', d))?.source).toBeUndefined();
  });
  it('npm range falls back to node_modules', async () => {
    const d = tmp();
    put(path.join(d, 'package.json'), JSON.stringify({ dependencies: { express: '^4.18.0' } }));
    put(path.join(d, 'node_modules', 'express', 'package.json'), JSON.stringify({ version: '4.21.2' }));
    expect(await installedWithFallback('npm', 'express', d)).toEqual({ version: '4.21.2', source: 'node_modules' });
  });
});
