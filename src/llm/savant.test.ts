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
const sse = (res: http.ServerResponse, events: any[]) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const e of events) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  res.end();
};
const USAGE = { input_tokens: 100, input_tokens_details: { cached_tokens: 40 }, output_tokens: 20, output_tokens_details: { reasoning_tokens: 7 }, total_tokens: 120 };
const streamOf = (text: string, chunks = 3) => {
  const n = Math.ceil(text.length / chunks);
  const parts = Array.from({ length: chunks }, (_, i) => text.slice(i * n, (i + 1) * n));
  return [
    { type: 'response.created', response: { id: 'r' } },
    { type: 'response.output_item.added', item: { type: 'reasoning' } },
    ...parts.map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { id: 'r', status: 'completed', usage: USAGE } },
  ];
};
const responsesOk = (res: http.ServerResponse, text = JSON_OUT) => sse(res, streamOf(text));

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
  delete process.env.BUMPSCAN_STRICT;
  delete process.env.BUMPSCAN_IDLE_MS;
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
  it('streams /responses, accumulates deltas, sends contract payload, records', async () => {
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(r.fromRecording).toBe(false);
    expect(r.usage).toEqual({ inputTokens: 100, cachedTokens: 40, outputTokens: 20, reasoningTokens: 7 });
    const h = hits[0];
    expect(h.url).toBe('/v1/responses');
    expect(h.headers['x-session-id']).toBe('ck');
    expect(h.body.stream).toBe(true);
    expect(h.body.prompt_cache_key).toBe('ck');
    expect(h.body.temperature).toBeUndefined();
    expect(h.body.reasoning).toEqual({ effort: 'high' });
    expect(h.body.text).toBeUndefined();
    const texts = h.body.input[0].content.map((c: any) => c.text);
    expect(texts[0]).toBe('PREFIX');
    expect(texts[1]).toMatch(/^task\n\nRespond with only a JSON object matching this JSON Schema: \{/);
    expect((await readdir(dir)).filter((f) => f !== '.gitignore')).toHaveLength(1);
  });

  it('BUMPSCAN_STRICT=1 sends the strict json_schema and no schema in the prompt', async () => {
    process.env.BUMPSCAN_STRICT = '1';
    await callSavant(call());
    expect(hits[0].body.text.format).toMatchObject({ type: 'json_schema', name: 'breakage', strict: true });
    expect(hits[0].body.input[0].content[1].text).toBe('task');
  });

  it('strips ```json fences and surrounding prose', async () => {
    handler = (_q, res) => responsesOk(res, 'Here you go:\n```json\n' + JSON_OUT + '\n```\nDone.');
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(hits).toHaveLength(1);
  });

  it('makes one cheap repair call on invalid JSON', async () => {
    handler = (_q, res, n) => responsesOk(res, n === 1 ? '{"summary": "s", "findings": [' : JSON_OUT);
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(hits).toHaveLength(2);
    const rep = hits[1];
    expect(rep.body.reasoning).toEqual({ effort: 'low' });
    expect(rep.body.prompt_cache_key).toBeUndefined();
    const txt = JSON.stringify(rep.body.input);
    expect(txt).not.toContain('PREFIX');
    expect(txt).toContain('Fix this to valid JSON matching the schema');
    expect(rep.body.input[0].content[0].text).toContain('"findings": [');
  });

  it('retries on 429 then succeeds', async () => {
    handler = (_q, res, n) => (n === 1 ? json(res, 429, { error: { message: 'slow down' } }) : responsesOk(res));
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(hits).toHaveLength(2);
  });

  it('aborts an idle stream and retries', async () => {
    process.env.BUMPSCAN_IDLE_MS = '150';
    handler = (_q, res, n) => {
      if (n === 1) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: {} })}\n\n`);
        return; // silence
      }
      responsesOk(res);
    };
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(hits).toHaveLength(2);
  });

  it('aborts a request that never gets headers, retries, then succeeds', async () => {
    process.env.BUMPSCAN_IDLE_MS = '150';
    handler = (_q, res, n) => {
      if (n === 1) return; // accept, never answer
      responsesOk(res);
    };
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(hits).toHaveLength(2);
  });

  it('gives up after 2 idle retries', async () => {
    process.env.BUMPSCAN_IDLE_MS = '100';
    handler = () => undefined;
    await expect(callSavant(call())).rejects.toThrow(/no events/);
    expect(hits).toHaveLength(3);
  });

  it('retries when the stream ends with no output, and on response.failed', async () => {
    handler = (_q, res, n) => {
      if (n === 1) return sse(res, [{ type: 'response.created', response: {} }]);
      if (n === 2) return sse(res, [{ type: 'response.failed', response: { error: { message: 'boom' } } }]);
      responsesOk(res);
    };
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(hits).toHaveLength(3);
  });

  it('falls back to streamed chat when /responses is 404', async () => {
    handler = (req, res) => {
      if (req.url === '/v1/responses') return json(res, 404, { error: { message: 'nope' } });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const half = Math.floor(JSON_OUT.length / 2);
      const ch = (delta: any, extra: any = {}) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: null }], ...extra })}\n\n`;
      res.write(ch({ content: '```json\n' + JSON_OUT.slice(0, half) }));
      res.write(ch({ content: JSON_OUT.slice(half) + '\n```' }));
      res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 10 }, completion_tokens_details: { reasoning_tokens: 2 } } })}\n\n`);
      res.end('data: [DONE]\n\n');
    };
    const r = await callSavant<{ summary: string }>(call());
    expect(r.data.summary).toBe('s');
    expect(r.usage.cachedTokens).toBe(10);
    const chat = hits.find((h) => h.url === '/v1/chat/completions')!;
    expect(chat.body.stream).toBe(true);
    expect(chat.body.response_format).toBeUndefined();
    expect(chat.body.messages[1].content[1].text).toContain('Respond with only a JSON object');
    expect(chat.body.reasoning_effort).toBe('high');
    expect(chat.body.temperature).toBeUndefined();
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
