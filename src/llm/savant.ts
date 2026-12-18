import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import OpenAI from 'openai';
import { ensureGitignore } from '../util/gitignore.js';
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
 * Responses API, always streamed (stream:true); the JSON schema is appended to the task text (strict
 * json_schema only with BUMPSCAN_STRICT=1). On 404 falls back to streamed Chat Completions (BUMPSCAN_API=responses|chat).
 * Timeouts: BUMPSCAN_TIMEOUT_MS (30 min total), BUMPSCAN_HEADERS_MS (2 min until the response starts) and BUMPSCAN_IDLE_MS (15 min without events once started) -> abort, up to 2 retries.
 * Invalid JSON gets one cheap repair call (no prefix, effort low).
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
// The model emits NO events while reasoning (measured: 16 s gap on a toy prompt; a 600 s gap on 3M-token
// prompts), so the post-headers idle limit must exceed the longest reasoning. Hang detection before the
// response starts uses the much shorter HEADERS_MS (the server answers with response.created in <1 s).
const IDLE_MS = 15 * 60 * 1000;
const HEADERS_MS = 2 * 60 * 1000;
const MAX_IDLE_RETRIES = 2;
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
  if ((e as { noRetry?: boolean })?.noRetry) return false;
  const s = statusOf(e);
  if (s === undefined) return !(e instanceof SyntaxError) && !String((e as Error)?.message).startsWith('Savant returned invalid');
  return s === 429 || s === 408 || s >= 500;
}

