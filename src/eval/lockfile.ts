import fs from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';

export const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'] as const;

const clean = (v?: string | null): string | null => {
  if (!v) return null;
  const m = /^[~^=v]*([0-9][^\s(_]*)/.exec(v.trim());
  return m && semver.valid(m[1]) ? m[1] : null;
};

/**
 * Installed version of `pkg` according to a lockfile's text (package-lock v1/v2/v3, yarn classic/berry,
 * pnpm v5-v9). Prefers the top-level (hoisted) entry. Returns null when absent.
 */
export function lockVersion(file: string, text: string, pkg: string): string | null {
  const base = path.basename(file);
  if (base === 'package-lock.json' || base === 'npm-shrinkwrap.json') return fromNpmLock(text, pkg);
  if (base === 'yarn.lock') return fromYarnLock(text, pkg);
  if (base === 'pnpm-lock.yaml') return fromPnpmLock(text, pkg);
  return null;
}

function fromNpmLock(text: string, pkg: string): string | null {
  let lock: any;
  try {
    lock = JSON.parse(text);
  } catch {
    return null;
  }
  const direct = lock.packages?.[`node_modules/${pkg}`]?.version ?? lock.dependencies?.[pkg]?.version;
  if (direct) return clean(direct);
  // monorepo workspaces: any nested install
  for (const [k, v] of Object.entries<any>(lock.packages ?? {})) {
    if (k.endsWith(`node_modules/${pkg}`) && v?.version) return clean(v.version);
  }
  return null;
}

function fromYarnLock(text: string, pkg: string): string | null {
  const found: string[] = [];
  const blocks = text.split(/\n\s*\n/);
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => !l.startsWith('#'));
    const head = lines[0] ?? '';
    if (!head || /^\s/.test(head)) continue;
    const specs = head.replace(/:$/, '').split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
    if (!specs.some((s) => s.startsWith(`${pkg}@`))) continue;
    for (const l of lines.slice(1)) {
      const m = /^\s+version:?\s+"?([^"\s]+)"?/.exec(l);
      if (m) {
        found.push(m[1]);
        break;
      }
    }
  }
  const valid = found.map(clean).filter((v): v is string => !!v);
  return valid.sort(semver.rcompare)[0] ?? null;
}

function fromPnpmLock(text: string, pkg: string): string | null {
  const esc = pkg.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  // importers / dependencies: "  express:\n    specifier: ^4.18.2\n    version: 4.18.2(...)"
  const imp = new RegExp(`^\\s+'?${esc}'?:\\s*\\n\\s+specifier:[^\\n]*\\n\\s+version:\\s*([^\\s(]+)`, 'm').exec(text);
  if (imp) return clean(imp[1]);
  // v5/v6 inline: "  express: 4.18.2" under dependencies
  const inline = new RegExp(`^\\s+'?${esc}'?:\\s+'?([0-9][^\\s'(]*)`, 'm').exec(text);
  if (inline) return clean(inline[1]);
  // packages: "/express@4.18.2:" or "express@4.18.2:" or "/express/4.18.2:"
  const pk = new RegExp(`^\\s+'?/?${esc}[@/]([0-9][^\\s:'(_]*)`, 'gm');
  const vs = [...text.matchAll(pk)].map((m) => clean(m[1])).filter((v): v is string => !!v);
  return vs.sort(semver.rcompare)[0] ?? null;
}

/** Looks for a lockfile in dir (then its parents up to root `stop`) and reads the installed version. */
export async function installedVersion(dir: string, stop: string, pkg: string): Promise<string | null> {
  let cur = path.resolve(dir);
  const top = path.resolve(stop);
  for (;;) {
    for (const f of LOCKFILES) {
      const text = await fs.readFile(path.join(cur, f), 'utf8').catch(() => null);
      if (text) {
        const v = lockVersion(f, text, pkg);
        if (v) return v;
      }
    }
    if (cur === top || path.dirname(cur) === cur) return null;
    cur = path.dirname(cur);
  }
}

/** Same lookup against raw.githubusercontent.com at a given commit. */
export async function remoteInstalledVersion(repo: string, sha: string, subdir: string | undefined, pkg: string): Promise<string | null> {
  const dirs = [subdir?.replace(/^\/+|\/+$/g, '') ?? '', ''].filter((d, i, a) => a.indexOf(d) === i);
  for (const d of dirs) {
    for (const f of LOCKFILES) {
      try {
        const res = await fetch(`https://raw.githubusercontent.com/${repo}/${sha}/${d ? d + '/' : ''}${f}`, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) continue;
        const v = lockVersion(f, await res.text(), pkg);
        if (v) return v;
      } catch {
        /* try next */
      }
    }
  }
  return null;
}
