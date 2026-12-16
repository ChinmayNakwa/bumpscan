import { run } from '../util/run.js';

let tokenP: Promise<string | undefined> | undefined;
export function githubToken(): Promise<string | undefined> {
  tokenP ??= (async () => {
    if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
    try {
      const r = await run('gh', ['auth', 'token']);
      const t = r.stdout.trim();
      return r.code === 0 && t ? t : undefined;
    } catch {
      return undefined;
    }
  })();
  return tokenP;
}

export async function ghGet<T = any>(path: string): Promise<T> {
  const token = await githubToken();
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'bumpscan-eval',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`GitHub GET ${path} -> ${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}

export interface PrFile {
  filename: string;
  status: string;
  patch?: string;
  previous_filename?: string;
}

export interface PrInfo {
  baseSha: string;
  mergedAt: string | null;
  headSha?: string;
  /** owner/name of the PR head repository (a fork for cross-repo PRs) */
  headRepo?: string;
  files: PrFile[];
}

export async function fetchPr(repo: string, pr: number): Promise<PrInfo> {
  const meta = await ghGet(`/repos/${repo}/pulls/${pr}`);
  const files: PrFile[] = [];
  for (let page = 1; page <= 30; page++) {
    const batch = await ghGet<PrFile[]>(`/repos/${repo}/pulls/${pr}/files?per_page=100&page=${page}`);
    files.push(...batch);
    if (batch.length < 100) break;
  }
  return {
    baseSha: meta.base.sha,
    mergedAt: meta.merged_at ?? null,
    headSha: meta.head?.sha,
    headRepo: meta.head?.repo?.full_name,
    files,
  };
}
