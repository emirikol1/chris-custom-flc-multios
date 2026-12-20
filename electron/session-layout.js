'use strict';

/**
 * Per-session screen layout: which Foundry application windows (sheets,
 * journals, sidebar popouts, …) are open inside the game page, where they
 * are, whether they are minimized, and whether they are popped out into their
 * own OS window via the PopOut! module. Saved per server, restored on the
 * next connection, and anything not in the saved layout is closed so the
 * screen comes back exactly as it was left.
 *
 * Pure helpers + page scripts only. No Electron, no fs, so it is unit-testable.
 * Nothing in here logs; descriptors (document UUIDs, tab names, class names)
 * are written only to the user's window-state file.
 */

const MAX_ENTRIES = 40;
/** Transient prompts that must never be restored. */
const SKIP_CLASSES = new Set(['Dialog', 'DialogV2', 'Notifications', 'Tooltip']);

/**
 * @typedef {{ kind: 'document', uuid: string }
 *         | { kind: 'sidebar', tab: string }
 *         | { kind: 'app', cls: string }} Descriptor
 * @typedef {{ left?: number, top?: number, width?: number, height?: number, scale?: number }} Position
 * @typedef {Descriptor & { mode: 'window' | 'popout', pos: Position, minimized: boolean }} LayoutEntry
 */

/**
 * Validate a descriptor coming back from the page (untrusted).
 * @param {unknown} raw
 * @returns {Descriptor | null}
 */
function sanitizeDescriptor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  if (r.kind === 'document' && typeof r.uuid === 'string') {
    const uuid = r.uuid.trim();
    return uuid && uuid.length <= 200 && /^[\w.\-]+$/.test(uuid) ? { kind: 'document', uuid } : null;
  }
  if (r.kind === 'sidebar' && typeof r.tab === 'string') {
    const tab = r.tab.trim();
    return tab && tab.length <= 40 && /^[A-Za-z][\w-]*$/.test(tab) ? { kind: 'sidebar', tab } : null;
  }
  if (r.kind === 'app' && typeof r.cls === 'string') {
    const cls = r.cls.trim();
    if (SKIP_CLASSES.has(cls)) return null;
    return cls && cls.length <= 80 && /^[A-Za-z_$][\w$]*$/.test(cls) ? { kind: 'app', cls } : null;
  }
  return null;
}

/**
 * @param {unknown} raw
 * @returns {Position}
 */
function sanitizePosition(raw) {
  /** @type {Position} */
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  const r = /** @type {Record<string, unknown>} */ (raw);
  for (const k of /** @type {const} */ (['left', 'top', 'width', 'height', 'scale'])) {
    const v = r[k];
    if (typeof v === 'number' && Number.isFinite(v)) {
      if ((k === 'width' || k === 'height') && v <= 0) continue;
      if (k === 'scale' && (v <= 0 || v > 10)) continue;
      out[k] = Math.round(v * 1000) / 1000;
    }
  }
  return out;
}

/**
 * Validate one layout entry from the page or from disk.
 * @param {unknown} raw
 * @returns {LayoutEntry | null}
 */
function sanitizeEntry(raw) {
  const desc = sanitizeDescriptor(raw);
  if (!desc) return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  return {
    ...desc,
    mode: r.mode === 'popout' ? 'popout' : 'window',
    pos: sanitizePosition(r.pos),
    minimized: r.minimized === true,
  };
}

/**
 * Stable identity string for a descriptor (used as part of window-state keys).
 * @param {Descriptor} desc
 */
function descriptorKey(desc) {
  switch (desc.kind) {
    case 'document':
      return `document:${desc.uuid}`;
    case 'sidebar':
      return `sidebar:${desc.tab}`;
    case 'app':
      return `app:${desc.cls}`;
    default:
      return 'unknown';
  }
}

/**
 * Window-state key under which a popout OS window's bounds are stored.
 * @param {string} layoutKey session layout key (e.g. "game:<serverId>")
 * @param {Descriptor} desc
 */
function popoutBoundsKey(layoutKey, desc) {
  return `${layoutKey}:popout:${descriptorKey(desc)}`;
}

