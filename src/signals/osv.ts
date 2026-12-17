import type { Signal } from './types.js';

/**
 * OSV advisory signals (https://osv.dev). Deterministic, computed outside the prompt.
 *
 * API (https://google.github.io/osv-scanner/ , https://osv.dev/docs/):
 *  POST /v1/querybatch  {queries:[{package:{name,ecosystem},version,page_token?}]}
 *    -> {results:[{vulns?:[{id,modified}], next_page_token?}]}  (same order as queries)
 *  GET  /v1/vulns/{id}  -> full record (summary, severity, aliases, database_specific)
 */

export interface OsvInput {
  eco: 'npm' | 'pypi' | 'local';
  target: { name: string; from: string; to: string };
  changed: { name: string; from: string; to: string }[];
  added: { name: string; version: string }[];
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const API = 'https://api.osv.dev/v1';
const MAX_QUERIES = 500;
const MAX_DETAILS = 40;
const DETAIL_CONCURRENCY = 6;
const MAX_PAGES = 5;

interface Q {
  name: string;
  version: string;
  role: 'old' | 'new';
}
interface Detail {
  summary?: string;
  severity: 'CRITICAL' | 'HIGH' | 'MODERATE' | 'LOW' | 'UNKNOWN';
  aliases: string[];
}

// In-process cache (only for the real fetch; injected fetchImpl is never cached).
interface BatchResult {
  ids: string[][];
  incomplete: Set<number>;
}
const queryCache = new Map<string, BatchResult>();
const detailCache = new Map<string, Detail>();
export function clearOsvCache(): void {
  queryCache.clear();
  detailCache.clear();
}

export async function osvSignals(input: OsvInput): Promise<Signal[]> {
  if (input.eco === 'local') return [];
  if (process.env.BUMPSCAN_NO_OSV === '1') return [];
  const { target } = input;
  const ecosystem = input.eco === 'npm' ? 'npm' : 'PyPI';
  const doFetch = input.fetchImpl ?? fetch;
  const useCache = !input.fetchImpl;

  const { queries, dropped } = buildQueries(input);
  if (queries.length === 0) return [];

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), input.timeoutMs ?? 15_000);
  try {
    const { ids: idsPerQuery, incomplete } = await queryBatch(doFetch, ctl.signal, ecosystem, queries, useCache);

    // name -> version -> ids (kept per version: one name can appear at several versions)
    const oldIds = new Map<string, Map<string, Set<string>>>();
    const newIds = new Map<string, Map<string, Set<string>>>();
    queries.forEach((q, i) => {
      const m = q.role === 'old' ? oldIds : newIds;
      if (!m.has(q.name)) m.set(q.name, new Map());
      const byVer = m.get(q.name)!;
      if (!byVer.has(q.version)) byVer.set(q.version, new Set());
      for (const id of idsPerQuery[i] ?? []) byVer.get(q.version)!.add(id);
    });
    const pairs = [target, ...input.changed].filter((p) => p.name && p.from && p.to);

    type Item = { pkg: string; version: string; id: string; cls: 'mal' | 'new' | 'still' | 'fixed' };
    const items: Item[] = [];
    const seen = new Set<string>();
    const push = (it: Item) => {
      const k = `${it.pkg}@${it.version}#${it.id}`;
      if (seen.has(k)) return;
      seen.add(k);
      items.push(it);
    };
    for (const [pkg, byVer] of newIds) {
      for (const [version, ids] of byVer) {
        const olds = pairs.filter((p) => p.name === pkg && p.to === version);
        for (const id of ids) {
          if (id.startsWith('MAL-')) push({ pkg, version, id, cls: 'mal' });
          else if (olds.some((p) => oldIds.get(pkg)?.get(p.from)?.has(id))) push({ pkg, version, id, cls: 'still' });
          else push({ pkg, version, id, cls: 'new' });
        }
      }
    }
    for (const p of pairs) {
      for (const id of oldIds.get(p.name)?.get(p.from) ?? []) {
        if (id.startsWith('MAL-') || newIds.get(p.name)?.get(p.to)?.has(id)) continue;
        push({ pkg: p.name, version: p.from, id, cls: 'fixed' });
      }
    }

    // fetch details: malware first, then new, still, fixed
    const rank = { mal: 0, new: 1, still: 2, fixed: 3 };
    // mal/new ids are always fetched (they drive the verdict); the cap applies to still/fixed only
    const wanted: string[] = [];
    const optional: string[] = [];
    for (const it of [...items].sort((a, b) => rank[a.cls] - rank[b.cls])) {
      const must = it.cls === 'mal' || it.cls === 'new';
      if (must ? !wanted.includes(it.id) : !optional.includes(it.id)) (must ? wanted : optional).push(it.id);
    }
    for (const id of optional) if (wanted.length < MAX_DETAILS && !wanted.includes(id)) wanted.push(id);
    const details = await fetchDetails(doFetch, ctl.signal, wanted, useCache);

    const out: Signal[] = [];
    for (const it of items) {
      const d = details.get(it.id);
      const summary = d ? d.summary?.trim() || 'no summary available' : 'advisory details unavailable (lookup failed); severity unknown';
      const shown = displayId(it.id, d?.aliases ?? []);
      const url = `https://osv.dev/vulnerability/${it.id}`;
      const base = { package: it.pkg, version: it.version, id: it.id, url };
      const sev = d?.severity ?? 'UNKNOWN';
      if (it.cls === 'mal') {
        out.push({
          ...base,
          kind: 'osv-malware',
          level: 'block',
          title: `Known malicious package (OpenSSF): ${summary}`,
          detail: `${it.pkg}@${it.version} is listed as malware in ${it.id}.`,
        });
      } else if (it.cls === 'new') {
        out.push({
          ...base,
          kind: 'osv-vuln-new',
          level: sev === 'HIGH' || sev === 'CRITICAL' || sev === 'UNKNOWN' ? 'review' : 'info',
          title: `${shown}: ${summary}`,
          detail: `Affects ${it.pkg}@${it.version}. Severity: ${sev.toLowerCase()}.`,
        });
      } else if (it.cls === 'still') {
        out.push({
          ...base,
          kind: 'osv-vuln-new',
          level: 'info',
          title: `${shown}: ${summary} (still present after upgrade)`,
          detail: `Also affected the old version; not introduced by this upgrade. Severity: ${sev.toLowerCase()}.`,
        });
      } else {
        out.push({
          ...base,
          kind: 'osv-vuln-fixed',
          level: 'info',
          title: `Fixed by this upgrade: ${shown} ${summary}`,
          detail: `Affected ${it.pkg}@${it.version}; the new version is not affected.`,
        });
      }
    }
    const missing = new Set<string>();
    for (const i of incomplete) missing.add(queries[i].name);
    for (const q of dropped) missing.add(q.name);
    if (missing.size > 0) {
      const total = new Set([...queries, ...dropped].map((q) => q.name)).size;
      out.push({
        kind: 'osv-vuln-new',
        level: 'info',
        package: target.name,
        version: target.to,
        id: 'osv-incomplete',
        title:
          dropped.length > 0 && incomplete.size === 0
            ? `OSV lookup incomplete: results truncated (${missing.size} of ${total} packages not checked)`
            : `OSV lookup incomplete: ${missing.size} of ${total} packages not checked`,
        detail: 'OSV returned missing/partial results, pagination hit its cap, or the query list was truncated; absence of advisories is not confirmed for these packages.',
      });
    }
    return out;
  } catch {
    return [
      {
        kind: 'osv-vuln-new',
        level: 'info',
        package: target.name,
        version: target.to,
        title: 'OSV lookup unavailable: advisories not checked (offline or error)',
      },
    ];
  } finally {
    clearTimeout(timer);
  }
}

