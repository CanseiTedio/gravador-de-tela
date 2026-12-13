const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gsr', {
  onAction: cb => ipcRenderer.on('action', (_, a) => cb(a)),
  onJob: cb => ipcRenderer.on('job', (_, j) => cb(j)),
  open: ext => ipcRenderer.invoke('rec:open', ext),
  chunk: buf => ipcRenderer.invoke('rec:chunk', buf),
  close: () => ipcRenderer.invoke('rec:close'),
  saveReplay: (bufs, ext) => ipcRenderer.invoke('replay:save', { bufs, ext }),
  hq: (f, a) => ipcRenderer.invoke('hq', { f, a }),
  show: file => ipcRenderer.invoke('show', file)
});
