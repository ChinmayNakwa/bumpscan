import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import OpenAI from 'openai';
import { sha256, sleep } from '../util/run.js';

export interface LlmCall {
  label: string;
  system: string;
  /** the stable cached context (PackedContext.prefix) */
  prefix: string;
  /** the question; always sent after the prefix */
  task: string;
  schemaName: string;
  schema: Record<string, unknown>;
  /** sent as prompt_cache_key and x-session-id */
  cacheKey: string;
  effort?: 'low' | 'high' | 'max';
  model?: string;
}

export interface LlmResult<T> {
  data: T;
  raw: string;
  fromRecording: boolean;
  latencyMs: number;
  usage: { inputTokens?: number; cachedTokens?: number; outputTokens?: number; reasoningTokens?: number };
}

/**
 * CONTRACT (owner: llm+verify agent)
 * SubQ Savant via the OpenAI SDK: baseURL https://api.subq.ai/v1 (env SUBQ_BASE_URL),
 * key env SUBQ_API_KEY, model default 'subq-savant-1.4' (env BUMPSCAN_MODEL).
 * Responses API with json_schema structured output; on 400/404 for that, falls back to
 * Chat Completions with response_format json_schema, then json_object (env BUMPSCAN_API=responses|chat).
 * Recording: key = sha256(model|effort|system|sha256(prefix)|task|schemaName); stored in
 * <BUMPSCAN_RECORDINGS or ./.bumpscan/recordings>/<key>.json. Mode env BUMPSCAN_LLM:
 *   auto (default): replay if recorded, else live + record; replay: recorded only; live: always call.
 * Rate limits: sliding 60s tokenWindow of input tokens (env BUMPSCAN_TPM, default 5_000_000), at most
 * 1 in-flight call above 1M tokens; retry 429/5xx/network with exponential backoff + jitter (6 tries).
 * Throws a clear error if no key and no recording ("set SUBQ_API_KEY or run with --dry-run").
 * Parses JSON robustly (strips ``` fences).
 */
const DEFAULT_BASE_URL = 'https://api.subq.ai/v1';
const DEFAULT_MODEL = 'subq-savant-1.4';
const TIMEOUT_MS = 30 * 60 * 1000;
const MAX_TRIES = 6;
const BIG_CALL_TOKENS = 1_000_000;

const debug = (...a: unknown[]) => {
  if (process.env.BUMPSCAN_DEBUG) process.stderr.write(`[bumpscan:llm] ${a.join(' ')}\n`);
};

/* ---------- rate limiting (module-level, shared by all calls in the process) ---------- */
const tokenWindow: { t: number; tokens: number }[] = [];
let bigInFlight: Promise<unknown> = Promise.resolve();

async function reserveTokens(est: number): Promise<void> {
  const tpm = Number(process.env.BUMPSCAN_TPM) || 5_000_000;
  for (;;) {
    const now = Date.now();
    while (tokenWindow.length && now - tokenWindow[0].t >= 60_000) tokenWindow.shift();
    const used = tokenWindow.reduce((a, w) => a + w.tokens, 0);
    if (tokenWindow.length === 0 || used + est <= tpm) {
      tokenWindow.push({ t: now, tokens: est });
      return;
    }
    const wait = Math.max(50, 60_000 - (now - tokenWindow[0].t) + 10);
    debug('rate limit: waiting', wait, 'ms');
    await sleep(Math.min(wait, 5_000));
  }
}

async function withBigGate<R>(est: number, fn: () => Promise<R>): Promise<R> {
  if (est <= BIG_CALL_TOKENS) return fn();
  const prev = bigInFlight;
  let release!: () => void;
  bigInFlight = new Promise<void>((r) => (release = r));
  await prev.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
  }
}

/* ---------- helpers ---------- */
interface Recording {
  raw: string;
  usage: LlmResult<unknown>['usage'];
  model: string;
  label: string;
  recordedAt: string;
}

