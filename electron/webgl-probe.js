'use strict';

// Serialized into an isolated renderer world. Use a fresh canvas for each
// attempt so Chromium cannot reuse a context with different attributes.
function detectRenderer() {
  const unavailable = (reason) => ({ mode: 'unavailable', renderer: '', reason });
  for (const type of ['webgl2', 'webgl']) {
    const create = (failIfMajorPerformanceCaveat) =>
      document.createElement('canvas').getContext(type, { failIfMajorPerformanceCaveat });
    const strict = create(true);
    const gl = strict || create(false);
    if (!gl) continue;
    try {
      if (gl.isContextLost()) return unavailable('WebGL context is lost');
      if (gl.getError() !== gl.NO_ERROR) {
        return unavailable('WebGL reported an error after context creation');
      }
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
      const renderer = typeof name === 'string' ? name.trim().slice(0, 256) : '';
      const software = !strict || /swiftshader|llvmpipe|softpipe|lavapipe|software|basic render driver/i.test(renderer);
      return { mode: software ? 'software' : 'hardware', renderer };
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  }
  return unavailable('WebGL context creation failed');
}

const PROBE_CODE = `(${detectRenderer.toString()})()`;

/**
 * Keep the observation separate from the saved preference. Only a confirmed
 * unavailable context should trigger the game's SwiftShader relaunch.
 * @param {import('electron').WebContents} contents
 * @param {{preferSoftwareWebgl: boolean, lastFallbackReason?: string | null}} prefs
 */
async function probeWebgl(contents, prefs) {
  let result;
  try {
    // Keep the page's scripts and Electron's preload out of the probe.
    result = await contents.executeJavaScriptInIsolatedWorld(1001, [{ code: PROBE_CODE }]);
  } catch {
    // Navigation can interrupt script execution. Do not expose exception text.
  }
  return {
    ...(result || { mode: 'unknown', renderer: '' }),
    preferSoftwareWebgl: prefs.preferSoftwareWebgl === true,
    lastFallbackReason: prefs.lastFallbackReason || undefined,
  };
}

module.exports = { probeWebgl };
