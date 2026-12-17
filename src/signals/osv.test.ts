import { afterEach, describe, expect, it } from 'vitest';
import { osvSignals } from './osv.js';

type Vuln = Record<string, unknown>;

/** Mock OSV: batch maps "name@version" -> ids; details maps id -> record. */
function mock(batch: Record<string, string[]>, details: Record<string, Vuln>, calls: string[] = []) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith('/querybatch')) {
      const body = JSON.parse(String(init?.body)) as {
        queries: { package: { name: string }; version: string }[];
      };
      return Response.json({
        results: body.queries.map((q) => {
          const ids = batch[`${q.package.name}@${q.version}`] ?? [];
          return ids.length ? { vulns: ids.map((id) => ({ id, modified: 'x' })) } : {};
        }),
      });
    }
    const id = decodeURIComponent(u.split('/vulns/')[1]);
    return details[id] ? Response.json(details[id]) : new Response('nf', { status: 404 });
  }) as unknown as typeof fetch;
}

const target = { name: 'foo', from: '1.0.0', to: '2.0.0' };
const base = { eco: 'npm' as const, target, changed: [], added: [] };

afterEach(() => {
  delete process.env.BUMPSCAN_NO_OSV;
});

describe('osvSignals', () => {
  it('MAL advisory on new version blocks', async () => {
    const s = await osvSignals({
      ...base,
      fetchImpl: mock({ 'foo@2.0.0': ['MAL-2025-1'] }, { 'MAL-2025-1': { summary: 'steals tokens' } }),
    });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'osv-malware', level: 'block', package: 'foo', id: 'MAL-2025-1' });
    expect(s[0].title).toBe('Known malicious package (OpenSSF): steals tokens');
    expect(s[0].url).toBe('https://osv.dev/vulnerability/MAL-2025-1');
  });

  it('new HIGH vuln in an added dep -> review, MODERATE -> info', async () => {
    const s = await osvSignals({
      ...base,
      added: [{ name: 'bar', version: '1.0.0' }, { name: 'baz', version: '3.0.0' }],
      fetchImpl: mock(
        { 'bar@1.0.0': ['GHSA-aaaa'], 'baz@3.0.0': ['GHSA-bbbb'] },
        {
          'GHSA-aaaa': { summary: 'RCE', database_specific: { severity: 'HIGH' } },
          'GHSA-bbbb': { summary: 'minor', database_specific: { severity: 'MODERATE' } },
        },
      ),
    });
    const a = s.find((x) => x.id === 'GHSA-aaaa')!;
    const b = s.find((x) => x.id === 'GHSA-bbbb')!;
    expect(a).toMatchObject({ kind: 'osv-vuln-new', level: 'review', title: 'GHSA-aaaa: RCE' });
    expect(b).toMatchObject({ kind: 'osv-vuln-new', level: 'info' });
  });

  it('fixed vuln is info with CVE alias in title', async () => {
    const s = await osvSignals({
      ...base,
      fetchImpl: mock(
        { 'foo@1.0.0': ['PYSEC-1'] },
        { 'PYSEC-1': { summary: 'overflow', aliases: ['CVE-2024-1'] } },
      ),
    });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'osv-vuln-fixed', level: 'info', version: '1.0.0' });
    expect(s[0].title).toBe('Fixed by this upgrade: CVE-2024-1 overflow');
  });

  it('still present after upgrade is info, not review', async () => {
    const s = await osvSignals({
      ...base,
      fetchImpl: mock(
        { 'foo@1.0.0': ['GHSA-x'], 'foo@2.0.0': ['GHSA-x'] },
        { 'GHSA-x': { summary: 'bad', database_specific: { severity: 'CRITICAL' } } },
      ),
    });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'osv-vuln-new', level: 'info' });
    expect(s[0].title).toContain('still present after upgrade');
  });

  it('follows next_page_token', async () => {
    let n = 0;
    const f = (async (url: string | URL | Request) => {
      if (String(url).endsWith('/querybatch')) {
        n++;
        return Response.json({
          results: [n === 1 ? { vulns: [{ id: 'GHSA-p1' }], next_page_token: 't' } : { vulns: [{ id: 'GHSA-p2' }] }],
        });
      }
      return Response.json({ summary: 's' });
    }) as unknown as typeof fetch;
    const s = await osvSignals({ eco: 'npm', target: { name: 'foo', from: '', to: '2.0.0' }, changed: [], added: [], fetchImpl: f });
    expect(s.map((x) => x.id).sort()).toEqual(['GHSA-p1', 'GHSA-p2']);
  });

  it('always fetches details for every new id beyond the 40 cap', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `GHSA-n${i}`);
    const details = Object.fromEntries(ids.map((id) => [id, { summary: 's', database_specific: { severity: 'LOW' } }]));
    const calls: string[] = [];
    const s = await osvSignals({ ...base, fetchImpl: mock({ 'foo@2.0.0': ids }, details, calls) });
    expect(new Set(calls.filter((c) => c.includes('/vulns/'))).size).toBe(60);
    expect(s.every((x) => x.level === 'info' && !x.title.includes('unavailable'))).toBe(true);
  });

  it('caps details only for still/fixed ids', async () => {
    const ids = Array.from({ length: 60 }, (_, i) => `GHSA-f${i}`);
    const calls: string[] = [];
    await osvSignals({ ...base, fetchImpl: mock({ 'foo@1.0.0': ids }, {}, calls) });
    expect(new Set(calls.filter((c) => c.includes('/vulns/'))).size).toBe(40);
  });

  it('retries a failed detail fetch once', async () => {
    let n = 0;
    const inner = mock({ 'foo@2.0.0': ['GHSA-r'] }, { 'GHSA-r': { summary: 'minor', database_specific: { severity: 'LOW' } } });
    const f = (async (u: string | URL | Request, init?: RequestInit) => {
      if (String(u).includes('/vulns/') && n++ === 0) return new Response('x', { status: 429 });
      return inner(u, init);
    }) as unknown as typeof fetch;
    const s = await osvSignals({ ...base, fetchImpl: f });
    expect(s[0]).toMatchObject({ level: 'info', title: 'GHSA-r: minor' });
  });

  it('missing details say so in the title and stay review (fail closed)', async () => {
    const f = mock({ 'foo@2.0.0': ['GHSA-m'] }, {});
    const s = await osvSignals({ ...base, fetchImpl: f });
    expect(s).toHaveLength(1);
    expect(s[0].level).toBe('review');
    expect(s[0].title).toContain('details unavailable');
  });

  it('network error yields one info signal and never throws', async () => {
    const f = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const s = await osvSignals({ ...base, fetchImpl: f });
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ kind: 'osv-vuln-new', level: 'info', package: 'foo' });
    expect(s[0].title).toBe('OSV lookup unavailable: advisories not checked (offline or error)');
  });

  it('HTTP error yields the unavailable signal', async () => {
    const f = (async () => new Response('x', { status: 500 })) as unknown as typeof fetch;
    const s = await osvSignals({ ...base, fetchImpl: f });
    expect(s).toHaveLength(1);
    expect(s[0].title).toContain('unavailable');
  });

  it('local eco returns [] without fetching', async () => {
    const calls: string[] = [];
    const s = await osvSignals({ ...base, eco: 'local', fetchImpl: mock({}, {}, calls) });
    expect(s).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('BUMPSCAN_NO_OSV=1 disables lookup', async () => {
    process.env.BUMPSCAN_NO_OSV = '1';
    const calls: string[] = [];
    const s = await osvSignals({ ...base, fetchImpl: mock({ 'foo@2.0.0': ['MAL-1'] }, {}, calls) });
    expect(s).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('missing results entries emit one osv-incomplete info signal', async () => {
    const f = (async (url: string | URL | Request) => {
      if (String(url).endsWith('/querybatch')) return Response.json({ results: [{}] });
      return new Response('nf', { status: 404 });
    }) as unknown as typeof fetch;
    const s = await osvSignals({ ...base, fetchImpl: f });
    const inc = s.filter((x) => x.id === 'osv-incomplete');
    expect(inc).toHaveLength(1);
    expect(inc[0]).toMatchObject({ kind: 'osv-vuln-new', level: 'info', package: 'foo', version: '2.0.0' });
    expect(inc[0].title).toBe('OSV lookup incomplete: 1 of 1 packages not checked');
  });

  it('pagination past MAX_PAGES is reported as incomplete', async () => {
    const f = (async (url: string | URL | Request) => {
      if (String(url).endsWith('/querybatch')) {
        return Response.json({ results: [{ vulns: [{ id: 'GHSA-p' }], next_page_token: 't' }, {}] });
      }
      return new Response('nf', { status: 404 });
    }) as unknown as typeof fetch;
    const s = await osvSignals({ ...base, fetchImpl: f });
    expect(s.filter((x) => x.id === 'osv-incomplete')).toHaveLength(1);
  });

  it('MAX_QUERIES truncation is reported as incomplete', async () => {
    const added = Array.from({ length: 510 }, (_, i) => ({ name: `p${i}`, version: '1.0.0' }));
    const s = await osvSignals({ ...base, added, fetchImpl: mock({}, {}) });
    const inc = s.filter((x) => x.id === 'osv-incomplete');
    expect(inc).toHaveLength(1);
    expect(inc[0].title).toMatch(/truncated/);
  });

  it('a complete lookup emits no osv-incomplete', async () => {
    expect(await osvSignals({ ...base, fetchImpl: mock({}, {}) })).toEqual([]);
  });

  it('total failure title is clear and stays info', async () => {
    const f = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    const s = await osvSignals({ ...base, fetchImpl: f });
    expect(s).toHaveLength(1);
    expect(s[0].level).toBe('info');
    expect(s[0].title).toMatch(/^OSV lookup unavailable/);
  });

  it('same name at several versions classifies against the right old version', async () => {
    // target foo 1->2, and foo also changed 2->3: GHSA-x affects 2.0.0 and 3.0.0 (still, vs 2.0.0), GHSA-y only 1.0.0 (fixed)
    const s = await osvSignals({
      ...base,
      changed: [{ name: 'foo', from: '2.0.0', to: '3.0.0' }],
      fetchImpl: mock(
        { 'foo@1.0.0': ['GHSA-y'], 'foo@2.0.0': ['GHSA-x'], 'foo@3.0.0': ['GHSA-x'] },
        { 'GHSA-x': { summary: 'x', database_specific: { severity: 'HIGH' } }, 'GHSA-y': { summary: 'y' } },
      ),
    });
    const by = (id: string, v: string) => s.find((x) => x.id === id && x.version === v);
    expect(by('GHSA-y', '1.0.0')?.kind).toBe('osv-vuln-fixed');
    // 2.0.0 is new for the first pair (not in 1.0.0) -> review; 3.0.0 is still present vs 2.0.0 -> info
    expect(by('GHSA-x', '2.0.0')).toMatchObject({ kind: 'osv-vuln-new', level: 'review' });
    expect(by('GHSA-x', '3.0.0')).toMatchObject({ kind: 'osv-vuln-new', level: 'info' });
    expect(by('GHSA-x', '3.0.0')?.title).toMatch(/still present/);
  });
});
