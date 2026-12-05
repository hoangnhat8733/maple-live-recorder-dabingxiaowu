const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('live', {
  state: () => ipcRenderer.invoke('dashboard:state'),
  open: (platform, address) => ipcRenderer.invoke('dashboard:open', platform, address),
  show: (platform) => ipcRenderer.invoke('dashboard:show', platform),
  start: (platform) => ipcRenderer.invoke('dashboard:start', platform),
  stop: (platform) => ipcRenderer.invoke('dashboard:stop', platform),
  note: (platform, counts) => ipcRenderer.invoke('dashboard:note', platform, counts),
  folder: (platform) => ipcRenderer.invoke('dashboard:folder', platform),
  onUpdate: (listener) => ipcRenderer.on('dashboard:update', (_, state) => listener(state))
});