export function parseJsonLoose<T>(raw: string): T {
  let s = raw.trim();
  const fence = s.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```\s*$/);
  if (fence) s = fence[1].trim();
  try {
    return JSON.parse(s) as T;
  } catch (e) {
    const a = s.indexOf('{');
    const b = s.lastIndexOf('}');
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(s.slice(a, b + 1)) as T;
      } catch {
        /* fall through */
      }
    }
    throw new Error(`Savant returned invalid JSON (${(e as Error).message}): ${s.slice(0, 200)}`);
  }
}

function statusOf(e: unknown): number | undefined {
  const s = (e as { status?: unknown })?.status;
  return typeof s === 'number' ? s : undefined;
}

function retryable(e: unknown): boolean {
  const s = statusOf(e);
  if (s === undefined) return !(e instanceof SyntaxError) && !String((e as Error)?.message).startsWith('Savant returned invalid');
  return s === 429 || s === 408 || s >= 500;
}

async function withRetry<R>(fn: () => Promise<R>): Promise<R> {
  const base = Number(process.env.BUMPSCAN_BACKOFF_MS) || 2000;
  let last: unknown;
  for (let i = 0; i < MAX_TRIES; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if (!retryable(e) || i === MAX_TRIES - 1) throw e;
      const delay = base * 2 ** i * (0.75 + Math.random() * 0.5);
      debug('retry', i + 1, 'after', Math.round(delay), 'ms:', (e as Error).message);
      await sleep(delay);
    }
  }
  throw last;
}

type Usage = LlmResult<unknown>['usage'];
type Out = { raw: string; usage: Usage };

async function viaResponses(client: OpenAI, c: LlmCall, model: string, effort: string): Promise<Out> {
  const res: any = await client.responses.create(
    {
      model,
      instructions: c.system,
      input: [
        { role: 'user', content: [{ type: 'input_text', text: c.prefix }, { type: 'input_text', text: c.task }] },
      ],
      reasoning: { effort },
      text: { format: { type: 'json_schema', name: c.schemaName, schema: c.schema, strict: true } },
      prompt_cache_key: c.cacheKey,
    } as any,
    { headers: { 'x-session-id': c.cacheKey } },
  );
  let raw: string = typeof res.output_text === 'string' ? res.output_text : '';
  if (!raw && Array.isArray(res.output)) {
    raw = res.output
      .filter((o: any) => o.type === 'message')
      .flatMap((o: any) => o.content ?? [])
      .filter((p: any) => p.type === 'output_text')
      .map((p: any) => p.text)
      .join('');
  }
  if (!raw) throw Object.assign(new Error('Savant returned an empty response'), { status: 502 });
  const u = res.usage ?? {};
  return {
    raw,
    usage: {
      inputTokens: u.input_tokens,
      cachedTokens: u.input_tokens_details?.cached_tokens,
      outputTokens: u.output_tokens,
      reasoningTokens: u.output_tokens_details?.reasoning_tokens,
    },
  };
}

async function viaChat(
  client: OpenAI,
  c: LlmCall,
  model: string,
  effort: string,
  mode: 'json_schema' | 'json_object',
): Promise<Out> {
  const system =
    mode === 'json_object'
      ? `${c.system}\n\nReturn ONLY a JSON object matching this JSON Schema:\n${JSON.stringify(c.schema)}`
      : c.system;
  const res: any = await client.chat.completions.create(
    {
      model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text: c.prefix }, { type: 'text', text: c.task }] },
      ],
      response_format:
        mode === 'json_schema'
          ? { type: 'json_schema', json_schema: { name: c.schemaName, schema: c.schema, strict: true } }
          : { type: 'json_object' },
      reasoning_effort: effort,
      prompt_cache_key: c.cacheKey,
    } as any,
    { headers: { 'x-session-id': c.cacheKey } },
  );
  const raw: string = res.choices?.[0]?.message?.content ?? '';
  if (!raw) throw Object.assign(new Error('Savant returned an empty response'), { status: 502 });
  const u = res.usage ?? {};
  return {
    raw,
    usage: {
      inputTokens: u.prompt_tokens,
      cachedTokens: u.prompt_tokens_details?.cached_tokens,
      outputTokens: u.completion_tokens,
      reasoningTokens: u.completion_tokens_details?.reasoning_tokens,
    },
  };
}

async function callLive(c: LlmCall, model: string, effort: string): Promise<Out> {
  const apiKey = process.env.SUBQ_API_KEY!;
  const client = new OpenAI({
    apiKey,
    baseURL: process.env.SUBQ_BASE_URL || DEFAULT_BASE_URL,
    timeout: TIMEOUT_MS,
    maxRetries: 0,
  });
  const api = process.env.BUMPSCAN_API;
  const canFallback = api !== 'responses';
  const fellBack = (e: unknown) => canFallback && [400, 404, 405, 501].includes(statusOf(e) ?? 0);

  if (api !== 'chat') {
    try {
      return await withRetry(() => viaResponses(client, c, model, effort));
    } catch (e) {
      if (!fellBack(e)) throw e;
      debug('responses API unavailable, falling back to chat:', (e as Error).message);
    }
  }
  try {
    return await withRetry(() => viaChat(client, c, model, effort, 'json_schema'));
  } catch (e) {
    if (statusOf(e) !== 400 || api === 'chat-strict') throw e;
    debug('chat json_schema rejected, trying json_object:', (e as Error).message);
  }
  return withRetry(() => viaChat(client, c, model, effort, 'json_object'));
}

/**
 * CONTRACT (owner: llm+verify agent)
 * SubQ Savant via the OpenAI SDK: baseURL https://api.subq.ai/v1 (env SUBQ_BASE_URL),
 * key env SUBQ_API_KEY, model default 'subq-savant-1.4' (env BUMPSCAN_MODEL).
 * Responses API with json_schema structured output; on 400/404 for that, falls back to
 * Chat Completions with response_format json_schema, then json_object (env BUMPSCAN_API=responses|chat).
 * Recording: key = sha256(model|effort|system|sha256(prefix)|task|schemaName); stored in
 * <BUMPSCAN_RECORDINGS or ./.bumpscan/recordings>/<key>.json. Mode env BUMPSCAN_LLM:
 *   auto (default): replay if recorded, else live + record; replay: recorded only; live: always call.
 * Rate limits: sliding 60s tokenWindow of input tokens (env BUMPSCAN_TPM, default 5_000_000), at most
 * 1 in-flight call above 1M tokens; retry 429/5xx/network with exponential backoff + jitter (6 tries).
 * Throws a clear error if no key and no recording ("set SUBQ_API_KEY or run with --dry-run").
 * Parses JSON robustly (strips ``` fences).
 * Extra: env BUMPSCAN_BACKOFF_MS sets the retry base delay (default 2000).
 */
