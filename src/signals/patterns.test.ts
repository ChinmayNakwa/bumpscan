import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { patternProducer, patternSignals } from './patterns.js';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'patterns-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(dir: 'old' | 'new', files: Record<string, string>): Promise<string> {
  const base = path.join(root, dir);
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(base, rel)), { recursive: true });
    await writeFile(path.join(base, rel), content);
  }
  return base;
}

const run = (newDir: string, oldDir?: string) =>
  patternSignals({ pkg: 'p', version: '2.0.0', oldDir, newDir, pathPrefix: 'new/p/' });

const CASES: Record<string, string> = {
  'npmrc-read': "const t = fs.readFileSync(path.join(os.homedir(), '.npmrc'), 'utf8');",
  'ci-token-read': 'const t = process.env.NPM_TOKEN;',
  'npm-publish-api': "execSync('npm publish --access public');",
  'secret-scanner-download': "const url = 'https://github.com/trufflesecurity/trufflehog/releases';",
  'wallet-hook': 'window.ethereum.request({ method: "eth_sendTransaction" });',
  'crypto-address-regex': 'const re = /0x[a-fA-F0-9]{40}/g;',
  'exec-base64': "eval(Buffer.from(blob, 'base64').toString());",
  'gh-workflow-write': "fs.writeFileSync('.github/workflows/x.yml', y);",
};

describe('patternSignals', () => {
  for (const [id, line] of Object.entries(CASES)) {
    it(`detects ${id} in a first release`, async () => {
      const dir = await put('new', { 'index.js': `${line}\n` });
      const sigs = await run(dir);
      expect(sigs.map((s) => s.id)).toEqual([id]);
      expect(sigs[0]).toMatchObject({ kind: 'code-pattern', level: 'review', package: 'p', version: '2.0.0' });
      expect(sigs[0].evidence?.[0]).toMatchObject({ path: 'new/p/index.js', line: 1 });
    });
  }

  it('detects fetch/XHR override', async () => {
    const dir = await put('new', { 'a.js': 'XMLHttpRequest.prototype.send = function () {};\nwindow.fetch = hook;\n' });
    const sigs = await run(dir);
    expect(sigs).toHaveLength(1);
    expect(sigs[0].evidence).toHaveLength(2);
  });

  it('detects a new minified blob', async () => {
    const dir = await put('new', { 'dist/bundle.js': 'a=1;'.repeat(40_000) });
    const sigs = await run(dir);
    expect(sigs.map((s) => s.id)).toEqual(['new-minified-blob']);
  });

  it('ignores a minified blob that existed before', async () => {
    const blob = 'a=1;'.repeat(40_000);
    const o = await put('old', { 'dist/bundle.js': blob });
    const n = await put('new', { 'dist/bundle.js': blob + 'b=2;' });
    expect(await run(n, o)).toEqual([]);
  });

  it('ignores a match unchanged between old and new', async () => {
    const o = await put('old', { 'index.js': CASES['ci-token-read'] + '\n' });
    const n = await put('new', { 'index.js': CASES['ci-token-read'] + '\nmodule.exports = 1;\n' });
    expect(await run(n, o)).toEqual([]);
  });

  it('counts a match in a new file even when the old version matched elsewhere', async () => {
    const o = await put('old', { 'a.js': CASES['ci-token-read'] + '\n' });
    const n = await put('new', { 'a.js': CASES['ci-token-read'] + '\n', 'b.js': CASES['ci-token-read'] + '\n' });
    const sigs = await run(n, o);
    expect(sigs).toHaveLength(1);
    expect(sigs[0].evidence?.map((e) => e.path)).toEqual(['new/p/b.js']);
  });

  it('escalates to block with a new install hook', async () => {
    const o = await put('old', { 'package.json': '{"scripts":{"test":"x"}}', 'index.js': '1\n' });
    const n = await put('new', {
      'package.json': '{"scripts":{"postinstall":"node setup.js"}}',
      'setup.js': CASES['npmrc-read'] + '\n',
    });
    const sigs = await run(n, o);
    expect(sigs.every((s) => s.level === 'block')).toBe(true);
    expect(sigs.map((s) => s.id)).toContain('install-hook-escalation');
    expect(sigs.at(-1)?.title).toContain('Shai-Hulud');
  });

  it('does not escalate when the install hook already existed', async () => {
    const pj = '{"scripts":{"postinstall":"node setup.js"}}';
    const o = await put('old', { 'package.json': pj });
    const n = await put('new', { 'package.json': pj, 'setup.js': CASES['npmrc-read'] + '\n' });
    const sigs = await run(n, o);
    expect(sigs.map((s) => s.level)).toEqual(['review']);
  });

  it('install hook alone does not fire', async () => {
    const n = await put('new', { 'package.json': '{"scripts":{"postinstall":"node setup.js"}}' });
    expect(await run(n)).toEqual([]);
  });

  it('is quiet on a benign package', async () => {
    const n = await put('new', {
      'index.js': "const dev = process.env.NODE_ENV !== 'production';\nconst r = await fetch(url);\n// reads .npmrc docs\n",
      'README.md': 'trufflehog window.ethereum',
      'node_modules/x/index.js': CASES['npmrc-read'],
    });
    expect(await run(n)).toEqual([]);
  });

  it('patternProducer maps ctx to input', async () => {
    const n = await put('new', { 'index.js': CASES['ci-token-read'] + '\n' });
    const sigs = await patternProducer({ eco: 'npm', target: { name: 'chalkk', to: '5.3.1' }, newDir: n });
    expect(sigs[0].evidence?.[0].path).toBe('new/chalkk/index.js');
    expect(sigs[0].version).toBe('5.3.1');
  });
});
