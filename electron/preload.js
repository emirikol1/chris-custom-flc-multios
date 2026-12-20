const { contextBridge, ipcRenderer } = require('electron');
// Sandboxed preloads cannot require local files; keep in step with slow-cache-ipc.js.
const IPC = { list: 'slowcache:list', copy: 'slowcache:copy', updated: 'slowcache:updated' };

/**
 * @param {string} channel
 * @returns {(callback: (info: unknown) => void) => () => void}
 */
function subscribe(channel) {
  return (callback) => {
    const wrapped = (_event, info) => callback(info);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  };
}

contextBridge.exposeInMainWorld('flc', {
  servers: {
    list: () => ipcRenderer.invoke('servers:list'),
    status: (id) => ipcRenderer.invoke('servers:status', id),
    move: (id, direction) => ipcRenderer.invoke('servers:move', id, direction),
    add: (data) => ipcRenderer.invoke('servers:add', data),
    update: (id, patch) => ipcRenderer.invoke('servers:update', id, patch),
    delete: (id) => ipcRenderer.invoke('servers:delete', id),
    getUsers: (url, serverId) => ipcRenderer.invoke('servers:get-users', url, serverId),
    cacheInfo: () => ipcRenderer.invoke('servers:cache-info'),
  },
  game: {
    connect: (payload) => ipcRenderer.invoke('game:connect', payload),
    getWebglStatus: () => ipcRenderer.invoke('game:get-webgl-status'),
    setSoftwareWebgl: (preferSoftware) =>
      ipcRenderer.invoke('game:set-software-webgl', preferSoftware),
  },
  prefs: {
    get: () => ipcRenderer.invoke('prefs:get'),
    set: (patch) => ipcRenderer.invoke('prefs:set', patch),
  },
  settings: {
    exportToFile: () => ipcRenderer.invoke('settings:export'),
    importFromFile: () => ipcRenderer.invoke('settings:import'),
  },
  serverConfig: {
    open: (mode, id) => ipcRenderer.invoke('server-config:open', mode, id),
    getContext: () => ipcRenderer.invoke('server-config:get-context'),
    close: () => ipcRenderer.send('server-config:close'),
    onContext: subscribe('server-config:context'),
  },
  layout: {
    forget: (serverId) => ipcRenderer.invoke('game:forget-layout', serverId),
  },
  update: {
    check: () => ipcRenderer.invoke('app:check-update'),
    download: () => ipcRenderer.invoke('app:download-update'),
  },
  version: () => ipcRenderer.invoke('app:get-version'),
  copyText: (text) => ipcRenderer.invoke('app:copy-text', text),
  slowCache: {
    list: () => ipcRenderer.invoke(IPC.list),
    copy: (serverId) => ipcRenderer.invoke(IPC.copy, serverId),
    onUpdated: subscribe(IPC.updated),
  },
  onServersChanged: subscribe('servers:changed'),
  onCacheChanged: subscribe('servers:cache-changed'),
  ai: {
    getPresets: () => ipcRenderer.invoke('ai:get-presets'),
    getSettings: () => ipcRenderer.invoke('ai:get-settings'),
    saveSettings: (cfg) => ipcRenderer.invoke('ai:save-settings', cfg),
    testConnection: (cfg) => ipcRenderer.invoke('ai:test-connection', cfg),
    openSignup: (presetId) => ipcRenderer.invoke('ai:open-signup', presetId),
  },
  onWebglStatus: subscribe('webgl:status'),
  onWebglFallback: subscribe('webgl:fallback'),
  onAutologinStatus: subscribe('autologin:status'),
  onOpenMudSetup: subscribe('mud:open-setup'),
  log: (level, ...args) =>
    ipcRenderer.send('renderer-log:write', level, args.map(String).join(' ')),
});
