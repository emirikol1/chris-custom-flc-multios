'use strict';
const { listServers } = require('./store');

// Move by id against the current disk contents. Never trust a stale renderer
// snapshot to contain every profile or its most recent account settings.
function moveServer(servers, id, direction) {
  if (direction !== -1 && direction !== 1) return servers;
  const sorted = listServers(servers);
  const index = sorted.findIndex((s) => s.id === id);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= sorted.length) return servers;
  [sorted[index], sorted[target]] = [sorted[target], sorted[index]];
  return sorted.map((s, order) => ({ ...s, order }));
}

module.exports = { moveServer };
