import { describe, expect, it } from 'vitest';
import { goldHunks, microHunks, parseOldHunks, scoreHunks } from './hunks.js';

const patch = `@@ -10,7 +10,8 @@ fn
 ctx
 ctx
-old a
-old b
+new a
 ctx
+added only
 ctx
@@ -40,3 +41,2 @@
 c
-gone
 d
@@ -100,2 +100,3 @@
 x
 y
+tail`;

describe('parseOldHunks', () => {
  it('returns old-side change groups', () => {
    expect(parseOldHunks(patch)).toEqual([
      { start: 12, end: 13 },
      { start: 15, end: 15 }, // pure insertion before old line 15
      { start: 41, end: 41 },
      { start: 102, end: 102 },
    ]);
  });
  it('handles missing patch and no-newline markers', () => {
    expect(parseOldHunks(undefined)).toEqual([]);
    expect(parseOldHunks('@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+b')).toEqual([{ start: 1, end: 1 }]);
  });
  it('merges insertion followed by removal in one group', () => {
    expect(parseOldHunks('@@ -5,3 +5,3 @@\n c\n+n\n-o\n-p\n d')).toEqual([{ start: 6, end: 7 }]);
  });
});

describe('goldHunks', () => {
  it('scopes to subdir and gold files, skips added', () => {
    const files = [
      { filename: 'api/src/a.ts', status: 'modified', patch: '@@ -3,1 +3,1 @@\n-a\n+b' },
      { filename: 'api/src/new.ts', status: 'added', patch: '@@ -0,0 +1,1 @@\n+x' },
      { filename: 'api/package-lock.json', status: 'modified', patch: '@@ -1,1 +1,1 @@\n-a\n+b' },
      { filename: 'other/x.ts', status: 'modified', patch: '@@ -1,1 +1,1 @@\n-a\n+b' },
    ];
    expect(goldHunks(files, 'api')).toEqual({ 'src/a.ts': [{ start: 3, end: 3 }] });
  });
});

describe('scoreHunks', () => {
  const gold = { 'a.ts': [{ start: 10, end: 12 }, { start: 50, end: 50 }], 'b.ts': [{ start: 5, end: 5 }] };
  const c = (path: string, start: number, end = start) => ({ path, start, end });
  it('uses a +-3 tolerance', () => {
    const s = scoreHunks([c('a.ts', 15), c('a.ts', 16), c('a.ts', 200)], gold);
    expect(s).toMatchObject({ hit: 1, hunks: 3, citesIn: 1, cites: 3 });
    expect(s.recall).toBeCloseTo(1 / 3);
    expect(s.precision).toBeCloseTo(1 / 3);
  });
  it('credits ranges that overlap the tolerance window', () => {
    expect(scoreHunks([c('b.ts', 1, 2)], gold).hit).toBe(1);
    expect(scoreHunks([c('b.ts', 9, 20)], gold).hit).toBe(0);
  });
  it('gives no credit for wrong file or no lines', () => {
    expect(scoreHunks([c('z.ts', 10)], gold)).toMatchObject({ hit: 0, citesIn: 0, recall: 0, precision: 0 });
    expect(scoreHunks([], gold)).toMatchObject({ hit: 0, recall: 0, precision: 0 });
  });
  it('micro-averages by counts', () => {
    const m = microHunks([scoreHunks([c('b.ts', 5)], gold), scoreHunks([], gold)]);
    expect(m).toMatchObject({ hit: 1, hunks: 6, citesIn: 1, cites: 1 });
  });
});