function buildQueries(input: OsvInput): { queries: Q[]; dropped: Q[] } {
  const out: Q[] = [];
  const seen = new Set<string>();
  const add = (name: string, version: string, role: 'old' | 'new') => {
    if (!name || !version) return;
    const k = `${role}|${name}|${version}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ name, version, role });
  };
  const { target } = input;
  add(target.name, target.from, 'old');
  add(target.name, target.to, 'new');
  for (const c of input.changed) {
    add(c.name, c.from, 'old');
    add(c.name, c.to, 'new');
  }
  for (const a of input.added) add(a.name, a.version, 'new');
  return { queries: out.slice(0, MAX_QUERIES), dropped: out.slice(MAX_QUERIES) };
}

async function queryBatch(
  doFetch: typeof fetch,
  signal: AbortSignal,
  ecosystem: string,
  queries: Q[],
  useCache: boolean,
): Promise<BatchResult> {
  const key = JSON.stringify([ecosystem, queries.map((q) => [q.name, q.version])]);
  if (useCache) {
    const hit = queryCache.get(key);
    if (hit) return hit;
  }
  const ids: string[][] = queries.map(() => []);
  const incomplete = new Set<number>();
  let pending = queries.map((_, i) => ({ i, token: undefined as string | undefined }));
  for (let page = 0; page < MAX_PAGES && pending.length > 0; page++) {
    const body = {
      queries: pending.map(({ i, token }) => ({
        package: { name: queries[i].name, ecosystem },
        version: queries[i].version,
        ...(token ? { page_token: token } : {}),
      })),
    };
    const res = await doFetch(`${API}/querybatch`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) throw new Error(`OSV querybatch HTTP ${res.status}`);
    const json = (await res.json()) as {
      results?: { vulns?: { id: string }[]; next_page_token?: string }[];
    };
    const results = json.results ?? [];
    const next: typeof pending = [];
    pending.forEach(({ i }, j) => {
      const r = results[j];
      if (!r) {
        incomplete.add(i);
        return;
      }
      for (const v of r.vulns ?? []) if (v?.id) ids[i].push(v.id);
      if (r.next_page_token) next.push({ i, token: r.next_page_token });
    });
    pending = next;
  }
  for (const { i } of pending) incomplete.add(i); // still had a next page after MAX_PAGES
  const result = { ids, incomplete };
  if (useCache) queryCache.set(key, result);
  return result;
}

async function fetchDetails(
  doFetch: typeof fetch,
  signal: AbortSignal,
  ids: string[],
  useCache: boolean,
): Promise<Map<string, Detail>> {
  const out = new Map<string, Detail>();
  const todo: string[] = [];
  for (const id of ids) {
    const c = useCache ? detailCache.get(id) : undefined;
    if (c) out.set(id, c);
    else todo.push(id);
  }
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const id = todo[next++];
      // retry once; a still-failed fetch degrades to "unknown" severity (fail closed -> review)
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await doFetch(`${API}/vulns/${encodeURIComponent(id)}`, { signal });
          if (!res.ok) continue;
          const d = parseDetail(await res.json());
          out.set(id, d);
          if (useCache) detailCache.set(id, d);
          break;
        } catch {
          if (signal.aborted) return;
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, todo.length) }, worker));
  return out;
}

function parseDetail(raw: unknown): Detail {
  const r = (raw ?? {}) as {
    summary?: string;
    details?: string;
    aliases?: string[];
    severity?: { type?: string; score?: string }[];
    database_specific?: { severity?: string };
  };
  let severity: Detail['severity'] = 'UNKNOWN';
  const gh = r.database_specific?.severity?.toUpperCase();
  if (gh === 'CRITICAL' || gh === 'HIGH' || gh === 'LOW') severity = gh;
  else if (gh === 'MODERATE' || gh === 'MEDIUM') severity = 'MODERATE';
  else {
    for (const s of r.severity ?? []) {
      const score = s.score ? cvss3Score(s.score) : undefined;
      if (score !== undefined) {
        severity = score >= 9 ? 'CRITICAL' : score >= 7 ? 'HIGH' : score >= 4 ? 'MODERATE' : 'LOW';
        break;
      }
    }
  }
  const summary = r.summary || r.details?.split('\n')[0]?.slice(0, 140);
  return { summary, severity, aliases: r.aliases ?? [] };
}

/** CVSS v3.x base score from a vector string; undefined if not a v3 vector. */
function cvss3Score(vector: string): number | undefined {
  if (!vector.startsWith('CVSS:3')) return undefined;
  const m = Object.fromEntries(vector.split('/').slice(1).map((p) => p.split(':') as [string, string]));
  const AV = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }[m.AV];
  const AC = { L: 0.77, H: 0.44 }[m.AC];
  const changed = m.S === 'C';
  const PR = (changed ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 })[m.PR];
  const UI = { N: 0.85, R: 0.62 }[m.UI];
  const cia = (v: string) => ({ H: 0.56, L: 0.22, N: 0 })[v];
  const C = cia(m.C), I = cia(m.I), A = cia(m.A);
  if ([AV, AC, PR, UI, C, I, A].some((x) => x === undefined)) return undefined;
  const iss = 1 - (1 - C!) * (1 - I!) * (1 - A!);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const expl = 8.22 * AV! * AC! * PR! * UI!;
  const raw = changed ? Math.min(1.08 * (impact + expl), 10) : Math.min(impact + expl, 10);
  return Math.ceil(raw * 10) / 10;
}

/** Prefer GHSA/CVE ids in titles when the OSV id is database-native (PYSEC-, OSV-, ...). */
function displayId(id: string, aliases: string[]): string {
  if (/^(GHSA|CVE)-/.test(id)) return id;
  return aliases.find((a) => a.startsWith('CVE-')) ?? aliases.find((a) => a.startsWith('GHSA-')) ?? id;
}

/*
 * Integration (src/signals/index.ts, Agent A's registry) -- adjust the ctx field names here:
 *
 *   import { osvSignals } from './osv.js';
 *   export const osvProducer: SignalProducer = async (ctx) =>
 *     osvSignals({
 *       eco: ctx.eco,
 *       target: ctx.target,           // { name, from, to }
 *       changed: ctx.changed,         // { name, from, to }[]
 *       added: ctx.added,             // { name, version }[]
 *       timeoutMs: ctx.opts?.osvTimeoutMs,
 *     });
 *   export const PRODUCERS: SignalProducer[] = [..., osvProducer];
 */
export async function osvProducer(ctx: {
  eco: 'npm' | 'pypi' | 'local';
  target: { name: string; from: string; to: string };
  changed: { name: string; from: string; to: string }[];
  added: { name: string; version: string }[];
  opts?: { fetchImpl?: typeof fetch; osvTimeoutMs?: number };
}): Promise<Signal[]> {
  return osvSignals({
    eco: ctx.eco,
    target: ctx.target,
    changed: ctx.changed,
    added: ctx.added,
    fetchImpl: ctx.opts?.fetchImpl,
    timeoutMs: ctx.opts?.osvTimeoutMs,
  });
}
