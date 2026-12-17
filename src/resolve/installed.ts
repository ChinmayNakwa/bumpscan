import type { Ecosystem } from '../types.js';

/**
 * The version of `name` that repoDir currently uses, read from files only (never runs code):
 * npm: package-lock.json (packages["node_modules/<name>"].version), else pnpm-lock.yaml / yarn.lock if easy,
 * else the package.json range (returned as-is, e.g. "^4.18.0", resolved later like any range).
 * pypi: uv.lock, poetry.lock, requirements*.txt (== pins), pyproject.toml.
 * undefined when the repo does not depend on it.
 */
export async function installedVersion(eco: Ecosystem, name: string, repoDir: string): Promise<string | undefined> {
  throw new Error('TODO installedVersion');
}