async function withRetry<R>(fn: () => Promise<R>): Promise<R> {
  const base = Number(process.env.BUMPSCAN_BACKOFF_MS) || 2000;
  let last: unknown;
  let idles = 0;
  for (let i = 0; i < MAX_TRIES; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if ((e as { idle?: boolean }).idle && ++idles > MAX_IDLE_RETRIES) throw e;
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

/** One model request, independent of which API carries it. */
interface Req {
  model: string;
  label: string;
  system: string;
  texts: string[];
  effort: string;
  cacheKey?: string;
  /** strict json_schema (BUMPSCAN_STRICT=1) */
  strict?: { name: string; schema: Record<string, unknown> };
}

/** `45s`, `2m 14s`, `1h 02m`. */
export function fmtElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}m`;
}

/** Called about once a second: TTY rewrites one status line; otherwise one plain line every 60 s. */
export function makeProgress(o: { tty: boolean; label: string; write: (m: string) => void; t0: number }) {
  let lastPlain = o.t0;
  return (now: number, phase: string) => {
    if (o.tty) {
      o.write(`\r\x1b[2K[bumpscan]   ${o.label} · ${phase} · ${fmtElapsed(now - o.t0)}`);
    } else if (now - lastPlain >= 60_000) {
      lastPlain = now;
      const m = Math.floor((now - o.t0) / 60_000);
      o.write(`[bumpscan]   still ${phase} (${m < 60 ? `${m}m` : fmtElapsed(now - o.t0)})\n`);
    }
  };
}

const num = (v: string | undefined, d: number) => (Number(v) > 0 ? Number(v) : d);

/**
 * Runs `consume` over a stream with an overall timeout, an idle watchdog and progress reporting.
 * `tick()` must be called by consume for every event.
 */
async function guarded<R>(
  label: string,
  open: (signal: AbortSignal) => Promise<R>,
  consume: (stream: R, tick: (firstToken?: boolean) => void) => Promise<Out>,
): Promise<Out> {
  const totalMs = num(process.env.BUMPSCAN_TIMEOUT_MS, TIMEOUT_MS);
  const idleMs = num(process.env.BUMPSCAN_IDLE_MS, IDLE_MS);
  const headersMs = Math.min(idleMs, num(process.env.BUMPSCAN_HEADERS_MS, HEADERS_MS));
  let limitMs = headersMs;
  const ac = new AbortController();
  const t0 = Date.now();
  let lastEvent = t0;
  let firstTokenAt = 0;
  let eventsSeen = false;
  let why: 'idle' | 'total' | undefined;
  const total = setTimeout(() => ((why = 'total'), ac.abort()), totalMs);
  const watch = setInterval(
    () => {
      if (Date.now() - lastEvent >= limitMs) {
        why = 'idle';
        ac.abort();
      }
    },
    Math.max(5, Math.min(1000, Math.floor(headersMs / 4))),
  );
  const tty = process.stderr.isTTY && !process.env.BUMPSCAN_DEBUG;
  let lastDbg = t0;
  const shown = ({ breakage: 'what breaks', behavior: 'new behavior', patch: 'patch' } as Record<string, string>)[label.replace(/-retry\d+$/, '')] ?? label;
  const progress = makeProgress({ tty: !!tty, label: shown, write: (m) => process.stderr.write(m), t0 });
  const prog = setInterval(() => {
    const now = Date.now();
    const phase = firstTokenAt ? 'writing' : eventsSeen ? 'reasoning' : 'waiting';
    if (process.env.BUMPSCAN_DEBUG) {
      if (now - lastDbg >= 30_000) {
        lastDbg = now;
        debug(`${label}: ${phase}… ${Math.round((now - t0) / 1000)}s`);
      }
    } else progress(now, phase);
  }, 1000);
  prog.unref?.();
  for (const t of [total, watch, prog]) t.unref?.();
  const tick = (first?: boolean) => {
    lastEvent = Date.now();
    eventsSeen = true;
    limitMs = idleMs;
    if (first && !firstTokenAt) {
      firstTokenAt = lastEvent;
      debug(`${label}: first token after ${Math.round((lastEvent - t0) / 1000)}s`);
    }
  };
  // Rejects when we abort, so a hang is broken even if the SDK/socket ignores the signal.
  const aborted = new Promise<never>((_, rej) => ac.signal.addEventListener('abort', () => rej(new Error('aborted')), { once: true }));
  aborted.catch(() => undefined);
  try {
    const work = (async () => {
      const stream = await open(ac.signal);
      tick();
      return consume(stream, tick);
    })();
    work.catch(() => undefined);
    return await Promise.race([work, aborted]);
  } catch (e) {
    if (why === 'idle') {
      throw Object.assign(new Error(`Savant ${eventsSeen ? 'stream idle' : 'request unanswered'} for ${Math.round(limitMs / 1000)}s (no events); aborted`), { idle: true });
    }
    if (why === 'total') throw Object.assign(new Error(`Savant call exceeded ${Math.round(totalMs / 1000)}s`), { noRetry: true });
    throw e;
  } finally {
    clearTimeout(total);
    clearInterval(watch);
    clearInterval(prog);
    if (tty) process.stderr.write('\r\x1b[2K');
    debug(`${label}: finished in ${Math.round((Date.now() - t0) / 1000)}s`);
  }
}

async function viaResponses(client: OpenAI, r: Req): Promise<Out> {
  const body: any = {
    model: r.model,
    instructions: r.system,
    input: [{ role: 'user', content: r.texts.map((text) => ({ type: 'input_text', text })) }],
    reasoning: { effort: r.effort },
    stream: true,
  };
  if (r.strict) body.text = { format: { type: 'json_schema', name: r.strict.name, schema: r.strict.schema, strict: true } };
  if (r.cacheKey) body.prompt_cache_key = r.cacheKey;
  const headers = r.cacheKey ? { 'x-session-id': r.cacheKey } : undefined;
  return guarded(
    r.label,
    (signal) => client.responses.create(body, { headers, signal }) as unknown as Promise<AsyncIterable<any>>,
    async (stream, tick) => {
      let raw = '';
      let usage: Usage = {};
      let done = false;
      for await (const ev of stream) {
        tick(ev?.type === 'response.output_text.delta');
        switch (ev?.type) {
          case 'response.output_text.delta':
            if (typeof ev.delta === 'string') raw += ev.delta;
            break;
          case 'response.completed':
          case 'response.incomplete': {
            done = true;
            const u = ev.response?.usage ?? {};
            usage = {
              inputTokens: u.input_tokens,
              cachedTokens: u.input_tokens_details?.cached_tokens,
              outputTokens: u.output_tokens,
              reasoningTokens: u.output_tokens_details?.reasoning_tokens,
            };
            if (!raw) {
              raw = (ev.response?.output ?? [])
                .filter((o: any) => o.type === 'message')
                .flatMap((o: any) => o.content ?? [])
                .filter((p: any) => p.type === 'output_text')
                .map((p: any) => p.text)
                .join('');
            }
            break;
          }
          case 'response.failed': {
            const er = ev.response?.error;
            throw Object.assign(new Error(`Savant response failed: ${er?.message ?? er?.code ?? 'unknown'}`), { status: 502 });
          }
          case 'error':
            throw Object.assign(new Error(`Savant stream error: ${ev.message ?? ev.error?.message ?? ev.code ?? 'unknown'}`), { status: 502 });
        }
      }
      if (!raw) {
        throw Object.assign(new Error(done ? 'Savant returned an empty response' : 'Savant stream ended without output'), { status: 502 });
      }
      if (!done) debug(`${r.label}: stream ended without response.completed; using ${raw.length} chars of text`);
      return { raw, usage };
    },
  );
}

async function viaChat(client: OpenAI, r: Req): Promise<Out> {
  const body: any = {
    model: r.model,
    messages: [
      { role: 'system', content: r.system },
      { role: 'user', content: r.texts.map((text) => ({ type: 'text', text })) },
    ],
    reasoning_effort: r.effort,
    stream: true,
    stream_options: { include_usage: true },
  };
  if (r.strict) body.response_format = { type: 'json_schema', json_schema: { name: r.strict.name, schema: r.strict.schema, strict: true } };
  if (r.cacheKey) body.prompt_cache_key = r.cacheKey;
  const headers = r.cacheKey ? { 'x-session-id': r.cacheKey } : undefined;
  return guarded(
    r.label,
    (signal) => client.chat.completions.create(body, { headers, signal }) as unknown as Promise<AsyncIterable<any>>,
    async (stream, tick) => {
      let raw = '';
      let usage: Usage = {};
      for await (const ch of stream) {
        const piece = ch?.choices?.[0]?.delta?.content;
        tick(typeof piece === 'string' && piece.length > 0);
        if (typeof piece === 'string') raw += piece;
        if (ch?.error) throw Object.assign(new Error(`Savant stream error: ${ch.error.message ?? 'unknown'}`), { status: 502 });
        const u = ch?.usage;
        if (u) {
          usage = {
            inputTokens: u.prompt_tokens,
            cachedTokens: u.prompt_tokens_details?.cached_tokens,
            outputTokens: u.completion_tokens,
            reasoningTokens: u.completion_tokens_details?.reasoning_tokens,
          };
        }
      }
      if (!raw) throw Object.assign(new Error('Savant returned an empty response'), { status: 502 });
      return { raw, usage };
    },
  );
}

function makeClient(): OpenAI {
  return new OpenAI({
    apiKey: process.env.SUBQ_API_KEY!,
    baseURL: process.env.SUBQ_BASE_URL || DEFAULT_BASE_URL,
    // streaming: the SDK timeout would only cover time-to-headers; our own guards cover the rest
    timeout: num(process.env.BUMPSCAN_TIMEOUT_MS, TIMEOUT_MS),
    maxRetries: 0,
  });
}

async function send(client: OpenAI, r: Req): Promise<Out> {
  const api = process.env.BUMPSCAN_API;
  if (api !== 'chat') {
    try {
      return await withRetry(() => viaResponses(client, r));
    } catch (e) {
      if (api === 'responses' || ![400, 404, 405, 501].includes(statusOf(e) ?? 0)) throw e;
      debug('responses API unavailable, falling back to chat:', (e as Error).message);
    }
  }
  return withRetry(() => viaChat(client, r));
}

const strictOn = () => process.env.BUMPSCAN_STRICT === '1';

export function schemaInstruction(schema: Record<string, unknown>): string {
  return `Respond with only a JSON object matching this JSON Schema: ${JSON.stringify(schema)}`;
}

async function callLive(c: LlmCall, model: string, effort: string): Promise<Out & { repaired?: boolean }> {
  const client = makeClient();
  const strict = strictOn();
  const out = await send(client, {
    model,
    label: c.label,
    system: c.system,
    texts: strict ? [c.prefix, c.task] : [c.prefix, `${c.task}\n\n${schemaInstruction(c.schema)}`],
    effort,
    cacheKey: c.cacheKey,
    strict: strict ? { name: c.schemaName, schema: c.schema } : undefined,
  });
  try {
    parseChecked(out.raw, c.schema);
    return out;
  } catch (e) {
    debug(`${c.label}: invalid JSON (${(e as Error).message}); one repair call`);
  }
  const fix = await send(client, {
    model,
    label: `${c.label} (repair)`,
    system: 'You repair malformed JSON. Output only the corrected JSON object, nothing else.',
    texts: [`Fix this to valid JSON matching the schema.\n\nSchema: ${JSON.stringify(c.schema)}\n\nBroken text:\n${out.raw}`],
    effort: 'low',
  });
  return {
    raw: fix.raw,
    repaired: true,
    usage: {
      inputTokens: sum(out.usage.inputTokens, fix.usage.inputTokens),
      cachedTokens: out.usage.cachedTokens,
      outputTokens: sum(out.usage.outputTokens, fix.usage.outputTokens),
      reasoningTokens: sum(out.usage.reasoningTokens, fix.usage.reasoningTokens),
    },
  };
}

const sum = (a?: number, b?: number) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0));

/** Parse and loosely validate: must be an object; missing required keys are an error. */
function parseChecked<T>(raw: string, schema: Record<string, unknown>): T {
  const v = parseJsonLoose<Record<string, unknown>>(raw);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Savant returned invalid JSON (not an object)');
  const missing = ((schema.required as string[] | undefined) ?? []).filter((k) => !(k in v));
  if (missing.length) throw new Error(`Savant returned invalid JSON (missing keys: ${missing.join(', ')})`);
  return v as T;
}

/** After a failed repair: take what parses and default missing top-level keys by schema type. */
function lenient<T>(raw: string, schema: Record<string, unknown>): T {
  const v = parseJsonLoose<Record<string, unknown>>(raw);
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Savant returned invalid JSON (not an object)');
  const props = (schema.properties ?? {}) as Record<string, { type?: string }>;
  for (const k of (schema.required as string[] | undefined) ?? []) {
    if (!(k in v)) v[k] = props[k]?.type === 'array' ? [] : props[k]?.type === 'string' ? '' : null;
  }
  return v as T;
}

/**
 * CONTRACT (owner: llm+verify agent)
 * SubQ Savant via the OpenAI SDK: baseURL https://api.subq.ai/v1 (env SUBQ_BASE_URL),
 * key env SUBQ_API_KEY, model default 'subq-savant-1.4' (env BUMPSCAN_MODEL).
 * Responses API, always streamed (stream:true); the JSON schema is appended to the task text (strict
 * json_schema only with BUMPSCAN_STRICT=1). On 404 falls back to streamed Chat Completions (BUMPSCAN_API=responses|chat).
 * Timeouts: BUMPSCAN_TIMEOUT_MS (30 min total), BUMPSCAN_HEADERS_MS (2 min until the response starts) and BUMPSCAN_IDLE_MS (15 min without events once started) -> abort, up to 2 retries.
 * Invalid JSON gets one cheap repair call (no prefix, effort low).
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
  let data: T;
  try {
    data = parseChecked<T>(out.raw, call.schema);
  } catch {
    data = lenient<T>(out.raw, call.schema);
  }
  const latencyMs = Date.now() - started;

  try {
    await mkdir(dir, { recursive: true });
    const note = 'keeps recorded model responses out of git';
    if (!process.env.BUMPSCAN_RECORDINGS) await ensureGitignore(path.dirname(dir), note);
    await ensureGitignore(dir, note);
    const rec: Recording = { raw: out.raw, usage: out.usage, model, label: call.label, recordedAt: new Date().toISOString() };
    await writeFile(file, JSON.stringify(rec, null, 2));
  } catch (e) {
    debug('could not write recording:', (e as Error).message);
  }
  return { data, raw: out.raw, fromRecording: false, latencyMs, usage: out.usage };
}
