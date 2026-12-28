// The security boundary. Every function here is named and does one thing —
// `ipcRenderer` itself is never exposed, because exposing it hands the renderer
// every channel the main process will ever have, including ones added later by
// somebody who did not know this existed.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hamsleka', {
  platform: process.platform,
  versions: {
    app: '0.26.0',
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  // Write the sheet to a PDF through the print layout; resolves to the saved
  // file's name, or null if the Save dialog was cancelled.
  exportPdf: (name) => ipcRenderer.invoke('pdf:export', name),

  // The name a file was saved under, as chosen in the Save dialog — the
  // basename only. Fires for every download, exports included.
  onFileSaved: (callback) => {
    const subscription = (_event, name) => callback(name);
    ipcRenderer.on('file:saved', subscription);
    return () => ipcRenderer.removeListener('file:saved', subscription);
  },

  // Tester activity log (src/activity-log.js). Events go one way, in batches;
  // the main process drops them unless the tester agreed to be recorded.
  activity: {
    log: (events) => ipcRenderer.send('activity:log', events),
    isOn: () => ipcRenderer.invoke('activity:status'),
    setOn: (on) => ipcRenderer.invoke('activity:set', !!on),
    openFolder: () => ipcRenderer.invoke('activity:open-folder'),
  },

  // Sign-in (src/access.js), used by gate.html only. Both resolve to
  // { view, offline }; the main process opens the editor itself.
  access: {
    check: () => ipcRenderer.invoke('access:check'),
    request: (details) => ipcRenderer.invoke('access:request', details),
  },

  updater: {
    check: () => ipcRenderer.invoke('updater:check'),
    install: () => ipcRenderer.invoke('updater:install'),
    onAvailable: (callback) => {
      const subscription = (_event, info) => callback(info);
      ipcRenderer.on('updater:available', subscription);
      return () => ipcRenderer.removeListener('updater:available', subscription);
    },
    onReady: (callback) => {
      const subscription = (_event, info) => callback(info);
      ipcRenderer.on('updater:ready', subscription);
      return () => ipcRenderer.removeListener('updater:ready', subscription);
    },
    onProgress: (callback) => {
      const subscription = (_event, percent) => callback(percent);
      ipcRenderer.on('updater:progress', subscription);
      return () => ipcRenderer.removeListener('updater:progress', subscription);
    },
    onError: (callback) => {
      const subscription = (_event, message) => callback(message);
      ipcRenderer.on('updater:error', subscription);
      return () => ipcRenderer.removeListener('updater:error', subscription);
    }
  }
});

