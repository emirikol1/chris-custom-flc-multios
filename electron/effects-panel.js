'use strict';

const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, 'effects-panel.css'), 'utf8');

// Runs in the game page. PopOut! treats an app with a single popped-out
// actor sheet as a child dialog. This panel exposes an actor too, so opt
// out before session restore, independently of FLC's prompt settings.
function protectEffectsPanel() {
  function protect(panel) {
    if (!panel) return;
    // PopOut! checks options when scheduling, then the instance when moving.
    try { panel._disable_popout_module = true; } catch {}
    try {
      const opts = panel.options;
      if (opts && opts !== panel.constructor?.DEFAULT_OPTIONS) opts.popOutModuleDisable = true;
    } catch {}
  }

  function arm(attempt) {
    const current = () => protect(window.ui?.visualActiveEffects);
    current();
    const hooks = window.foundry?.helpers?.Hooks || window.Hooks;
    if (hooks?.once && hooks?.on) {
      if (!window.game?.ready) hooks.once('ready', current);
      hooks.on('renderVisualActiveEffects', protect);
    } else if (!window.game?.ready && attempt < 100) {
      // Foundry's scripts can finish loading after dom-ready.
      window.setTimeout(() => arm(attempt + 1), 100);
    }
  }
  arm(0);
}

/** @param {import('electron').WebContents} page */
function applyEffectsPanelStyles(page) {
  // User-origin rules can override even inline !important window bounds.
  return Promise.all([
    page.insertCSS(css, { cssOrigin: 'user' }),
    page.executeJavaScript(`(${protectEffectsPanel.toString()})()`),
  ]);
}

module.exports = { applyEffectsPanelStyles };
