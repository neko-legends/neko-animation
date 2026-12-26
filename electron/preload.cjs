const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('nekoDesktop', {
  theme: () => ipcRenderer.invoke('theme'),
  // Commands from an AI assistant, passed on by the desktop app.
  onAgent: (fn) => {
    ipcRenderer.on('agent', async (_e, id, name, args) => ipcRenderer.send('agent-reply', id, await fn(name, args)))
    ipcRenderer.send('agent-ready')
  },
  onTheme: (fn) => { ipcRenderer.on('theme', () => fn()) },
})
