const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  isTest: process.argv.includes('--pd-test'),
  lib: {
    list: () => ipcRenderer.invoke('lib:list'),
    create: (name, bytes) => ipcRenderer.invoke('lib:create', { name, bytes }),
    load: id => ipcRenderer.invoke('lib:load', id),
    addSource: (id, bytes) => ipcRenderer.invoke('lib:addSource', { id, bytes }),
    save: payload => ipcRenderer.invoke('lib:save', payload),
    rename: (id, name) => ipcRenderer.invoke('lib:rename', { id, name }),
    trash: id => ipcRenderer.invoke('lib:trash', id),
    openFolder: () => ipcRenderer.invoke('lib:folder')
  },
  openPdfDialog: () => ipcRenderer.invoke('dialog:openPdf'),
  exportPdf: (bytes, name) => ipcRenderer.invoke('pdf:export', { bytes, name }),
  showItem: p => ipcRenderer.invoke('shell:showItem', p),
  redact: (bytes, pages) => ipcRenderer.invoke('pdf:redact', { bytes, pages }),
  unlock: bytes => ipcRenderer.invoke('pdf:unlock', bytes),
  previewPage: opts => ipcRenderer.invoke('pdf:preview', opts),
  ocr: png => ipcRenderer.invoke('ocr:recognize', png),
  fonts: () => ipcRenderer.invoke('fonts:list'),
  readFont: (family, bold, italic) => ipcRenderer.invoke('fonts:read', { family, bold, italic }),
  onOcrProgress:fn => ipcRenderer.on('ocr:progress', (_e, m) => fn(m)),
  onOpenFiles: fn => ipcRenderer.on('app:openFiles', (_e, files) => fn(files)),
  onClosing: fn => ipcRenderer.on('app:closing', () => fn()),
  closeReady: () => ipcRenderer.send('app:closeReady')
});
