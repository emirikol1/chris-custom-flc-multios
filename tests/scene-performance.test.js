import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { buildScenePerformanceScript } from '../electron/scene-performance.js';
import { gameWindowMenuTemplate } from '../electron/game-menu.js';
import { configureGraphics } from '../electron/gpu-prefs.js';

function scene() {
  let now = 0;
  const frames = [], records = [], reports = [], textures = [], effects = [];
  const ticker = { maxFPS: 60, minFPS: 10 };
  const document = Object.assign(new EventTarget(), { hidden: false });
  const window = Object.assign(new EventTarget(), {
    document, game: { ready: true },
    canvas: { ready: true, scene: {}, app: { ticker, renderer: { texture: { managedTextures: textures } } } },
    Sequencer: { EffectManager: { effects } },
    flcGame: { telemetry: e => reports.push(e) },
    requestAnimationFrame: cb => frames.push(cb),
    performance: { now: () => now },
    PerformanceObserver: class {
      observe() {}
      takeRecords() { return records.splice(0); }
    },
  });
  const mode = (value, hardware = true, hz = 60, hidden = false) =>
    vm.runInNewContext(buildScenePerformanceScript(value, hardware, hz, hidden), { window });
  function tick(delta = 16) {
    now += delta;
    expect(frames.length).toBe(1);
    frames.shift()(now);
  }
  const smooth = ms => { for (let t = 0; t < ms; t += 16) tick(); };
  mode('auto');
  smooth(2500);
  return { window, tick, smooth, mode, records, reports, textures, effects, ticker };
}

function clip(opts = {}) {
  const callbacks = new Map();
  let id = 0;
  const video = Object.assign(new EventTarget(), {
    tagName: 'VIDEO', loop: true, paused: false, muted: true, videoWidth: 800, videoHeight: 800,
    requestVideoFrameCallback(cb) { callbacks.set(++id, cb); return id; },
    cancelVideoFrameCallback(key) { callbacks.delete(key); },
    ...opts,
  });
  const resource = { autoUpdate: true, updateFPS: 0, update: vi.fn(), resource: video };
  const frame = time => {
    const fns = Array.from(callbacks.values());
    callbacks.clear();
    for (const fn of fns) fn(time, { mediaTime: time / 1000 });
  };
  return { resource, frame, video, callbacks };
}

