'use strict';

const fs = require('fs');
const { normalizeUrl } = require('./store');

/**
 * FLC v8/v9 exports separate remote connections from locally hosted games.
 * Import only the remote fields known to those versions. An FLC password
 * has no associated Foundry username and must never trigger a login.
 * @param {unknown} data
 * @returns {{ servers: object[], localCount: number, skipped: number, passwordCount: number } | null}
 */
function parseFlcExport(data) {
  if (!data || !Array.isArray(data.servers) || !Array.isArray(data.nodeservers)) return null;
  const servers = [];
  const seen = new Set();
  let passwordCount = 0;
  for (const row of data.servers) {
    if (!row || typeof row.id !== 'string' || !row.id.trim() || seen.has(row.id)
      || typeof row.label !== 'string' || !row.label.trim()
      || typeof row.url !== 'string' || !/^https?:\/\//i.test(row.url.trim())) continue;
    let url;
    try {
      url = normalizeUrl(row.url);
    } catch {
      continue;
    }
    const server = {
      id: row.id,
      label: row.label.trim(),
      url,
      notes: typeof row.notes === 'string' ? row.notes : '',
      order: Number.isFinite(row.order) ? row.order : servers.length,
      autoJoin: false,
    };
    if (typeof row.password === 'string' && row.password) {
      server.password = row.password;
      passwordCount += 1;
    }
    seen.add(row.id);
    servers.push(server);
  }
  return { servers, localCount: data.nodeservers.length, skipped: data.servers.length - servers.length, passwordCount };
}

/**
 * Map a FLC-shaped { servers: [] } file to our schema.
 * Callers must pass an explicit path. There is no default path to any
 * other install on this machine (official FLC or Chris' Custom FLC).
 *
 * @param {string} flcServersJsonPath
 * @returns {Array<{ id: string, label: string, url: string, notes: string, order: number }>}
 */
function importFromFlc(flcServersJsonPath) {
  if (!flcServersJsonPath || !fs.existsSync(flcServersJsonPath)) {
    return [];
  }
  let raw;
  try {
    raw = fs.readFileSync(flcServersJsonPath, 'utf8');
  } catch (err) {
    console.warn('importFromFlc: could not read file', err && err.name ? err.name : 'Error');
    return [];
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    console.warn('importFromFlc: malformed JSON', err && err.name ? err.name : 'Error');
    return [];
  }
  if (!data || !Array.isArray(data.servers)) {
    console.warn('importFromFlc: unexpected shape, expected { servers: [] }');
    return [];
  }
  // The legacy file helper reads just servers.json and omits credentials.
  const { servers } = parseFlcExport({ servers: data.servers, nodeservers: [] });
  return servers.map(({ id, label, url, notes, order }) => ({ id, label, url, notes, order }));
}

module.exports = {
  importFromFlc,
  parseFlcExport,
};
