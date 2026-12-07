'use strict';
/**
 * preload.js — contextBridge: expose API aman saja ke renderer.
 * TIDAK ada nodeIntegration, TIDAK ada akses fs/token langsung dari renderer.
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bringas', {
  getState: () => ipcRenderer.invoke('bringas:getState'),
  addChannel: () => ipcRenderer.invoke('bringas:addChannel'),
  refreshAll: () => ipcRenderer.invoke('bringas:refreshAll'),
  refreshOne: (channelId) => ipcRenderer.invoke('bringas:refreshOne', channelId),
  removeChannel: (channelId) => ipcRenderer.invoke('bringas:removeChannel', channelId),
  setManualMonet: (channelId, value) => ipcRenderer.invoke('bringas:setManualMonet', channelId, value),
  uploadVideo: (payload) => ipcRenderer.invoke('bringas:uploadVideo', payload),
  reauthChannel: (channelId) => ipcRenderer.invoke('bringas:reauthChannel', channelId),
  getPlaylists: (channelId) => ipcRenderer.invoke('bringas:getPlaylists', channelId),
  getSettings: () => ipcRenderer.invoke('bringas:getSettings'),
  saveSettings: (patch) => ipcRenderer.invoke('bringas:saveSettings', patch),
  exportCsv: () => ipcRenderer.invoke('bringas:exportCsv'),
  on: (channel, fn) => {
    const allowed = ['bringas:refresh-all', 'bringas:export-csv', 'bringas:add-channel', 'bringas:open-settings', 'bringas:auto-refreshed', 'bringas:auto-refresh-failed', 'bringas:upload-progress'];
    if (!allowed.includes(channel)) return () => {};
    const listener = (_e, ...args) => fn(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
