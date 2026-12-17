import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let prev: string | undefined;
let pkgDir: string;
vi.mock('./resolve/npm.js', () => ({
  resolveNpmVersion: async (_n: string, v: string) => (v === 'latest' ? '1.0.0' : v),
  resolveNpmTree: async (name: string, version: string) => {
    const root = { eco: 'npm', name, version };
    const dep = { eco: 'npm', name: 'tiny-dep', version: '0.1.0' };
    return { root, pkgs: new Map([[`${name}@${version}`, root], ['tiny-dep@0.1.0', dep]]), notes: [] };
  },
  npmFlags: async (name: string, version: string) => ({ name, version, flags: name === 'expres' ? ['postinstall-script'] : [] }),
  packument: async () => ({}),
}));
vi.mock('./resolve/previous.js', () => ({ previousRelease: async () => prev }));
vi.mock('./fetch/fetcher.js', () => ({ fetchPkg: async () => pkgDir }));

import { scanAdd } from './add.js';

const saved = { ...process.env };
let server: http.Server;
let tasks: string[];
beforeEach(async () => {
  tasks = [];
  pkgDir = await mkdtemp(path.join(os.tmpdir(), 'bs-add-pkg-'));
  await mkdir(path.join(pkgDir, 'lib'));
  await writeFile(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'expres', version: '1.0.0', main: 'lib/index.js' }));
  await writeFile(path.join(pkgDir, 'lib/index.js'), 'module.exports = () => 1;\n');
  server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      tasks.push(JSON.parse(b).input[0].content[1].text);
      const ev = (e: any) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(ev({ type: 'response.output_text.delta', delta: JSON.stringify({ summary: 'ok', findings: [] }) }));
      res.end(ev({ type: 'response.completed', response: { usage: { input_tokens: 100, output_tokens: 5 } } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.SUBQ_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  process.env.SUBQ_API_KEY = 'k';
  process.env.BUMPSCAN_RECORDINGS = await mkdtemp(path.join(os.tmpdir(), 'bs-add-rec-'));
  delete process.env.BUMPSCAN_LLM;
  delete process.env.BUMPSCAN_API;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  process.env = { ...saved };
});

describe('scanAdd (mocked registry)', () => {
  it('first release: empty baseline, first-release + typosquat flags, BLOCK, behavior call only', async () => {
    prev = undefined;
    const { report } = await scanAdd({ spec: { eco: 'npm', name: 'expres', version: 'latest' } });
    expect(report.mode).toBe('add');
    expect(report.target).toMatchObject({ name: 'expres', from: '', to: '1.0.0' });
    expect(report.calls.map((c) => c.label)).toEqual(['behavior']);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toContain('first published release');
    expect(report.deps.added.map((d) => d.name)).toEqual(['tiny-dep']);
    const root = report.deps.flags.find((f) => f.name === 'expres')!;
    expect(root.flags).toEqual(expect.arrayContaining(['first-release', 'typosquat-of:express', 'postinstall-script']));
    expect(report.verdict.level).toBe('BLOCK');
  });
  it('with a previous release: compares against it, no first-release flag', async () => {
    prev = '0.9.0';
    const { report } = await scanAdd({ spec: { eco: 'npm', name: 'expres', version: '1.0.0' }, dryRun: true });
    expect(report.target.from).toBe('0.9.0');
    expect(report.deps.flags.find((f) => f.name === 'expres')!.flags).not.toContain('first-release');
    expect(report.verdict.level).toBe('DRY RUN');
  });
});
