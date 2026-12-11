const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('Irrigation', {
  getInitial: () => ipcRenderer.invoke('get-initial'),
  start: (payload) => ipcRenderer.invoke('start', payload),
  stop: () => ipcRenderer.invoke('stop'),
  refreshIp: () => ipcRenderer.invoke('refresh-ip'),
  saveSettings: (payload) => ipcRenderer.invoke('save-settings', payload),
  updateHostName: (payload) => ipcRenderer.invoke('update-host-name', payload),
  setStartup: (payload) => ipcRenderer.invoke('set-startup', payload),
  setAutoMode: (payload) => ipcRenderer.invoke('set-auto-mode', payload),
  regenerateOrgId: () => ipcRenderer.invoke('regenerate-org-id'),
  getMiningStatus: () => ipcRenderer.invoke('get-mining-status'),
  startMiner: () => ipcRenderer.invoke('start-miner'),
  stopMiner: () => ipcRenderer.invoke('stop-miner'),
  restartMiner: () => ipcRenderer.invoke('restart-miner'),
  setMiningEnabled: (payload) => ipcRenderer.invoke('set-mining-enabled', payload),
  addMiningDefenderExclusion: () => ipcRenderer.invoke('add-mining-defender-exclusion'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  hideToTray: () => ipcRenderer.invoke('hide-to-tray'),
  getUpdateInfo: () => ipcRenderer.invoke('get-update-info'),
  getSetupDownloads: (payload) => ipcRenderer.invoke('get-setup-downloads', payload || {}),
  tutorialsList: (payload) => ipcRenderer.invoke('tutorials-list', payload || {}),
  tutorialsDownload: (payload) => ipcRenderer.invoke('tutorials-download', payload || {}),
  tutorialsResume: (payload) => ipcRenderer.invoke('tutorials-resume', payload || {}),
  tutorialsPause: (payload) => ipcRenderer.invoke('tutorials-pause', payload || {}),
  tutorialsStop: (payload) => ipcRenderer.invoke('tutorials-stop', payload || {}),
  tutorialsCancel: (payload) => ipcRenderer.invoke('tutorials-stop', payload || {}),
  tutorialsGetFileUrl: (payload) => ipcRenderer.invoke('tutorials-get-file-url', payload || {}),
  tutorialsDeleteLocal: (payload) => ipcRenderer.invoke('tutorials-delete-local', payload || {}),
  tutorialsExport: (payload) => ipcRenderer.invoke('tutorials-export', payload || {}),
  tutorialsReveal: (payload) => ipcRenderer.invoke('tutorials-reveal', payload || {}),
  tutorialsCopyPath: (payload) => ipcRenderer.invoke('tutorials-copy-path', payload || {}),
  onHostStatus: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('host-status', handler);
    return () => ipcRenderer.removeListener('host-status', handler);
  },
  onUpdateStatus: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('update-status', handler);
    return () => ipcRenderer.removeListener('update-status', handler);
  },
  onAutoStartStatus: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('auto-start-status', handler);
    return () => ipcRenderer.removeListener('auto-start-status', handler);
  },
  onMiningStatus: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('mining-status', handler);
    return () => ipcRenderer.removeListener('mining-status', handler);
  },
  onTutorialsProgress: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('tutorials-progress', handler);
    return () => ipcRenderer.removeListener('tutorials-progress', handler);
  },
  onNavigateSection: (cb) => {
    const handler = (_event, data) => cb(data);
    ipcRenderer.on('navigate-section', handler);
    return () => ipcRenderer.removeListener('navigate-section', handler);
  },
});
