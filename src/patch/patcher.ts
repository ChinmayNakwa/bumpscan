import type { BreakFinding, PackedContext, Report } from '../types.js';
import type { TaskTarget } from '../llm/prompts.js';

/**
 * CONTRACT (owner: integration agent): call C on the cached prefix; `git apply --check` the diff in a
 * temp copy of the repo (node_modules entries symlinked, target package pointed at the new version
 * folder); optionally `tsc --noEmit` if the repo has tsconfig + local tsc; feed errors back, max 2 retries.
 */
export async function makePatch(args: {
  target: TaskTarget;
  breaks: BreakFinding[];
  ctx: PackedContext;
  repoDir: string;
  newPkgDir: string;
  typecheck: boolean;
  effort?: 'low' | 'high' | 'max';
  log?: (m: string) => void;
}): Promise<NonNullable<Report['patch']>> {
  throw new Error('TODO makePatch');
}
