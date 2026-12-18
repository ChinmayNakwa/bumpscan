import { describe, expect, it, vi } from 'vitest';
import { checkApiKey } from './keycheck.js';

const env = (o: Record<string, string> = {}) => ({ SUBQ_BASE_URL: 'https://api.example.test/v1', ...o }) as NodeJS.ProcessEnv;
const resp = (status: number) => vi.fn(async () => new Response('', { status })) as unknown as typeof fetch;

describe('checkApiKey', () => {
  it('fails immediately without a key when no recordings exist', async () => {
    const f = vi.fn() as unknown as typeof fetch;
    await expect(checkApiKey({ env: env(), recordingsExist: false, fetchImpl: f })).rejects.toThrow(/SUBQ_API_KEY is not set\. Set it, or add --dry-run/);
    expect(f).not.toHaveBeenCalled();
  });
  it('does not block a missing key when recordings exist or replay mode', async () => {
    await expect(checkApiKey({ env: env(), recordingsExist: true })).resolves.toBeUndefined();
    await expect(checkApiKey({ env: env({ BUMPSCAN_LLM: 'replay' }), recordingsExist: false })).resolves.toBeUndefined();
  });
  it.each([401, 403])('fails fast on HTTP %i', async (code) => {
    await expect(checkApiKey({ env: env({ SUBQ_API_KEY: 'k' }), fetchImpl: resp(code) })).rejects.toThrow(
      `SUBQ_API_KEY was rejected by api.example.test (HTTP ${code}). Check the key.`,
    );
  });
  it.each([200, 404, 500, 503])('continues on HTTP %i', async (code) => {
    await expect(checkApiKey({ env: env({ SUBQ_API_KEY: 'k' }), fetchImpl: resp(code) })).resolves.toBeUndefined();
  });
  it('continues on network error', async () => {
    const f = vi.fn(async () => { throw new Error('ENOTFOUND'); }) as unknown as typeof fetch;
    await expect(checkApiKey({ env: env({ SUBQ_API_KEY: 'k' }), fetchImpl: f })).resolves.toBeUndefined();
  });
  it('sends bearer auth to {base}/models and honors BUMPSCAN_NO_KEY_CHECK', async () => {
    const f = resp(200);
    await checkApiKey({ env: env({ SUBQ_API_KEY: 'k' }), fetchImpl: f });
    expect((f as any).mock.calls[0][0]).toBe('https://api.example.test/v1/models');
    expect((f as any).mock.calls[0][1].headers.authorization).toBe('Bearer k');
    const g = resp(401);
    await checkApiKey({ env: env({ SUBQ_API_KEY: 'k', BUMPSCAN_NO_KEY_CHECK: '1' }), fetchImpl: g });
    expect(g).not.toHaveBeenCalled();
  });
});
