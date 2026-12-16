import type { PkgFlags, ResolvedPkg, Tree } from '../types.js';
import { fetchJson, run } from '../util/run.js';
import { normalizePypiName } from './spec.js';

const PYPI = process.env.BUMPSCAN_PYPI ?? 'https://pypi.org/pypi';

/**
 * Picks the file to read for a release. Wheels first: reading a wheel never runs code,
 * while building an sdist runs setup.py. We only ever download and unpack, never build.
 */
export async function pypiRelease(name: string, version: string): Promise<ResolvedPkg> {
  const doc = await fetchJson(`${PYPI}/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`);
  const files: any[] = doc.urls ?? [];
  const wheels = files.filter((f) => f.packagetype === 'bdist_wheel');
  const pick =
    wheels.find((f) => /-py3-none-any\.whl$/.test(f.filename)) ??
    wheels.find((f) => /-none-any\.whl$/.test(f.filename)) ??
    wheels.find((f) => /manylinux.*x86_64\.whl$/.test(f.filename)) ??
    wheels[0] ??
    files.find((f) => f.packagetype === 'sdist');
  if (!pick) throw new Error(`No downloadable files for ${name}==${version}`);
  return {
    eco: 'pypi',
    name: doc.info?.name ?? name,
    version,
    url: pick.url,
    sha256: pick.digests?.sha256,
    filename: pick.filename,
  };
}

export async function resolvePypiVersion(name: string, spec: string): Promise<string> {
  if (spec !== 'latest' && /^[0-9][\w.!+-]*$/.test(spec)) return spec;
  const doc = await fetchJson(`${PYPI}/${encodeURIComponent(name)}/json`);
  if (spec === 'latest') return doc.info.version;
  throw new Error(`PyPI versions must be exact (got "${spec}")`);
}

/** Earliest file upload time of name==version, or undefined if unknown. */
export async function pypiUploadTime(name: string, version: string): Promise<string | undefined> {
  try {
    const doc = await fetchJson(`${PYPI}/${encodeURIComponent(name)}/${encodeURIComponent(version)}/json`);
    const ts = ((doc.urls ?? []) as any[]).map((f) => Date.parse(f.upload_time_iso_8601)).filter((t) => Number.isFinite(t));
    return ts.length ? new Date(Math.min(...ts)).toISOString() : undefined;
  } catch {
    return undefined;
  }
}

/** RFC 3339 cutoff one day after the release, so each side resolves as of its own release. */
export function excludeNewerCutoff(uploadIso: string): string {
  return new Date(Date.parse(uploadIso) + 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');
}

/**
 * Newest CPython released (stable) at least ~6 months before the upload, so old releases
 * resolve against wheels that existed for their era. BUMPSCAN_PYTHON overrides.
 */
export function pythonForDate(uploadIso?: string): string {
  const override = process.env.BUMPSCAN_PYTHON;
  if (override) return override;
  const t = uploadIso ? Date.parse(uploadIso) : NaN;
  if (!Number.isFinite(t)) return '3.12';
  const steps: [string, string][] = [
    ['2020-04-01', '3.7'],
    ['2021-04-01', '3.8'],
    ['2022-04-01', '3.9'],
    ['2023-04-01', '3.10'],
    ['2024-04-01', '3.11'],
    ['2025-04-01', '3.12'],
  ];
  for (const [limit, v] of steps) if (t < Date.parse(limit)) return v;
  return '3.13';
}

/** Python version for a scan, derived from the OLDER release so both trees are comparable. */
export async function pypiPythonFor(name: string, olderVersion: string): Promise<string> {
  return pythonForDate(await pypiUploadTime(name, olderVersion));
}

export function uvCompileArgs(pythonVersion: string, uploadIso?: string): string[] {
  const args = ['pip', 'compile', '-', '--only-binary', ':all:', '--python-version', pythonVersion, '--no-header', '--no-annotate', '--quiet'];
  if (uploadIso) args.push('--exclude-newer', excludeNewerCutoff(uploadIso));
  return args;
}

/** Resolves both sides of a scan with the same Python version (from the older release). */
export async function resolvePypiTrees(name: string, from: string, to: string): Promise<[Tree, Tree]> {
  const py = await pypiPythonFor(name, from);
  return Promise.all([resolvePypiTree(name, from, py), resolvePypiTree(name, to, py)]);
}

/**
 * Resolves the dependency tree with `uv pip compile --only-binary :all:` so the resolver
 * never builds an sdist (which would execute package code). If that fails, we fall back to
 * the root package only and say so in the report.
 */
export async function resolvePypiTree(name: string, version: string, pythonVersion?: string): Promise<Tree> {
  const notes: string[] = [];
  const pins: [string, string][] = [];
  const uploaded = await pypiUploadTime(name, version);
  if (!uploaded) notes.push(`Upload time of ${name}==${version} unknown; transitive deps resolved as of today.`);
  const r = await run(
    'uv',
    uvCompileArgs(pythonVersion ?? pythonForDate(uploaded), uploaded),
    { input: `${name}==${version}\n`, timeoutMs: 5 * 60_000 },
  );
  if (r.code === 0) {
    for (const line of r.stdout.split('\n')) {
      const m = /^([A-Za-z0-9._-]+)==([^\s;]+)/.exec(line.trim());
      if (m) pins.push([m[1], m[2]]);
    }
  } else {
    notes.push(`Dependency resolution without building sdists failed; analysed ${name} alone. (${r.stderr.trim().split('\n').pop()})`);
    pins.push([name, version]);
  }
  const pkgs = new Map<string, ResolvedPkg>();
  let root: ResolvedPkg | undefined;
  for (const [n, v] of pins) {
    const rel = await pypiRelease(n, v);
    pkgs.set(`${normalizePypiName(n)}@${v}`, { ...rel, name: normalizePypiName(n) });
    if (normalizePypiName(n) === normalizePypiName(name)) root = { ...rel, name: normalizePypiName(n) };
  }
  if (!root) throw new Error(`Resolution did not include ${name}`);
  return { root, pkgs, notes };
}

export async function pypiFlags(name: string, version: string, prevVersion?: string): Promise<PkgFlags> {
  const flags: string[] = [];
  try {
    const doc = await fetchJson(`${PYPI}/${encodeURIComponent(name)}/json`);
    const files: any[] = doc.releases?.[version] ?? [];
    const uploaded = files.map((f) => Date.parse(f.upload_time_iso_8601)).filter(Boolean);
    if (uploaded.length && Date.now() - Math.min(...uploaded) < 7 * 86_400_000) flags.push('published<7d');
    if (files.length && !files.some((f) => f.packagetype === 'bdist_wheel')) flags.push('sdist-only');
    if (!prevVersion) {
      const all = Object.values<any[]>(doc.releases ?? {}).flat().map((f) => Date.parse(f.upload_time_iso_8601));
      const first = Math.min(...all.filter(Boolean));
      if (Number.isFinite(first) && Date.now() - first < 30 * 86_400_000) flags.push('new-package<30d');
    }
  } catch {
    flags.push('registry-metadata-unavailable');
  }
  return { name, version, flags };
}
