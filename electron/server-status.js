'use strict';

const { statusUrl } = require('./server-url');

const MAX_STATUS_BYTES = 64 * 1024;
const UNAVAILABLE = Object.freeze({ ok: false, error: 'unavailable' });

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function readStatus(response) {
  if (!response.ok || !response.body) return UNAVAILABLE;

  // Stop reading if a proxy serves a large page instead of Foundry status.
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_STATUS_BYTES) return UNAVAILABLE;
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) return UNAVAILABLE;

  // Foundry reports a boolean world state separately from the connected user count.
  const worldActive = typeof data.active === 'boolean' ? data.active : null;
  const active = count(data.users);
  const total = count(data.totalUsers);
  const version = typeof data.version === 'string' && /^\d[\w.+-]{0,31}$/.test(data.version) ? data.version : null;
  const system = typeof data.system === 'string' && /^[\w.-]{1,64}$/.test(data.system) ? data.system : null;
  if (worldActive === null && active === null && !version && !system) return UNAVAILABLE;
  return { ok: true, worldActive, active, total, version, system };
}

/**
 * Check once on request, without using the game session or forwarding its URL parameters.
 * @param {string} input
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [opts]
 */
async function fetchServerStatus(input, opts = {}) {
  let url;
  try {
    url = statusUrl(input);
  } catch {
    return { ok: false, error: 'invalid_url' };
  }

  const fetchImpl = opts.fetchImpl || fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 5000);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: controller.signal,
    });
    return await readStatus(response);
  } catch {
    return UNAVAILABLE;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchServerStatus };
