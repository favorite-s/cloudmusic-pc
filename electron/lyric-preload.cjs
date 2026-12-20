const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopLyrics', {
  onUpdate(callback) {
    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (err) {
        console.error(err);
      }
    };
    ipcRenderer.on('lyric:update', listener);
    return () => ipcRenderer.removeListener('lyric:update', listener);
  },
  close: () => ipcRenderer.send('lyrics-window:close'),
  setOptions: (patch) => ipcRenderer.invoke('desktopLyrics:setOptions', patch),
  control: (command) => ipcRenderer.invoke('desktopLyrics:control', command),
  setMouseThrough: (through) => ipcRenderer.invoke('desktopLyrics:setMouseThrough', through),
  startMove: (screenX, screenY) =>
    ipcRenderer.send('lyrics-window:move-start', screenX, screenY),
  moveWindow: (screenX, screenY) =>
    ipcRenderer.send('lyrics-window:move-move', screenX, screenY),
  endMove: () => ipcRenderer.send('lyrics-window:move-end'),
  onOptions(callback) {
    const listener = (_event, payload) => {
      try {
        callback(payload);
      } catch (err) {
        console.error(err);
      }
    };
    ipcRenderer.on('lyric:options', listener);
    return () => ipcRenderer.removeListener('lyric:options', listener);
  },
  startResize: (direction, screenX, screenY) =>
    ipcRenderer.send('window:resize-start', direction, screenX, screenY),
  resizeMove: (screenX, screenY) => ipcRenderer.send('window:resize-move', screenX, screenY),
  endResize: () => ipcRenderer.send('window:resize-end'),
});
