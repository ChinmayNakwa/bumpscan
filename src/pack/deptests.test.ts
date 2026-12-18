import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pack } from './packer.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bsd-'));
function put(root: string, files: Record<string, string>) {
  for (const [rel, c] of Object.entries(files)) {
    const f = path.join(root, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, c);
  }
  return root;
}
const run = (newDir: string, dep: Record<string, string>, depOld?: Record<string, string>) =>
  pack({
    target: { eco: 'pypi', name: 'lib', from: '1.0.0', to: '1.0.1' },
    oldDir: put(tmp(), { 'lib/__init__.py': 'a = 1\n' }),
    newDir,
    changed: depOld ? [{ name: 'pkg', oldVersion: '1', newVersion: '2', oldDir: put(tmp(), depOld), newDir: put(tmp(), dep) }] : [],
    added: depOld ? [] : [{ name: 'pkg', version: '2', dir: put(tmp(), dep) }],
    repoDir: put(tmp(), { 'app.py': 'import lib\n' }),
    maxTokens: 3_000_000,
    flags: [],
  });
const paths = (c: Awaited<ReturnType<typeof run>>) => c.files.map((f) => f.path);

describe('dependency test dirs', () => {
  const dep = {
    'pkg/__init__.py': 'x = 1\n',
    'pkg/client.py': 'y = 2\n',
    'pkg/tests/test_x.py': 'def test_x():\n    assert True\n',
    'pkg/testing/helpers.py': 'def h(): pass\n',
  };
  it('skips tests/ of an added dep once per dir, keeps testing/', async () => {
    const c = await run(put(tmp(), { 'lib/__init__.py': 'a = 2\n' }), dep);
    expect(paths(c)).not.toContain('dep/pkg@2/pkg/tests/test_x.py');
    expect(paths(c)).toContain('dep/pkg@2/pkg/testing/helpers.py');
    expect(paths(c)).toContain('dep/pkg@2/pkg/client.py');
    const ex = c.excluded.filter((e) => e.reason === 'dependency-tests');
    expect(ex).toHaveLength(1);
    expect(ex[0].path).toBe('dep/pkg@2/pkg/tests/');
    expect(ex[0].tokens).toBeGreaterThan(0);
  });
  it('skips on both sides of a changed dep', async () => {
    const c = await run(put(tmp(), { 'lib/__init__.py': 'a = 2\n' }), dep, { ...dep, 'pkg/client.py': 'y = 1\n' });
    expect(paths(c).some((p) => p.includes('/tests/'))).toBe(false);
    expect(c.excluded.filter((e) => e.reason === 'dependency-tests').map((e) => e.path).sort()).toEqual(['depnew/pkg@2/pkg/tests/', 'depold/pkg@1/pkg/tests/']);
  });
  it('keeps the target package own tests/', async () => {
    const c = await run(put(tmp(), { 'lib/__init__.py': 'a = 2\n', 'lib/tests/test_l.py': 'z = 1\n' }), dep);
    expect(paths(c)).toContain('new/lib/lib/tests/test_l.py');
    expect(c.excluded.some((e) => e.reason === 'dependency-tests' && e.path.startsWith('new/'))).toBe(false);
  });
  it('keeps a tests dir that a kept file imports', async () => {
    for (const imp of ['from pkg.tests import payload', 'from .tests import payload', 'import pkg.tests.payload']) {
      const c = await run(put(tmp(), { 'lib/__init__.py': 'a = 2\n' }), { ...dep, 'pkg/client.py': `${imp}\n` });
      expect(paths(c)).toContain('dep/pkg@2/pkg/tests/test_x.py');
      expect(c.excluded.some((e) => e.reason === 'dependency-tests')).toBe(false);
    }
  });
});
