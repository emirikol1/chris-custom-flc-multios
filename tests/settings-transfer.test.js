import { describe, expect, it } from 'vitest';
import {
  APP_ID,
  FORMAT_VERSION,
  buildExport,
  mergeServers,
  parseImport,
  remapWindowState,
} from '../electron/settings-transfer.js';

const SERVER_A = {
  id: 'a',
  label: 'Alpha',
  url: 'https://alpha.example/',
  notes: '',
  order: 0,
  username: 'Quinn',
  autoJoin: true,
};

describe('buildExport', () => {
  it('wraps every settings store with app/format metadata', () => {
    const out = buildExport({
      servers: [SERVER_A],
      aiProvider: { preset: 'lmstudio', baseUrl: 'http://h/v1', apiKey: 'k', model: 'm' },
      appPrefs: { mudEnabled: true },
      narratorSettings: { speakAs: 'ooc' },
      windowState: { join: { x: 1, y: 2, width: 300, height: 400 } },
      appVersion: '0.3.0',
      now: () => '2026-09-12T00:00:00.000Z',
    });
    expect(out).toEqual({
      app: APP_ID,
      format: FORMAT_VERSION,
      exportedAt: '2026-09-12T00:00:00.000Z',
      appVersion: '0.3.0',
      servers: [SERVER_A],
      aiProvider: { preset: 'lmstudio', baseUrl: 'http://h/v1', apiKey: 'k', model: 'm' },
      appPrefs: { mudEnabled: true },
      narratorSettings: { speakAs: 'ooc' },
      windowState: { join: { x: 1, y: 2, width: 300, height: 400 } },
    });
  });

  it('tolerates missing parts', () => {
    const out = buildExport({});
    expect(out.servers).toEqual([]);
    expect(out.windowState).toEqual({});
  });
});

describe('parseImport', () => {
  it('accepts a remote FLC list only when requested, ignoring unrelated settings', () => {
    const text = JSON.stringify({
      servers: [{ id: 'a', label: 'Alpha', url: SERVER_A.url, password: 'secret' }],
      nodeservers: [{ id: 'local' }],
      aiProvider: { baseUrl: 'https://example.test/' },
      appPrefs: { mudEnabled: true },
    });
    expect(parseImport(text)).toEqual({ ok: false, error: 'not_settings_file' });
    const result = parseImport(text, { allowFlc: true });
    expect(result.flc).toEqual({ skipped: 0, localCount: 1, passwordCount: 1 });
    expect(Object.keys(result.bundle)).toEqual(['servers']);
    const imported = mergeServers([SERVER_A], result.bundle.servers, { appendOnly: true });
    expect(imported.servers[0]).toEqual(SERVER_A);
    expect(imported.servers[1]).toMatchObject({ autoJoin: false, password: 'secret' });
    expect(imported.servers[1].id).not.toBe(SERVER_A.id);
    expect(imported).toMatchObject({ added: 1, updated: 0, skipped: 0 });
  });

  it('never treats a foreign or unsupported custom backup as an FLC list', () => {
    for (const fields of [{ app: 'foreign' }, { app: APP_ID, format: 999 }, { format: 1 }]) {
      const text = JSON.stringify({ ...fields, servers: [SERVER_A], nodeservers: [] });
      expect(parseImport(text, { allowFlc: true }).ok).toBe(false);
    }
  });

  it('round-trips an export', () => {
    const doc = buildExport({ servers: [SERVER_A], windowState: { game: { width: 1 } } });
    const res = parseImport(JSON.stringify(doc));
    expect(res.ok).toBe(true);
    expect(res.bundle.servers).toEqual([SERVER_A]);
    expect(res.bundle.windowState).toEqual({ game: { width: 1 } });
  });

  it('rejects invalid JSON, foreign files, and unknown formats', () => {
    expect(parseImport('{nope')).toEqual({ ok: false, error: 'invalid_json' });
    expect(parseImport('[]')).toEqual({ ok: false, error: 'not_settings_file' });
    expect(parseImport(JSON.stringify({ app: 'other', format: 1 }))).toEqual({
      ok: false,
      error: 'not_settings_file',
    });
    expect(parseImport(JSON.stringify({ app: APP_ID, format: 99 }))).toEqual({
      ok: false,
      error: 'unsupported_format',
    });
  });

  it('drops malformed sections instead of failing', () => {
    const res = parseImport(
      JSON.stringify({
        app: APP_ID,
        format: 1,
        servers: [SERVER_A, 'junk', 5],
        aiProvider: 'nope',
        windowState: { join: { x: 1 }, bad: 3 },
      }),
    );
    expect(res.ok).toBe(true);
    expect(res.bundle.servers).toEqual([SERVER_A]);
    expect(res.bundle.aiProvider).toBeUndefined();
    expect(res.bundle.windowState).toEqual({ join: { x: 1 } });
  });
});

