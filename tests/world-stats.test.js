import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { expect, it } from 'vitest';
import * as flcStatsFormat from '../src/world-stats-format.js';

it('shows the last render pause for this world and clears it after reload', async () => {
  const line = { hidden: true, textContent: '' };
  const fps = { textContent: '' };
  let init;
  let update;
  const document = {
    readyState: 'loading',
    addEventListener(name, fn) { if (name === 'DOMContentLoaded') init = fn; },
    getElementById(id) { return id === 'world-frame-stall' ? line : id === 'world-fps' ? fps : null; },
  };
  const window = {
    flcStatsFormat,
    addEventListener() {},
    flcStats: {
      getContext: () => ({ serverId: 'test' }),
      setSampling() {},
      getSnapshot: () => ({ snapshot: { world: {} } }),
      onUpdate(fn) { update = fn; },
    },
  };
  vm.runInNewContext(readFileSync(new URL('../src/world-stats.js', import.meta.url), 'utf8'), { document, window });
  await init();
  expect(line.hidden).toBe(true);
  const frameStall = { gapMs: 2400, effects: 3, blockedMs: 0, limitedVideos: null, capFps: 30, name: 'SECRET' };
  update({ snapshot: { world: { frameStall, fps: 29.8, sceneCap: 30, videoCap: 12 } } });
  expect(fps.textContent).toContain('29.8 · FLC cap 30 · video textures 12 FPS');
  expect(line.hidden).toBe(false);
  expect(line.textContent).toContain('Last render pause 2.4 s');
  expect(line.textContent).toContain('long task overlap ~0 ms');
  expect(line.textContent).toContain('visible Sequencer effects 3');
  expect(line.textContent).toContain('FPS cap 30');
  expect(line.textContent).not.toMatch(/videos limited|SECRET/);
  update({ snapshot: { world: { frameStall: null } } });
  expect(fps.textContent).not.toContain('FLC cap');
  expect(line.hidden).toBe(true);
});
