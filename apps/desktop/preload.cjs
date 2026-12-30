const { contextBridge, ipcRenderer, webUtils } = require('electron')

// What the web app can ask of the desktop shell.
contextBridge.exposeInMainWorld('artexDesktop', {
  dialog: (o) => ipcRenderer.invoke('dialog', o),
  pathForFile: (file) => webUtils.getPathForFile(file),
  writeFile: (dir, name, data) => ipcRenderer.invoke('writeFile', dir, name, data),
  focus: () => ipcRenderer.invoke('focus'),
})