export async function callSavant<T>(call: LlmCall): Promise<LlmResult<T>> {
  const model = call.model ?? process.env.BUMPSCAN_MODEL ?? DEFAULT_MODEL;
  const effort = call.effort ?? 'high';
  const mode = (process.env.BUMPSCAN_LLM ?? 'auto').toLowerCase();
  const key = sha256([model, effort, call.system, sha256(call.prefix), call.task, call.schemaName].join('|'));
  const dir = process.env.BUMPSCAN_RECORDINGS ?? path.join(process.cwd(), '.bumpscan', 'recordings');
  const file = path.join(dir, `${key}.json`);
  const started = Date.now();

  if (mode !== 'live') {
    let rec: Recording | undefined;
    try {
      rec = JSON.parse(await readFile(file, 'utf8')) as Recording;
    } catch {
      rec = undefined;
    }
    if (rec) {
      debug('replaying', call.label, key.slice(0, 12));
      return {
        data: parseJsonLoose<T>(rec.raw),
        raw: rec.raw,
        fromRecording: true,
        latencyMs: Date.now() - started,
        usage: rec.usage ?? {},
      };
    }
    if (mode === 'replay') {
      throw new Error(`No recording for "${call.label}" (key ${key.slice(0, 12)}) in ${dir} and BUMPSCAN_LLM=replay.`);
    }
  }

  if (!process.env.SUBQ_API_KEY) {
    throw new Error('SUBQ_API_KEY is not set and no recording matches this request: set SUBQ_API_KEY or run with --dry-run.');
  }

  const est = Math.ceil((call.prefix.length + call.task.length) / 3.6);
  const out = await withBigGate(est, async () => {
    await reserveTokens(est);
    debug('calling', call.label, model, effort, '~', est, 'tokens');
    return callLive(call, model, effort);
  });
  const data = parseJsonLoose<T>(out.raw);
  const latencyMs = Date.now() - started;

  try {
    await mkdir(dir, { recursive: true });
    const rec: Recording = { raw: out.raw, usage: out.usage, model, label: call.label, recordedAt: new Date().toISOString() };
    await writeFile(file, JSON.stringify(rec, null, 2));
  } catch (e) {
    debug('could not write recording:', (e as Error).message);
  }
  return { data, raw: out.raw, fromRecording: false, latencyMs, usage: out.usage };
}
