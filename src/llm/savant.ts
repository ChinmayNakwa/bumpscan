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
 * Rate limits: sliding 60s window of input tokens (env BUMPSCAN_TPM, default 5_000_000), at most
 * 1 in-flight call above 1M tokens; retry 429/5xx/network with exponential backoff + jitter (6 tries).
 * Throws a clear error if no key and no recording ("set SUBQ_API_KEY or run with --dry-run").
 * Parses JSON robustly (strips ``` fences).
 */
export async function callSavant<T>(call: LlmCall): Promise<LlmResult<T>> {
  throw new Error('TODO callSavant');
}
