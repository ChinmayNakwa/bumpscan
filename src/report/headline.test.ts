import { describe, expect, it } from 'vitest';
import { contextHeadline } from './headline.js';

const mk = (requests: number, cached: number[]) =>
  ({ context: { totalTokens: 1_520_000, requests }, calls: cached.map((c) => ({ cachedTokens: c })) }) as any;

describe('contextHeadline', () => {
  it('dry run', () => expect(contextHeadline(mk(0, []))).toBe('1.52M-token context · dry run (no request sent)'));
  it('one question', () => expect(contextHeadline(mk(1, [0]))).toBe('1.52M-token context · 1 question'));
  it('two questions, cached', () => expect(contextHeadline(mk(2, [0, 1_500_000]))).toBe('1.52M-token context · 2 questions (2nd served from cache)'));
  it('two questions, no cache info', () => expect(contextHeadline(mk(2, [0, 0]))).toBe('1.52M-token context · 2 questions'));
});
