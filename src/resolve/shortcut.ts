import type { Ecosystem } from '../types.js';

export const EXACT = /^\d+(\.\d+)*([.-]?(a|b|rc|alpha|beta|dev|post|pre)\.?\d*)*(\+[\w.]+)?$/i;

/**
 * `scan <pkg>` shortcut: turn the "installed" value into a usable `from`.
 * npm: ranges are fine (resolved later). PyPI: needs an exact version, not a specifier or 'latest'.
 */
export function shortcutFrom(eco: Ecosystem, name: string, installed: string): string {
  if (eco !== 'pypi' || EXACT.test(installed)) return installed;
  throw new Error(
    `${name} is declared as '${installed}' with no locked version; pass the range explicitly, e.g. bumpscan scan pypi:${name}@<from>..<to>`,
  );
}
