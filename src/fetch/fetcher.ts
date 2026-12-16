import type { ResolvedPkg } from '../types.js';

/**
 * CONTRACT (owner: fetch+pack agent)
 * Downloads a package archive (npm .tgz, PyPI wheel .whl or sdist .tar.gz/.zip) into the cache
 * (cacheRoot()/pkgs/<eco>/<safe-name>@<version>/), verifies integrity (npm SRI sha512 / PyPI sha256),
 * extracts it with path-traversal guards (no symlinks, no absolute paths, no ".."), and returns the
 * folder holding the package files (npm: contents of the tarball's top folder; PyPI: unpacked wheel root).
 * eco === 'local' returns p.localDir unchanged. NEVER executes package code.
 */
export async function fetchPkg(p: ResolvedPkg): Promise<string> {
  throw new Error('TODO fetchPkg');
}
