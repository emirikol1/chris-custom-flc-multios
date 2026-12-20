// Run with electron tests/effects-panel.electron.cjs on a desktop or under Xvfb.
// Exercise real Chromium layout without connecting to a game.
const assert = require('node:assert/strict');
const { app, BrowserWindow } = require('electron');
const { applyEffectsPanelStyles } = require('../electron/effects-panel');

async function checkPanel() {
  const win = new BrowserWindow({ show: false, width: 1884, height: 996, useContentSize: true });
  const page = win.webContents;
  const icon = '<div class="effect-item"><div class="effect-icon"><div class="effect-icon-img"></div></div></div>';
  const html = `<!doctype html><style>
    :root { --ui-scale:1; --visual-active-effects-top-offset:16px;
      --visual-active-effects-right-offset:50px; --visual-active-effects-icon-size:50px; }
    body {margin:0}
    #interface { position:relative; width:100vw; height:100vh }
    .visual-active-effects.panel { position:absolute; display:flex; flex-flow:column wrap-reverse;
      top:var(--visual-active-effects-top-offset); right:calc(var(--visual-active-effects-right-offset) + 16px * var(--ui-scale));
      max-height:100vh; gap:10px }
    #interface:has(#sidebar-content.expanded) .visual-active-effects.panel {
      right:calc(var(--visual-active-effects-right-offset) + 316px * var(--ui-scale)) }
    .effect-icon-img {width:var(--visual-active-effects-icon-size);height:var(--visual-active-effects-icon-size)}
    .panel { transition:none !important }
  </style>
  <div id="interface">
    <section id="visual-active-effects" class="visual-active-effects panel">${icon.repeat(4)}</section>
    <aside id="sidebar-content" class="expanded"></aside>
    <div class="panel" style="width:880px"></div>
  </div>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  const run = src => page.executeJavaScript(src);
  await run(`window.panel = document.getElementById('visual-active-effects');
    window.measure = () => {
      const r = panel.querySelector('.effect-icon').getBoundingClientRect();
      return [innerWidth - r.right, r.top, r.width];
    }; void 0;`);
  assert.deepEqual(await run('measure()'), [366, 16, 50]);
  // PopOut! can insert the panel beside the actor sheet before the sheet has
  // moved to its new document. With both left and right set it stretches.
  await run(`const sheet = document.body.appendChild(document.createElement('article'));
    const child = document.implementation.createHTMLDocument();
    child.adoptNode(panel);
    panel.style.cssText = 'left:50%;top:50%;transform:translate(-50%,-50%)';
    sheet.after(panel);
    child.body.append(sheet);
    window.ui = { visualActiveEffects: { options: {} }, other: { options: {} } };`);
  assert.equal(await run('measure()[2]'), 1884 / 2 - 66);
  await applyEffectsPanelStyles(page);
  assert.deepEqual(await run('measure()'), [366, 16, 50]);
  assert.equal(await run('ui.visualActiveEffects._disable_popout_module'), true);
  assert.equal(await run('ui.visualActiveEffects.options.popOutModuleDisable'), true);
  assert.deepEqual(await run('ui.other'), { options: {} });
  await run("panel.style.setProperty('width', '880px', 'important')");
  assert.deepEqual(await run('measure()'), [366, 16, 50]);
  assert.equal(await run("document.querySelector('div.panel').offsetWidth"), 880);
  await run(`document.getElementById('sidebar-content').classList.remove('expanded');
    panel.style.setProperty('--ui-scale', '1.5');
    panel.style.setProperty('--visual-active-effects-icon-size', '42px');
    panel.style.setProperty('--visual-active-effects-top-offset', '32px');
    panel.style.setProperty('--visual-active-effects-right-offset', '75px');`);
  assert.deepEqual(await run('measure()'), [99, 32, 42]);
  await run('panel.append(...Array.from({length:20}, () => panel.firstElementChild.cloneNode(true)))');
  assert.deepEqual(await run('measure()'), [99, 32, 42]);
  assert.ok(await run('panel.lastElementChild.getBoundingClientRect().right < panel.firstElementChild.getBoundingClientRect().left'));
  // On a normal join dom-ready precedes Foundry's ready hook. A new HUD
  // instance must also be protected when the module renders it later.
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  await run(`window.handlers = {};
    window.foundry = { helpers: { Hooks: {
      once(name, fn) { handlers[name] = fn; },
      on(name, fn) { handlers[name] = fn; }
    } } }; void 0;`);
  await applyEffectsPanelStyles(page);
  assert.equal(await run(`window.ui = { visualActiveEffects: { options: {} } };
    handlers.ready();
    ui.visualActiveEffects._disable_popout_module`), true);
  assert.equal(await run(`ui.visualActiveEffects = { options: {} };
    handlers.renderVisualActiveEffects(ui.visualActiveEffects);
    ui.visualActiveEffects.options.popOutModuleDisable`), true);
  console.log('Effects panel geometry passed');
}

app.whenReady().then(checkPanel).then(() => app.quit(), err => {
  console.error(err);
  app.exit(1);
});
