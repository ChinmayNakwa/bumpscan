import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import * as tar from 'tar';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractZip, fetchPkg } from './fetcher.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bsf-'));

describe('extractZip', () => {
  it('extracts and guards paths', () => {
    const d = tmp();
    extractZip(zipSync({ 'a/b.txt': strToU8('hi') }), d);
    expect(fs.readFileSync(path.join(d, 'a/b.txt'), 'utf8')).toBe('hi');
    expect(() => extractZip(zipSync({ '../evil.txt': strToU8('x') }), tmp())).toThrow(/unsafe/);
    expect(() => extractZip(zipSync({ '/abs.txt': strToU8('x') }), tmp())).toThrow(/unsafe/);
    expect(() => extractZip(zipSync({ 'a/../../e.txt': strToU8('x') }), tmp())).toThrow(/unsafe/);
  });
});

describe('fetchPkg', () => {
  let server: http.Server;
  let base = '';
  let tgz: Buffer;
  let hits = 0;
  beforeAll(async () => {
    const src = tmp();
    fs.mkdirSync(path.join(src, 'package'));
    fs.writeFileSync(path.join(src, 'package/package.json'), '{"name":"x"}');
    fs.symlinkSync('/etc/passwd', path.join(src, 'package/link'));
    const out = path.join(tmp(), 'x.tgz');
    await tar.c({ gzip: true, file: out, cwd: src }, ['package']);
    tgz = fs.readFileSync(out);
    server = http.createServer((_q, r) => {
      hits++;
      r.end(tgz);
    });
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
    process.env.BUMPSCAN_CACHE = tmp();
  });
  afterAll(() => server.close());

  it('downloads, verifies, extracts, caches', async () => {
    const integrity = `sha512-${createHash('sha512').update(tgz).digest('base64')}`;
    const p = { eco: 'npm' as const, name: '@s/x', version: '1.0.0', url: `${base}/x.tgz`, integrity };
    const dir = await fetchPkg(p);
    expect(dir).toContain('@s__x@1.0.0');
    expect(fs.existsSync(path.join(dir, 'package.json'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'link'))).toBe(false);
    const n = hits;
    expect(await fetchPkg(p)).toBe(dir);
    expect(hits).toBe(n);
  });
  it('rejects bad integrity', async () => {
    await expect(
      fetchPkg({ eco: 'npm', name: 'bad', version: '1.0.0', url: `${base}/x.tgz`, integrity: 'sha512-AAAA' }),
    ).rejects.toThrow(/integrity/);
    await expect(
      fetchPkg({ eco: 'pypi', name: 'bad', version: '1.0.0', url: `${base}/x.tgz`, sha256: 'ab' }),
    ).rejects.toThrow(/sha256/);
  });
  it('local returns localDir', async () => {
    expect(await fetchPkg({ eco: 'local', name: 'l', version: '0', localDir: '/x' })).toBe('/x');
  });
});
