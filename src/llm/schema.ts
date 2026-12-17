import type { Capability, ChangeKind, Severity } from '../types.js';

/** Strict JSON schemas matching types.ts BreakFinding / BehaviorFinding. */

const CHANGE_KINDS: ChangeKind[] = [
  'removed', 'renamed', 'signature', 'behavior', 'default', 'type', 'config', 'module-format', 'peer', 'other',
];
const CAPABILITIES: Capability[] = [
  'network', 'env', 'filesystem', 'process', 'eval', 'install-hook', 'native-build', 'obfuscation', 'env-gated', 'other',
];
const SEVERITIES: Severity[] = ['high', 'medium', 'low'];

const obj = (properties: Record<string, unknown>): Record<string, unknown> => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});

const CITATION = obj({
  path: { type: 'string', description: 'Path exactly as shown in the context, e.g. new/express/lib/router.js' },
  start: { type: 'integer', description: 'First line number (1-based, from the "N|" prefix)' },
  end: { type: 'integer', description: 'Last line number (inclusive)' },
  quote: { type: 'string', description: 'Short verbatim snippet (<=160 chars) from the cited lines, without the "N| " prefix' },
});

const citations = { type: 'array', items: CITATION };

const BREAK_PROPS: Record<string, unknown> = {
  title: { type: 'string' },
  severity: { type: 'string', enum: SEVERITIES },
  confidence: { type: 'number', minimum: 0, maximum: 1 },
  change_kind: { type: 'string', enum: CHANGE_KINDS },
  user_site: CITATION,
  more_sites: { type: 'array', items: CITATION, description: 'Every OTHER repo/ location affected by the same break (imports, calls, JSX uses, type refs). Compact: quote is the single key line, short. Max ~200.' },
  cause: citations,
  old_vs_new: { type: 'string', description: 'What the old version did versus what the new one does' },
  fix: { type: 'string', description: 'Concrete fix for the user code' },
};
// symbols is OPTIONAL (not in `required`) and only offered when BUMPSCAN_SYMBOLS_PROMPT=1 (see prompts.ts), so strict mode and old recordings are unaffected
const BREAK_FINDING =
  process.env.BUMPSCAN_SYMBOLS_PROMPT === '1'
    ? {
        ...obj(BREAK_PROPS),
        properties: {
          ...BREAK_PROPS,
          symbols: { type: 'array', items: { type: 'string' }, description: 'Exact API identifiers whose change causes this break, as they appear in the user code' },
        },
      }
    : obj(BREAK_PROPS);

const BEHAVIOR_FINDING = obj({
  title: { type: 'string' },
  severity: { type: 'string', enum: SEVERITIES },
  confidence: { type: 'number', minimum: 0, maximum: 1 },
  capability: { type: 'string', enum: CAPABILITIES },
  package: { type: 'string', description: 'name@version of the package containing the behavior' },
  summary: { type: 'string' },
  evidence: citations,
  flow: citations,
  reachable_from: citations,
  in_changelog: { type: 'boolean' },
  changelog_quote: { type: ['string', 'null'] },
});

export const BREAKAGE_SCHEMA: Record<string, unknown> = obj({
  summary: { type: 'string' },
  findings: { type: 'array', items: BREAK_FINDING },
});

export const BEHAVIOR_SCHEMA: Record<string, unknown> = obj({
  summary: { type: 'string' },
  findings: { type: 'array', items: BEHAVIOR_FINDING },
});

export const PATCH_SCHEMA: Record<string, unknown> = obj({
  diff: { type: 'string', description: 'Unified diff, paths relative to repo root with a/ b/ prefixes' },
  notes: { type: 'string' },
});
