import { mkdtemp, readdir } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { breakageTask, behaviorTask, patchTask, SYSTEM_PROMPT } from './prompts.js';
import { BEHAVIOR_SCHEMA, BREAKAGE_SCHEMA, PATCH_SCHEMA } from './schema.js';
import { callSavant, type LlmCall } from './savant.js';

let server: http.Server;
let hits: { url: string; body: any; headers: http.IncomingHttpHeaders }[];
let handler: (req: http.IncomingMessage, res: http.ServerResponse, n: number) => void;
let dir: string;
const saved = { ...process.env };
const JSON_OUT = JSON.stringify({ summary: 's', findings: [] });

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
const responsesOk = (res: http.ServerResponse) =>
  json(res, 200, {
    id: 'resp_1', object: 'response', status: 'completed', model: 'm',
    output: [{ type: 'message', id: 'm1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON_OUT, annotations: [] }] }],
    usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 7 }, total_tokens: 120 },
  });

beforeEach(async () => {
  hits = [];
  handler = (_req, res) => responsesOk(res);
  server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => (b += d));
    req.on('end', () => {
      hits.push({ url: req.url!, body: b ? JSON.parse(b) : null, headers: req.headers });
      handler(req, res, hits.length);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  dir = await mkdtemp(path.join(os.tmpdir(), 'bs-rec-'));
  process.env.SUBQ_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.SUBQ_API_KEY = 'k';
  process.env.BUMPSCAN_RECORDINGS = dir;
  process.env.BUMPSCAN_BACKOFF_MS = '5';
  delete process.env.BUMPSCAN_LLM;
  delete process.env.BUMPSCAN_API;
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  process.env = { ...saved };
});

const call = (over: Partial<LlmCall> = {}): LlmCall => ({
  label: 'breakage', system: 'sys', prefix: 'PREFIX', task: 'task', schemaName: 'breakage',
  schema: BREAKAGE_SCHEMA, cacheKey: 'ck', effort: 'high', ...over,
});

describe('callSavant', () => {
  it('succeeds via /responses, sends contract payload, records', async () => {
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(r.fromRecording).toBe(false);
    expect(r.usage).toEqual({ inputTokens: 100, cachedTokens: 40, outputTokens: 20, reasoningTokens: 7 });
    const h = hits[0];
    expect(h.url).toBe('/v1/responses');
    expect(h.headers['x-session-id']).toBe('ck');
    expect(h.body.prompt_cache_key).toBe('ck');
    expect(h.body.temperature).toBeUndefined();
    expect(h.body.reasoning).toEqual({ effort: 'high' });
    expect(h.body.text.format).toMatchObject({ type: 'json_schema', name: 'breakage', strict: true });
    expect(h.body.input[0].content.map((c: any) => c.text)).toEqual(['PREFIX', 'task']);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('replays recording without server', async () => {
    await callSavant(call());
    const n = hits.length;
    process.env.BUMPSCAN_LLM = 'replay';
    delete process.env.SUBQ_API_KEY;
    process.env.SUBQ_BASE_URL = 'http://127.0.0.1:1/v1';
    const r = await callSavant<{ summary: string }>(call());
    expect(r.fromRecording).toBe(true);
    expect(r.data.summary).toBe('s');
    expect(hits.length).toBe(n);
    await expect(callSavant(call({ task: 'other' }))).rejects.toThrow(/No recording/);
  });

  it('retries on 429 then succeeds', async () => {
    handler = (_q, res, n) => (n === 1 ? json(res, 429, { error: { message: 'slow down' } }) : responsesOk(res));
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(hits).toHaveLength(2);
  });

  it('falls back to chat when /responses is 404', async () => {
    handler = (req, res) => {
      if (req.url === '/v1/responses') return json(res, 404, { error: { message: 'nope' } });
      json(res, 200, {
        id: 'c1', object: 'chat.completion', created: 1, model: 'm',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '```json\n' + JSON_OUT + '\n```' } }],
        usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 10 }, completion_tokens_details: { reasoning_tokens: 2 } },
      });
    };
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(r.usage.cachedTokens).toBe(10);
    const chat = hits.find((h) => h.url === '/v1/chat/completions')!;
    expect(chat.body.response_format.type).toBe('json_schema');
    expect(chat.body.reasoning_effort).toBe('high');
    expect(chat.body.temperature).toBeUndefined();
  });

  it('throws a clear error without key or recording', async () => {
    delete process.env.SUBQ_API_KEY;
    await expect(callSavant(call())).rejects.toThrow(/SUBQ_API_KEY/);
  });
});

describe('schemas and prompts', () => {
  const strict = (s: any, p = ''): void => {
    if (s?.type === 'object') {
      expect(s.additionalProperties, p).toBe(false);
      expect([...s.required].sort(), p).toEqual(Object.keys(s.properties).sort());
      for (const [k, v] of Object.entries(s.properties)) strict(v, p + '.' + k);
    }
    if (s?.type === 'array') strict(s.items, p + '[]');
  };
  it('are strict', () => {
    for (const s of [BREAKAGE_SCHEMA, BEHAVIOR_SCHEMA, PATCH_SCHEMA]) strict(s);
  });
  it('tasks render', () => {
    const t = { eco: 'npm', name: 'lib', from: '1.0.0', to: '2.0.0' };
    expect(breakageTask(t)).toContain('1.0.0');
    expect(behaviorTask(t)).toContain('2.0.0');
    const p = patchTask(t, [], 'bad hunk');
    expect(p).toContain('bad hunk');
    expect(SYSTEM_PROMPT).toContain('N| ');
  });
});
