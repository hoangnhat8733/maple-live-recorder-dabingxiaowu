const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('disk', {
  started: (info) => ipcRenderer.invoke('record:started', info),
  append: (bytes) => ipcRenderer.invoke('record:append', bytes),
  finished: (error) => ipcRenderer.invoke('record:finished', error)
});
