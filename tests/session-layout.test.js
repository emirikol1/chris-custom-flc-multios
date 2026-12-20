import { describe, expect, it } from 'vitest';
import {
  GAME_READY_SCRIPT,
  buildTagPopoutScript,
  buildIdentifyPopoutScript,
  FIT_POPOUT_SCRIPT,
  MAX_ENTRIES,
  SNAPSHOT_LAYOUT_SCRIPT,
  buildCloseUnlistedScript,
  buildRestoreScript,
  descriptorKey,
  desktopSignature,
  sameDesktop,
  layoutRecordFromSnapshot,
  setEntryMode,
  preservePopoutModes,
  layoutRecordKey,
  popoutBoundsKey,
  readLayout,
  removeEntry,
  sameLayout,
  sanitizeDescriptor,
  sanitizeEntry,
  sanitizePosition,
  shouldForgetOnFailure,
} from '../electron/session-layout.js';

const DOC = { kind: 'document', uuid: 'Actor.abc123' };
const TAB = { kind: 'sidebar', tab: 'chat' };
const APP = { kind: 'app', cls: 'CombatTracker' };
const parses = (src) => expect(() => new Function(`return ${src}`)).not.toThrow();

describe('sanitizeDescriptor', () => {
  it('accepts the three kinds', () => {
    expect(sanitizeDescriptor(DOC)).toEqual(DOC);
    expect(sanitizeDescriptor({ kind: 'document', uuid: 'Compendium.dnd5e.monsters.Actor.xyz' })).toEqual({
      kind: 'document',
      uuid: 'Compendium.dnd5e.monsters.Actor.xyz',
    });
    expect(sanitizeDescriptor(TAB)).toEqual(TAB);
    expect(sanitizeDescriptor(APP)).toEqual(APP);
  });

  it('rejects junk and transient dialogs', () => {
    expect(sanitizeDescriptor(null)).toBeNull();
    expect(sanitizeDescriptor('Actor.x')).toBeNull();
    expect(sanitizeDescriptor({ kind: 'document', uuid: '' })).toBeNull();
    expect(sanitizeDescriptor({ kind: 'document', uuid: 'has space' })).toBeNull();
    expect(sanitizeDescriptor({ kind: 'document', uuid: '<script>' })).toBeNull();
    expect(sanitizeDescriptor({ kind: 'sidebar', tab: '1bad' })).toBeNull();
    expect(sanitizeDescriptor({ kind: 'app', cls: 'a.b' })).toBeNull();
    expect(sanitizeDescriptor({ kind: 'app', cls: 'Dialog' })).toBeNull();
    expect(sanitizeDescriptor({ kind: 'app', cls: 'DialogV2' })).toBeNull();
    expect(sanitizeDescriptor({ kind: 'other', x: 1 })).toBeNull();
    expect(sanitizeDescriptor({ kind: 'document', uuid: 'x'.repeat(201) })).toBeNull();
  });
});

describe('sanitizePosition / sanitizeEntry', () => {
  it('keeps finite numbers, drops bad sizes and non-numbers', () => {
    expect(sanitizePosition({ left: 10.12345, top: 'auto', width: 0, height: 400, scale: 1 })).toEqual({
      left: 10.123,
      height: 400,
      scale: 1,
    });
    expect(sanitizePosition(null)).toEqual({});
  });

  it('normalizes mode/minimized', () => {
    expect(sanitizeEntry({ ...DOC, mode: 'popout', pos: { left: 1 }, minimized: true })).toEqual({
      ...DOC,
      mode: 'popout',
      pos: { left: 1 },
      minimized: true,
    });
    expect(sanitizeEntry({ ...TAB, mode: 'weird' })).toEqual({ ...TAB, mode: 'window', pos: {}, minimized: false });
    expect(sanitizeEntry({ kind: 'app', cls: 'Dialog', mode: 'window' })).toBeNull();
  });
});

describe('keys', () => {
  it('builds stable identity and window-state keys', () => {
    expect(descriptorKey(DOC)).toBe('document:Actor.abc123');
    expect(descriptorKey(TAB)).toBe('sidebar:chat');
    expect(descriptorKey(APP)).toBe('app:CombatTracker');
    expect(popoutBoundsKey('game:srv1', DOC)).toBe('game:srv1:popout:document:Actor.abc123');
    expect(layoutRecordKey('game:srv1')).toBe('game:srv1:layout');
  });
});

