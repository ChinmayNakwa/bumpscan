import { runB1, runB2, type BaselineInput } from './baselines.js';
import { type Hunk } from './hunks.js';
import { rescoreSystem } from './rescore.js';
import type { SystemResult } from './render.js';

export async function runBaselinesFor(
  names: string[],
  input: BaselineInput,
  gold: string[],
  hunks: Record<string, Hunk[]>,
  log: (m: string) => void,
): Promise<Record<string, SystemResult>> {
  const out: Record<string, SystemResult> = {};
  for (const n of names) {
    const fn = n === 'b1' ? runB1 : n === 'b2' ? runB2 : undefined;
    if (!fn) continue;
    try {
      log(`  baseline ${n}`);
      const r = await fn(input);
      out[n] = rescoreSystem({ predicted: r.predicted, cites: r.cites, tokens: r.tokens, latencyMs: r.latencyMs, notes: r.notes }, gold, hunks, input.eco);
    } catch (e) {
      out[n] = { ...rescoreSystem({ predicted: [], cites: [] }, gold, hunks, input.eco), error: (e as Error).message.split('\n')[0] };
    }
  }
  return out;
}
