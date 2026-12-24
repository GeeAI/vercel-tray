const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('deploymentsApi', {
  getState: () => ipcRenderer.invoke('get-state'),
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  retry: () => ipcRenderer.invoke('retry'),
  testNotification: () => ipcRenderer.invoke('test-notification'),
  promote: (deploymentId) => ipcRenderer.invoke('promote', deploymentId),
  openUrl: (url) => ipcRenderer.invoke('open-url', url),
  openSettings: (page) => ipcRenderer.invoke('open-settings', page),
  hidePanel: () => ipcRenderer.invoke('hide-panel'),
  setPanelHeight: (height) => ipcRenderer.send('panel-height', height),
  quit: () => ipcRenderer.invoke('quit'),
  onState: (cb) => ipcRenderer.on('state', (_, state) => cb(state)),
  onSettingsPage: (cb) => ipcRenderer.on('settings-page', (_, page) => cb(page)),
  onWindowShown: (cb) => ipcRenderer.on('window-shown', () => cb())
});
