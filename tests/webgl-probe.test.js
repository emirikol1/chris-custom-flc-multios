import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { probeWebgl } from '../electron/webgl-probe.js';

// Execute the injected code against a canvas with controlled driver behavior.
function contentsFor(getContext) {
  return {
    executeJavaScriptInIsolatedWorld(_world, [{ code }]) {
      const document = { createElement: () => ({ getContext }) };
      return vm.runInNewContext(code, { document });
    },
  };
}

function driver(renderer, options = {}) {
  return {
    RENDERER: 1,
    NO_ERROR: 0,
    isContextLost: () => !!options.lost,
    getError: () => options.error || 0,
    getParameter: (id) => id === 2 ? renderer : 'WebKit WebGL',
    getExtension(name) {
      if (name === 'WEBGL_debug_renderer_info' && !options.masked) {
        return { UNMASKED_RENDERER_WEBGL: 2 };
      }
      if (name === 'WEBGL_lose_context') return { loseContext: options.release || (() => {}) };
      return null;
    },
  };
}

describe('probeWebgl', () => {
  it('reports the active renderer independently of the requested mode and releases the context', async () => {
    let released = false;
    const gl = driver('ANGLE (AMD Radeon)', { release: () => { released = true; } });
    const status = await probeWebgl(contentsFor(() => gl), { preferSoftwareWebgl: true });
    expect(status).toMatchObject({ mode: 'hardware', renderer: 'ANGLE (AMD Radeon)', preferSoftwareWebgl: true });
    expect(released).toBe(true);
  });

  it.each([
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))',
    'llvmpipe (LLVM 20.1.8, 256 bits)',
    'softpipe',
    'lavapipe',
    'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)',
    'Software Rasterizer',
  ])('recognizes %s even when a strict context succeeds', async (renderer) => {
    const status = await probeWebgl(contentsFor(() => driver(renderer)), { preferSoftwareWebgl: false });
    expect(status).toMatchObject({ mode: 'software', renderer, preferSoftwareWebgl: false });
  });

  it('detects software rendering when only a relaxed WebGL2 context works and the GPU name is masked', async () => {
    const contents = contentsFor((type, options) => {
      if (type !== 'webgl2' || options.failIfMajorPerformanceCaveat) return null;
      return driver('hidden', { masked: true });
    });
    const status = await probeWebgl(contents, {});
    expect(status).toMatchObject({ mode: 'software', renderer: 'WebKit WebGL' });
  });

  it('keeps working WebGL 1 sessions out of the automatic fallback path', async () => {
    const contents = contentsFor((type) => type === 'webgl' ? driver('Intel HD Graphics') : null);
    expect(await probeWebgl(contents, {})).toMatchObject({ mode: 'hardware', renderer: 'Intel HD Graphics' });
  });

  it.each([
    [null, 'WebGL context creation failed'],
    [driver('GPU', { lost: true }), 'WebGL context is lost'],
    [driver('GPU', { error: 1282 }), 'WebGL reported an error after context creation'],
  ])('preserves a confirmed failure for fallback (%s)', async (gl, reason) => {
    const status = await probeWebgl(contentsFor(() => gl), {});
    expect(status).toMatchObject({ mode: 'unavailable', renderer: '', reason });
  });

  it('keeps a navigation interrupt distinct from a GPU failure and drops the exception text', async () => {
    const contents = { executeJavaScriptInIsolatedWorld: async () => { throw new Error('private page URL'); } };
    const status = await probeWebgl(contents, { lastFallbackReason: 'WebGL context is lost' });
    expect(status).toMatchObject({ mode: 'unknown', renderer: '', lastFallbackReason: 'WebGL context is lost' });
    expect(JSON.stringify(status)).not.toContain('private');
  });
});
