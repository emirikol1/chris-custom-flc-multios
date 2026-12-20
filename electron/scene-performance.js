'use strict';

// Serialized into the game page. This has no Node access and never needs
// effect names, URLs, pixels, or any changes to the world's settings.
function installScenePerformance(w, initialMode, hardware) {
  if (w.__flcScenePerformance) {
    w.__flcScenePerformance.setMode(initialMode, hardware);
    return;
  }
  let mode = initialMode;
  let scene, ticker, previous, warmUntil, slowSince, slowCount;
  let until = 0, lastReport = -Infinity, nextScan = 0;
  let limiting = false, originalFps = null;
  const videos = new Map();
  let renderer, undoUpload;

  // Chromium can copy a full video frame via GPU with texImage2D. A
  // texSubImage2D update misses that path. PIXI 7 VideoResource already
  // requests whole frames. PIXI 8's WebGL uploader has a forceAllocation
  // option for this. Never replace a WebGL method or a shared PIXI class.
  function useWholeVideoFrames(next) {
    try { undoUpload?.(); } catch {}
    undoUpload = null;
    renderer = next;
    if (!hardware || mode === 'off' || !next?.gl || !w.PIXI?.VERSION?.startsWith('8.')) return;
    // This registry is private and may change. Leave unfamiliar renderers
    // alone, including WebGPU, which has its own external texture path.
    const registry = next.texture?._uploads;
    const original = registry?.video;
    if (original?.id !== 'video' || typeof original.upload !== 'function') return;
    const video = {
      ...original,
      upload(source, target, gl, version, override) {
        const media = source?.resource;
        if (arguments.length === 4 && gl === next.gl && target?.target === gl.TEXTURE_2D &&
            source.isValid && media?.tagName === 'VIDEO' && source.pixelWidth === media.videoWidth &&
            source.pixelHeight === media.videoHeight) {
          return original.upload(source, target, gl, version, override, true);
        }
        return original.upload.apply(original, arguments);
      },
    };
    registry.video = video;
    undoUpload = () => {
      if (registry.video === video) registry.video = original;
    };
  }

  // Bound the part of a frame gap attributable to long tasks. Chromium
  // delivers these asynchronously, sometimes after the next animation frame.
  let observer = null, blocked = 0;
  function observe(entries) {
    if (previous == null) return;
    for (const e of entries) {
      blocked += Math.max(0, e.startTime + e.duration - Math.max(e.startTime, previous));
    }
  }
  try {
    observer = new w.PerformanceObserver(list => observe(list.getEntries()));
    observer.observe({ type: 'longtask' });
  } catch { observer = null; }

  function release(resource) {
    const entry = videos.get(resource);
    if (!entry) return;
    videos.delete(resource);
    const { video, refresh, handle } = entry;
    try { video.cancelVideoFrameCallback(handle); } catch {}
    for (const event of ['pause', 'seeked', 'ended']) {
      try { video.removeEventListener(event, refresh); } catch {}
    }
    // Leave a module's subsequent changes in place.
    try {
      if (!resource.destroyed && resource.autoUpdate === false) resource.autoUpdate = true;
    } catch {}
  }

  function sample(resource, video) {
    // Keep the original video playing. Notify PIXI only about fresh frames,
    // reusing its existing GPU texture between uploads. A positive updateFPS
    // would move some PIXI versions back onto the shared animation ticker.
    const refresh = () => {
      if (videos.get(resource) === entry && !resource.destroyed) resource.update();
    };
    const entry = { video, refresh, handle: 0 };
    let last = -Infinity;
    function frame(time) {
      if (videos.get(resource) !== entry) return;
      try {
        if (resource.destroyed || resource.autoUpdate || resource.updateFPS !== 0) return release(resource);
        if (time - last >= 1000 / 12 - 0.5) {
          refresh();
          last = time;
        }
        entry.handle = video.requestVideoFrameCallback(frame);
      } catch { release(resource); }
    }
    entry.handle = video.requestVideoFrameCallback(frame);
    videos.set(resource, entry);
    try {
      resource.autoUpdate = false;
      for (const event of ['pause', 'seeked', 'ended']) video.addEventListener(event, refresh);
    } catch { release(resource); }
  }

  function scan(canvas, effects) {
    const seen = new Set();
    function consider(resource) {
      if (!resource || resource.destroyed || resource.updateFPS !== 0 || typeof resource.update !== 'function') return;
      const video = resource.resource || resource.source; // PIXI 8 or 7
      if (video?.tagName !== 'VIDEO' || video.paused || !video.loop || !video.muted || video.srcObject
          || !(video.videoWidth * video.videoHeight >= 512 * 512)
          || typeof video.requestVideoFrameCallback !== 'function'
          || typeof video.cancelVideoFrameCallback !== 'function') return;
      seen.add(resource);
      if (videos.has(resource) && videos.get(resource).video !== video) release(resource);
      if (!videos.has(resource) && resource.autoUpdate === true) sample(resource, video);
    }
    // Renderer inventory includes detached video elements and blob URLs used
    // by different modules. Only walk it during load shedding, once a second.
    try {
      const textures = canvas.app.renderer?.texture?.managedTextures;
      if (Array.isArray(textures)) {
        for (const item of textures) {
          try { consider(item?.resource?.tagName === 'VIDEO' ? item : item?.resource); } catch {}
        }
      }
    } catch {}
    for (const effect of effects || []) {
      try {
        const texture = effect.sprite?.texture;
        consider(texture?.source || texture?.baseTexture?.resource);
      } catch {}
    }
    for (const resource of videos.keys()) if (!seen.has(resource)) release(resource);
  }

  function restore() {
    for (const resource of videos.keys()) release(resource);
    try {
      if (originalFps != null && ticker && !ticker.destroyed && ticker.maxFPS === 30) ticker.maxFPS = originalFps;
    } catch {}
    originalFps = null;
    limiting = false;
    nextScan = 0;
  }
  function reduce() {
    limiting = true;
    // Avoid the global timers used by other applications and by input.
    if (!ticker || ticker === w.PIXI?.Ticker?.shared || ticker === w.PIXI?.Ticker?.system) return;
    const fps = ticker.maxFPS;
    if (Number.isFinite(fps) && (fps === 0 || fps > 30) && ticker.minFPS <= 30) {
      ticker.maxFPS = 30;
      originalFps = fps;
    }
  }
  function reset() {
    until = 0;
    previous = null;
    slowCount = 0;
    blocked = 0;
    restore();
    useWholeVideoFrames(null);
  }
  function update(now) {
    const canvas = w.canvas;
    if (w.document.hidden || !w.game?.ready || !canvas?.ready || !canvas.app) {
      if (previous != null) reset();
      return;
    }
    if (previous == null || canvas.scene !== scene || canvas.app.ticker !== ticker || now - previous > 30000) {
      reset();
      ticker = canvas.app.ticker;
      scene = canvas.scene;
      previous = now;
      warmUntil = now + 2000;
    }
    if (canvas.app.renderer !== renderer) {
      try { useWholeVideoFrames(canvas.app.renderer); } catch {}
    }
    const start = previous;
    const gap = now - start;
    const ready = start >= warmUntil;
    const stall = ready && gap >= 500;
    if (ready && gap >= 100) {
      if (!slowCount || now - slowSince > 2000) {
        slowSince = now;
        slowCount = 0;
      }
      if (stall || ++slowCount >= 4) until = now + 20000;
    }
    const report = stall && now - lastReport >= 15000;
    if (report && observer) observe(observer.takeRecords());
    const blockedMs = observer ? Math.round(Math.min(blocked, gap)) : null;
    previous = now;
    blocked = 0;

    const active = mode === 'reduced' || (mode === 'auto' && now < until);
    if (active && !limiting) reduce();
    if (!active && limiting) restore();
    if (!report && (!active || now < nextScan)) return;
    let effects = null;
    try {
      const list = w.Sequencer?.EffectManager?.effects;
      if (Array.isArray(list)) effects = list;
    } catch {}
    if (active) {
      nextScan = now + 1000;
      scan(canvas, effects);
    }
    if (report) {
      lastReport = now;
      w.flcGame?.telemetry({
        type: 'frameStall', gapMs: Math.round(gap), blockedMs,
        effects: effects?.length ?? null, limitedVideos: videos.size,
        capFps: Number.isFinite(ticker?.maxFPS) ? Math.round(ticker.maxFPS) : null,
      });
    }
  }
  function tick() {
    try { update(w.performance.now()); } catch { reset(); }
    w.requestAnimationFrame(tick);
  }
  w.__flcScenePerformance = {
    setMode(next, hasHardware) {
      mode = next;
      hardware = hasHardware;
      useWholeVideoFrames(null);
      if (mode === 'off') { until = 0; restore(); }
    },
  };
  w.document.addEventListener('visibilitychange', reset);
  w.addEventListener('pagehide', reset);
  w.requestAnimationFrame(tick);
}

function buildScenePerformanceScript(mode, hardware = false) {
  const safeMode = mode === 'off' || mode === 'reduced' ? mode : 'auto';
  return '(' + installScenePerformance.toString() + ')(window, ' + JSON.stringify(safeMode) + ', ' + (hardware === true) + ')';
}

module.exports = { buildScenePerformanceScript };
