import semver from 'semver';
import type { Ecosystem } from '../types.js';
import { fetchJson } from '../util/run.js';
import { packument } from './npm.js';

const PYPI = process.env.BUMPSCAN_PYPI ?? 'https://pypi.org/pypi';

/** npm: highest semver below `version` (prereleases only if `version` is one), preferring non-deprecated. */
export function npmPrevious(doc: any, version: string): string | undefined {
  const versions: Record<string, any> = doc.versions ?? {};
  const wantPre = !!semver.prerelease(version);
  const below = Object.keys(versions)
    .filter((v) => semver.valid(v) && semver.lt(v, version) && (wantPre || !semver.prerelease(v)))
    .sort(semver.rcompare);
  return below.find((v) => !versions[v]?.deprecated) ?? below[0];
}

export interface Pep440 {
  release: number[];
  /** -3 dev, -2 a, -1 b/rc ordering handled by pre rank; 'final' has pre = Infinity */
  pre: number;
  preNum: number;
  post: number;
  dev: number;
}

/** Parses the common PEP 440 shapes; undefined when it does not look like one. */
export function parsePep440(v: string): Pep440 | undefined {
  const m = /^v?(?:\d+!)?(\d+(?:\.\d+)*)(?:[-_.]?(a|alpha|b|beta|c|rc|pre|preview)[-_.]?(\d*))?(?:[-_.]?(?:post|rev|r)[-_.]?(\d*)|-(\d+))?(?:[-_.]?dev[-_.]?(\d*))?(?:\+[a-z0-9.]+)?$/i.exec(v.trim());
  if (!m) return undefined;
  const rank: Record<string, number> = { a: 0, alpha: 0, b: 1, beta: 1, c: 2, rc: 2, pre: 2, preview: 2 };
  return {
    release: m[1].split('.').map(Number),
    pre: m[2] ? rank[m[2].toLowerCase()] : Infinity,
    preNum: m[3] ? Number(m[3]) : 0,
    post: m[4] !== undefined || m[5] !== undefined ? Number(m[4] || m[5] || 0) + 1 : 0,
    dev: m[6] !== undefined ? Number(m[6] || 0) : Infinity,
  };
}

/** negative when a < b. NaN when either does not parse. */
export function comparePep440(a: string, b: string): number {
  const x = parsePep440(a);
  const y = parsePep440(b);
  if (!x || !y) return NaN;
  const n = Math.max(x.release.length, y.release.length);
  for (let i = 0; i < n; i++) {
    const d = (x.release[i] ?? 0) - (y.release[i] ?? 0);
    if (d) return d;
  }
  // a dev release of a final (no pre) sorts before every pre-release of that version
  const key = (p: Pep440) => (p.pre === Infinity && p.dev !== Infinity ? -1 : p.pre);
  const keyDiff = key(x) - key(y);
  if (keyDiff) return keyDiff < 0 ? -1 : 1;
  for (const [p, q] of [[x.preNum, y.preNum], [x.post, y.post], [x.dev, y.dev]] as const) {
    if (p === q) continue;
    return p < q ? -1 : 1;
  }
  return 0;
}

export const isPypiPrerelease = (v: string): boolean => {
  const p = parsePep440(v);
  return p ? p.pre !== Infinity || p.dev !== Infinity : /[a-z]/i.test(v);
};

/** releases: version -> files. Skips releases with no files or only yanked files. */
export function pypiPrevious(releases: Record<string, any[]>, version: string): string | undefined {
  const uploadOf = (v: string) => Math.min(...(releases[v] ?? []).map((f) => Date.parse(f.upload_time_iso_8601)).filter(Number.isFinite));
  const live = Object.keys(releases).filter((v) => {
    const files = releases[v] ?? [];
    return files.length > 0 && !files.every((f) => f.yanked);
  });
  const wantPre = isPypiPrerelease(version);
  const cands = live.filter((v) => v !== version && (wantPre || !isPypiPrerelease(v)));
  const below = cands.filter((v) => {
    const c = comparePep440(v, version);
    if (!Number.isNaN(c)) return c < 0;
    const [tv, tt] = [uploadOf(v), uploadOf(version)];
    return Number.isFinite(tv) && Number.isFinite(tt) && tv < tt;
  });
  below.sort((a, b) => {
    const c = comparePep440(b, a);
    return Number.isNaN(c) ? uploadOf(b) - uploadOf(a) : c;
  });
  return below[0];
}

/**
 * The release published right before `version`: npm = highest non-prerelease semver below it
 * (prereleases only if `version` itself is one), skipping deprecated versions only if others exist;
 * pypi = highest non-yanked release below it by PEP 440-ish ordering (fall back to upload time).
 * undefined when `version` is the first release.
 */
export async function previousRelease(eco: Ecosystem, name: string, version: string): Promise<string | undefined> {
  if (eco === 'npm') return npmPrevious(await packument(name), version);
  if (eco === 'pypi') {
    const doc = await fetchJson(`${PYPI}/${encodeURIComponent(name)}/json`);
    return pypiPrevious(doc.releases ?? {}, version);
  }
  return undefined;
}
