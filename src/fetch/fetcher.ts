import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { Readable } from 'node:stream';
import * as tar from 'tar';
import { unzipSync } from 'fflate';
import type { ResolvedPkg } from '../types.js';
import { cacheRoot } from '../util/run.js';

/**
 * CONTRACT (owner: fetch+pack agent)
 * Downloads a package archive (npm .tgz, PyPI wheel .whl or sdist .tar.gz/.zip) into the cache
 * (cacheRoot()/pkgs/<eco>/<safe-name>@<version>/), verifies integrity (npm SRI sha512 / PyPI sha256),
 * extracts it with path-traversal guards (no symlinks, no absolute paths, no ".."), and returns the
 * folder holding the package files (npm: contents of the tarball's top folder; PyPI: unpacked wheel root).
 * eco === 'local' returns p.localDir unchanged. NEVER executes package code.
 */
export async function fetchPkg(p: ResolvedPkg): Promise<string> {
  if (p.eco === 'local') {
    if (!p.localDir) throw new Error(`local package ${p.name} has no localDir`);
    return p.localDir;
  }
  const safe = p.name.replace(/\//g, '__');
  const dest = path.join(cacheRoot(), 'pkgs', p.eco, `${safe}@${p.version}`);
  const marker = path.join(dest, '.ok');
  if (await exists(marker)) return dest;
  if (!p.url) throw new Error(`no download url for ${p.name}@${p.version}`);

  const res = await fetch(p.url, { signal: AbortSignal.timeout(5 * 60_000) });
  if (!res.ok) throw new Error(`GET ${p.url} -> ${res.status} ${res.statusText}`);
  const buf = Buffer.from(await res.arrayBuffer()); // body is covered by the same signal
  verifyIntegrity(p, buf);

  await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(dest, { recursive: true });
  const fname = (p.filename ?? p.url.split('?')[0].split('/').pop() ?? '').toLowerCase();
  if (fname.endsWith('.whl') || fname.endsWith('.zip')) extractZip(buf, dest);
  else await extractTar(buf, dest);
  await fs.writeFile(marker, '');
  return dest;
}

async function exists(f: string): Promise<boolean> {
  try {
    await fs.access(f);
    return true;
  } catch {
    return false;
  }
}

function verifyIntegrity(p: ResolvedPkg, buf: Buffer): void {
  if (p.integrity) {
    const m = /^(sha512|sha384|sha256|sha1)-(.+)$/.exec(p.integrity.trim().split(/\s+/)[0]);
    if (m) {
      const got = createHash(m[1]).update(buf).digest('base64');
      if (got !== m[2]) throw new Error(`integrity mismatch for ${p.name}@${p.version}`);
      return;
    }
  }
  if (p.sha256) {
    const got = createHash('sha256').update(buf).digest('hex');
    if (got !== p.sha256.toLowerCase()) throw new Error(`sha256 mismatch for ${p.name}@${p.version}`);
  }
}

async function extractTar(buf: Buffer, dest: string): Promise<void> {
  await tar.extract({
    input: Readable.from([buf]),
    cwd: dest,
    strip: 1,
    filter: (_p: string, entry: any) => entry.type === 'File' || entry.type === 'Directory',
  } as any);
}

/** Safe zip extraction: rejects absolute, `..` and escaping paths. */
export function extractZip(buf: Uint8Array, dest: string): void {
  const files = unzipSync(buf);
  const root = path.resolve(dest);
  const writes: [string, Uint8Array][] = [];
  for (const [name, data] of Object.entries(files)) {
    if (name.endsWith('/')) continue;
    const norm = name.replace(/\\/g, '/');
    if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm) || norm.split('/').includes('..')) {
      throw new Error(`unsafe path in archive: ${name}`);
    }
    const target = path.resolve(root, norm);
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`unsafe path in archive: ${name}`);
    }
    writes.push([target, data]);
  }
  for (const [t, d] of writes) {
    fsSync.mkdirSync(path.dirname(t), { recursive: true });
    fsSync.writeFileSync(t, d);
  }
}
