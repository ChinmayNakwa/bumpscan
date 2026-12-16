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
