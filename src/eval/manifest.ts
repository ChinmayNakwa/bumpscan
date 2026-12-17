import semver from 'semver';
import { resolveNpmVersion } from '../resolve/npm.js';
import type { PrFile } from './github.js';

export interface VersionChange {
  file: string;
  from: string;
  to: string;
}

const IGNORED_PREFIX = /^(workspace:|npm:|file:|link:|git|http|github:|portal:|patch:|catalog:)/;

const VERSIONISH = /^[\s\d^~<>=*xX|.\-+a-zA-Z]*$/;
const looksLikeRange = (v: string) => /^[\^~<>=v]*\s*(\d|\*|x\b|X\b)/.test(v) && !/\s(--|-[a-z])/.test(v) && VERSIONISH.test(v) && !/[a-z]{3,}\s/i.test(v);

/**
 * Finds `-  "pkg": "^4"` / `+  "pkg": "^5"` lines in a package.json patch. Script lines such as
 * `"eslint": "eslint . --fix"` are ignored, as are workspace:/npm:/file: specs. When the package
 * appears several times (peerDependencies + devDependencies), the first pair without `||` wins.
 */
export function parseManifestPatch(patch: string, pkg: string): { from: string; to: string } | null {
  const re = new RegExp(`^([+-])\\s*"${pkg.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}"\\s*:\\s*"([^"]+)"`);
  const minus: string[] = [];
  const plus: string[] = [];
  for (const line of patch.split('\n')) {
    const m = re.exec(line);
    if (!m) continue;
    const v = m[2].trim();
    if (IGNORED_PREFIX.test(v) || !looksLikeRange(v)) continue;
    (m[1] === '-' ? minus : plus).push(v);
  }
  const pairs: { from: string; to: string }[] = [];
  for (let k = 0; k < Math.min(minus.length, plus.length); k++) {
    if (minus[k] !== plus[k]) pairs.push({ from: minus[k], to: plus[k] });
  }
  return pairs.find((p) => !p.to.includes('||')) ?? pairs[0] ?? null;
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** Chooses the package.json patch that changes `pkg`, nearest to `subdir`. */
export function findVersionChange(files: PrFile[], pkg: string, subdir?: string): VersionChange | null {
  const sub = (subdir ?? '').replace(/^\/+|\/+$/g, '');
  const cands: (VersionChange & { score: number })[] = [];
  for (const f of files) {
    if (!/(^|\/)package\.json$/.test(f.filename) || !f.patch) continue;
    const c = parseManifestPatch(f.patch, pkg);
    if (!c) continue;
    const d = dirOf(f.filename);
    let score: number;
    if (d === sub) score = 0;
    else if (sub && d && sub.startsWith(d + '/')) score = 1 + (sub.length - d.length) / 1000;
    else if (!d) score = 1.5;
    else score = 2 + d.length / 1000;
    cands.push({ file: f.filename, ...c, score });
  }
  cands.sort((a, b) => a.score - b.score);
  return cands[0] ? { file: cands[0].file, from: cands[0].from, to: cands[0].to } : null;
}

export async function concreteVersion(name: string, range: string): Promise<string> {
  const clean = semver.valid(range);
  if (clean) return clean;
  // the PR states a range; its lowest version is the most faithful concrete reading
  try {
    const min = semver.minVersion(range)?.version;
    if (min) return await resolveNpmVersion(name, min);
  } catch {
    /* not a semver range */
  }
  return resolveNpmVersion(name, range);
}

const GOLD_EXCLUDE: RegExp[] = [
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|poetry\.lock|uv\.lock|Pipfile\.lock)$/,
  /(^|\/)package\.json$/,
  /\.(md|mdx|markdown|rst|txt)$/i,
  /(^|\/)docs?\//i,
  /\.snap$/,
  /(^|\/)__snapshots__\//,
  /(^|\/)(CHANGELOG|HISTORY|CHANGES|LICENSE)[^/]*$/i,
  /(^|\/)\.github\//,
  /\.(png|jpe?g|gif|svg|ico|webp|bmp|woff2?|ttf|eot|pdf|mp4|mov)$/i,
];

const PY_GOLD_EXCLUDE: RegExp[] = [
  /(^|\/)(setup\.py|setup\.cfg|pyproject\.toml|tox\.ini|MANIFEST\.in|Pipfile)$/,
  /(^|\/)requirements[^/]*\.(txt|in)$/,
  /(^|\/)(package-lock|npm-shrinkwrap)\.json$/,
  /\.(lock|rst|ipynb|ya?ml|toml|cfg|ini)$/i,
];

export function isGoldFile(p: string, eco: 'npm' | 'pypi' = 'npm'): boolean {
  if (GOLD_EXCLUDE.some((r) => r.test(p))) return false;
  return eco !== 'pypi' || !PY_GOLD_EXCLUDE.some((r) => r.test(p));
}

/** Filters PR files into the gold set, restricted to subdir and made relative to it. */
export function goldFiles(files: string[], subdir?: string, eco: 'npm' | 'pypi' = 'npm'): string[] {
  const sub = (subdir ?? '').replace(/^\/+|\/+$/g, '');
  const out = new Set<string>();
  for (const f of files) {
    if (!isGoldFile(f, eco)) continue;
    if (sub) {
      if (!f.startsWith(sub + '/')) continue;
      out.add(f.slice(sub.length + 1));
    } else out.add(f);
  }
  return [...out].sort();
}

/**
 * Splits predicted repo-relative paths (already relative to the scanned dir, like gold) into kept
 * ones and excluded manifest/lockfile/doc paths, using exactly the gold exclusion filter.
 */
export function splitPredicted(paths: string[], eco: 'npm' | 'pypi' = 'npm'): { kept: string[]; excluded: string[] } {
  const kept: string[] = [];
  const excluded: string[] = [];
  for (const p of paths) (isGoldFile(p, eco) ? kept : excluded).push(p);
  return { kept, excluded };
}
