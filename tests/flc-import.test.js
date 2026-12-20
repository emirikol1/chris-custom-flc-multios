import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importFromFlc, parseFlcExport } from '../electron/flc-import.js';

describe('parseFlcExport', () => {
  const remote = { id: 'r1', label: 'Table', url: 'https://table.example/test' };

  it('imports v8 and v9 remote fields only, with automatic login off', () => {
    const result = parseFlcExport({
      servers: [
        { ...remote, notes: 'weekly', order: 3 },
        { ...remote, id: 'r2', username: 'Bob', password: ' pw ', autoJoin: true, promptGlow: 'red' },
      ],
      nodeservers: [{ id: 'local', label: 'Local Foundry', url: 'http://localhost:30000' }],
    });
    expect(result).toEqual({
      servers: [
        { ...remote, notes: 'weekly', order: 3, autoJoin: false },
        { ...remote, id: 'r2', notes: '', order: 1, password: ' pw ', autoJoin: false },
      ],
      localCount: 1,
      passwordCount: 1,
      skipped: 0,
    });
  });

  it('skips invalid remote rows and duplicate IDs without counting their passwords', () => {
    const result = parseFlcExport({
      servers: [null, {}, { ...remote, label: '  ' }, { ...remote, id: '' },
        { ...remote, url: 'ftp://invalid.example/' }, { ...remote, url: 'file:///tmp/invalid' },
        { ...remote, url: 'http://user:pw@host.test' }, { ...remote, url: 'https://' },
        { ...remote, url: 'http://localhost:30000', password: '' }, { ...remote, password: 'ignored' }],
      nodeservers: [],
    });
    expect(result).toMatchObject({ localCount: 0, passwordCount: 0, skipped: 9 });
    expect(result.servers).toHaveLength(1);
    expect(result.servers[0].url).toBe('http://localhost:30000/');
    expect(result.servers[0].password).toBeUndefined();
  });

  it('requires the two arrays of an FLC export', () => {
    for (const input of [null, {}, { servers: [remote] }, { servers: [], nodeservers: {} }]) {
      expect(parseFlcExport(input)).toBeNull();
    }
  });
});

describe('importFromFlc', () => {
  const cleanups = [];

  afterEach(() => {
    for (const dir of cleanups) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    cleanups.length = 0;
  });

  it('returns empty array when file is missing', () => {
    const missing = path.join(os.tmpdir(), `flc-missing-${Date.now()}.json`);
    expect(importFromFlc(missing)).toEqual([]);
  });

  it('maps FLC-shaped JSON to our schema', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flc-test-'));
    cleanups.push(dir);
    const filePath = path.join(dir, 'servers.json');
    const fixture = {
      servers: [
        {
          id: 'abc123examplefixtureid',
          label: 'Sample Server',
          notes: '',
          order: 0,
          url: 'https://sample.example.test/',
        },
      ],
    };
    fs.writeFileSync(filePath, JSON.stringify(fixture), 'utf8');
    const imported = importFromFlc(filePath);
    expect(imported).toHaveLength(1);
    expect(imported[0]).toEqual({
      id: 'abc123examplefixtureid',
      label: 'Sample Server',
      url: 'https://sample.example.test/',
      notes: '',
      order: 0,
    });
    expect(imported[0].username).toBeUndefined();
    expect(imported[0].password).toBeUndefined();
  });

  it('returns empty array for malformed JSON', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flc-test-'));
    cleanups.push(dir);
    const filePath = path.join(dir, 'bad.json');
    fs.writeFileSync(filePath, '{ not json', 'utf8');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(importFromFlc(filePath)).toEqual([]);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