/**
 * Window-state key holding the session's saved screen layout.
 * @param {string} layoutKey
 */
function layoutRecordKey(layoutKey) {
  return `${layoutKey}:layout`;
}

/**
 * @param {unknown} raw stored layout record
 * @returns {LayoutEntry[]}
 */
function readLayout(raw) {
  const list =
    raw && typeof raw === 'object' && Array.isArray(/** @type {any} */ (raw).windows)
      ? /** @type {any} */ (raw).windows
      : [];
  return dedupeEntries(list.map(sanitizeEntry).filter(Boolean));
}

/**
 * @param {LayoutEntry[]} entries
 * @returns {LayoutEntry[]}
 */
function dedupeEntries(entries) {
  /** @type {LayoutEntry[]} */
  const out = [];
  const seen = new Set();
  for (const e of entries) {
    const k = descriptorKey(e);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e);
    if (out.length >= MAX_ENTRIES) break;
  }
  return out;
}

/**
 * Normalised fingerprint of the desktop: every display's bounds, sorted.
 * A layout is only restored onto the same desktop it was saved on.
 * @param {Array<{ bounds?: { x: number, y: number, width: number, height: number } }> | undefined} displays
 * @returns {Array<{ x: number, y: number, width: number, height: number }>}
 */
function desktopSignature(displays) {
  const out = [];
  for (const d of Array.isArray(displays) ? displays : []) {
    const b = d && d.bounds ? d.bounds : d;
    if (!b || typeof b !== 'object') continue;
    const { x, y, width, height } = /** @type {any} */ (b);
    if ([x, y, width, height].every((v) => typeof v === 'number' && Number.isFinite(v))) {
      out.push({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    }
  }
  out.sort((a, b) => a.x - b.x || a.y - b.y || a.width - b.width || a.height - b.height);
  return out;
}

/**
 * @param {unknown} a
 * @param {unknown} b
 */
function sameDesktop(a, b) {
  const sa = desktopSignature(/** @type {any} */ (a));
  const sb = desktopSignature(/** @type {any} */ (b));
  return sa.length > 0 && JSON.stringify(sa) === JSON.stringify(sb);
}

/**
 * Turn a raw page snapshot into a storable record, or null if unusable.
 * @param {unknown} raw result of SNAPSHOT_LAYOUT_SCRIPT
 * @param {{ now?: () => string, displays?: unknown[] }} [opts]
 * @returns {{ windows: LayoutEntry[], savedAt: string, desktop: ReturnType<typeof desktopSignature> } | null}
 */
function layoutRecordFromSnapshot(raw, opts = {}) {
  if (!Array.isArray(raw)) return null;
  const windows = dedupeEntries(raw.map(sanitizeEntry).filter(Boolean));
  const now = typeof opts.now === 'function' ? opts.now : () => new Date().toISOString();
  return { windows, savedAt: now(), desktop: desktopSignature(/** @type {any} */ (opts.displays)) };
}

/**
 * @param {LayoutEntry[]} layout
 * @param {Descriptor} desc
 * @returns {LayoutEntry[]}
 */
function removeEntry(layout, desc) {
  const k = descriptorKey(desc);
  return layout.filter((e) => descriptorKey(e) !== k);
}

/**
 * Set one window's pop-out mode in a stored layout. A newly popped-out window
 * is added. Popping an unknown window back in leaves the record unchanged.
 * @param {unknown} record
 * @param {unknown} desc
 * @param {unknown} mode
 * @param {{ now?: () => string, displays?: unknown[] }} [opts]
 * @returns {{ windows: LayoutEntry[], savedAt: string, desktop: ReturnType<typeof desktopSignature> } | null}
 */
function setEntryMode(record, desc, mode, opts = {}) {
  const clean = sanitizeDescriptor(desc);
  if (!clean || (mode !== 'popout' && mode !== 'window')) return null;
  const base = record && typeof record === 'object' ? /** @type {any} */ (record) : {};
  const windows = readLayout(base);
  const key = descriptorKey(clean);
  let found = false;
  const next = windows.map((entry) => {
    if (descriptorKey(entry) !== key) return entry;
    found = true;
    return { ...entry, mode: /** @type {'window' | 'popout'} */ (mode) };
  });
  if (!found) {
    if (mode !== 'popout') {
      return {
        windows,
        savedAt: typeof base.savedAt === 'string' ? base.savedAt : '',
        desktop: Array.isArray(base.desktop) ? base.desktop : desktopSignature(/** @type {any} */ (opts.displays)),
      };
    }
    next.push({ ...clean, mode: 'popout', pos: {}, minimized: false });
  }
  const now = typeof opts.now === 'function' ? opts.now : () => new Date().toISOString();
  const desktop = Array.isArray(base.desktop) && base.desktop.length > 0
    ? base.desktop
    : desktopSignature(/** @type {any} */ (opts.displays));
  return { windows: dedupeEntries(next), savedAt: now(), desktop };
}

/**
 * A shutdown snapshot can run after the pop-out windows are already gone.
 * Keep every window that was popped out in the previous record popped out.
 * @param {unknown} previous
 * @param {unknown} next
 */
function preservePopoutModes(previous, next) {
  if (!next || typeof next !== 'object' || !Array.isArray(/** @type {any} */ (next).windows)) return next;
  const kept = readLayout(previous).filter((entry) => entry.mode === 'popout');
  if (kept.length === 0) return next;
  const byKey = new Map(kept.map((entry) => [descriptorKey(entry), entry]));
  const windows = /** @type {any} */ (next).windows.map((entry) => {
    const key = descriptorKey(entry);
    const prev = byKey.get(key);
    if (!prev) return entry;
    byKey.delete(key);
    return entry.mode === 'popout' ? entry : { ...entry, mode: 'popout' };
  });
  for (const prev of byKey.values()) windows.push(prev);
  return { .../** @type {any} */ (next), windows: dedupeEntries(windows) };
}

/**
 * Cheap structural equality used to avoid rewriting an unchanged layout.
 * @param {{ windows: LayoutEntry[] } | null | undefined} a
 * @param {{ windows: LayoutEntry[] } | null | undefined} b
 */
function sameLayout(a, b) {
  const wa = a && Array.isArray(a.windows) ? a.windows : [];
  const wb = b && Array.isArray(b.windows) ? b.windows : [];
  return JSON.stringify(wa) === JSON.stringify(wb);
}

// A module may also register its HUD in ui.windows or PopOut!. Respect the
// same flags there as in the V2 registry. Legacy windows have no such flags.
const WINDOW_FN = `function isLayoutWindow(app) {
    var opts = app && app.options && app.options.window;
    return !!app && (!opts || (opts.frame !== false && opts.positioned !== false));
  }`;

/** Shared page-side helper: describe a Foundry Application. */
const DESCRIBE_FN = `${WINDOW_FN}
  function describeApp(app) {
    if (!isLayoutWindow(app)) return null;
    var cls = app.constructor && app.constructor.name ? String(app.constructor.name) : '';
    if (typeof app.tabName === 'string' && app.tabName) return { kind: 'sidebar', tab: app.tabName };
    var doc = app.document || (app.object && app.object.documentName ? app.object : null);
    if (doc && typeof doc.uuid === 'string' && doc.uuid) return { kind: 'document', uuid: doc.uuid };
    return cls ? { kind: 'app', cls: cls } : null;
  }`;

/**
 * Shared page-side helper: PopOut! declares `class PopoutModule` at the top
 * level of a classic script, so it is a lexical global — `window.PopoutModule`
 * is undefined. Resolve the bare identifier (works in the main world) first.
 */
const POPOUT_MODULE_FN = `function getPopoutModule() {
    try {
      var M = (typeof PopoutModule !== 'undefined') ? PopoutModule : window.PopoutModule;
      return (M && M.singleton) ? M.singleton : null;
    } catch (e) { return null; }
  }
  function appIsPoppedOut(mod, app) {
    if (!mod || !mod.poppedOut || typeof mod.poppedOut.has !== 'function' || !app) return false;
    if (app.appId !== undefined && app.appId !== null && mod.poppedOut.has(app.appId)) return true;
    if (app.id !== undefined && app.id !== null && mod.poppedOut.has(app.id)) return true;
    return false;
  }`;

/** Shared page-side helper: find a Foundry Application from a descriptor (async). */
const RESOLVE_FN = `${WINDOW_FN}
  async function resolveApp(desc) {
    if (desc.kind === 'document') {
      var doc = await fromUuid(desc.uuid);
      if (!doc) return { reason: 'not_found' };
      var sheet = doc.sheet;
      return sheet ? { app: sheet } : { reason: 'no_sheet' };
    }
    if (desc.kind === 'sidebar') {
      var tab = window.ui && ui[desc.tab];
      if (!tab) return { reason: 'not_found' };
      if (typeof tab.renderPopout === 'function') {
        var p = tab.renderPopout();
        if (p && typeof p.then === 'function') p = await p;
        var inst = (p && typeof p === 'object' && p.render) ? p : (tab._popout || tab.popout || null);
        return { app: inst || tab, rendered: true };
      }
      return { app: tab };
    }
    if (desc.kind === 'app') {
      var uiObj = window.ui || {};
      for (var k in uiObj) {
        var cand = uiObj[k];
        if (cand && cand.constructor && cand.constructor.name === desc.cls && isLayoutWindow(cand)) return { app: cand };
      }
      return { reason: 'not_found' };
    }
    return { reason: 'unknown_kind' };
  }`;

/**
 * Runs in the game window. Returns an array of layout entries for every open
 * floating application window (v1 `ui.windows` and positioned AppV2
 * instances), or null if the game is not ready.
 */
const SNAPSHOT_LAYOUT_SCRIPT = `(function () {
  ${DESCRIBE_FN}
  ${POPOUT_MODULE_FN}
  function num(v) { return (typeof v === 'number' && isFinite(v)) ? v : undefined; }
  try {
    if (!window.game || game.ready !== true) return null;
    var mod = getPopoutModule();
    var out = [];
    var seen = {};
    function push(app) {
      var d = describeApp(app);
      if (!d) return;
      var popped = appIsPoppedOut(mod, app);
      var rendered = app.rendered === true || (app.element && (app.element.jquery ? app.element.length > 0 : true));
      if (!rendered && !popped) return;
      var key = d.kind + ':' + (d.uuid || d.tab || d.cls);
      if (seen[key]) {
        if (!popped) return;
        for (var i = 0; i < out.length; i++) {
          var prev = out[i];
          if (prev.kind + ':' + (prev.uuid || prev.tab || prev.cls) === key) prev.mode = 'popout';
        }
        return;
      }
      seen[key] = true;
      var p = app.position || {};
      out.push({
        kind: d.kind, uuid: d.uuid, tab: d.tab, cls: d.cls,
        mode: popped ? 'popout' : 'window',
        pos: { left: num(p.left), top: num(p.top), width: num(p.width), height: num(p.height), scale: num(p.scale) },
        minimized: !!(app._minimized || app.minimized === true)
      });
    }
    if (window.ui && ui.windows) {
      var w = ui.windows;
      for (var id in w) push(w[id]);
    }
    var inst = window.foundry && foundry.applications && foundry.applications.instances;
    if (inst && typeof inst.values === 'function') {
      var it = inst.values();
      for (var s = it.next(); !s.done; s = it.next()) {
        var app = s.value;
        var wo = app && app.options && app.options.window;
        if (!wo) continue;
        push(app);
      }
    }
    if (mod && mod.poppedOut && typeof mod.poppedOut.values === 'function') {
      var pit = mod.poppedOut.values();
      for (var step = pit.next(); !step.done; step = pit.next()) {
        var state = step.value;
        if (!state || !state.app) continue;
        if (state.window && state.window.closed) continue;
        push(state.app);
      }
    }
    return out;
  } catch (e) {
    return null;
  }
})()`;

/**
 * Runs inside a popout OS window. Finds the PopOut! state whose window is this
 * one and returns a descriptor of the popped-out Application, or null.
 */
/**
 * Runs in a popout window: tag it so the game window can find it among
 * PopOut!'s states (the child cannot see the parent's lexical globals).
 * @param {number} tag
 */
function buildTagPopoutScript(tag) {
  return `(function () { try { window.__flcPopoutTag = ${Number(tag)}; return true; } catch (e) { return false; } })()`;
}

/**
 * Runs in the game window: which Application lives in the popout tagged `tag`?
 * Resolves to a descriptor or null.
 * @param {number} tag
 */
function buildIdentifyPopoutScript(tag) {
  return `(function () {
  ${DESCRIBE_FN}
  ${POPOUT_MODULE_FN}
  try {
    var mod = getPopoutModule();
    if (!mod || !mod.poppedOut || typeof mod.poppedOut.values !== 'function') return null;
    var it = mod.poppedOut.values();
    for (var step = it.next(); !step.done; step = it.next()) {
      var state = step.value;
      try {
        if (state && state.window && !state.window.closed && state.window.__flcPopoutTag === ${Number(tag)}) {
          return describeApp(state.app);
        }
      } catch (e) {}
    }
    return null;
  } catch (e) {
    return null;
  }
})()`;
}

/**
 * Runs in a popout window. PopOut! sizes the adopted application node to fill
 * the window (top/left/width/height, usually 100%). Anything that later
 * rewrites that inline style (a re-render applying pixel positions) leaves the
 * content smaller than the window, so re-assert PopOut!'s values whenever the
 * style attribute changes. Resolves to true once installed, false if the node
 * is not there yet.
 */
const FIT_POPOUT_SCRIPT = `(function () {
  try {
    if (window.__flcFitInstalled) return true;
    var node = null;
    var kids = document.body ? document.body.children : [];
    for (var i = 0; i < kids.length; i++) {
      var el = kids[i];
      if (el.classList && (el.classList.contains('application') || el.classList.contains('window-app') || el.classList.contains('app'))) { node = el; break; }
    }
    if (!node) return false;
    var want = { top: node.style.top, left: node.style.left, width: node.style.width, height: node.style.height };
    if (!want.width || !want.height) return false;
    var fixing = false;
    var mo = new MutationObserver(function () {
      if (fixing) return;
      fixing = true;
      try {
        for (var k in want) { if (node.style[k] !== want[k]) node.style[k] = want[k]; }
      } finally { fixing = false; }
    });
    mo.observe(node, { attributes: true, attributeFilter: ['style'] });
    window.__flcFitInstalled = true;
    return true;
  } catch (e) {
    return false;
  }
})()`;

/** Runs in the game window: is Foundry fully ready, and is PopOut! initialised? */
const GAME_READY_SCRIPT = `(function () {
  ${POPOUT_MODULE_FN}
  try {
    var g = window.game;
    if (!g || g.ready !== true) return { ready: false };
    var mod = getPopoutModule();
    return { ready: true, popout: !!(mod && mod.poppedOut) };
  } catch (e) {
    return { ready: false };
  }
})()`;

/**
 * Build the script that restores one layout entry inside the game window.
 * Resolves to { ok: true } | { ok: false, reason }.
 * Reasons: not_found, no_sheet, unknown_kind, render_failed, no_popout_module, exception.
 * @param {LayoutEntry} entry
 */
function buildRestoreScript(entry) {
  const json = JSON.stringify(sanitizeEntry(entry));
  return `(async function (entry) {
  ${RESOLVE_FN}
  ${POPOUT_MODULE_FN}
  try {
    if (!entry) return { ok: false, reason: 'unknown_kind' };
    var mod = getPopoutModule();
    if (entry.mode === 'popout' && !(mod && typeof mod.onPopoutClicked === 'function')) {
      return { ok: false, reason: 'no_popout_module' };
    }
    var res = await resolveApp(entry);
    if (!res.app) return { ok: false, reason: res.reason || 'not_found' };
    var app = res.app;
    if (entry.mode === 'popout' && appIsPoppedOut(mod, app)) {
      return { ok: true, already: true };
    }
    if (!res.rendered) {
      try {
        var r = app.render(true);
        if (r && typeof r.then === 'function') await r;
      } catch (e) {
        return { ok: false, reason: 'render_failed' };
      }
    }
    var t0 = Date.now();
    while (Date.now() - t0 < 8000) {
      var el = app.element;
      var node = el && (el.jquery ? el[0] : el);
      if (node && node.isConnected) break;
      await new Promise(function (r2) { setTimeout(r2, 100); });
    }
    if (entry.mode === 'popout') {
      mod.onPopoutClicked(app);
      var ok = appIsPoppedOut(mod, app);
      return ok ? { ok: true } : { ok: false, reason: 'render_failed' };
    }
    var pos = {};
    var p = entry.pos || {};
    if (typeof p.left === 'number') pos.left = p.left;
    if (typeof p.top === 'number') pos.top = p.top;
    if (typeof p.width === 'number') pos.width = p.width;
    if (typeof p.height === 'number') pos.height = p.height;
    if (typeof p.scale === 'number') pos.scale = p.scale;
    try { if (typeof app.setPosition === 'function' && Object.keys(pos).length) app.setPosition(pos); } catch (e) {}
    try { if (entry.minimized && typeof app.minimize === 'function') await app.minimize(); } catch (e) {}
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'exception' };
  }
})(${json})`;
}

/**
 * Build the script that closes every in-page floating window that is NOT in
 * the saved layout. Resolves to the number of windows closed.
 * @param {LayoutEntry[]} keep
 */
function buildCloseUnlistedScript(keep) {
  const keys = JSON.stringify(keep.map(descriptorKey));
  return `(async function (keepKeys) {
  ${DESCRIBE_FN}
  var keep = {};
  for (var i = 0; i < keepKeys.length; i++) keep[keepKeys[i]] = true;
  var closed = 0;
  var skip = { Dialog: 1, DialogV2: 1, Notifications: 1, Tooltip: 1 };
  async function maybeClose(app) {
    try {
      if (!app || typeof app.close !== 'function') return;
      var cls = app.constructor && app.constructor.name;
      if (cls && skip[cls]) return;
      var d = describeApp(app);
      if (!d) return;
      var key = d.kind + ':' + (d.uuid || d.tab || d.cls);
      if (keep[key]) return;
      var r = app.close();
      if (r && typeof r.then === 'function') await r;
      closed++;
    } catch (e) {}
  }
  try {
    var list = [];
    if (window.ui && ui.windows) { var w = ui.windows; for (var id in w) list.push(w[id]); }
    var inst = window.foundry && foundry.applications && foundry.applications.instances;
    if (inst && typeof inst.values === 'function') {
      var it = inst.values();
      for (var s = it.next(); !s.done; s = it.next()) {
        var app = s.value;
        var wo = app && app.options && app.options.window;
        if (!wo) continue;
        list.push(app);
      }
    }
    for (var j = 0; j < list.length; j++) await maybeClose(list[j]);
  } catch (e) {}
  return closed;
})(${keys})`;
}

/**
 * Should a failed restore drop the entry from the saved layout?
 * Objects that no longer exist are forgotten; transient problems are retried next time.
 * @param {string} reason
 */
function shouldForgetOnFailure(reason) {
  return reason === 'not_found' || reason === 'no_sheet' || reason === 'unknown_kind';
}

module.exports = {
  MAX_ENTRIES,
  sanitizeDescriptor,
  sanitizePosition,
  sanitizeEntry,
  descriptorKey,
  popoutBoundsKey,
  layoutRecordKey,
  readLayout,
  desktopSignature,
  sameDesktop,
  layoutRecordFromSnapshot,
  setEntryMode,
  preservePopoutModes,
  removeEntry,
  sameLayout,
  SNAPSHOT_LAYOUT_SCRIPT,
  buildTagPopoutScript,
  buildIdentifyPopoutScript,
  FIT_POPOUT_SCRIPT,
  GAME_READY_SCRIPT,
  buildRestoreScript,
  buildCloseUnlistedScript,
  shouldForgetOnFailure,
};
