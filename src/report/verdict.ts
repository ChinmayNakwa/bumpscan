import type { BehaviorFinding, BreakFinding, Checked, VerdictLevel } from '../types.js';

/**
 * CONTRACT (owner: llm+verify agent). Ignores 'dropped'.
 * BLOCK: a verified behavior with severity high, or severity medium that is not in the changelog and
 *        whose capability is network/env/process/eval/install-hook/native-build.
 * REVIEW: any verified break, any other verified behavior, or any weak finding.
 * GO: nothing left. reasons: short human sentences.
 */
export function computeVerdict(
  breaks: Checked<BreakFinding>[],
  behaviors: Checked<BehaviorFinding>[],
): { level: VerdictLevel; reasons: string[] } {
  throw new Error('TODO');
}
