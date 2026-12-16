import type { BreakFinding } from '../types.js';

/** CONTRACT (owner: llm+verify agent): system prompt shared by every call (stable for caching). */
export const SYSTEM_PROMPT = 'TODO';

export interface TaskTarget { eco: string; name: string; from: string; to: string }

/** CONTRACT: call A, schema BREAKAGE_SCHEMA -> { summary: string; findings: BreakFinding[] } */
export function breakageTask(t: TaskTarget): string {
  throw new Error('TODO');
}
/** CONTRACT: call B, schema BEHAVIOR_SCHEMA -> { summary: string; findings: BehaviorFinding[] } */
export function behaviorTask(t: TaskTarget): string {
  throw new Error('TODO');
}
/** CONTRACT: call C, schema PATCH_SCHEMA -> { diff: string; notes: string }. Paths relative to repo root (no "repo/" prefix), a/ b/ prefixes. */
export function patchTask(t: TaskTarget, breaks: BreakFinding[], previousErrors?: string): string {
  throw new Error('TODO');
}