describe('mergeServers', () => {
  it('round-trips multiple accounts and cloned profiles for one URL, including their layouts', () => {
    const rows = [
      { ...SERVER_A, password: 'quinn' },
      { ...SERVER_A, id: 'ab', username: 'Bob', password: 'bob' },
      { ...SERVER_A, id: 'abc', label: 'Different monitor', promptGlow: 'green' },
    ];
    const imported = mergeServers([], rows);
    expect(imported).toMatchObject({ added: 3, updated: 0, skipped: 0 });
    const [quinn, bob, clone] = imported.servers;
    expect(clone.password).toBeUndefined();
    expect(bob.password).toBe('bob');
    const again = mergeServers(imported.servers, rows.slice().reverse());
    expect(again).toMatchObject({ added: 0, updated: 3 });
    expect(again.servers).toEqual(imported.servers);
    const remapped = remapWindowState({
      game: { width: 1000 },
      join: { width: 900 },
      'game:a': { width: 1200 },
      'game:ab:layout': { windows: [] },
      'game:ab:popout:Actor:1': { x: 4 },
      'game:abc:mud': { x: 3 },
      'game:abc:stats': { x: 5 },
      'game:skipped:layout': { windows: [] },
    }, again.idMap);
    expect(remapped).toEqual({
      game: { width: 1000 },
      join: { width: 900 },
      [`game:${quinn.id}`]: { width: 1200 },
      [`game:${bob.id}:layout`]: { windows: [] },
      [`game:${bob.id}:popout:Actor:1`]: { x: 4 },
      [`game:${clone.id}:mud`]: { x: 3 },
      [`game:${clone.id}:stats`]: { x: 5 },
    });
  });

  it('reserves exact profile matches before trying a URL match', () => {
    const result = mergeServers([SERVER_A], [
      { ...SERVER_A, id: 'copy', password: 'new' },
      { ...SERVER_A, label: 'Renamed' },
    ]);
    expect(result).toMatchObject({ added: 1, updated: 1 });
    expect(result.servers[0].label).toBe('Renamed');
    expect(result.servers[0].password).toBeUndefined();
    expect(result.idMap.get('a')).toBe('a');
    expect(result.idMap.get('copy')).toBe(result.servers[1].id);
  });

  it('leaves unrelated layouts intact when an import has no matching server', () => {
    const global = { 'game:stats': { width: 720 }, 'game:popout-1': { x: 8 } };
    const states = { ...global, 'game:a': { width: 840 } };
    expect(remapWindowState(states)).toEqual(states);
    expect(remapWindowState(states, new Map())).toEqual(global);
  });

  it('matches a local profile only once and skips duplicate source IDs', () => {
    const result = mergeServers([SERVER_A], [
      { ...SERVER_A, id: 'old1' },
      { ...SERVER_A, id: 'old2' },
      { ...SERVER_A, id: 'old1', username: 'Smith' },
    ]);
    expect(result).toMatchObject({ added: 1, updated: 1, skipped: 1 });
    expect(result.servers[0].username).toBe('Quinn');
    expect(result.idMap.get('old1')).toBe('a');
    expect(result.idMap.get('old2')).toBe(result.servers[1].id);
  });

  it('does not overwrite a different account or a case-sensitive route on the same host', () => {
    const original = { ...SERVER_A, url: 'https://alpha.example/World', password: 'secret' };
    const result = mergeServers([original], [
      { ...SERVER_A, id: 'b', url: original.url, username: 'Bob' },
      { ...SERVER_A, id: 'c', url: 'https://alpha.example/world' },
    ]);
    expect(result).toMatchObject({ added: 2, updated: 0 });
    expect(result.servers[0]).toEqual(original);
    expect(result.servers.slice(1).every((row) => row.password === undefined)).toBe(true);
  });

  it('clears stale credentials when an ID changes user or address', () => {
    const existing = [{ ...SERVER_A, password: 'secret' }];
    const changedUser = mergeServers(existing, [{ ...SERVER_A, username: 'Bob' }]);
    expect(changedUser.servers[0].username).toBe('Bob');
    expect(changedUser.servers[0].password).toBeUndefined();
    const changedServer = mergeServers(existing, [{ id: 'a', url: 'https://another.example/' }]);
    expect(changedServer.servers[0].username).toBeUndefined();
    expect(changedServer.servers[0].password).toBeUndefined();
  });

  it('updates by id, updates by URL, adds new, skips invalid', () => {
    const existing = [SERVER_A, { id: 'b', label: 'Beta', url: 'https://beta.example/', order: 1 }];
    const incoming = [
      { id: 'a', label: 'Alpha renamed', url: 'https://alpha.example/', password: 'pw' },
      { label: 'Beta again', url: 'beta.example', username: 'Bob' },
      { label: 'Gamma', url: 'https://gamma.example/', autoJoin: false },
      { label: 'no url' },
      { label: 'bad url', url: 'https://' },
    ];
    const res = mergeServers(existing, incoming);
    expect(res).toMatchObject({ added: 1, updated: 2, skipped: 2 });
    expect(res.servers).toHaveLength(3);
    const a = res.servers.find((s) => s.id === 'a');
    expect(a.label).toBe('Alpha renamed');
    expect(a.password).toBe('pw');
    expect(a.username).toBe('Quinn');
    const b = res.servers.find((s) => s.id === 'b');
    expect(b.label).toBe('Beta again');
    expect(b.username).toBe('Bob');
    const g = res.servers.find((s) => s.label === 'Gamma');
    expect(g.id).toBeTruthy();
    expect(g.autoJoin).toBe(false);
    expect(g.order).toBe(2);
  });

  it('keeps an explicit centerPrompts false and does not invent one', () => {
    const existing = [{ id: 'a', label: 'A', url: 'https://a.example/', order: 0 }];
    const res = mergeServers(existing, [
      { id: 'a', url: 'https://a.example/', label: 'A', centerPrompts: false },
      { label: 'New', url: 'https://n.example/' },
    ]);
    expect(res.servers.find((s) => s.id === 'a').centerPrompts).toBe(false);
    expect(res.servers.find((s) => s.label === 'New').centerPrompts).toBeUndefined();
  });

  it('keeps an explicit prompt glow and does not invent one', () => {
    const existing = [{ id: 'a', label: 'A', url: 'https://a.example/', order: 0 }];
    const res = mergeServers(existing, [
      { id: 'a', url: 'https://a.example/', label: 'A', promptHighlight: false, promptAutoRaise: false, promptGlow: 'green', promptGlowStrength: 150 },
      { label: 'New', url: 'https://n.example/', promptGlow: 'chartreuse' },
    ]);
    expect(res.servers.find((s) => s.id === 'a').promptHighlight).toBe(false);
    expect(res.servers.find((s) => s.id === 'a').promptAutoRaise).toBe(false);
    expect(res.servers.find((s) => s.id === 'a').promptGlow).toBe('green');
    expect(res.servers.find((s) => s.id === 'a').promptGlowStrength).toBe(150);
    expect(res.servers.find((s) => s.label === 'New').promptGlow).toBeUndefined();
    expect(res.servers.find((s) => s.label === 'New').promptHighlight).toBeUndefined();
    expect(res.servers.find((s) => s.label === 'New').promptAutoRaise).toBeUndefined();
  });

  it('imports into an empty list', () => {
    const res = mergeServers([], [SERVER_A]);
    expect(res.added).toBe(1);
    expect(res.servers[0].url).toBe('https://alpha.example/');
    expect(res.servers[0].id).not.toBe('a'); // fresh id on add
  });
});
