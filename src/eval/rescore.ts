import { scoreHunks, type Hunk } from './hunks.js';
import { splitPredicted } from './manifest.js';
import { prf } from './metrics.js';
import type { SystemResult } from './render.js';

type Cite = { path: string; start: number; end: number };

/**
 * Scores raw predictions against gold after applying the gold exclusion filter to predicted files
 * and hunk citations. Excluded counts are kept in manifestFindings / manifestCites.
 * Idempotent: always derive from raw predicted/cites.
 */
export function rescoreSystem(
  raw: Pick<SystemResult, 'predicted' | 'cites' | 'tokens' | 'latencyMs' | 'notes'> & Partial<SystemResult>,
  gold: string[],
  hunks: Record<string, Hunk[]>,
  eco: 'npm' | 'pypi' = 'npm',
  weak?: string[],
): SystemResult {
  const predictedAll = raw.predictedAll ?? raw.predicted;
  const cites: Cite[] = raw.citesAll ?? raw.cites ?? [];
  const { kept, excluded } = splitPredicted(predictedAll, eco);
  const keptCites = cites.filter((c) => splitPredicted([c.path], eco).excluded.length === 0);
  const out: SystemResult = {
    ...raw,
    predicted: kept,
    predictedAll,
    citesAll: cites,
    prf: prf(kept, gold),
    cites: keptCites,
    hunk: scoreHunks(keptCites, hunks),
    manifestFindings: excluded.length,
    manifestCites: cites.length - keptCites.length,
  };
  if (weak) out.prfWeak = prf(splitPredicted(weak, eco).kept, gold);
  return out;
}
