import type { PackedContext, Report } from './types.js';
import type { UpgradeSpec } from './resolve/spec.js';

export interface ScanOptions {
  spec: UpgradeSpec;
  /** for eco 'local': folders of the old and new package */
  localOld?: string;
  localNew?: string;
  repoDir: string;
  maxTokens?: number;
  effort?: 'low' | 'high' | 'max';
  fullOld?: boolean;
  /** only resolve, fetch and pack; no LLM call */
  dryRun?: boolean;
  /** which calls to make */
  calls?: { breakage?: boolean; behavior?: boolean; patch?: boolean };
  /** run tsc on the patched temp copy */
  typecheck?: boolean;
  log?: (msg: string) => void;
}

export interface ScanResult {
  report: Report;
  ctx: PackedContext;
}

/**
 * CONTRACT (owner: integration agent): resolve old/new trees -> diffTrees -> flags -> fetch ->
 * pack -> calls A and B (shared cacheKey = ctx.prefixHash) -> verify -> snippets -> verdict -> Report.
 * dryRun returns a Report with empty findings and verdict GO with reason "dry run".
 */
export async function scan(opts: ScanOptions): Promise<ScanResult> {
  throw new Error('TODO scan');
}
