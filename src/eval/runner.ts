/**
 * CONTRACT (owner: eval agent): replays real migration PRs.
 * For each case: GitHub API (GITHUB_TOKEN optional) -> base sha + changed files -> versions from the
 * manifest diff (or case.from/to) -> clone (blob:none) + checkout base into cacheRoot()/repos ->
 * scan() -> predicted files vs gold files (filtered) -> P/R/F1, plus baselines -> results JSON + Markdown.
 */
export async function runEval(opts: { casesFile?: string; only?: string[]; baselines?: string[]; outDir: string; log?: (m: string) => void }): Promise<void> {
  throw new Error('TODO runEval');
}
