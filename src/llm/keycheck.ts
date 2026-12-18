import fs from 'node:fs';
import path from 'node:path';

export const KEY_MISSING_MESSAGE = `SUBQ_API_KEY is not set. Set it, or add --dry-run to only pack the context.
  PowerShell:  $env:SUBQ_API_KEY = "<your key>"
  bash/zsh:    export SUBQ_API_KEY="<your key>"`;

const DEFAULT_BASE_URL = 'https://api.subq.ai/v1';

export interface KeyCheckOpts {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  /** override for tests; default checks BUMPSCAN_RECORDINGS or ./.bumpscan/recordings */
  recordingsExist?: boolean;
  timeoutMs?: number;
}

/**
 * Fail fast on a missing or rejected SUBQ_API_KEY, before any resolving or downloading.
 * Throws only for a missing key (when no recordings could serve the run) or a 401/403 from GET {base}/models;
 * every other probe outcome (network, 404, 5xx, timeout) continues silently.
 */
export async function checkApiKey(o: KeyCheckOpts = {}): Promise<void> {
  const env = o.env ?? process.env;
  if ((env.BUMPSCAN_LLM ?? 'auto').toLowerCase() === 'replay') return;
  const key = env.SUBQ_API_KEY;
  if (!key) {
    const dir = env.BUMPSCAN_RECORDINGS ?? path.join(process.cwd(), '.bumpscan', 'recordings');
    const rec = o.recordingsExist ?? fs.existsSync(dir);
    if (rec) return; // a recording may serve the run; the LLM layer errors later if none matches
    throw new Error(KEY_MISSING_MESSAGE);
  }
  if (env.BUMPSCAN_NO_KEY_CHECK === '1') return;
  const base = (env.SUBQ_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, '');
  try {
    const res = await (o.fetchImpl ?? fetch)(`${base}/models`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
    });
    if (res.status === 401 || res.status === 403) {
      let host = base;
      try { host = new URL(base).host; } catch { /* keep base */ }
      throw Object.assign(new Error(`SUBQ_API_KEY was rejected by ${host} (HTTP ${res.status}). Check the key.`), { rejected: true });
    }
  } catch (e) {
    if ((e as { rejected?: boolean }).rejected) throw e;
    if (env.BUMPSCAN_DEBUG) process.stderr.write(`[bumpscan:llm] key probe failed, continuing: ${(e as Error).message}\n`);
  }
}
