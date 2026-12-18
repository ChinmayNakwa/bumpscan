import fs from 'node:fs/promises';
import path from 'node:path';

/** Writes `<dir>/.gitignore` (`*`) only if it does not exist; never touches an existing file. */
export async function ensureGitignore(dir: string, what: string): Promise<void> {
  try {
    await fs.writeFile(path.join(dir, '.gitignore'), `# Created by bumpscan: ${what}. Delete this file to commit them.\n*\n`, { flag: 'wx' });
  } catch {
    /* exists or not writable: leave it */
  }
}

/** True when `dir` is `inner` itself or one of its ancestors (so ignoring `*` there would hide the project). */
export function containsPath(dir: string, inner: string): boolean {
  const rel = path.relative(path.resolve(dir), path.resolve(inner));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
