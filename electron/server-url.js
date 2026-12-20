'use strict';

function invalidUrl(message) {
  return Object.assign(new Error(message), { code: 'invalid_url' });
}

function parseServerUrl(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw invalidUrl('URL is required');

  // URL would treat a bare host:port as a scheme, including localhost:30000.
  const explicit = /^https?:\/\//i.test(raw);
  const hostPort = /^[a-z\d.-]+:\d+(?:[/?#]|$)/i.test(raw);
  const reservedScheme = /^(?:https?|ftps?|file|wss?|javascript|data|mailto|tel):/i.test(raw);
  if (!explicit && /^[a-z][a-z\d+.-]*:/i.test(raw) && (!hostPort || reservedScheme)) {
    throw invalidUrl('URL must use http or https');
  }
  let url;
  try {
    url = new URL(explicit ? raw : 'https://' + raw);
  } catch {
    // Do not reflect the input back to IPC errors or logs.
    throw invalidUrl('Invalid URL');
  }
  if (url.username || url.password) throw invalidUrl('Remove credentials from the server URL');
  return url;
}

/** Keep the saved path, query and fragment intact. */
function normalizeUrl(input) {
  return parseServerUrl(input).href;
}

function endpoint(input, path) {
  const url = parseServerUrl(input);
  url.search = '';
  url.hash = '';
  const base = url.pathname.replace(/\/+$/, '').replace(/\/(?:join|game|setup)$/i, '');
  url.pathname = base + path;
  return url.href;
}

function joinPageUrl(input) {
  return endpoint(input, '/join');
}

function statusUrl(input) {
  return endpoint(input, '/api/status');
}

module.exports = { normalizeUrl, joinPageUrl, statusUrl };
