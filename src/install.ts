import fs from 'node:fs/promises';
import path from 'node:path';
import type { Ecosystem, VerdictLevel } from './types.js';

export interface InstallCommand {
  cmd: string;
  args: string[];
  /** for display: e.g. "npm install express@5.1.0" */
  display: string;
}

const has = (dir: string, f: string) =>
  fs.access(path.join(dir, f)).then(
    () => true,
    () => false,
  );

/**
 * Picks the package manager from files in repoDir. npm: pnpm-lock.yaml -> pnpm add, yarn.lock -> yarn add,
 * bun.lockb/bun.lock -> bun add, else npm install. pypi: uv.lock -> uv add, poetry.lock -> poetry add,
 * else pip install. Always pins the exact reviewed version (name@ver, or name==ver for pip/uv/poetry).
 */
export async function installCommand(eco: Ecosystem, name: string, version: string, repoDir: string): Promise<InstallCommand> {
  let cmd: string;
  let args: string[];
  if (eco === 'pypi') {
    const spec = `${name}==${version}`;
    if (await has(repoDir, 'uv.lock')) [cmd, args] = ['uv', ['add', spec]];
    else if (await has(repoDir, 'poetry.lock')) [cmd, args] = ['poetry', ['add', spec]];
    else [cmd, args] = ['pip', ['install', spec]];
  } else {
    const spec = `${name}@${version}`;
    if (await has(repoDir, 'pnpm-lock.yaml')) [cmd, args] = ['pnpm', ['add', spec]];
    else if (await has(repoDir, 'yarn.lock')) [cmd, args] = ['yarn', ['add', spec]];
    else if ((await has(repoDir, 'bun.lockb')) || (await has(repoDir, 'bun.lock'))) [cmd, args] = ['bun', ['add', spec]];
    else [cmd, args] = ['npm', ['install', spec]];
  }
  const q = (a: string) => (/^[\w@./=:+-]+$/.test(a) ? a : JSON.stringify(a));
  return { cmd, args, display: [cmd, ...args].map(q).join(' ') };
}

/** GO -> true. REVIEW -> allowReview. BLOCK and DRY RUN -> false. */
export function mayInstall(level: VerdictLevel, allowReview: boolean): boolean {
  return level === 'GO' || (level === 'REVIEW' && allowReview);
}
