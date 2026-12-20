'use strict';

// Serialized into the game page. This has no Node access and never needs
// effect names, URLs, pixels, or any changes to the world's settings.
function installScenePerformance(w, initialMode, hardware, displayHz, hidden) {
  if (w.__flcScenePerformance) {
    w.__flcScenePerformance.setMode(initialMode, hardware, displayHz, hidden);
    return;
  }
  let mode = initialMode;
  let scene, ticker, previous, warmUntil, slowSince, slowCount;
  let lastReport = -Infinity, nextScan = 0;
  const limits = [0, 45, 30, 20];
  const updates = [0, 18, 12, 8];
  let level = 0, originalFps = null, appliedFps = null, userOverride = false;
  let sampleStart, lastTick, frames, fps, slowWindows, stableWindows;
  let lastRecovery = -Infinity, recoveryWindows = 5;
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
    let due = -Infinity;
    function frame(time) {
      if (videos.get(resource) !== entry) return;
      try {
        if (resource.destroyed || resource.autoUpdate || resource.updateFPS !== 0) return release(resource);
        if (time >= due - 0.5) {
          refresh();
          const period = 1000 / updates[level];
          due = due > time - period ? due + period : time + period;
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

  // Remember only limits this controller owns. A user or module changing
  // the ticker mid-episode takes priority, even on the way back up.
  function changeLevel(next) {
    if (level === next) return;
    level = next;
    nextScan = 0;
    if (!level) {
      for (const resource of videos.keys()) release(resource);
    }
    try {
      if (appliedFps != null && ticker?.maxFPS !== appliedFps) userOverride = true;
      if (userOverride || !ticker || ticker.destroyed ||
          ticker === w.PIXI?.Ticker?.shared || ticker === w.PIXI?.Ticker?.system) return;
      const original = originalFps ?? ticker.maxFPS;
      if (!Number.isFinite(original) || original < 0) return;
      // PIXI clamps maxFPS to minFPS. Keep the closest usable step if a
      // further reduction would conflict with the game's minimum.
      let step = level;
      while (step && !(ticker.minFPS <= limits[step])) step--;
      const cap = limits[step];
      const target = cap && (!original || cap < original) ? cap : original;
      if (ticker.maxFPS !== target) {
        originalFps = original;
        ticker.maxFPS = target;
        appliedFps = ticker.maxFPS;
      }
    } catch {
      // Custom and retired tickers may be read-only.
    } finally {
      if (!level) {
        appliedFps = originalFps = null;
        userOverride = false;
      }
    }
  }

  function startWindow(now) {
    sampleStart = now;
    lastTick = ticker?.lastTime;
    frames = 0;
  }

  // PIXI.FPS includes attempts that maxFPS skips. Count dispatched ticks
  // instead. This reflects contention from other programs as well as the game
  // without adding GPU readbacks, process polling or another frame loop.
  function measure(now, stalled) {
    const stamp = ticker?.lastTime;
    const stopped = ticker?.started === false || ticker?.destroyed;
    if (stopped || stalled || now < warmUntil || (Number.isFinite(stamp) && stamp < lastTick)) {
      startWindow(now);
      slowWindows = stableWindows = 0;
      fps = null;
      if (stalled && !stopped && mode === 'auto') changeLevel(Math.max(level, 2));
      return;
    }
    if (!Number.isFinite(stamp) || stamp !== lastTick) frames++;
    lastTick = stamp;
    const elapsed = now - sampleStart;
    if (elapsed < 2000) return;
    fps = frames ? Math.round(frames * 10000 / elapsed) / 10 : null;
    startWindow(now);
    if (mode !== 'auto' || fps == null) {
      slowWindows = stableWindows = 0;
      return;
    }
    const target = Math.min(60, displayHz, ticker?.maxFPS || 60);
    slowWindows = fps < target * 0.82 ? slowWindows + 1 : 0;
    stableWindows = fps >= target * 0.92 ? stableWindows + 1 : 0;
    if (slowWindows >= 2 && level < 3) {
      // A failed upward probe means the machine is still busy. Back off
      // instead of bouncing repeatedly between two frame rates.
      recoveryWindows = now - lastRecovery < 7000 ? Math.min(20, recoveryWindows * 2) : 5;
      let next = level + 1;
      while (next < 3 && limits[next] >= target) next++;
      changeLevel(next);
      slowWindows = 0;
    } else if (stableWindows >= recoveryWindows && level > 0) {
      lastRecovery = now;
      changeLevel(level - 1);
      stableWindows = 0;
    }
  }

  function reset() {
    lastRecovery = -Infinity;
    recoveryWindows = 5;
    fps = null;
    previous = null;
    slowCount = 0;
    blocked = 0;
    changeLevel(0);
    useWholeVideoFrames(null);
    ticker = scene = null;
  }
  function update(now) {
    const canvas = w.canvas;
    if (!w.game?.ready || !canvas?.ready || !canvas.app) {
      if (previous != null) reset();
      return;
    }
    const background = hidden || w.document.hidden;
    if (previous == null || canvas.scene !== scene || canvas.app.ticker !== ticker || now - previous > 30000) {
      reset();
      ticker = canvas.app.ticker;
      scene = canvas.scene;
      previous = now;
      warmUntil = now + 2000;
      if (background && mode !== 'off') changeLevel(3);
      else if (mode === 'reduced') changeLevel(2);
    }
    if (canvas.app.renderer !== renderer) {
      try { useWholeVideoFrames(canvas.app.renderer); } catch {}
    }
    if (background) {
      previous = now;
      if (level && now >= nextScan) {
        nextScan = now + 5000;
        scan(canvas, null);
      }
      return;
    }
    const start = previous;
    const gap = now - start;
    const ready = start >= warmUntil;
    const stall = ready && gap >= 500;
    let pressure = stall;
    if (ready && gap >= 100) {
      if (!slowCount || now - slowSince > 2000) {
        slowSince = now;
        slowCount = 0;
      }
      if (++slowCount >= 4) {
        pressure = true;
        slowCount = 0;
      }
    }
    const report = stall && now - lastReport >= 15000;
    if (report && observer) observe(observer.takeRecords());
    const blockedMs = observer ? Math.round(Math.min(blocked, gap)) : null;
    previous = now;
    blocked = 0;

    measure(now, pressure);
    const active = level > 0;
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
    stats: () => ({ fps, ceiling: appliedFps != null && appliedFps === ticker?.maxFPS ? appliedFps : 0,
      videoFps: videos.size ? updates[level] : 0 }),
    setMode(next, hasHardware, hz, minimized) {
      reset();
      mode = next;
      hardware = hasHardware;
      displayHz = hz;
      hidden = minimized;
      if (hidden) update(w.performance.now());
    },
  };
  w.document.addEventListener('visibilitychange', reset);
  w.addEventListener('pagehide', reset);
  w.requestAnimationFrame(tick);
}

function buildScenePerformanceScript(mode, hardware = false, refreshRate = 60, hidden = false) {
  const safeMode = mode === 'off' || mode === 'reduced' ? mode : 'auto';
  const hz = Number.isFinite(refreshRate) && refreshRate > 0 ? refreshRate : 60;
  const args = JSON.stringify([safeMode, hardware === true, hz, hidden === true]);
  return '(' + installScenePerformance.toString() + ')(window, ...' + args + ')';
}

module.exports = { buildScenePerformanceScript };
