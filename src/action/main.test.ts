import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Report } from '../types.js';

const readSample = (f: string) => JSON.parse(fs.readFileSync(new URL(`../../examples/${f}`, import.meta.url), 'utf8')) as Report;
const upgradeReport = readSample('sample-report.json');
const addReport = readSample('sample-add-report.json');

const scan = vi.fn();
const scanAdd = vi.fn();
vi.mock('../scan.js', () => ({ scan: (o: any) => scan(o) }));
vi.mock('../add.js', () => ({ scanAdd: (o: any) => scanAdd(o) }));
vi.mock('../resolve/spec.js', async (orig) => ({
  ...(await orig<typeof import('../resolve/spec.js')>()),
  parseAddSpec: (s: string) => {
    const m = /^(?:(npm|pypi):)?(.*?)(?:@([^@]+))?$/.exec(s)!;
    return { eco: m[1] ?? 'npm', name: m[2], version: m[3] ?? 'latest' };
  },
}));

const { main } = await import('./main.js');

let dir: string;
const saved = { ...process.env };
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bumpscan-main-'));
  Object.assign(process.env, {
    GITHUB_WORKSPACE: dir,
    GITHUB_OUTPUT: path.join(dir, 'out.txt'),
    INPUT_COMMENT: 'false',
    INPUT_FAIL_ON: 'none',
    INPUT_PACKAGES: 'express@4.21.2..5.1.0 chalkk@5.3.1',
  });
  delete process.env.GITHUB_EVENT_PATH;
  delete process.env.GITHUB_STEP_SUMMARY;
  scan.mockReset().mockResolvedValue({ report: upgradeReport });
  scanAdd.mockReset().mockResolvedValue({ report: addReport });
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => {
  process.env = { ...saved };
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('action main', () => {
  it('runs upgrades through scan and adds through scanAdd (without repoDir)', async () => {
    expect(await main()).toBe(0);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan.mock.calls[0][0]).toMatchObject({ spec: { name: 'express', from: '4.21.2', to: '5.1.0' }, repoDir: dir });
    expect(scanAdd).toHaveBeenCalledTimes(1);
    const arg = scanAdd.mock.calls[0][0];
    expect(arg.spec).toEqual({ eco: 'npm', name: 'chalkk', version: '5.3.1' });
    expect('repoDir' in arg).toBe(false);
    expect(fs.existsSync(path.join(dir, 'bumpscan-out', 'new-chalkk', 'report.html'))).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'out.txt'), 'utf8')).toContain('verdict=BLOCK');
  });

  it('a failed add does not stop upgrades and fails the job under fail-on', async () => {
    scanAdd.mockRejectedValue(new Error('boom'));
    process.env.INPUT_FAIL_ON = 'block';
    expect(await main()).toBe(1);
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('no-op when nothing to scan', async () => {
    process.env.INPUT_PACKAGES = '';
    expect(await main()).toBe(0);
    expect(scan).not.toHaveBeenCalled();
    expect(scanAdd).not.toHaveBeenCalled();
  });
});
