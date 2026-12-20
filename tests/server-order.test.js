import { expect, it } from 'vitest';
import { moveServer } from '../electron/server-order.js';
import { listServers } from '../electron/store.js';

it('moves within display order, resolving tied positions without losing profiles or credentials', () => {
  const before = [
    { id: 'b', label: 'Beta', order: 2, password: 'fixture' },
    { id: 'a', label: 'Alpha', order: 2 },
    { id: 'c', label: 'Gamma', order: 8 },
  ];
  const moved = moveServer(before, 'b', 1);
  expect(listServers(moved).map(s => s.id)).toEqual(['a', 'c', 'b']);
  expect(moved[2].password).toBe('fixture');
  expect(listServers(before).map(s => s.id)).toEqual(['a', 'b', 'c']);
  expect(moveServer(moved, 'deleted', 1)).toBe(moved);
  expect(moveServer(moved, 'a', -1)).toBe(moved);
});
