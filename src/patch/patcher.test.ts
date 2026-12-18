import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { label: string; task: string }[] = [];
let responses: string[] = [];
vi.mock('../llm/savant.js', () => ({
  callSavant: vi.fn(async (a: { label: string; task: string }) => {
    calls.push({ label: a.label, task: a.task });
    const diff = responses[Math.min(calls.length - 1, responses.length - 1)];
    return { data: { diff, notes: 'n' }, usage: {}, latencyMs: 0 };
  }),
}));

const { makePatch } = await import('./patcher.js');

let repo: string;
let pkgDir: string;
const ctx = { prefix: 'P', prefixHash: 'h' } as any;
const target = { eco: 'npm', name: 'foo', from: '1.0.0', to: '2.0.0' };

const mkDiff = (file: string, oldLine: string, newLine: string) =>
  `--- a/${file}\n+++ b/${file}\n@@ -1,1 +1,1 @@\n-${oldLine}\n+${newLine}\n`;

beforeEach(async () => {
  calls.length = 0;
  repo = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-patch-test-'));
  pkgDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-patch-pkg-'));
  await fs.writeFile(path.join(repo, 'a.js'), "const x = 'old';\n");
});
afterEach(async () => {
  await fs.rm(repo, { recursive: true, force: true });
  await fs.rm(pkgDir, { recursive: true, force: true });
});

const base = () => ({ target, breaks: [], ctx, repoDir: repo, newPkgDir: pkgDir, typecheck: false });

describe('makePatch', () => {
  it('good diff applies in a temp copy and leaves the real repo untouched', async () => {
    responses = [mkDiff('a.js', "const x = 'old';", "const x = 'new';")];
    const r = await makePatch(base());
    expect(r.applies).toBe(true);
    expect(calls).toHaveLength(1);
    expect(await fs.readFile(path.join(repo, 'a.js'), 'utf8')).toBe("const x = 'old';\n");
    expect((await fs.readdir(repo)).sort()).toEqual(['a.js']);
  });

  it('bad diff retries with previous errors and ends applies:false after max retries', async () => {
    responses = [mkDiff('a.js', "const x = 'WRONG';", "const x = 'new';")];
    const r = await makePatch(base());
    expect(r.applies).toBe(false);
    expect(calls).toHaveLength(3);
    expect(calls[0].task).not.toContain('git apply --check failed');
    expect(calls[1].task).toContain('git apply --check failed');
    expect(calls.map((c) => c.label)).toEqual(['patch', 'patch-retry1', 'patch-retry2']);
    expect(await fs.readFile(path.join(repo, 'a.js'), 'utf8')).toBe("const x = 'old';\n");
  });

  it('recovers when a retry fixes the diff', async () => {
    responses = [mkDiff('a.js', 'nope', 'x'), mkDiff('a.js', "const x = 'old';", "const x = 'new';")];
    const r = await makePatch(base());
    expect(r.applies).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it('typecheck catches a type error and retries', async () => {
    await fs.writeFile(path.join(repo, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: 'es2022', module: 'esnext', moduleResolution: 'bundler', types: [] }, include: ['*.ts'] }));
    await fs.writeFile(path.join(repo, 'b.ts'), 'export const n: number = 1;\n');
    await fs.mkdir(path.join(repo, 'node_modules', '.bin'), { recursive: true });
    if (process.platform === 'win32') {
      // npm's .cmd shims resolve paths relative to their own folder, so write one that points at the real tsc.
      const real = path.resolve('node_modules/typescript/bin/tsc');
      await fs.writeFile(path.join(repo, 'node_modules', '.bin', 'tsc.cmd'), `@node "${real}" %*\r\n`);
    } else {
      await fs.symlink(path.resolve('node_modules/.bin/tsc'), path.join(repo, 'node_modules', '.bin', 'tsc'));
    }
    responses = [
      mkDiff('b.ts', 'export const n: number = 1;', "export const n: number = 'one';"),
      mkDiff('b.ts', 'export const n: number = 1;', 'export const n: number = 2;'),
    ];
    const r = await makePatch({ ...base(), typecheck: true });
    expect(calls).toHaveLength(2);
    expect(calls[1].task).toContain('tsc --noEmit failed');
    expect(r.typecheck).toBe('pass');
    expect(r.applies).toBe(true);
    expect(await fs.readFile(path.join(repo, 'b.ts'), 'utf8')).toBe('export const n: number = 1;\n');
  });
});
