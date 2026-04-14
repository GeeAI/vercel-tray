const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('deploymentsApi', {
  getDeployments: () => ipcRenderer.invoke('get-deployments'),
  getSettingsStatus: () => ipcRenderer.invoke('get-settings-status'),
  getSettingsForm: () => ipcRenderer.invoke('get-settings-form'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  promote: (deploymentId) => ipcRenderer.invoke('promote', deploymentId),
  openUrl: (url) => ipcRenderer.invoke('open-url', url),
  quit: () => ipcRenderer.invoke('quit'),
  onDeployments: (cb) => ipcRenderer.on('deployments', (_, data) => cb(data)),
  onError: (cb) => ipcRenderer.on('error', (_, msg) => cb(msg)),
  onWindowShown: (cb) => ipcRenderer.on('window-shown', () => cb())
});
