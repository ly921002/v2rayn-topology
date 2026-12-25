const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopWidget', {
  platform: process.platform,
  getState: () => ipcRenderer.invoke('widget:get-state'),
  setPinned: (pinned) => ipcRenderer.invoke('widget:set-pinned', Boolean(pinned)),
  setOpacity: (percent) => ipcRenderer.invoke('widget:set-opacity', Number(percent)),
  minimize: () => ipcRenderer.invoke('widget:minimize'),
  close: () => ipcRenderer.invoke('widget:close'),
  onState: (callback) => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, state) => {
      try {
        callback(state)
      } catch {
        // ignore renderer callback errors
      }
    }
    ipcRenderer.on('widget:state', listener)
    return () => ipcRenderer.removeListener('widget:state', listener)
  }
})
