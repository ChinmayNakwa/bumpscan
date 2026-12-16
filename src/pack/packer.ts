import type { Ecosystem, PackedContext, PkgFlags } from '../types.js';

export interface PackInput {
  target: { eco: Ecosystem; name: string; from: string; to: string };
  oldDir: string;
  newDir: string;
  /** transitive packages whose version changed */
  changed: { name: string; oldVersion: string; newVersion: string; oldDir: string; newDir: string }[];
  /** transitive packages that are brand new in the upgrade */
  added: { name: string; version: string; dir: string }[];
  repoDir: string;
  /** hard budget for the whole prefix, default 3_400_000 */
  maxTokens: number;
  /** include every old file instead of only files that differ from new */
  fullOld?: boolean;
  flags: PkgFlags[];
}

/**
 * CONTRACT (owner: fetch+pack agent)
 * Builds the single, stable, cacheable context. Section order is SECTION_ORDER from types.ts;
 * files sorted by path inside each section. Context paths:
 *   old/<name>/<rel>  new/<name>/<rel>  depold/<name>@<v>/<rel>  depnew/<name>@<v>/<rel>
 *   dep/<name>@<v>/<rel>  changelog/<name>.md  meta/manifest-diff.json  repo/<rel>
 * Every file is wrapped as:
 *   <file path="new/express/lib/router.js" section="lib-new" lines="120" flags="minified">
 *   1| first line
 *   2| second line
 *   </file>
 * Each section is preceded by a one-line header comment explaining it (e.g. that old/ only holds
 * files that differ from new/ unless fullOld). Budget trimming drops lowest-priority files first
 * and records them in `excluded`. prefixHash = sha256(prefix).
 */
export async function pack(input: PackInput): Promise<PackedContext> {
  throw new Error('TODO pack');
}

/** CONTRACT: cheap token estimate for code/text (≈ chars / 3.6). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6);
}

/**
 * CONTRACT: module/import names a repo would use for this package.
 * npm: [name]. PyPI: top_level.txt from *.dist-info if present, else name normalised to a module.
 */
export async function importNames(eco: Ecosystem, name: string, pkgDir: string): Promise<string[]> {
  throw new Error('TODO importNames');
}

/** CONTRACT: does this source text import/require one of `names`? (JS/TS and Python syntaxes) */
export function importsAny(text: string, names: string[]): boolean {
  throw new Error('TODO importsAny');
}

/**
 * CONTRACT: changelog text for versions in (from, to], found in the new package folder
 * (CHANGELOG/HISTORY/CHANGES/RELEASES/NEWS .md/.rst/.txt, any case). Returns null when none.
 * Falls back to the whole file (capped ~30K tokens) when version headings cannot be parsed.
 */
export async function extractChangelog(pkgDir: string, from: string, to: string): Promise<string | null> {
  throw new Error('TODO extractChangelog');
}
