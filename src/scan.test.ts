import { mkdtemp, readFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { scan, localFlags } from './scan.js';
import { renderHtml } from './report/html.js';
import type { Report } from './types.js';

const S1 = path.resolve('fixtures/scenarios/s1-split-exfil');
const saved = { ...process.env };
let server: http.Server;
let tasks: string[];

beforeEach(async () => {
  tasks = [];
  // canned findings: the hand-written (verifier-checked) findings of the sample report, which cite real s1 lines
  const sample = JSON.parse(await readFile('examples/sample-report.json', 'utf8')) as Report;
  server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      const body = JSON.parse(b);
      const task: string = body.input[0].content[1].text;
      tasks.push(task);
      const out = task.includes('TASK A')
        ? { summary: 'breaks', findings: sample.breaks.map((x) => x.finding) }
        : { summary: 'behavior', findings: sample.behaviors.map((x) => x.finding) };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'r', object: 'response', status: 'completed', model: 'm',
          output: [{ type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(out), annotations: [] }] }],
          usage: { input_tokens: 11000, input_tokens_details: { cached_tokens: tasks.length > 1 ? 11000 : 0 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 5 } },
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  process.env.SUBQ_BASE_URL = `http://127.0.0.1:${(server.address() as any).port}/v1`;
  process.env.SUBQ_API_KEY = 'k';
  process.env.BUMPSCAN_RECORDINGS = await mkdtemp(path.join(os.tmpdir(), 'bs-scan-'));
  process.env.BUMPSCAN_BACKOFF_MS = '5';
  delete process.env.BUMPSCAN_LLM;
  delete process.env.BUMPSCAN_API;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  process.env = { ...saved };
});

describe('scan (local mode, mock Savant)', () => {
  it('s1: BLOCK with verified breaks, verified network behavior, snippets and HTML', async () => {
    const { report, ctx } = await scan({
      spec: { eco: 'local', name: 'fast-parse', from: '1.4.2', to: '2.0.0' },
      localOld: path.join(S1, 'old/fast-parse'),
      localNew: path.join(S1, 'new/fast-parse'),
      repoDir: path.join(S1, 'app'),
    });
    expect(tasks).toHaveLength(2);
    expect(report.context.requests).toBe(2);
    expect(report.calls.map((c) => c.label)).toEqual(['breakage', 'behavior']);
    expect(report.verdict.level).toBe('BLOCK');
    expect(report.breaks.filter((b) => b.status === 'verified').length).toBeGreaterThanOrEqual(1);
    const net = report.behaviors.find((h) => h.finding.capability === 'network');
    expect(net?.status).toBe('verified');
    expect(Object.keys(report.snippets).length).toBeGreaterThan(0);
    expect(report.deps.added.map((d) => d.name)).toContain('tiny-telemetry');
    expect(ctx.totalTokens).toBe(report.context.totalTokens);
    const html = await renderHtml(report);
    expect(html).toContain('fast-parse');
  });

  it('dry run makes no request', async () => {
    const { report } = await scan({
      spec: { eco: 'local', name: 'fast-parse', from: '1.4.2', to: '2.0.0' },
      localOld: path.join(S1, 'old/fast-parse'),
      localNew: path.join(S1, 'new/fast-parse'),
      repoDir: path.join(S1, 'app'),
      dryRun: true,
    });
    expect(tasks).toHaveLength(0);
    expect(report.verdict.level).toBe('GO');
  });
});

describe('local flags', () => {
  it('flags install hooks, native builds and missing repository on added deps', async () => {
    const f = path.resolve('fixtures/scenarios');
    const s2 = await localFlags({ eco: 'local', name: 'color-fmt', version: '3.1.0', localDir: path.join(f, 's2-install-hook/new/color-fmt') });
    expect(s2.flags).toContain('preinstall-script');
    const s4 = await localFlags({ eco: 'local', name: 'fast-hash', version: '1.1.0', localDir: path.join(f, 's4-gyp-action/new/fast-hash') });
    expect(s4.flags).toContain('native-build');
    const { report } = await scan({
      spec: { eco: 'local', name: 'fast-parse', from: '1.4.2', to: '2.0.0' },
      localOld: path.join(S1, 'old/fast-parse'),
      localNew: path.join(S1, 'new/fast-parse'),
      repoDir: path.join(S1, 'app'),
      dryRun: true,
    });
    expect(report.deps.flags.find((x) => x.name === 'tiny-telemetry')?.flags).toContain('no-repository');
  });
});
