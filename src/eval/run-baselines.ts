import { runB1, runB2, type BaselineInput } from './baselines.js';
import { prf } from './metrics.js';
import type { SystemResult } from './render.js';

export async function runBaselinesFor(
  names: string[],
  input: BaselineInput,
  gold: string[],
  log: (m: string) => void,
): Promise<Record<string, SystemResult>> {
  const out: Record<string, SystemResult> = {};
  for (const n of names) {
    const fn = n === 'b1' ? runB1 : n === 'b2' ? runB2 : undefined;
    if (!fn) continue;
    try {
      log(`  baseline ${n}`);
      const r = await fn(input);
      out[n] = { predicted: r.predicted, prf: prf(r.predicted, gold), tokens: r.tokens, latencyMs: r.latencyMs, notes: r.notes };
    } catch (e) {
      out[n] = { predicted: [], prf: prf([], gold), error: (e as Error).message.split('\n')[0] };
    }
  }
  return out;
}
