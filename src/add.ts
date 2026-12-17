import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddSpec } from './resolve/spec.js';
import { scan, type ScanResult } from './scan.js';
import { resolveNpmVersion } from './resolve/npm.js';
import { resolvePypiVersion } from './resolve/pypi.js';
import { previousRelease } from './resolve/previous.js';

export interface AddScanOptions {
  spec: AddSpec;
  /** pack this repo into the context too (default: no repo; an empty temp dir is packed instead) */
  repoDir?: string;
  /** eco 'local' only: the package folder to review (name/version come from its package.json) and, optionally, its previous release */
  localNew?: string;
  localOld?: string;
  maxTokens?: number;
  effort?: 'low' | 'high' | 'max';
  dryRun?: boolean;
  /** cooldown signal threshold in days (default 7, 0 disables) */
  minAgeDays?: number;
  log?: (msg: string) => void;
}

/**
 * Install review of a package the repo does not depend on yet.
 * resolve spec.version -> previousRelease() -> scan({ mode: 'add', spec: { from: prev ?? '', to },
 * calls: { breakage: false, behavior: true, patch: false }, companionTypes: false }).
 * The report has mode 'add'. Never installs anything.
 */
export async function scanAdd(opts: AddScanOptions): Promise<ScanResult> {
  const { spec } = opts;
  const log = opts.log ?? (() => {});
  let name = spec.name;
  let to: string;
  let prev: string | undefined;
  if (spec.eco === 'local') {
    if (!opts.localNew) throw new Error('add --eco local needs --new DIR');
    const readPj = async (dir: string) => JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string };
    const pj = await readPj(opts.localNew);
    if (!pj.name || !pj.version) throw new Error(`${opts.localNew}/package.json needs a name and a version`);
    name = pj.name;
    to = pj.version;
    prev = opts.localOld ? (await readPj(opts.localOld)).version : undefined;
    log(prev ? `local: ${name} ${prev} -> ${to}` : `local: ${name} ${to} (no --old: comparing against an empty baseline)`);
  } else {
    to = spec.eco === 'npm' ? await resolveNpmVersion(spec.name, spec.version) : await resolvePypiVersion(spec.name, spec.version);
    prev = (await previousRelease(spec.eco, spec.name, to)) ?? undefined;
    log(prev ? `previous release: ${prev}` : `no previous release of ${spec.name}: comparing against an empty baseline`);
  }
  const tmpRepo = opts.repoDir ? undefined : await fs.mkdtemp(path.join(os.tmpdir(), 'bumpscan-norepo-'));
  try {
    const res = await scan({
      spec: { eco: spec.eco, name, from: prev ?? '', to },
      localOld: opts.localOld,
      localNew: opts.localNew,
      mode: 'add',
      repoDir: opts.repoDir ?? tmpRepo!,
      maxTokens: opts.maxTokens,
      effort: opts.effort,
      dryRun: opts.dryRun,
      minAgeDays: opts.minAgeDays,
      calls: { breakage: false, behavior: true, patch: false },
      companionTypes: false,
      log,
    });
    if (!opts.repoDir) res.report.repo = { name: '', files: 0 };
    return res;
  } finally {
    if (tmpRepo) await fs.rm(tmpRepo, { recursive: true, force: true });
  }
}