describe('layout records', () => {
  it('reads, dedupes, and sanitizes stored layouts', () => {
    expect(readLayout(undefined)).toEqual([]);
    expect(readLayout({ windows: 'nope' })).toEqual([]);
    const got = readLayout({
      windows: [{ ...DOC, mode: 'window' }, { ...DOC, mode: 'popout' }, 'junk', { ...TAB, pos: { left: 5 } }],
    });
    expect(got).toEqual([
      { ...DOC, mode: 'window', pos: {}, minimized: false },
      { ...TAB, mode: 'window', pos: { left: 5 }, minimized: false },
    ]);
  });

  it('builds a record from a page snapshot and caps size', () => {
    expect(layoutRecordFromSnapshot(null)).toBeNull();
    const raw = [];
    for (let i = 0; i < MAX_ENTRIES + 5; i += 1) {
      raw.push({ kind: 'document', uuid: `Actor.${i}`, mode: 'window', pos: { left: i } });
    }
    raw.push({ kind: 'app', cls: 'Dialog' });
    const displays = [{ bounds: { x: 1920, y: 0, width: 2560, height: 1440 } }, { bounds: { x: 0, y: 0, width: 1920, height: 1080 } }];
    const rec = layoutRecordFromSnapshot(raw, { now: () => 'T', displays });
    expect(rec.savedAt).toBe('T');
    expect(rec.windows).toHaveLength(MAX_ENTRIES);
    expect(rec.desktop).toEqual([
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 1920, y: 0, width: 2560, height: 1440 },
    ]);
  });

  it('detects a changed desktop', () => {
    const one = [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }];
    const two = [...one, { bounds: { x: 1920, y: 0, width: 1920, height: 1080 } }];
    const bigger = [{ bounds: { x: 0, y: 0, width: 2560, height: 1440 } }];
    expect(sameDesktop(one, one)).toBe(true);
    expect(sameDesktop(two, [two[1], two[0]])).toBe(true); // order-insensitive
    expect(sameDesktop(one, two)).toBe(false);
    expect(sameDesktop(one, bigger)).toBe(false);
    expect(sameDesktop([], [])).toBe(false); // unknown desktop never matches
    expect(sameDesktop(undefined, one)).toBe(false);
    // stored signature (plain rects) compares against live displays
    expect(sameDesktop(desktopSignature(one), one)).toBe(true);
  });

  it('saves a pop-out as soon as it happens, and a pop-in the same way', () => {
    const stored = {
      windows: [{ ...DOC, mode: 'window', pos: { left: 12, top: 8 }, minimized: false }],
      savedAt: 'T0',
      desktop: [{ x: 0, y: 0, width: 1920, height: 1080 }],
    };
    const popped = setEntryMode(stored, DOC, 'popout', { now: () => 'T1' });
    expect(popped.savedAt).toBe('T1');
    expect(popped.desktop).toEqual(stored.desktop);
    expect(popped.windows).toEqual([
      { ...DOC, mode: 'popout', pos: { left: 12, top: 8 }, minimized: false },
    ]);
    const docked = setEntryMode(popped, DOC, 'window', { now: () => 'T2' });
    expect(docked.windows[0].mode).toBe('window');
    expect(docked.windows[0].pos).toEqual({ left: 12, top: 8 });
    const added = setEntryMode({ windows: [] }, TAB, 'popout', { now: () => 'T3' });
    expect(added.windows).toEqual([{ ...TAB, mode: 'popout', pos: {}, minimized: false }]);
    expect(setEntryMode({ windows: [] }, TAB, 'window').windows).toEqual([]);
    expect(setEntryMode(stored, { kind: 'app', cls: 'Dialog' }, 'popout')).toBeNull();
  });

  it('keeps a popped-out window popped out when a later snapshot sees it docked', () => {
    const previous = {
      windows: [
        { ...DOC, mode: 'popout', pos: { left: 4 } },
        { ...TAB, mode: 'window', pos: { left: 9 } },
      ],
    };
    const next = {
      windows: [{ ...DOC, mode: 'window', pos: { left: 4 } }],
      savedAt: 'later',
      desktop: [],
    };
    const kept = preservePopoutModes(previous, next);
    expect(kept.windows).toEqual([
      { ...DOC, mode: 'popout', pos: { left: 4 } },
    ]);
    const missing = preservePopoutModes(previous, { windows: [], savedAt: 'later', desktop: [] });
    expect(missing.windows).toEqual([
      { ...DOC, mode: 'popout', pos: { left: 4 }, minimized: false },
    ]);
    const docked = setEntryMode(previous, DOC, 'window', { now: () => 'T' });
    expect(preservePopoutModes(docked, next).windows[0].mode).toBe('window');
  });

  it('removes by identity and compares structurally', () => {
    const layout = readLayout({ windows: [DOC, TAB] });
    expect(removeEntry(layout, { kind: 'document', uuid: 'Actor.abc123' })).toEqual(readLayout({ windows: [TAB] }));
    expect(sameLayout({ windows: layout }, { windows: readLayout({ windows: [DOC, TAB] }) })).toBe(true);
    expect(sameLayout({ windows: layout }, { windows: [] })).toBe(false);
    expect(sameLayout(null, undefined)).toBe(true);
  });
});