describe('game load protection', () => {
  it('keeps the last viable cap if PIXI will not accept a lower one', () => {
    const { ticker, tick, mode } = scene();
    ticker.minFPS = 25;
    tick(850);
    expect(ticker.maxFPS).toBe(30);
    for (let i = 0; i < 65; i++) tick(80);
    expect(ticker.maxFPS).toBe(30);
    mode('off');
    expect(ticker.maxFPS).toBe(60);
  });
  it('uses less work when minimized and resumes the chosen mode without a false stall', () => {
    const { ticker, tick, reports, mode, textures } = scene();
    const { resource } = clip();
    textures.push(resource);
    mode('reduced');
    tick();
    mode('reduced', true, 60, true);
    tick(5200);
    expect(ticker.maxFPS).toBe(20);
    expect(resource.autoUpdate).toBe(false);
    mode('reduced');
    tick(2500);
    expect(ticker.maxFPS).toBe(30);
    expect(reports).toHaveLength(0);
    mode('off');
    expect(resource.autoUpdate).toBe(true);
    expect(ticker.maxFPS).toBe(60);
  });
  it('steps down under sustained load, then probes for headroom one step at a time', () => {
    const { ticker, tick, window: w, smooth } = scene();
    const run = (count, ms) => { for (let i = 0; i < count; i++) tick(ms); };
    run(105, 25); // One short dip to 40 FPS should not change quality.
    expect(ticker.maxFPS).toBe(60);
    run(125, 25);
    expect(ticker.maxFPS).toBe(45);
    run(146, 35);
    expect(ticker.maxFPS).toBe(30);
    run(100, 52);
    expect(ticker.maxFPS).toBe(20);
    expect(w.__flcScenePerformance.stats().fps).toBeCloseTo(19.2, 0);
    smooth(10500);
    expect(ticker.maxFPS).toBe(30);
    smooth(10500);
    expect(ticker.maxFPS).toBe(45);
    smooth(10500);
    expect(ticker.maxFPS).toBe(60);
  });
  it('counts actual PIXI ticks, respects display and user limits, and relinquishes control on external changes', () => {
    const { tick, ticker, window: w, mode } = scene();
    ticker.lastTime = 0;
    ticker.FPS = 120;
    const at30 = () => {
      // Two seconds to warm up, then four complete two-second samples.
      for (let i = 0; i < 1320; i++) {
        if (i % 4 === 0) ticker.lastTime += 1000 / 30;
        tick(1000 / 120);
      }
    };
    ticker.maxFPS = 30;
    at30();
    expect(ticker.maxFPS).toBe(30);
    expect(w.__flcScenePerformance.stats().fps).toBeCloseTo(30, 0);
    ticker.maxFPS = 0;
    mode('auto', true, 30);
    at30();
    expect(ticker.maxFPS).toBe(0);
    mode('auto', true, 120);
    at30();
    expect(ticker.maxFPS).toBe(30);
    ticker.maxFPS = 24;
    at30();
    mode('off');
    expect(ticker.maxFPS).toBe(24);
  });
  it('does not treat intentional pauses or an idle renderer as resource pressure', () => {
    const { ticker, tick } = scene();
    ticker.lastTime = 8;
    ticker.started = false;
    for (let i = 0; i < 220; i++) tick(50);
    expect(ticker.maxFPS).toBe(60);
    ticker.started = true;
    for (let i = 0; i < 220; i++) tick(50);
    expect(ticker.maxFPS).toBe(60);
  });
  it('only redirects supported whole video frames on a hardware PIXI 8 WebGL renderer', () => {
    const { window: w, tick, mode } = scene();
    const renderer = w.canvas.app.renderer;
    const gl = renderer.gl = { TEXTURE_2D: 3553 };
    const original = { id: 'video', upload: vi.fn() };
    const uploads = renderer.texture._uploads = { video: original };
    const source = { resource: clip().video, pixelWidth: 800, pixelHeight: 800, isValid: true };
    const target = { target: gl.TEXTURE_2D };
    w.PIXI = { VERSION: '8.16.0' };
    w.canvas.scene = {};
    tick();
    uploads.video.upload(source, target, gl, 2);
    expect(original.upload).toHaveBeenCalledWith(source, target, gl, 2, undefined, true);
    source.pixelWidth = 200;
    uploads.video.upload(source, target, gl, 2);
    expect(original.upload).toHaveBeenLastCalledWith(source, target, gl, 2);
    mode('off');
    expect(uploads.video).toBe(original);
    mode('auto', false);
    tick();
    expect(uploads.video).toBe(original);
    mode('auto');
    tick();
    expect(uploads.video).not.toBe(original);
    const other = uploads.video = { id:'module' };
    mode('off');
    expect(uploads.video).toBe(other);
  });
  it('rebinds replaced sources and recovers if a video is torn down mid-frame', () => {
    const { mode, tick, textures, ticker } = scene();
    const a = clip(), b = clip({ cancelVideoFrameCallback() { throw Error(); } });
    textures.push(a.resource);
    mode('reduced');
    tick();
    a.resource.resource = b.video;
    tick(1200);
    expect(a.callbacks.size).toBe(0);
    expect(b.callbacks.size).toBe(1);
    mode('off');
    expect(a.resource.autoUpdate).toBe(true);
    expect(ticker.maxFPS).toBe(60);
    b.frame(1600);
    expect(a.resource.update).not.toHaveBeenCalled();
  });
  it('reduces uploads on PIXI 7 and 8 independently of module, preserves playback and recovers', () => {
    const { tick, records, reports, smooth, textures, ticker, effects } = scene();
    const a = clip(), b = clip();
    const legacy = { ...a.resource, source: a.video, resource: undefined };
    textures.push({ resource: legacy }, b.resource);
    effects.push({ sprite: { texture: { baseTexture: { resource: legacy } } } });
    tick();
    expect(legacy.autoUpdate).toBe(true);
    records.push({ startTime: 2500, duration: 1200 });
    tick(1900);
    expect(ticker.maxFPS).toBe(30);
    expect(reports).toEqual([{ type: 'frameStall', gapMs: 1900, blockedMs: 1172,
      capFps: 30, effects: 1, limitedVideos: 2 }]);
    for (const v of [a,b]) {
      for (let i = 0; i < 24; i++) v.frame(i * 1000 / 24);
      expect(v.resource.update.mock.calls.length).toBe(12);
      expect(v.video.paused).toBe(false);
      expect(v.video.loop).toBe(true);
    }
    b.video.dispatchEvent(new Event('seeked'));
    expect(b.resource.update).toHaveBeenCalledTimes(13);
    tick(600);
    expect(reports.length).toBe(1);
    smooth(21000);
    expect(ticker.maxFPS).toBe(60);
    expect(legacy.autoUpdate && b.resource.autoUpdate).toBe(true);
    expect(a.callbacks.size + b.callbacks.size).toBe(0);
  });
  it('ignores backgrounding, suspension and scene changes, reacts to repeated short hitches', () => {
    const { window: w, tick, reports, smooth, ticker } = scene();
    w.document.hidden = true;
    w.document.dispatchEvent(new Event('visibilitychange'));
    w.document.hidden = false;
    tick(4000);
    smooth(2500);
    tick(60000);
    w.canvas.scene = {};
    tick(2100);
    smooth(2500);
    expect(reports).toEqual([]);
    expect(ticker.maxFPS).toBe(60);
    for (let i = 0; i < 5; i++) tick(135);
    expect(ticker.maxFPS).toBe(30);
    w.canvas.ready = false;
    tick();
    expect(ticker.maxFPS).toBe(60);
  });
  it('supports changing mode once per window, leaves user caps, other media and shared tickers alone', () => {
    const { window: w, mode, tick, ticker, textures } = scene();
    delete w.Sequencer;
    ticker.maxFPS = 0;
    const safe = clip(), slow = clip();
    slow.resource.updateFPS = 8;
    textures.push(safe.resource, slow.resource, ...[{ loop:false }, { srcObject:{} }, { muted:false }, { paused:true },
      { videoWidth:100 }, { tagName:'IMG' }].map(o => clip(o).resource));
    mode('reduced');
    tick();
    expect(textures.filter(t => !t.autoUpdate)).toEqual([safe.resource]);
    expect(ticker.maxFPS).toBe(30);
    ticker.maxFPS = 20;
    textures.shift();
    tick(1100);
    expect(safe.resource.autoUpdate).toBe(true);
    mode('off');
    tick(2000);
    expect(ticker.maxFPS).toBe(20);
    w.PIXI = { Ticker: { shared: ticker } };
    ticker.maxFPS = 60;
    mode('reduced');
    tick();
    expect(ticker.maxFPS).toBe(60);
    const selection = vi.fn();
    const menu = gameWindowMenuTemplate({ scenePerformance:'reduced', onScenePerformance: selection })
      .find(i => i.label === 'View').submenu.find(i => i.id === 'scene-performance').submenu;
    expect(menu.filter(i => i.checked).map(i => i.id)).toEqual(['scene-reduced']);
    menu.find(i => i.id === 'scene-off').click();
    expect(selection).toHaveBeenCalledWith('off');
  });
  it('keeps working when optional module getters or video callbacks fail', () => {
    const { window: w, mode, ticker, effects, reports, textures, tick } = scene();
    effects.push({ get sprite() { throw Error(); } });
    const broken = clip({ requestVideoFrameCallback() { throw Error(); } });
    textures.push(broken.resource);
    tick(600);
    expect(broken.resource.autoUpdate).toBe(true);
    expect(reports[0].limitedVideos).toBe(0);
    mode('off');
    tick();
    expect(ticker.maxFPS).toBe(60);
    Object.defineProperty(w.Sequencer.EffectManager, 'effects', { get() { throw Error(); } });
    for (let i=0;i<9;i++) tick(2000);
    expect(reports.at(-1).effects).toBeNull();
    expect(ticker.maxFPS).toBe(60);
  });
});

it('prefers hardware without defeating software recovery, operator overrides or other Chromium features', () => {
  function flags(entries, software = false) {
    const map = new Map(entries);
    configureGraphics({
      hasSwitch: k => map.has(k), getSwitchValue: k => map.get(k) || '',
      appendSwitch: (k,v) => map.set(k,v), removeSwitch: k => map.delete(k),
    }, { preferSoftwareWebgl:software }, 'linux');
    return Object.fromEntries(map);
  }
  expect(flags([['enable-features','Other']])['enable-features']).toBe('Other,AcceleratedVideoDecodeLinuxGL');
  expect(flags([])).toHaveProperty('force-high-performance-gpu');
  expect(flags([], true)).toHaveProperty('use-angle','swiftshader');
  expect(flags([], true)).not.toHaveProperty('force-high-performance-gpu');
  expect(flags([['disable-gpu','']])).toEqual({ 'disable-gpu': '' });
  expect(flags([['disable-accelerated-video-decode','']])).not.toHaveProperty('enable-features');
  expect(flags([['disable-features','AcceleratedVideoDecodeLinuxGL']])).not.toHaveProperty('enable-features');
});
