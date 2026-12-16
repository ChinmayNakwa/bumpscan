import { describe, expect, it } from 'vitest';
import type { BehaviorFinding, BreakFinding, Checked, VerifyStatus } from '../types.js';
import { computeVerdict } from './verdict.js';

const cit = { path: 'p', start: 1, end: 1, quote: 'q' };
const B = (status: VerifyStatus): Checked<BreakFinding> => ({
  id: 'B1', status, problems: [],
  finding: { title: 'b', severity: 'high', confidence: 1, change_kind: 'removed', user_site: cit, cause: [cit], old_vs_new: '', fix: '' },
});
const H = (status: VerifyStatus, o: Partial<BehaviorFinding> = {}): Checked<BehaviorFinding> => ({
  id: 'H1', status, problems: [],
  finding: { title: 'h', severity: 'low', confidence: 1, capability: 'network', package: 'p@1', summary: '', evidence: [cit], flow: [], reachable_from: [], in_changelog: false, changelog_quote: null, ...o },
});

describe('computeVerdict', () => {
  it('GO when empty or all dropped', () => {
    expect(computeVerdict([], []).level).toBe('GO');
    expect(computeVerdict([B('dropped')], [H('dropped', { severity: 'high' })]).level).toBe('GO');
  });
  it('BLOCK on verified high behavior', () => {
    expect(computeVerdict([], [H('verified', { severity: 'high' })]).level).toBe('BLOCK');
  });
  it('BLOCK on undisclosed medium risky capability, REVIEW if disclosed or filesystem', () => {
    expect(computeVerdict([], [H('verified', { severity: 'medium' })]).level).toBe('BLOCK');
    expect(computeVerdict([], [H('verified', { severity: 'medium', in_changelog: true })]).level).toBe('REVIEW');
    expect(computeVerdict([], [H('verified', { severity: 'medium', capability: 'filesystem' })]).level).toBe('REVIEW');
  });
  it('REVIEW on verified break, weak anything, low behavior', () => {
    expect(computeVerdict([B('verified')], []).level).toBe('REVIEW');
    expect(computeVerdict([B('weak')], []).level).toBe('REVIEW');
    expect(computeVerdict([], [H('weak', { severity: 'high' })]).level).toBe('REVIEW');
    expect(computeVerdict([], [H('verified')]).level).toBe('REVIEW');
  });
  it('has reasons', () => {
    expect(computeVerdict([B('verified')], [H('verified', { severity: 'high' })]).reasons.length).toBe(2);
  });
});

describe('dry run', () => {
  it('headline and verdict level are DRY RUN, not GO', async () => {
    const { contextHeadline } = await import('./headline.js');
    expect(contextHeadline({ context: { totalTokens: 1000, requests: 0 }, calls: [] } as any)).toContain('dry run');
    const { formatTerminal } = await import('./terminal.js');
    const rep: any = JSON.parse(await (await import('node:fs/promises')).readFile('examples/sample-report.json', 'utf8'));
    rep.verdict = { level: 'DRY RUN', reasons: ['Dry run: nothing was sent to the model, so there is no verdict.'] };
    const txt = formatTerminal(rep).replace(/\x1b\[[0-9;]*m/g, '');
    expect(txt).toContain('DRY RUN');
    expect(txt).not.toMatch(/\bGO\b/);
  });
});
