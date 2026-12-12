const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gsr', {
  onToggle: cb => ipcRenderer.on('toggle-panel', () => cb())
});
