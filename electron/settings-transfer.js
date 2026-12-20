'use strict';

/**
 * Import/export of all user settings as a single JSON document.
 *
 * Pure functions only (no Electron, no fs) so they are unit-testable; main.js
 * wires them to the individual stores and the file dialogs.
 */

const { addServer, normalizeUrl, updateServer } = require('./store');
const { parseFlcExport } = require('./flc-import');
const { isExplicitPromptGlowStrength, isKnownPromptGlow, normalizePromptGlowStrength } = require('./center-prompts');

const FORMAT_VERSION = 1;
const APP_ID = 'chris-custom-flc-multios';

/**
 * @typedef {{
 *   app: string,
 *   format: number,
 *   exportedAt: string,
 *   appVersion?: string,
 *   servers?: object[],
 *   aiProvider?: { preset?: string, baseUrl?: string, apiKey?: string, model?: string },
 *   appPrefs?: Record<string, boolean>,
 *   narratorSettings?: Record<string, unknown>,
 *   windowState?: Record<string, object>,
 * }} SettingsBundle
 */

/**
 * Build the export document.
 * @param {{
 *   servers: object[],
 *   aiProvider: object,
 *   appPrefs: object,
 *   narratorSettings: object,
 *   windowState: object,
 *   appVersion?: string,
 *   now?: () => string,
 * }} parts
 * @returns {SettingsBundle}
 */
function buildExport(parts) {
  const now = typeof parts.now === 'function' ? parts.now : () => new Date().toISOString();
  return {
    app: APP_ID,
    format: FORMAT_VERSION,
    exportedAt: now(),
    ...(parts.appVersion ? { appVersion: String(parts.appVersion) } : {}),
    servers: Array.isArray(parts.servers) ? parts.servers : [],
    aiProvider: isPlainObject(parts.aiProvider) ? parts.aiProvider : {},
    appPrefs: isPlainObject(parts.appPrefs) ? parts.appPrefs : {},
    narratorSettings: isPlainObject(parts.narratorSettings) ? parts.narratorSettings : {},
    windowState: isPlainObject(parts.windowState) ? parts.windowState : {},
  };
}

/**
 * Parse and validate an import document.
 * @param {string} text JSON text
 * @param {{allowFlc?: boolean}} [options]
 * @returns {{ ok: true, bundle: SettingsBundle, flc?: undefined } | { ok: true, bundle: {servers: object[]}, flc: {skipped: number, localCount: number, passwordCount: number} } | { ok: false, error: 'invalid_json' | 'not_settings_file' | 'unsupported_format' }}
 */
function parseImport(text, { allowFlc = false } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch {
    return { ok: false, error: 'invalid_json' };
  }
  if (allowFlc && isPlainObject(parsed) && !('app' in parsed) && !('format' in parsed)) {
    const list = parseFlcExport(parsed);
    if (list) {
      const { servers, ...flc } = list;
      return { ok: true, bundle: { servers }, flc };
    }
  }
  if (!isPlainObject(parsed) || parsed.app !== APP_ID) {
    return { ok: false, error: 'not_settings_file' };
  }
  if (Number(parsed.format) !== FORMAT_VERSION) {
    return { ok: false, error: 'unsupported_format' };
  }
  /** @type {SettingsBundle} */
  const bundle = {
    app: APP_ID,
    format: FORMAT_VERSION,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : '',
  };
  if (Array.isArray(parsed.servers)) bundle.servers = parsed.servers.filter(isPlainObject);
  if (isPlainObject(parsed.aiProvider)) bundle.aiProvider = parsed.aiProvider;
  if (isPlainObject(parsed.appPrefs)) bundle.appPrefs = parsed.appPrefs;
  if (isPlainObject(parsed.narratorSettings)) bundle.narratorSettings = parsed.narratorSettings;
  if (isPlainObject(parsed.windowState)) {
    bundle.windowState = Object.fromEntries(
      Object.entries(parsed.windowState).filter(([, v]) => isPlainObject(v)),
    );
  }
  return { ok: true, bundle };
}

/**
 * A URL can have multiple users, and one user can have several layouts.
 * Require a matching label too when those profiles have different IDs.
 */
function matchProfile(candidates, patch, sourceId) {
  const profiles = [...candidates];
  const sameUser = profiles.filter((s) => (s.username || '') === (patch.username || ''));
  const exact = sameUser.find((s) => s.label === patch.label);
  if (exact || (sourceId && patch.label)) return exact;
  if (sameUser.length === 1) return sameUser[0];
  // Older ID-less records may assign a user to an unconfigured server.
  const [only] = profiles;
  if (!sourceId && profiles.length === 1 && !only.username && !only.password) return only;
  return undefined;
}

