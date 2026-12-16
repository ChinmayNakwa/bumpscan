export interface PRF {
  precision: number;
  recall: number;
  f1: number;
  tp: number;
  fp: number;
  fn: number;
}

export function prf(predicted: Iterable<string>, gold: Iterable<string>): PRF {
  const p = new Set(predicted);
  const g = new Set(gold);
  let tp = 0;
  for (const x of p) if (g.has(x)) tp++;
  const fp = p.size - tp;
  const fn = g.size - tp;
  return fromCounts(tp, fp, fn);
}

/** Empty-set conventions: no predictions -> precision 1 only if gold is empty too, else 0; no gold -> recall 1 only if no predictions. */
export function fromCounts(tp: number, fp: number, fn: number): PRF {
  const precision = tp + fp === 0 ? (fn === 0 ? 1 : 0) : tp / (tp + fp);
  const recall = tp + fn === 0 ? (fp === 0 ? 1 : 0) : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { precision, recall, f1, tp, fp, fn };
}

export function microAverage(rows: PRF[]): PRF {
  return fromCounts(
    rows.reduce((a, r) => a + r.tp, 0),
    rows.reduce((a, r) => a + r.fp, 0),
    rows.reduce((a, r) => a + r.fn, 0),
  );
}
