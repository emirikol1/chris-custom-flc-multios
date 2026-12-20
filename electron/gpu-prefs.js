const fs = require('fs');
const path = require('path');

const DEFAULT_GPU_PREFS = {
  preferSoftwareWebgl: false,
  lastFallbackReason: null,
  lastFallbackAt: null,
};

// Chromium chooses the device and decoder before the game loads. Keep the
// driver's workarounds, blocklist and the user's explicit recovery mode intact.
function configureGraphics(commandLine, prefs, platform) {
  if (prefs.preferSoftwareWebgl) {
    commandLine.appendSwitch('enable-unsafe-swiftshader');
    commandLine.appendSwitch('use-gl', 'angle');
    commandLine.appendSwitch('use-angle', 'swiftshader');
    return;
  }
  const has = key => commandLine.hasSwitch(key);
  if (has('disable-gpu') || commandLine.getSwitchValue('use-angle').startsWith('swiftshader')) return;
  if (!has('force-low-power-gpu') && !has('force-high-performance-gpu')) {
    commandLine.appendSwitch('force-high-performance-gpu');
  }
  // Linux GL can use VA-API for supported streams. Keep the native decoder
  // selection on other platforms. Alpha video may still require software.
  if (platform !== 'linux' || has('disable-accelerated-video-decode')) return;
  const feature = 'AcceleratedVideoDecodeLinuxGL';
  const enabled = commandLine.getSwitchValue('enable-features');
  const disabled = commandLine.getSwitchValue('disable-features');
  if ([enabled, disabled].some(list => list.split(',').some(x => x.split(/[<:]/)[0] === feature))) return;
  if (has('enable-features')) commandLine.removeSwitch('enable-features');
  commandLine.appendSwitch('enable-features', [enabled, feature].filter(Boolean).join(','));
}

/**
 * @param {string} filePath
 * @returns {{ preferSoftwareWebgl: boolean, lastFallbackReason: string|null, lastFallbackAt: string|null }}
 */
function readGpuPrefs(filePath) {
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_GPU_PREFS };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      preferSoftwareWebgl: Boolean(parsed.preferSoftwareWebgl),
      lastFallbackReason: parsed.lastFallbackReason ?? null,
      lastFallbackAt: parsed.lastFallbackAt ?? null,
    };
  } catch {
    return { ...DEFAULT_GPU_PREFS };
  }
}

/**
 * @param {string} filePath
 * @param {{ preferSoftwareWebgl: boolean, lastFallbackReason: string|null, lastFallbackAt: string|null }} prefs
 */
function writeGpuPrefs(filePath, prefs) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const toWrite = {
    preferSoftwareWebgl: Boolean(prefs.preferSoftwareWebgl),
    lastFallbackReason: prefs.lastFallbackReason ?? null,
    lastFallbackAt: prefs.lastFallbackAt ?? null,
  };
  fs.writeFileSync(filePath, JSON.stringify(toWrite, null, 2), 'utf8');
}

module.exports = {
  configureGraphics,
  readGpuPrefs,
  writeGpuPrefs,
  DEFAULT_GPU_PREFS,
};
