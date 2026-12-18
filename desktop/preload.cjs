'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('offlineStudentStore', Object.freeze({
  read: () => ipcRenderer.invoke('offline-student:read'),
  write: (value) => ipcRenderer.invoke('offline-student:write', value),
  clear: () => ipcRenderer.invoke('offline-student:clear'),
}));
