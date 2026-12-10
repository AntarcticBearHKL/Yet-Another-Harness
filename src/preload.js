'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('yah', {
  openContent: (payload) => ipcRenderer.invoke('content:open', payload),
  askViewer: (payload) => ipcRenderer.invoke('viewer:ask', payload),
  openTicketManager: (managerId) =>
    ipcRenderer.invoke('tickets:open', managerId),
  openTicketWindow: (ticketId, managerId) =>
    ipcRenderer.invoke('ticket:open', ticketId, managerId),
  openSystemNodeWindow: (nodeId) =>
    ipcRenderer.invoke('system-node:open', nodeId),
  openConfigWindow: (kind) => ipcRenderer.invoke('config:open', kind),
  openArchiveWindow: (sessionId) =>
    ipcRenderer.invoke('archive:open', sessionId),
  openChatWindow: (sessionId, options) =>
    ipcRenderer.invoke('chat:open', sessionId, options),
  openChatWindowExternal: (sessionId, options) =>
    ipcRenderer.invoke('chat:open-external', sessionId, options),
  updateContent: (payload) => ipcRenderer.send('content:update', payload),
  onContentInit: (callback) => subscribe('content:init', callback),
  onContentUpdate: (callback) => subscribe('content:update', callback),
  onViewerAsk: (callback) => subscribe('viewer:ask', callback),
  onChatCompose: (callback) => subscribe('chat:compose', callback),
  onOpenInlineChat: (callback) =>
    subscribe('home:open-inline-chat', callback),

  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  dragStart: (point) => ipcRenderer.send('window:drag-start', point),
  dragMove: (point) => ipcRenderer.send('window:drag-move', point),
  dragEnd: () => ipcRenderer.send('window:drag-end'),
  resizeStart: (payload) => ipcRenderer.send('window:resize-start', payload),
  resizeMove: (point) => ipcRenderer.send('window:resize-move', point),
  resizeEnd: () => ipcRenderer.send('window:resize-end'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  version: () => ipcRenderer.invoke('app:version'),
  platform: process.platform,
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  pickDirectories: () => ipcRenderer.invoke('dialog:pick-directories'),
  isDirectory: (target) => ipcRenderer.invoke('fs:is-directory', target),
});
