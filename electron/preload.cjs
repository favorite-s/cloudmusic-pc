/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
const { contextBridge, ipcRenderer } = require('electron');

const EVENT_CHANNELS = new Set([
  'scan:batch',
  'scan:progress',
  'scan:done',
  'scan:error',
  'covers:changed',
  'downloads:changed',
  'files:changed',
  'auth:changed',
  'library:songUpdated',
  'library:restored',
  'library:syncChanged',
  'window:maximized',
  'desktopLyrics:visible',
  'desktopLyrics:options',
  'tray:command',
  'favorites:changed',
  'favorites:sync',
  'account:changed',
  'lyrics:cleared',
  'shortcuts:changed',
  'app:launchStatus',
  'localMusic:changed',
  'online:progress',
  'online:search-updated',
  'online:leaderboard-updated',
  'library:uploadsSynced',
  'library:uploaded',
  'online:open-modal',
]);

const invoke = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

function on(channel, callback) {
  if (!EVENT_CHANNELS.has(channel)) {
    throw new Error(`Unsupported event channel: ${channel}`);
  }
  const listener = (_event, payload) => {
    try {
      callback(payload);
    } catch (err) {
      console.error(err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('cloudmusic', {
  on,
  app: {
    info: () => invoke('app:info'),
    openDataDir: () => invoke('app:openDataDir'),
    openDownloadDir: () => invoke('app:openDownloadDir'),
    autoLaunchStatus: () => invoke('app:autoLaunchStatus'),
  },
  shortcuts: {
    status: () => invoke('shortcuts:status'),
    setSuspended: (active) => invoke('shortcuts:setSuspended', Boolean(active)),
    reapply: () => invoke('shortcuts:reapply'),
  },
  update: {
    check: () => invoke('update:check'),
    openRelease: (url) => invoke('update:openRelease', url),
  },
  auth: {
    status: () => invoke('auth:status'),
    login: () => invoke('auth:login'),
    importCookies: (text) => invoke('auth:importCookies', text),
    logout: () => invoke('auth:logout'),
  },
  legal: {
    status: () => invoke('legal:status'),
    accept: (version) => invoke('legal:accept', version),
    reject: () => invoke('legal:reject'),
  },
  cloud: {
    status: () => invoke('cloud:status'),
    switchProvider: (provider) => invoke('cloud:switch', provider === 'mcloud' ? 'mcloud' : 'tianyi'),
    organize: () => invoke('cloud:organize'),
  },
  mcloud: {
    login: () => invoke('mcloud:login'),
    importAuth: (text) => invoke('mcloud:importAuth', text),
    organize: () => invoke('mcloud:organize'),
  },
  settings: {
    get: () => invoke('settings:get'),
    set: (patch) => invoke('settings:set', patch),
  },
  library: {
    get: () => invoke('library:get'),
    scan: () => invoke('library:scan'),
    cancelScan: () => invoke('library:cancelScan'),
    delete: (songId) => invoke('library:delete', songId),
    listDeleted: () => invoke('library:listDeleted'),
    restoreDeleted: (record) => invoke('library:restoreDeleted', record),
  },
  favorites: {
    get: () => invoke('favorites:get'),
    toggle: (song) => invoke('favorites:toggle', song),
    sync: () => invoke('favorites:sync'),
    syncState: () => invoke('favorites:syncState'),
  },
  recent: {
    list: () => invoke('recent:list'),
    add: (songId) => invoke('recent:add', songId),
  },
  playback: {
    get: () => invoke('playback:get'),
    save: (state) => invoke('playback:save', state),
    saveSync: (state) => ipcRenderer.sendSync('playback:save-sync', state),
  },
  files: {
    state: () => invoke('files:state'),
    deleteLocal: (songId) => invoke('files:deleteLocal', songId),
  },
  localMusic: {
    status: () => invoke('localMusic:status'),
    chooseFolder: () => invoke('localMusic:chooseFolder'),
    rescan: () => invoke('localMusic:rescan'),
    clear: () => invoke('localMusic:clear'),
  },
  localLyrics: {
    get: (songId) => invoke('localLyrics:get', songId),
    setOffset: (songId, offsetMs) => invoke('localLyrics:setOffset', songId, offsetMs),
  },
  online: {
  config: () => invoke('online:config'),
  pickSourceFile: () => invoke('online:pickSourceFile'),
  importScriptText: (payload) => invoke('online:importScriptText', payload || {}),
    saveConfig: (patch) => invoke('online:saveConfig', patch),
    test: (draft) => invoke('online:test', draft),
  search: (keyword) => invoke('online:search', keyword),
  suggest: (keyword) => invoke('online:suggest', keyword),
  comments: (key, options) => invoke('online:comments', key, options),
  commentsForSong: (song, options) => invoke('online:commentsForSong', song, options),
  leaderboardCharts: () => invoke('online:leaderboardCharts'),
  leaderboard: (chartId) => invoke('online:leaderboard', chartId),
  leaderboardCovers: (ids) => invoke('online:leaderboardCovers', ids),
  onLeaderboardUpdated: (callback) => on('online:leaderboard-updated', callback),
    prepare: (key) => invoke('online:prepare', key),
  refreshPreview: (songId, reason) => invoke('online:refreshPreview', songId, typeof reason === 'string' ? reason : ''),
  upload: (key) => invoke('online:upload', key),
  onSearchUpdated: (callback) => on('online:search-updated', callback),
  },
  playlists: {
    list: () => invoke('playlists:list'),
    create: (name) => invoke('playlists:create', name),
    rename: (id, name) => invoke('playlists:rename', id, name),
    remove: (id) => invoke('playlists:remove', id),
    addSongs: (id, songIds) => invoke('playlists:addSongs', id, songIds),
    removeSong: (id, songId) => invoke('playlists:removeSong', id, songId),
  },
  covers: {
    prefetch: (ids) => invoke('covers:prefetch', ids),
  },
  downloads: {
    list: () => invoke('downloads:list'),
    start: (songId) => invoke('downloads:start', songId),
    pause: (songId) => invoke('downloads:pause', songId),
    resume: (songId) => invoke('downloads:resume', songId),
    cancel: (songId) => invoke('downloads:cancel', songId),
    openFolder: () => invoke('downloads:openFolder'),
  },
  lyrics: {
    get: (songId, durationMs, force) => invoke('lyrics:get', songId, durationMs, Boolean(force)),
    getOffset: (songId) => invoke('lyrics:getOffset', songId),
    setOffset: (songId, offsetMs) => invoke('lyrics:setOffset', songId, offsetMs),
    getCached: (songId) => invoke('lyrics:getCached', songId),
    getCachedSync: (songId) => ipcRenderer.sendSync('lyrics:get-cached-sync', songId),
    search: (title, artist, durationMs) => invoke('lyrics:search', title, artist, durationMs),
    choose: (songId, lrc, source) => invoke('lyrics:choose', songId, lrc, source),
    clearChosen: (songId) => invoke('lyrics:clearChosen', songId),
  },
  cache: {
    info: () => invoke('cache:info'),
    clear: (kind) => invoke('cache:clear', kind),
    auto: (songId) => invoke('cache:auto', songId),
  },
  storage: {
    chooseDownloadDir: () => invoke('storage:chooseDownloadDir'),
    resetDownloadDir: () => invoke('storage:resetDownloadDir'),
    chooseCacheDir: () => invoke('storage:chooseCacheDir'),
    resetCacheDir: () => invoke('storage:resetCacheDir'),
  },
  player: {
    nowPlaying: (state) => invoke('player:nowPlaying', state),
    prefetch: (songId) => invoke('player:prefetch', songId),
  },
  desktopLyrics: {
    setVisible: (visible) => invoke('desktopLyrics:setVisible', visible),
    update: (payload) => invoke('desktopLyrics:update', payload),
  },
  windowControls: {
    minimize: () => invoke('window:minimize'),
    toggleMaximize: () => invoke('window:toggleMaximize'),
    close: () => invoke('window:close'),
    isMaximized: () => invoke('window:isMaximized'),
    startResize: (direction, screenX, screenY) =>
      ipcRenderer.send('window:resize-start', direction, screenX, screenY),
    resizeMove: (screenX, screenY) => ipcRenderer.send('window:resize-move', screenX, screenY),
    endResize: () => ipcRenderer.send('window:resize-end'),
  },
  onlineWindow: {
    open: (query) => invoke('window:openOnlineSearch', typeof query === 'string' ? query : ''),
    closeSelf: () => invoke('window:closeSelf'),
    dockToMain: (query) => invoke('window:dockOnlineSearch', typeof query === 'string' ? query : ''),
  },
  log: (message) => invoke('log:add', message),
});
