const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('nekoDesktop', {
  theme: () => ipcRenderer.invoke('theme'),
  onTheme: (fn) => { ipcRenderer.on('theme', () => fn()) },
})