/**
 * Each local profile can match at most once. Reserve exact ID matches before
 * comparing addresses so a cloned profile cannot consume its original.
 * Upstream FLC exports are append-only and have no local profile IDs.
 * @param {object[]} existing
 * @param {object[]} incoming
 * @param {{appendOnly?: boolean}} [options]
 * @returns {{ servers: object[], added: number, updated: number, skipped: number, idMap: Map<string, string> }}
 */
function mergeServers(existing, incoming, { appendOnly = false } = {}) {
  let servers = Array.isArray(existing) ? existing.slice() : [];
  const rows = Array.isArray(incoming) ? incoming : [];
  const idMap = new Map();
  const byId = new Map();
  const byAddress = new Map();
  const reserved = new Set(rows.map((row) => row && row.id).filter(Boolean));
  if (!appendOnly) {
    for (const server of servers) {
      if (reserved.has(server.id)) {
        byId.set(server.id, server);
      } else {
        const address = normalizeForCompare(server.url);
        if (!byAddress.has(address)) byAddress.set(address, new Set());
        byAddress.get(address).add(server);
      }
    }
  }
  let added = 0;
  let updated = 0;
  let skipped = 0;
  for (const raw of rows) {
    if (!isPlainObject(raw) || typeof raw.url !== 'string' || !raw.url.trim()) {
      skipped += 1;
      continue;
    }
    const sourceId = typeof raw.id === 'string' ? raw.id : '';
    const patch = pickServerFields(raw);
    const address = normalizeForCompare(raw.url);
    if (!address || (sourceId && idMap.has(sourceId))) {
      skipped += 1;
      continue;
    }
    try {
      const candidates = byAddress.get(address);
      let target = byId.get(sourceId) || (candidates && matchProfile(candidates, patch, sourceId));
      if (target) {
        const changedServer = normalizeForCompare(target.url) !== address;
        const changedUser = 'username' in patch && patch.username !== target.username;
        if (changedServer && !('username' in patch)) patch.username = undefined;
        if ((changedServer || changedUser) && !('password' in patch)) patch.password = undefined;
        servers = updateServer(servers, target.id, patch);
        candidates?.delete(target);
        updated += 1;
      } else {
        servers = addServer(servers, patch);
        target = servers[servers.length - 1];
        added += 1;
      }
      if (sourceId) idMap.set(sourceId, target.id);
    } catch {
      skipped += 1;
    }
  }
  return { servers, added, updated, skipped, idMap };
}

/**
 * Re-key a profile and all its popouts, layouts, stats and MUD windows as a
 * unit. Retain global state and skip layouts of rejected/deleted profiles.
 * @param {Record<string, object>} states
 * @param {Map<string, string>} [idMap] Absent for layout-only imports.
 */
function remapWindowState(states, idMap) {
  if (!idMap) return states;
  const entries = [];
  for (const [key, value] of Object.entries(states)) {
    const match = /^game:([^:]+)/.exec(key);
    if (!match || /^game:(stats$|popout-\d+$|popout:)/.test(key)) {
      entries.push([key, value]);
    } else if (idMap.has(match[1])) {
      entries.push([`game:${idMap.get(match[1])}${key.slice(match[0].length)}`, value]);
    }
  }
  return Object.fromEntries(entries);
}

/** @param {Record<string, unknown>} raw */
function pickServerFields(raw) {
  /** @type {Record<string, unknown>} */
  const out = { url: raw.url };
  if (typeof raw.label === 'string') out.label = raw.label;
  if (typeof raw.notes === 'string') out.notes = raw.notes;
  if (typeof raw.order === 'number' && Number.isFinite(raw.order)) out.order = raw.order;
  if (typeof raw.username === 'string') out.username = raw.username.trim() || undefined;
  if (typeof raw.password === 'string') out.password = raw.password || undefined;
  if (raw.autoJoin !== undefined) out.autoJoin = Boolean(raw.autoJoin);
  if (typeof raw.centerPrompts === 'boolean') out.centerPrompts = raw.centerPrompts;
  if (typeof raw.promptHighlight === 'boolean') out.promptHighlight = raw.promptHighlight;
  if (typeof raw.promptAutoRaise === 'boolean') out.promptAutoRaise = raw.promptAutoRaise;
  if (isKnownPromptGlow(raw.promptGlow)) out.promptGlow = raw.promptGlow;
  if (isExplicitPromptGlowStrength(raw.promptGlowStrength)) {
    out.promptGlowStrength = normalizePromptGlowStrength(raw.promptGlowStrength);
  }
  return out;
}

/** @param {unknown} url */
function normalizeForCompare(url) {
  try {
    const u = new URL(normalizeUrl(url));
    return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

/** @param {unknown} v */
function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

module.exports = {
  APP_ID,
  FORMAT_VERSION,
  buildExport,
  parseImport,
  mergeServers,
  remapWindowState,
};
