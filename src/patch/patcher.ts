import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BreakFinding, PackedContext, Report } from '../types.js';
import { patchTask, SYSTEM_PROMPT, type TaskTarget } from '../llm/prompts.js';
import { callSavant } from '../llm/savant.js';
import { PATCH_SCHEMA } from '../llm/schema.js';
import { run } from '../util/run.js';

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

/** Directory symlinks need admin on Windows; junctions do not. Failures are ignored by callers. */
async function link(target: string, p: string): Promise<void> {
  if (process.platform !== 'win32') return fs.symlink(target, p);
  await fs.symlink(target, p, 'junction').catch(() => fs.symlink(target, p));
}

/** Copies the repo (without .git / node_modules) and wires node_modules with symlinks. Never touches the original. */
async function makeSandbox(repoDir: string, target: string, newPkgDir: string): Promise<string> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bumpscan-patch-'));
  const root = path.resolve(repoDir);
  await fs.cp(root, tmp, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      return base !== '.git' && base !== 'node_modules';
    },
  });
  const nm = path.join(root, 'node_modules');
  if (await exists(nm)) {
    const dest = path.join(tmp, 'node_modules');
    await fs.mkdir(dest, { recursive: true });
    const scoped = target.startsWith('@') ? target.split('/') : null;
    for (const e of await fs.readdir(nm)) {
      if (scoped ? e === scoped[0] : e === target) continue;
      await link(path.join(nm, e), path.join(dest, e)).catch(() => {});
    }
    if (scoped) {
      const scopeDir = path.join(dest, scoped[0]);
      await fs.mkdir(scopeDir, { recursive: true });
      const orig = path.join(nm, scoped[0]);
      if (await exists(orig)) {
        for (const e of await fs.readdir(orig)) {
          if (e !== scoped[1]) await link(path.join(orig, e), path.join(scopeDir, e)).catch(() => {});
        }
      }
    }
    await link(path.resolve(newPkgDir), path.join(dest, ...target.split('/'))).catch(() => {});
  }
  return tmp;
}

/** Strips a markdown fence or "repo/" path prefixes the model may add. */
function cleanDiff(d: string): string {
  let out = d.trim();
  const fence = /^```[a-z]*\n([\s\S]*?)\n```$/.exec(out);
  if (fence) out = fence[1];
  out = out
    .replace(/^(---|\+\+\+) ([ab])\/repo\//gm, '$1 $2/')
    .replace(/^diff --git a\/repo\/(\S+) b\/repo\/(\S+)/gm, 'diff --git a/$1 b/$2');
  return out + '\n';
}

/**
 * Call C on the cached prefix; `git apply --check` the diff in a temp copy of the repo (node_modules
 * entries symlinked, target package pointed at the new version folder); optionally `tsc --noEmit` if
 * the repo has tsconfig + local tsc; feeds errors back, max 2 retries.
 */
export async function makePatch(args: {
  target: TaskTarget;
  breaks: BreakFinding[];
  ctx: PackedContext;
  repoDir: string;
  newPkgDir: string;
  typecheck: boolean;
  effort?: 'low' | 'high' | 'max';
  log?: (m: string) => void;
}): Promise<NonNullable<Report['patch']>> {
  const log = args.log ?? (() => {});
  const plog: string[] = [];
  const note = (m: string) => {
    plog.push(m);
    log(`  patch: ${m}`);
  };
  const root = path.resolve(args.repoDir);
  let diff = '';
  let applies = false;
  let typecheck: 'pass' | 'fail' | 'skipped' = 'skipped';
  let errors: string | undefined;

  for (let attempt = 0; attempt <= 2; attempt++) {
    const r = await callSavant<{ diff: string; notes: string }>({
      label: `patch${attempt ? `-retry${attempt}` : ''}`,
      system: SYSTEM_PROMPT,
      prefix: args.ctx.prefix,
      task: patchTask(args.target, args.breaks, errors),
      schemaName: 'patch',
      schema: PATCH_SCHEMA,
      cacheKey: args.ctx.prefixHash,
      effort: args.effort,
    });
    diff = cleanDiff(r.data.diff ?? '');
    note(`attempt ${attempt + 1}: ${r.data.notes ?? ''}`.trim());
    applies = false;
    typecheck = 'skipped';
    errors = undefined;
    if (!r.data.diff?.trim()) {
      errors = 'The diff was empty.';
      note('empty diff');
      continue;
    }

    const tmp = await makeSandbox(root, args.target.name, args.newPkgDir);
    try {
      await fs.writeFile(path.join(tmp, '.bumpscan.patch'), diff);
      const check = await run('git', ['apply', '--check', '.bumpscan.patch'], { cwd: tmp });
      if (check.code !== 0) {
        errors = `git apply --check failed:\n${(check.stderr || check.stdout).trim()}`;
        note('git apply --check failed');
        continue;
      }
      const ap = await run('git', ['apply', '.bumpscan.patch'], { cwd: tmp });
      if (ap.code !== 0) {
        errors = `git apply failed:\n${(ap.stderr || ap.stdout).trim()}`;
        note('git apply failed');
        continue;
      }
      applies = true;
      note('git apply ok');
      const tsc = path.join(tmp, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
      if (args.typecheck && (await exists(path.join(tmp, 'tsconfig.json'))) && (await exists(tsc))) {
        const t = await run(tsc, ['--noEmit', '-p', '.'], { cwd: tmp, timeoutMs: 5 * 60_000 });
        if (t.code === 0) {
          typecheck = 'pass';
          note('tsc --noEmit passed');
          break;
        }
        typecheck = 'fail';
        errors = `tsc --noEmit failed after applying your diff:\n${(t.stdout + t.stderr).trim().slice(0, 6000)}`;
        note('tsc --noEmit failed');
        continue;
      }
      break;
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }
  return { diff, applies, typecheck, log: plog };
}
