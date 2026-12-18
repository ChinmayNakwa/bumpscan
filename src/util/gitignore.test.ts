import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { containsPath, ensureGitignore } from './gitignore.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bs-gi-'));

describe('ensureGitignore', () => {
  it('creates once with comment and *', async () => {
    const d = tmp();
    await ensureGitignore(d, 'keeps reports out of git');
    const t = fs.readFileSync(path.join(d, '.gitignore'), 'utf8');
    expect(t).toBe('# Created by bumpscan: keeps reports out of git. Delete this file to commit them.\n*\n');
    fs.writeFileSync(path.join(d, '.gitignore'), 'mine\n');
    await ensureGitignore(d, 'x');
    expect(fs.readFileSync(path.join(d, '.gitignore'), 'utf8')).toBe('mine\n');
  });
  it('containsPath: equal or ancestor only', () => {
    const d = tmp();
    expect(containsPath(d, d)).toBe(true);
    expect(containsPath(d, path.join(d, 'a'))).toBe(true);
    expect(containsPath(path.join(d, 'out'), d)).toBe(false);
    expect(containsPath(path.join(d, 'out'), path.join(d, 'repo'))).toBe(false);
  });
});
