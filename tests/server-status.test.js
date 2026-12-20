import { describe, expect, it, vi } from 'vitest';
import { fetchServerStatus } from '../electron/server-status.js';

const unavailable = { ok: false, error: 'unavailable' };

describe('fetchServerStatus', () => {
  it.each(['setup', 'join', 'game'])('checks the prefixed endpoint from /%s without credentials', async (page) => {
    const fetchImpl = vi.fn(async () => Response.json({
      version: '13.351', system: 'pf2e', users: 0, active: true, world: 'private', partner: 'other',
    }));
    const result = await fetchServerStatus('vtt.example:30000/group/' + page + '/?token=private#frag', { fetchImpl });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith('https://vtt.example:30000/group/api/status',
      expect.objectContaining({
        method: 'GET', credentials: 'omit', redirect: 'error', headers: { Accept: 'application/json' },
      }));
    expect(result).toEqual({
      ok: true, version: '13.351', system: 'pf2e', active: 0, total: null, worldActive: true,
    });
  });

  it('distinguishes an inactive world from an unavailable status endpoint', async () => {
    const fetchImpl = async () => Response.json({ active: false, version: '12.331' });
    expect(await fetchServerStatus('https://host.example', { fetchImpl })).toEqual({
      ok: true, worldActive: false, version: '12.331', system: null, active: null, total: null,
    });
  });

  it('omits invalid labels and returns only aggregate numbers', async () => {
    const fetchImpl = async () => Response.json({
      version: '<html>', system: 'a'.repeat(1000), users: 3, totalUsers: 7, world: 'private',
    });
    expect(await fetchServerStatus('https://host.example', { fetchImpl })).toEqual({
      ok: true, worldActive: null, version: null, system: null, active: 3, total: 7,
    });
  });

  it('rejects unsafe addresses before sending a request', async () => {
    const fetchImpl = vi.fn();
    for (const input of ['https://a:b@example.com', 'ftp://example.com', '']) {
      expect(await fetchServerStatus(input, { fetchImpl })).toEqual({ ok: false, error: 'invalid_url' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    async () => { throw new Error('private details'); },
    async () => new Response('denied', { status: 403 }),
    async () => new Response('<html>login</html>'),
    async () => Response.json({ error: 'private details' }),
    async () => Response.json({ users: -1 }),
    async () => Response.json({ version: '13.351', other: 'x'.repeat(100000) }),
  ])('treats failed, unrelated and oversized responses as unavailable', async (fetchImpl) => {
    expect(await fetchServerStatus('host.example', { fetchImpl })).toEqual(unavailable);
  });

  it('aborts a slow request and returns a recoverable error', async () => {
    const fetchImpl = (_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    expect(await fetchServerStatus('host.example', { fetchImpl, timeoutMs: 10 })).toEqual(unavailable);
  });
});