describe('page scripts', () => {
  it('are syntactically valid and self-contained', () => {
    parses(SNAPSHOT_LAYOUT_SCRIPT);
    parses(buildTagPopoutScript(7));
    parses(buildIdentifyPopoutScript(7));
    parses(FIT_POPOUT_SCRIPT);
    parses(GAME_READY_SCRIPT);
    expect(SNAPSHOT_LAYOUT_SCRIPT).toContain('ui.windows');
    expect(SNAPSHOT_LAYOUT_SCRIPT).toContain('foundry.applications');
    expect(SNAPSHOT_LAYOUT_SCRIPT).toContain('poppedOut.values');
    expect(SNAPSHOT_LAYOUT_SCRIPT).toContain('appIsPoppedOut');
    expect(buildRestoreScript({ kind: 'document', uuid: 'Actor.abc123', mode: 'popout' })).toContain('onPopoutClicked');
    expect(buildTagPopoutScript(7)).toContain('__flcPopoutTag = 7');
    expect(buildIdentifyPopoutScript(7)).toContain('__flcPopoutTag === 7');
    expect(buildIdentifyPopoutScript('x')).toContain('=== NaN'); // never matches junk
    // PopOut! is a lexical class, never a window property.
    for (const src of [SNAPSHOT_LAYOUT_SCRIPT, GAME_READY_SCRIPT, buildIdentifyPopoutScript(1), buildRestoreScript({ kind: 'sidebar', tab: 'chat', mode: 'popout' })]) {
      expect(src).toContain("typeof PopoutModule !== 'undefined'");
      expect(src).not.toMatch(/window\.PopoutModule\s*&&/);
    }
    expect(FIT_POPOUT_SCRIPT).toContain('MutationObserver');
  });

  it('restore script embeds a sanitized entry', () => {
    const src = buildRestoreScript({ ...DOC, mode: 'window', pos: { left: 1, top: 2 }, minimized: true });
    parses(src);
    expect(src).toContain('"uuid":"Actor.abc123"');
    expect(src).toContain('"mode":"window"');
    expect(src).toContain('fromUuid');
    expect(src).toContain('setPosition');
    expect(buildRestoreScript({ kind: 'document', uuid: 'bad uuid', mode: 'window' })).toContain('(null)');
  });

  it('close-unlisted script receives the identity keys to keep', () => {
    const src = buildCloseUnlistedScript(readLayout({ windows: [DOC, TAB] }));
    parses(src);
    expect(src).toContain('["document:Actor.abc123","sidebar:chat"]');
    expect(src).toContain('Dialog');
  });
});

describe('CSS-positioned HUDs', () => {
  function page() {
    const actions = [];
    class VisualActiveEffects {
      rendered = true;
      element = { isConnected: true };
      options = { window: { frame: false, positioned: false } };
      render() { actions.push('render'); }
      setPosition() { actions.push('move'); }
      close() { actions.push('close HUD'); }
    }
    class ActiveEffectConfig {
      rendered = true;
      close() { actions.push('close editor'); }
    }
    const effects = new VisualActiveEffects();
    const ui = { effects, windows: { effects, editor: new ActiveEffectConfig() } };
    const game = { ready: true };
    const win = { game, ui, PopoutModule: { singleton: { poppedOut: new Map([[1, { app: effects }]]) } } };
    const run = src => new Function('window', 'ui', 'game', 'return ' + src)(win, ui, game);
    return { run, actions };
  }

  it('only saves and closes the floating editor, even with multiple HUD registrations', async () => {
    const { run, actions } = page();
    expect(run(SNAPSHOT_LAYOUT_SCRIPT).map(entry => entry.cls)).toEqual(['ActiveEffectConfig']);
    expect(await run(buildCloseUnlistedScript([]))).toBe(1);
    expect(actions).toEqual(['close editor']);
  });

  it('ignores a stale HUD layout before rendering or setting its bounds', async () => {
    const { run, actions } = page();
    const result = await run(buildRestoreScript({
      kind: 'app', cls: 'VisualActiveEffects', mode: 'window', pos: { left: 502, width: 880 },
    }));
    expect(actions).toEqual([]);
    expect(shouldForgetOnFailure(result.reason)).toBe(true);
  });
});

describe('shouldForgetOnFailure', () => {
  it('forgets missing objects, retries transient problems', () => {
    expect(shouldForgetOnFailure('not_found')).toBe(true);
    expect(shouldForgetOnFailure('no_sheet')).toBe(true);
    expect(shouldForgetOnFailure('no_popout_module')).toBe(false);
    expect(shouldForgetOnFailure('exception')).toBe(false);
    expect(shouldForgetOnFailure('render_failed')).toBe(false);
  });
});
