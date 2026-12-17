import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { installCommand, mayInstall } from './install.js';

const withFile = async (f?: string) => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'bs-inst-'));
  if (f) await fs.writeFile(path.join(d, f), '');
  return d;
};

describe('installCommand', () => {
  it('npm managers', async () => {
    expect((await installCommand('npm', 'express', '5.1.0', await withFile())).display).toBe('npm install express@5.1.0');
    expect((await installCommand('npm', 'express', '5.1.0', await withFile('pnpm-lock.yaml'))).display).toBe('pnpm add express@5.1.0');
    expect((await installCommand('npm', '@s/p', '1.0.0', await withFile('yarn.lock'))).args).toEqual(['add', '@s/p@1.0.0']);
    expect((await installCommand('npm', 'x', '1.0.0', await withFile('bun.lock'))).cmd).toBe('bun');
    expect((await installCommand('npm', 'x', '1.0.0', await withFile('bun.lockb'))).cmd).toBe('bun');
  });
  it('pypi managers', async () => {
    expect((await installCommand('pypi', 'requests', '2.32.3', await withFile())).display).toBe('pip install requests==2.32.3');
    expect((await installCommand('pypi', 'requests', '2.32.3', await withFile('uv.lock'))).display).toBe('uv add requests==2.32.3');
    expect((await installCommand('pypi', 'requests', '2.32.3', await withFile('poetry.lock'))).cmd).toBe('poetry');
  });
});

describe('mayInstall', () => {
  it('gates on verdict', () => {
    expect(mayInstall('GO', false)).toBe(true);
    expect(mayInstall('REVIEW', false)).toBe(false);
    expect(mayInstall('REVIEW', true)).toBe(true);
    expect(mayInstall('BLOCK', true)).toBe(false);
    expect(mayInstall('DRY RUN', true)).toBe(false);
  });
});
