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
  maxTokens?: number;
  effort?: 'low' | 'high' | 'max';
  dryRun?: boolean;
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
  if (spec.eco === 'local') throw new Error('add does not support --eco local');
  const to = spec.eco === 'npm' ? await resolveNpmVersion(spec.name, spec.version) : await resolvePypiVersion(spec.name, spec.version);
  const prev = await previousRelease(spec.eco, spec.name, to);
  log(prev ? `previous release: ${prev}` : `no previous release of ${spec.name}: comparing against an empty baseline`);
  const tmpRepo = opts.repoDir ? undefined : await fs.mkdtemp(path.join(os.tmpdir(), 'bumpscan-norepo-'));
  try {
    const res = await scan({
      spec: { eco: spec.eco, name: spec.name, from: prev ?? '', to },
      mode: 'add',
      repoDir: opts.repoDir ?? tmpRepo!,
      maxTokens: opts.maxTokens,
      effort: opts.effort,
      dryRun: opts.dryRun,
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
