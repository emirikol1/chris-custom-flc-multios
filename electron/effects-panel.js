'use strict';

const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, 'effects-panel.css'), 'utf8');

/** @param {import('electron').WebContents} page */
function applyEffectsPanelStyles(page) {
  // User-origin rules can override even inline !important window bounds.
  return page.insertCSS(css, { cssOrigin: 'user' });
}

module.exports = { applyEffectsPanelStyles };
