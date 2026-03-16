const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('vercel', {
  getDeployments: () => ipcRenderer.invoke('get-deployments'),
  getTokenStatus: () => ipcRenderer.invoke('get-token-status'),
  saveToken: (token) => ipcRenderer.invoke('save-token', token),
  promote: (deploymentId) => ipcRenderer.invoke('promote', deploymentId),
  openUrl: (url) => ipcRenderer.invoke('open-url', url),
  quit: () => ipcRenderer.invoke('quit'),
  onDeployments: (cb) => ipcRenderer.on('deployments', (_, data) => cb(data)),
  onError: (cb) => ipcRenderer.on('error', (_, msg) => cb(msg)),
  onWindowShown: (cb) => ipcRenderer.on('window-shown', () => cb())
});
