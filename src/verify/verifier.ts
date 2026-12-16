import type { BehaviorFinding, BreakFinding, Checked, PackedContext, Snippet } from '../types.js';

/**
 * CONTRACT (owner: llm+verify agent). Deterministic, no LLM.
 * Citation check: path exists in ctx (repairs a unique suffix match, noting 'path-corrected'),
 * line range valid (clamps), quote (whitespace-normalised, "N| " prefix stripped) found within
 * [start-3, end+3] (re-anchors lines, noting 'lines-adjusted').
 * Break: verified if user_site is a valid repo/ citation and >=1 valid non-repo cause;
 *   'weak' if user_site valid but no cause verifies or the repo file neither imports the package
 *   nor is a config/manifest file; else 'dropped'.
 * Behavior: verified if >=1 valid non-repo evidence citation AND a capability token regex
 *   matches the cited lines (network/env/filesystem/process/eval/install-hook/native-build;
 *   obfuscation/env-gated/other skip the token check); 'weak' if citations valid but token check
 *   fails; else 'dropped'. Invalid reachable_from/flow entries are removed with a note.
 * ids: B1.. for breaks, H1.. for behaviors, in input order.
 */
export function verifyBreaks(raw: BreakFinding[], ctx: PackedContext): Checked<BreakFinding>[] {
  throw new Error('TODO');
}
export function verifyBehaviors(raw: BehaviorFinding[], ctx: PackedContext): Checked<BehaviorFinding>[] {
  throw new Error('TODO');
}
/** CONTRACT: snippets (±4 lines of context) for every citation in non-dropped findings, keyed `${path}:${start}-${end}`. */
export function buildSnippets(
  breaks: Checked<BreakFinding>[],
  behaviors: Checked<BehaviorFinding>[],
  ctx: PackedContext,
): Record<string, Snippet> {
  throw new Error('TODO');
}
