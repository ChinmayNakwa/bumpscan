import type { Ecosystem } from '../types.js';

export interface UpgradeSpec {
  eco: Ecosystem;
  name: string;
  from: string;
  to: string;
}

/**
 * Parses an upgrade spec:
 *   express@4.21.2..5.1.0
 *   @scope/pkg@^1..^2          (npm ranges are resolved to the highest match)
 *   pypi:openai@0.28.1..1.3.0
 *   npm:zod@3..4
 */
export function parseSpec(input: string, defaultEco: Ecosystem = 'npm'): UpgradeSpec {
  let s = input.trim();
  let eco: Ecosystem = defaultEco;
  const m = /^(npm|pypi):(.*)$/.exec(s);
  if (m) {
    eco = m[1] as Ecosystem;
    s = m[2];
  }
  const at = s.lastIndexOf('@');
  if (at <= 0) throw new Error(`Bad spec "${input}". Expected name@from..to, e.g. express@4.21.2..5.1.0`);
  const name = s.slice(0, at);
  const range = s.slice(at + 1);
  const parts = range.split('..');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Bad version range "${range}" in "${input}". Expected from..to`);
  }
  return { eco, name, from: parts[0], to: parts[1] };
}

/** PyPI names compare case-insensitively with -, _ and . treated alike (PEP 503). */
export const normalizePypiName = (n: string) => n.toLowerCase().replace(/[-_.]+/g, '-');

/** A package to review before it is added to a repo for the first time. */
export interface AddSpec {
  eco: Ecosystem;
  name: string;
  /** exact version, npm range/dist-tag, or 'latest' (default) */
  version: string;
}

/**
 * Parses an add spec: express | express@5.1.0 | @scope/pkg | @scope/pkg@^2 | pypi:requests@2.32.3 | npm:zod@next.
 * No version -> 'latest'. Rejects ranges with "..".
 */
export function parseAddSpec(input: string, defaultEco: Ecosystem = 'npm'): AddSpec {
  let s = input.trim();
  let eco: Ecosystem = defaultEco;
  const m = /^(npm|pypi):(.*)$/.exec(s);
  if (m) {
    eco = m[1] as Ecosystem;
    s = m[2];
  }
  if (s.includes('..')) throw new Error(`"${input}" looks like an upgrade range. Use \`bumpscan scan ${input}\` for upgrades; \`add\` takes name[@version]`);
  const at = s.lastIndexOf('@');
  const name = at > 0 ? s.slice(0, at) : s;
  const version = at > 0 ? s.slice(at + 1) : 'latest';
  if (!name || name === '@' || !version) throw new Error(`Bad spec "${input}". Expected name[@version], e.g. express or pypi:requests@2.32.3`);
  return { eco, name, version };
}
