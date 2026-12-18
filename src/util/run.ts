import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

const WIN = process.platform === 'win32';

/** cmd.exe quoting for shell:true on Windows. Safe tokens pass through unchanged; no-op elsewhere. */
export function shellArg(a: string, win = WIN): string {
  if (!win || /^[\w@./=:+,\\-]+$/.test(a)) return a;
  return `"${a.replace(/"/g, '""')}"`;
}

const INSTALL_HINTS: Record<string, string> = {
  uv: 'install it from https://docs.astral.sh/uv/ (PyPI scans need uv)',
  git: 'install it from https://git-scm.com/ (needed for --patch)',
  npm: 'install Node.js from https://nodejs.org/',
};

export function missingToolError(cmd: string): Error {
  const name = cmd.replace(/^.*[\\/]/, '');
  return new Error(`${name} not found: ${INSTALL_HINTS[name] ?? 'install it and make sure it is on PATH'}`);
}

/** Run a trusted tool (npm, uv, git, tsc). Never used to run fetched package code. */
export function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; input?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const common = {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
    };
    // npm, pnpm and yarn are .cmd shims on Windows: spawn cannot start them without a shell.
    // With shell: true Node wants one command string (passing args too triggers DEP0190).
    const child = WIN
      ? spawn([cmd, ...args].map((a) => shellArg(a)).join(' '), { ...common, shell: true })
      : spawn(cmd, args, common);
    let stdout = '';
    let stderr = '';
    const timer = opts.timeoutMs
      ? setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs)
      : undefined;
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      if (timer) clearTimeout(timer);
      reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? missingToolError(cmd) : e);
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      // cmd.exe reports an unknown command as exit 1 plus a message instead of ENOENT.
      if (WIN && code === 1 && /is not recognized as an internal or external command/i.test(stderr)) {
        return reject(missingToolError(cmd));
      }
      resolve({ code: code ?? 1, stdout, stderr });
    });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

export async function runOk(
  cmd: string,
  args: string[],
  opts: Parameters<typeof run>[2] = {},
): Promise<string> {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${r.code}):\n${r.stderr || r.stdout}`);
  }
  return r.stdout;
}

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

export const cacheRoot = () =>
  process.env.BUMPSCAN_CACHE ?? path.join(os.homedir(), '.cache', 'bumpscan');

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

export async function fetchJson<T = any>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status} ${res.statusText}`);
  return (await res.json()) as T;
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
