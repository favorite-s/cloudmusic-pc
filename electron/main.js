/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import electron from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { Logger } from './logger.js';
import { CloudClient, CloudError, DESKTOP_UA } from './cloud.js';
import { Scanner } from './scanner.js';
import { Metadata } from './metadata.js';
import { DownloadManager } from './downloadManager.js';
import { CacheManager } from './cacheManager.js';
import { MediaServer } from './mediaServer.js';
import { NameFixer } from './nameFixer.js';
import { FavoritesSync } from './favoritesSync.js';
import {
  LYRIC_COLORS,
  normalizeFloatFontScale,
  normalizeLyricColor,
} from '../shared/lyricColors.js';
import {
  ensureWritableDir,
  moveCacheDirectoryParts,
  samePath,
  sameOrInside,
} from './storage.js';

const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
  ipcMain,
  session,
  shell,
  screen,
  dialog,
} = electron;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
const APP_VERSION = app.getVersion();

// 测试/多配置隔离用：必须在 ready 之前设置 userData。
if (process.env.CLOUDMUSIC_USER_DATA) {
  const customUserData = path.resolve(process.env.CLOUDMUSIC_USER_DATA);
  fs.mkdirSync(customUserData, { recursive: true });
  app.setPath('userData', customUserData);
} else if (process.platform === 'win32' && fs.existsSync('D:\\')) {
  // 用户要求装在 D 盘：安装包默认装到 D:\CloudMusic，应用数据与登录态也放到 D 盘。
  const preferredUserData = path.resolve('D:\\CloudMusicData');
  try {
    fs.mkdirSync(preferredUserData, { recursive: true });
    app.setPath('userData', preferredUserData);
  } catch {
    /* D 盘不可写时退回 Electron 默认位置 */
  }
}
const DATA_DIR = process.env.CLOUDMUSIC_DATA_DIR
  ? path.resolve(process.env.CLOUDMUSIC_DATA_DIR)
  : path.join(app.getPath('userData'), 'data');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  start().catch((err) => {
    console.error('[cloudmusic] startup failed', err);
    try {
      fs.appendFileSync(path.join(DATA_DIR, 'startup-error.log'), `${new Date().toISOString()} ${err && err.stack}\n`);
    } catch {
      /* ignore */
    }
    app.quit();
  });
}

let store = null;
let logger = null;
let cloud = null;
let cloudSession = null;
let metadata = null;
let downloads = null;
let cacheManager = null;
let mediaServer = null;
let scanner = null;
let nameFixer = null;
let favoritesSync = null;
let favoritesAutoTimer = null;
let mainWindow = null;
let loginWindow = null;
let loginResolve = null;
let loginTimer = null;
let loginChecking = false;
let lyricWindow = null;
let lyricPayload = null;
let tray = null;
let isQuitting = false;
let authKnown = null;
let trayState = { title: '', artist: '', playing: false };

const ICON_PATH = path.join(__dirname, 'assets', 'icon.png');
const TRAY_ICON_PATH = path.join(__dirname, 'assets', 'tray.png');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const LYRIC_PRELOAD_PATH = path.join(__dirname, 'lyric-preload.cjs');
const LYRIC_HTML_PATH = path.join(__dirname, 'lyrics.html');

function broadcast(channel, payload) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  } catch {
    /* ignore */
  }
}

function darkNow() {
  if (!store) return true;
  if (store.settings.theme === 'system') return nativeTheme.shouldUseDarkColors;
  return store.settings.theme === 'dark';
}

// ---------------------------------------------------------------------------
// Windows 11 原生窗口外观：系统圆角 + 深色 DWM 底
//
// thickFrame:false 的无边框窗口不会自动拿到 DWM 圆角；快速拉伸时新露出的区域
// 还会使用 DWM 的默认白色底（应用主题为深色、Windows 为浅色时就是白块）。
// 主进程通过系统自带的 PowerShell 调 DwmSetWindowAttribute（不引入原生模块）：
//   DWMWA_USE_IMMERSIVE_DARK_MODE(20/19) = 1，快速拖动/拉伸/最大化时底色为深色；
//   DWMWA_WINDOW_CORNER_PREFERENCE(33) = 2，普通窗口用系统圆角；最大化时 =1 不圆角。
// 调用在窗口创建、显示、最大化/还原、切换主题时重新安排，异步执行不阻塞界面。
// ---------------------------------------------------------------------------

let windowChromeTimer = null;
let windowChromeKey = '';
let windowChromeWarned = false;

function nativeWindowHandle(win) {
  try {
    const buf = win.getNativeWindowHandle();
    if (buf.length >= 8) return buf.readBigUInt64LE(0).toString();
    return String(buf.readUInt32LE(0));
  } catch {
    return '';
  }
}

function applyWindowChrome() {
  if (process.platform !== 'win32' || !mainWindow || mainWindow.isDestroyed()) return;
  try {
    const hwnd = nativeWindowHandle(mainWindow);
    if (!hwnd) return;
    const dark = darkNow() ? 1 : 0;
    const corner = mainWindow.isMaximized() || mainWindow.isFullScreen() ? 1 : 2;
    const key = `${hwnd}:${dark}:${corner}`;
    if (key === windowChromeKey) return;
    windowChromeKey = key;
    const script = [
      "$ErrorActionPreference = 'SilentlyContinue'",
      "Add-Type -Namespace CloudMusicNative -Name Dwm -MemberDefinition '[DllImport(\"dwmapi.dll\")] public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);'",
      `$h = [IntPtr]${hwnd}`,
      `$dark = ${dark}`,
      '$null = [CloudMusicNative.Dwm]::DwmSetWindowAttribute($h, 20, [ref]$dark, 4)',
      '$null = [CloudMusicNative.Dwm]::DwmSetWindowAttribute($h, 19, [ref]$dark, 4)',
      `$corner = ${corner}`,
      '$null = [CloudMusicNative.Dwm]::DwmSetWindowAttribute($h, 33, [ref]$corner, 4)',
    ].join('; ');
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { windowsHide: true, stdio: 'ignore' },
    );
    child.on('error', () => {
      windowChromeKey = '';
      if (!windowChromeWarned) {
        windowChromeWarned = true;
        try {
          logger?.log('window chrome helper unavailable');
        } catch {
          /* ignore */
        }
      }
    });
  } catch {
    windowChromeKey = '';
  }
}

function scheduleWindowChrome(delay = 30) {
  if (process.platform !== 'win32') return;
  if (windowChromeTimer) clearTimeout(windowChromeTimer);
  windowChromeTimer = setTimeout(() => {
    windowChromeTimer = null;
    applyWindowChrome();
  }, delay);
}

function fileState() {
  return {
    cachedIds: store ? store.getAutoCachedIds() : [],
    downloadedIds: downloads ? downloads.downloadedIds() : [],
  };
}

function broadcastFiles() {
  broadcast('files:changed', fileState());
}

async function start() {
  await app.whenReady();
  app.setAppUserModelId('com.cloudmusic.pc');

  store = new Store(DATA_DIR);
  logger = new Logger(store);
  logger.log(`app start version=${APP_VERSION} data=${DATA_DIR}`);

  cloudSession = session.fromPartition('persist:cloudmusic');
  cloudSession.setUserAgent(DESKTOP_UA);
  // 登录窗口只用来打开天翼云盘网页；Node API 走的是直连，Chromium 也固定直连，
  // 避免系统里残留/失效的代理设置把登录页拦成 ERR_PROXY_CONNECTION_FAILED。
  try {
    await cloudSession.setProxy({ mode: 'direct' });
  } catch {
    /* 代理设置失败不阻塞启动 */
  }
  cloud = new CloudClient({
    session: cloudSession,
    logger,
    onAuthChanged: (loggedIn) => {
      authKnown = loggedIn;
      broadcast('auth:changed', { loggedIn });
    },
  });
  metadata = new Metadata({
    store,
    logger,
    onCoverChanged: (ids) => broadcast('covers:changed', ids),
  });
  downloads = new DownloadManager({
    store,
    cloud,
    logger,
    emit: (jobs) => broadcast('downloads:changed', jobs),
    emitFiles: () => broadcastFiles(),
  });
  cacheManager = new CacheManager({
    store,
    cloud,
    logger,
    emitFiles: () => broadcastFiles(),
    isDownloaded: (song) => Boolean(downloads.getDownloadedFile(song)),
  });
  // 升级后首次启动：按新的默认 120MB（含未完成 .part）裁一次自动缓存；
  // 旧版封面允许 Chromium HTTP 缓存，网页缓存可能已有几百 MB，过大时清一次（不影响登录）。
  try {
    if (cacheManager.trim()) broadcastFiles();
  } catch {
    /* ignore */
  }
  try {
    const staleWebBytes = await webCacheBytes();
    if (staleWebBytes > 64 * 1024 * 1024) {
      await session.defaultSession.clearCache();
      try {
        await cloudSession.clearCache();
      } catch {
        /* ignore */
      }
      logger.log(`web cache cleared on startup ${Math.round(staleWebBytes / 1048576)}MB`);
    }
  } catch {
    /* ignore */
  }
  mediaServer = new MediaServer({ store, cloud, metadata, downloads, logger });
  await mediaServer.start();
  scanner = new Scanner({
    store,
    cloud,
    logger,
    onBatch: (songs) => broadcast('scan:batch', { songs }),
    onProgress: (progress) => broadcast('scan:progress', progress),
    onDone: (result) => broadcast('scan:done', result),
  });
  nameFixer = new NameFixer({
    store,
    metadata,
    logger,
    emitUpdated: (song) => broadcast('library:songUpdated', song),
  });
  if (!process.env.CLOUDMUSIC_DISABLE_FAVORITES_SYNC) {
    favoritesSync = new FavoritesSync({
      store,
      cloud,
      logger,
      emitStatus: (payload) => broadcast('favorites:sync', payload),
      emitFavorites: (items) => broadcast('favorites:changed', items),
      // 9.9.8：云同步把远端的删除/恢复写回曲库后，通知界面刷新本地音乐与“已删除”名单
      emitLibraryChanged: (songs, deleted) => broadcast('library:syncChanged', { songs, deleted }),
      // 账号分目录缓存：切换 owner 后重置封面/歌词内存缓存，并让界面重新取当前账号目录的封面。
      onAccountChanged: (payload) => {
        try {
          store.clearRecent?.();
        } catch {
          /* ignore */
        }
        try {
          store.savePlayback?.({ songId: undefined, position: 0, duration: 0, playing: false });
        } catch {
          /* ignore */
        }
        try {
          metadata?.resetCoverMemory();
          metadata?.resetLyricMemory();
        } catch {
          /* ignore */
        }
        try {
          broadcast(
            'covers:changed',
            store.library.map((song) => song.id),
          );
        } catch {
          /* ignore */
        }
        try {
          broadcast('account:changed', {
            owner: (payload && payload.owner) || '',
            previous: (payload && payload.previous) || '',
          });
        } catch {
          /* ignore */
        }
      },
    });
  }

  registerIpc();
  createMainWindow();
  createTray();
  if (!process.env.CLOUDMUSIC_DISABLE_NAMEFIX) nameFixer.schedule(2500);
  // 启动后稍等窗口就绪再拉云盘名单；未登录时同步会自动跳过。
  if (favoritesSync) {
    favoritesSync.schedule(1800);
    // 自动同步为默认：除了收藏变更、启动、登录、扫描外，每 2 分钟自动核对一次云端名单；
    // 只有自动同步未生效（error/仍 pending）时才需要用户点“手动同步”。
    favoritesAutoTimer = setInterval(() => {
      try {
        if (!favoritesSync || favoritesSync.disposed || favoritesSync.running) return;
        favoritesSync.schedule(0, { userAction: false });
      } catch {
        /* ignore */
      }
    }, 120000);
    if (favoritesAutoTimer.unref) favoritesAutoTimer.unref();
  }

  app.on('second-instance', () => showMainWindow());
  app.on('activate', () => {
    if (!mainWindow) createMainWindow();
    else showMainWindow();
  });
  app.on('before-quit', () => {
    isQuitting = true;
    if (favoritesAutoTimer) {
      clearInterval(favoritesAutoTimer);
      favoritesAutoTimer = null;
    }
    try {
      favoritesSync?.dispose();
    } catch {
      /* ignore */
    }
    try {
      mediaServer.stop();
    } catch {
      /* ignore */
    }
    try {
      lyricWindow?.destroy();
    } catch {
      /* ignore */
    }
    try {
      tray?.destroy();
    } catch {
      /* ignore */
    }
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed() && store.settings.theme === 'system') {
      mainWindow.setBackgroundColor(darkNow() ? '#0B0B0F' : '#F4F5F7');
    }
  });
}

function createMainWindow() {
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  // 默认窗口按工作区 72% 宽、16:10 比例自适应，避免在 125%/150% 缩放的屏幕上过大。
  const maxWidth = Math.min(1400, Math.max(960, area.width - 80));
  const maxHeight = Math.min(900, Math.max(620, area.height - 80));
  let width = Math.min(maxWidth, Math.max(960, Math.round(area.width * 0.72)));
  let height = Math.round(width / 1.6);
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.round(height * 1.6);
  }
  width = Math.min(width, maxWidth);
  height = Math.min(height, maxHeight);
  mainWindow = new BrowserWindow({
    width,
    height,
    x: area.x + Math.max(0, Math.round((area.width - width) / 2)),
    y: area.y + Math.max(0, Math.round((area.height - height) / 2)),
    minWidth: Math.min(1120, width),
    minHeight: Math.min(700, height),
    show: false,
    frame: false,
    roundedCorners: true,
    backgroundColor: darkNow() ? '#0B0B0F' : '#F4F5F7',
    title: '云音乐',
    // 不用 Windows 原生 thick frame：Electron 43 会在左/右/下留出渲染进程画不到的白边，
    // 拉伸时闪现白色。改由渲染进程的边缘热区 + 主进程 setBounds 完成拉伸。
    thickFrame: false,
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
      webSecurity: true,
    },
  });
  // 尽早安排原生圆角/深色 DWM 底；这时窗口还未显示，PowerShell 通常能在 ready-to-show 前完成。
  scheduleWindowChrome(0);
  if (fs.existsSync(ICON_PATH)) {
    try {
      mainWindow.setIcon(nativeImage.createFromPath(ICON_PATH));
    } catch {
      /* ignore */
    }
  }
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow) return;
    scheduleWindowChrome(0);
    mainWindow.show();
  });
  // 用户切回窗口时如果距上次同步超过 1 分钟（或上次失败），自动核对一次。
  mainWindow.on('focus', () => {
    if (!favoritesSync || favoritesSync.running) return;
    const st = favoritesSync.status();
    if (!st.syncedOnce || st.lastError || Date.now() - (st.lastSyncAt || 0) > 60000) {
      favoritesSync.schedule(500, { userAction: false });
    }
  });
  mainWindow.on('maximize', () => {
    scheduleWindowChrome(30);
    broadcast('window:maximized', true);
  });
  mainWindow.on('unmaximize', () => {
    scheduleWindowChrome(30);
    broadcast('window:maximized', false);
  });
  mainWindow.on('close', (event) => {
    if (!isQuitting && store && store.settings.closeToTray) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on('closed', () => {
    windowChromeKey = '';
    if (lyricWindow) {
      const w = lyricWindow;
      lyricWindow = null;
      try {
        w.destroy();
      } catch {
        /* ignore */
      }
    }
    mainWindow = null;
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isDev && process.env.VITE_DEV_SERVER_URL && url.startsWith(process.env.VITE_DEV_SERVER_URL)) return;
    event.preventDefault();
  });
  if (isDev) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }
}

function showMainWindow() {
  if (!mainWindow) {
    createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  try {
    if (!fs.existsSync(TRAY_ICON_PATH)) return;
    tray = new Tray(nativeImage.createFromPath(TRAY_ICON_PATH));
    tray.setToolTip('云音乐');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => showMainWindow() },
        { type: 'separator' },
        { label: '播放 / 暂停', click: () => broadcast('tray:command', 'toggle') },
        { label: '上一首', click: () => broadcast('tray:command', 'prev') },
        { label: '下一首', click: () => broadcast('tray:command', 'next') },
        { type: 'separator' },
        {
          label: '退出云音乐',
          click: () => {
            isQuitting = true;
            app.quit();
          },
        },
      ]),
    );
    tray.on('click', () => showMainWindow());
    tray.on('double-click', () => showMainWindow());
  } catch (err) {
    logger?.log(`tray init fail ${err.message}`);
  }
}

// ------------------------------------------------------------------ auth
async function persistCloudSessionCookies() {
  try {
    const cookies = await cloudSession.cookies.get({ url: 'https://cloud.189.cn/' });
    const expires = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    for (const cookie of cookies) {
      if (!cookie.session) continue;
      const options = {
        url: 'https://cloud.189.cn/',
        name: cookie.name,
        value: cookie.value,
        path: cookie.path || '/',
        secure: cookie.secure,
        httpOnly: cookie.httpOnly,
        sameSite: cookie.sameSite,
        expirationDate: expires,
      };
      if (cookie.domain && cookie.domain.startsWith('.')) options.domain = cookie.domain;
      try {
        await cloudSession.cookies.set(options);
      } catch {
        /* ignore one bad cookie */
      }
    }
    await cloudSession.cookies.flushStore();
  } catch (err) {
    logger.log(`persist cookies fail ${err.message}`);
  }
}

async function probeLogin() {
  if (!loginWindow || loginChecking) return;
  loginChecking = true;
  try {
    const ok = await cloud.checkAuth();
    if (ok) {
      await persistCloudSessionCookies();
      settleLogin(true);
    }
  } catch {
    /* 登录过程中网络抖动，下一轮再试 */
  } finally {
    loginChecking = false;
  }
}

function settleLogin(ok) {
  if (!loginWindow) return;
  const win = loginWindow;
  const resolve = loginResolve;
  loginWindow = null;
  loginResolve = null;
  if (loginTimer) {
    clearInterval(loginTimer);
    loginTimer = null;
  }
  try {
    if (!win.isDestroyed()) win.close();
  } catch {
    /* ignore */
  }
  if (ok) {
    authKnown = true;
    broadcast('auth:changed', { loggedIn: true });
    // 登录窗口可能换了账号：先取消在途同步并按 generation 重跑（owner 相同保留本机改动）。
    favoritesSync?.resetForSessionChange();
  }
  if (resolve) resolve(Boolean(ok));
}

function openLoginWindow() {
  if (loginWindow) {
    loginWindow.focus();
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    loginResolve = resolve;
    const area = screen.getPrimaryDisplay().workArea;
    const loginWidth = Math.min(1180, Math.max(860, area.width - 80));
    const loginHeight = Math.min(840, Math.max(600, area.height - 80));
    loginWindow = new BrowserWindow({
      width: loginWidth,
      height: loginHeight,
      minWidth: Math.min(900, loginWidth),
      minHeight: Math.min(600, loginHeight),
      parent: mainWindow || undefined,
      modal: Boolean(mainWindow),
      title: '登录天翼云盘',
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
      webPreferences: {
        partition: 'persist:cloudmusic',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const win = loginWindow;
    loginWindow.setMenuBarVisibility(false);
    win.webContents.setUserAgent(DESKTOP_UA);
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('http')) {
        try {
          win.loadURL(url);
        } catch {
          /* ignore */
        }
      }
      return { action: 'deny' };
    });
    win.webContents.on('did-finish-load', () => {
      setTimeout(() => probeLogin(), 700);
    });
    win.webContents.on('did-navigate', () => {
      setTimeout(() => probeLogin(), 900);
    });
    win.on('closed', () => {
      if (loginWindow !== win) return;
      loginWindow = null;
      if (loginTimer) {
        clearInterval(loginTimer);
        loginTimer = null;
      }
      const pending = loginResolve;
      loginResolve = null;
      if (pending) pending(false);
    });
    loginTimer = setInterval(() => probeLogin(), 1800);
    win.loadURL('https://cloud.189.cn/web/login');
    logger.log('login window opened');
  });
}

function parseImportedCookies(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const data = JSON.parse(raw);
      const list = Array.isArray(data) ? data : data.cookies || data.url_cookies || null;
      if (Array.isArray(list)) {
        return list
          .filter((c) => c && c.name && c.value != null)
          .map((c) => ({
            name: String(c.name),
            value: String(c.value),
            domain: typeof c.domain === 'string' && c.domain ? c.domain : 'cloud.189.cn',
            path: typeof c.path === 'string' && c.path ? c.path : '/',
            secure: c.secure !== false,
            httpOnly: c.httpOnly !== false,
            sameSite: ['unspecified', 'no_restriction', 'lax', 'strict'].includes(c.sameSite) ? c.sameSite : undefined,
            expirationDate: Number(c.expirationDate) > 0 ? Number(c.expirationDate) : undefined,
          }));
      }
      // 简单 { name: value } 映射
      if (data && typeof data === 'object') {
        const out = [];
        for (const [name, value] of Object.entries(data)) {
          if (typeof value === 'string' || typeof value === 'number') {
            out.push({
              name,
              value: String(value),
              domain: 'cloud.189.cn',
              path: '/',
              secure: true,
              httpOnly: true,
            });
          }
        }
        if (out.length) return out;
      }
    } catch {
      /* fall through to raw header */
    }
  }
  let header = raw;
  if (/^cookie\s*:/i.test(header)) header = header.replace(/^cookie\s*:\s*/i, '');
  // 有些多行内容（从请求头复制）只取第一行。
  header = header.split(/\r?\n/)[0];
  const out = [];
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    const name = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (!name) continue;
    out.push({
      name,
      value,
      domain: 'cloud.189.cn',
      path: '/',
      secure: true,
      httpOnly: true,
    });
  }
  return out;
}

async function importCookies(text) {
  const parsed = parseImportedCookies(text);
  if (!parsed.length) return { ok: false, loggedIn: false, error: '没有识别到 Cookie，请粘贴包含 name=value 的 Cookie 字符串' };
  let previousCookies = [];
  try {
    previousCookies = await cloudSession.cookies.get({ url: 'https://cloud.189.cn/' });
  } catch {
    previousCookies = [];
  }
  favoritesSync?.resetForSessionChange();
  cloud.bumpAuthEpoch();
  try {
    await cloudSession.clearStorageData({ storages: ['cookies'] });
    const expires = Math.floor(Date.now() / 1000) + 30 * 24 * 60 * 60;
    for (const cookie of parsed) {
      const domain = cookie.domain || 'cloud.189.cn';
      const host = domain.replace(/^\./, '');
      const cookiePath = cookie.path || '/';
      const options = {
        url: `https://${host}${cookiePath.startsWith('/') ? cookiePath : `/${cookiePath}`}`,
        name: cookie.name,
        value: cookie.value,
        path: cookiePath,
        secure: cookie.secure !== false,
        httpOnly: cookie.httpOnly !== false,
        expirationDate: cookie.expirationDate || expires,
      };
      if (domain.startsWith('.')) options.domain = domain;
      if (cookie.sameSite) options.sameSite = cookie.sameSite;
      await cloudSession.cookies.set(options);
    }
    await cloudSession.cookies.flushStore();
    let ok = false;
    try {
      ok = await cloud.checkAuth();
    } catch {
      ok = false;
    }
    if (ok) {
      authKnown = true;
      cloud.bumpAuthEpoch();
      await persistCloudSessionCookies();
      broadcast('auth:changed', { loggedIn: true });
      favoritesSync?.resetForSessionChange();
      logger.log(`cookie login ok count=${parsed.length}`);
      return { ok: true, loggedIn: true };
    }
    // 校验失败：恢复导入前的 Cookie，不能因为一次坏导入把当前有效登录清掉。
    let restored = false;
    try {
      await cloudSession.clearStorageData({ storages: ['cookies'] });
      for (const cookie of previousCookies) {
        const domain = cookie.domain || 'cloud.189.cn';
        const host = domain.replace(/^\./, '');
        const cookiePath = cookie.path || '/';
        const options = {
          url: `https://${host}${cookiePath.startsWith('/') ? cookiePath : `/${cookiePath}`}`,
          name: cookie.name,
          value: cookie.value,
          path: cookiePath,
          secure: cookie.secure !== false,
          httpOnly: cookie.httpOnly !== false,
        };
        if (cookie.expirationDate) options.expirationDate = cookie.expirationDate;
        if (domain.startsWith('.')) options.domain = domain;
        if (cookie.sameSite) options.sameSite = cookie.sameSite;
        await cloudSession.cookies.set(options);
      }
      await cloudSession.cookies.flushStore();
      restored = previousCookies.length > 0;
    } catch {
      restored = false;
    }
    if (restored) {
      cloud.authDead = false;
      favoritesSync?.resetForSessionChange();
    } else {
      authKnown = false;
      broadcast('auth:changed', { loggedIn: false });
    }
    logger.log(`cookie login fail count=${parsed.length}`);
    return {
      ok: false,
      loggedIn: restored,
      error: restored
        ? 'Cookie 校验失败，已恢复原登录状态'
        : 'Cookie 校验失败，请确认复制的是 cloud.189.cn 的完整 Cookie',
    };
  } catch (err) {
    return { ok: false, loggedIn: false, error: err && err.message ? err.message : '导入失败' };
  }
}

async function logout() {
  try {
    if (loginWindow) settleLogin(false);
    favoritesSync?.resetForLogout();
    try {
      metadata?.resetCoverMemory();
      metadata?.resetLyricMemory();
    } catch {
      /* ignore */
    }
    try {
      broadcast(
        'covers:changed',
        store.library.map((song) => song.id),
      );
    } catch {
      /* ignore */
    }
    await cloudSession.clearStorageData({ storages: ['cookies'] });
    await cloudSession.clearCache();
    cloud.bumpAuthEpoch();
    cloud.authDead = false;
    authKnown = false;
    broadcast('auth:changed', { loggedIn: false });
    logger.log('logout');
  } catch (err) {
    logger.log(`logout fail ${err.message}`);
  }
  return { loggedIn: false };
}

// ------------------------------------------------------- lyrics window
const LYRIC_DEFAULT_BOUNDS = {
  // 横排约 5:1 宽条；竖排约 1:3.9 窄竖长条（宽度接近横排的厚度 160，视觉窄度一致）。
  horizontal: { width: 800, height: 160 },
  vertical: { width: 180, height: 700 },
};
const LYRIC_MIN_SIZE = {
  horizontal: { width: 560, height: 150 },
  vertical: { width: 170, height: 440 },
};
const lyricBoundsMemory = { horizontal: null, vertical: null };

function lyricOrientationKey(vertical) {
  return vertical ? 'vertical' : 'horizontal';
}

/** 把当前“横排/竖排 + 色卡”推给桌面歌词浮窗和主窗口（主窗口用于同步 lyricsColor/floatVertical 状态）。 */
function sendLyricOptions() {
  const vertical = Boolean(store.settings.floatVertical);
  const color = normalizeLyricColor(store.settings.lyricColor);
  const fontScale = normalizeFloatFontScale(store.settings.floatFontScale);
  const options = { vertical, color, fontScale, palette: LYRIC_COLORS };
  if (lyricPayload) {
    lyricPayload.vertical = vertical;
    lyricPayload.color = color;
    lyricPayload.fontScale = fontScale;
    lyricPayload.palette = LYRIC_COLORS;
  }
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    try {
      lyricWindow.webContents.send('lyric:options', options);
    } catch {
      /* ignore */
    }
  }
  try {
    broadcast('desktopLyrics:options', { vertical, color, fontScale });
  } catch {
    /* ignore */
  }
}

/** 横排 ↔ 竖排时自动把浮窗切成对应形状：以窗口中心为锚点、记住两种方向各自的尺寸、夹在工作区内。 */
function resizeLyricWindowForOrientation(vertical, fromVertical = null) {
  if (!lyricWindow || lyricWindow.isDestroyed()) return;
  const wantKey = lyricOrientationKey(Boolean(vertical));
  const bounds = lyricWindow.getBounds();
  const fromKey = lyricOrientationKey(
    fromVertical == null ? bounds.height > bounds.width : Boolean(fromVertical),
  );
  lyricBoundsMemory[fromKey] = { ...bounds };
  const area = screen.getDisplayMatching(bounds).workArea;
  const target = lyricBoundsMemory[wantKey] || LYRIC_DEFAULT_BOUNDS[wantKey];
  const min = LYRIC_MIN_SIZE[wantKey];
  const width = Math.max(min.width, Math.min(target.width, area.width));
  const height = Math.max(min.height, Math.min(target.height, area.height));
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  const x = Math.max(area.x, Math.min(area.x + area.width - width, Math.round(cx - width / 2)));
  const y = Math.max(area.y, Math.min(area.y + area.height - height, Math.round(cy - height / 2)));
  lyricWindow.setMinimumSize(min.width, min.height);
  lyricWindow.setBounds({ x, y, width, height });
  lyricBoundsMemory[wantKey] = { x, y, width, height };
  logger.log(`desktop lyrics orientation ${wantKey} bounds=${width}x${height}`);
}

function broadcastLyricVisible(visible) {
  broadcast('desktopLyrics:visible', { visible: Boolean(visible) });
}

function setLyricWindowVisible(visible) {
  const want = Boolean(visible);
  store.updateSettings({ floatVisible: want });
  if (want) {
    if (!lyricWindow || lyricWindow.isDestroyed()) {
      const vertical = Boolean(store.settings.floatVertical);
      const key = lyricOrientationKey(vertical);
      const display = screen.getPrimaryDisplay();
      const area = display.workArea;
      const def = LYRIC_DEFAULT_BOUNDS[key];
      const saved = lyricBoundsMemory[key] || def;
      const min = LYRIC_MIN_SIZE[key];
      const width = Math.max(min.width, Math.min(saved.width, area.width));
      const height = Math.max(min.height, Math.min(saved.height, area.height));
      const x = saved.x == null ? Math.round(area.x + (area.width - width) / 2) : saved.x;
      const y = saved.y == null ? Math.round(area.y + area.height - height - 86) : saved.y;
      lyricWindow = new BrowserWindow({
        width,
        height,
        x,
        y,
        minWidth: min.width,
        minHeight: min.height,
        frame: false,
        thickFrame: false,
        transparent: true,
        backgroundColor: '#00000000',
        resizable: true,
        movable: true,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: true,
        alwaysOnTop: true,
        hasShadow: false,
        show: false,
        focusable: true,
        webPreferences: {
          preload: LYRIC_PRELOAD_PATH,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false,
        },
      });
      try {
        lyricWindow.setAlwaysOnTop(true, 'floating');
      } catch {
        /* ignore */
      }
      const win = lyricWindow;
      lyricBoundsMemory[key] = { x, y, width, height };
      win.loadFile(LYRIC_HTML_PATH);
      win.once('ready-to-show', () => {
        if (!win.isDestroyed()) {
          win.showInactive();
          // 默认收起状态：整扇透明大窗点击穿透（只显示文字）；指针移到歌词上时由页面解除穿透。
          try {
            win.setIgnoreMouseEvents(true, { forward: true });
          } catch {
            /* ignore */
          }
          sendLyricOptions();
          if (lyricPayload) win.webContents.send('lyric:update', lyricPayload);
        }
      });
      win.webContents.once('did-finish-load', () => {
        if (!win.isDestroyed()) {
          sendLyricOptions();
          if (lyricPayload) win.webContents.send('lyric:update', lyricPayload);
        }
      });
      win.on('closed', () => {
        if (lyricWindow === win) lyricWindow = null;
        if (store.settings.floatVisible) {
          store.updateSettings({ floatVisible: false });
          broadcastLyricVisible(false);
        }
      });
      logger.log('desktop lyrics window opened');
    } else {
      lyricWindow.showInactive();
      sendLyricOptions();
    }
  } else if (lyricWindow && !lyricWindow.isDestroyed()) {
    const win = lyricWindow;
    try {
      lyricBoundsMemory[lyricOrientationKey(Boolean(store.settings.floatVertical))] = win.getBounds();
    } catch {
      /* ignore */
    }
    lyricWindow = null;
    try {
      win.close();
    } catch {
      /* ignore */
    }
  }
  broadcastLyricVisible(want);
  return store.getSettings();
}

// ------------------------------------------------------------------ cache info
function dirStats(dir, filter) {
  let count = 0;
  let bytes = 0;
  try {
    for (const name of fs.readdirSync(dir)) {
      if (filter && !filter(name)) continue;
      const file = path.join(dir, name);
      try {
        const stat = fs.statSync(file);
        if (stat.isFile()) {
          count += 1;
          bytes += stat.size;
        }
      } catch {
        /* ignore */
      }
    }
  } catch {
    /* ignore */
  }
  return { count, bytes };
}

async function cacheInfo() {
  const webBytes = await webCacheBytes();
  const audio = cacheManager.summary();
  const download = downloads.summary();
  return {
    dataDir: store.dataDir,
    cacheDir: store.cacheRoot,
    defaultCacheDir: store.dataDir,
    downloadDir: store.dirs.download,
    defaultDownloadDir: path.join(store.dataDir, 'download'),
    cover: dirStats(store.dirs.cover),
    lyrics: dirStats(store.dirs.meta, (name) => name.endsWith('.lrc')),
    audio: { count: audio.count, bytes: audio.bytes, limitBytes: cacheManager.limitBytes() },
    download: { count: download.count, bytes: download.bytes },
    logs: logger.info(),
    web: { bytes: webBytes },
  };
}

/** Chromium 的网页 HTTP 缓存（主窗口默认会话 + 登录 WebView 的独立分区）。 */
async function webCacheBytes() {
  let total = 0;
  try {
    total += await session.defaultSession.getCacheSize();
  } catch {
    /* ignore */
  }
  try {
    if (cloudSession) total += await cloudSession.getCacheSize();
  } catch {
    /* ignore */
  }
  return total;
}

async function pickDirectory(title, defaultPath, rootFolder) {
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title,
      defaultPath,
      properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
    });
    if (result.canceled || !result.filePaths || !result.filePaths[0]) return null;
    const picked = result.filePaths[0];
    if (rootFolder) {
      const resolved = path.resolve(picked);
      // 直接选择盘符（如 D:\）时自动生成一个子文件夹，避免把文件散落在根目录。
      if (path.parse(resolved).root === resolved) {
        const target = path.join(resolved, rootFolder);
        ensureWritableDir(target);
        logger.log(`pick folder root=${resolved} -> ${target}`);
        return target;
      }
    }
    return picked;
  } catch {
    return null;
  }
}

async function applyDownloadDirectory(targetCustom) {
  const targetSetting = targetCustom || '';
  const destination = targetSetting || path.join(store.dataDir, 'download');
  const old = store.dirs.download;
  try {
    if (samePath(old, destination)) {
      if ((store.settings.downloadDir || '') !== targetSetting) store.setDownloadRoot(targetSetting);
      return { ok: true, settings: store.getSettings() };
    }
    // 防止把下载目录选成数据/缓存目录本身或其受保护子目录（清空/迁移只动登记文件，但仍禁止危险重叠）。
    const protectedDirs = [
      path.join(store.dataDir, 'accounts'),
      path.join(store.dataDir, 'logs'),
      path.join(store.cacheRoot, 'accounts'),
      path.join(store.cacheRoot, 'audio'),
      path.join(store.cacheRoot, 'cover'),
      path.join(store.cacheRoot, 'meta'),
    ];
    const danger =
      samePath(destination, store.dataDir) ||
      sameOrInside(destination, store.dataDir) ||
      sameOrInside(destination, store.cacheRoot) ||
      protectedDirs.some((dir) => sameOrInside(dir, destination));
    if (danger) {
      return {
        ok: false,
        error: '下载目录不能选数据目录、缓存目录本身，也不能选 accounts/audio/cover/meta/logs 等受保护目录或其上级目录。',
        settings: store.getSettings(),
      };
    }
    ensureWritableDir(destination);
    const moved = await downloads.moveManagedFiles(destination);
    try {
      store.setDownloadRoot(targetSetting);
    } catch (err) {
      await downloads.rollbackManagedFiles(moved.moved);
      throw err;
    }
    for (const id of moved.resumeIds) {
      try {
        downloads.resume(id);
      } catch {
        /* 目录已换好；个别任务恢复失败可手动继续 */
      }
    }
    logger.log(`download dir changed ${old} -> ${destination}`);
    broadcastFiles();
    return { ok: true, settings: store.getSettings() };
  } catch (err) {
    logger.log(`download dir change fail ${err && err.message}`);
    return {
      ok: false,
      error: err && err.message ? err.message : '更改下载目录失败',
      settings: store.getSettings(),
    };
  }
}

async function applyCacheDirectory(targetCustom) {
  const targetSetting = targetCustom || '';
  const targetRoot = targetSetting || store.dataDir;
  const oldRoot = store.cacheRoot;
  if (samePath(oldRoot, targetRoot)) {
    if ((store.settings.cacheDir || '') !== targetSetting) store.setCacheRoot(targetSetting);
    return { ok: true, settings: store.getSettings() };
  }
  // 自定义缓存目录安全校验：默认目录（dataDir）允许恢复；自定义目标不能与数据/下载目录互相包含，
  // 也不能选 accounts/audio/cover/meta/logs 等受保护目录。
  if (!samePath(targetRoot, store.dataDir)) {
    const protectedDirs = [
      path.join(store.dataDir, 'accounts'),
      path.join(store.dataDir, 'logs'),
      path.join(store.cacheRoot, 'accounts'),
      path.join(store.cacheRoot, 'audio'),
      path.join(store.cacheRoot, 'cover'),
      path.join(store.cacheRoot, 'meta'),
    ];
    const danger =
      sameOrInside(targetRoot, store.dataDir) ||
      sameOrInside(targetRoot, oldRoot) ||
      sameOrInside(oldRoot, targetRoot) ||
      sameOrInside(targetRoot, store.dirs.download) ||
      sameOrInside(store.dirs.download, targetRoot) ||
      protectedDirs.some((dir) => sameOrInside(dir, targetRoot));
    if (danger) {
      return {
        ok: false,
        error: '缓存目录不能与数据/下载目录互相包含，也不能选 accounts/audio/cover/meta/logs 等受保护目录。',
        settings: store.getSettings(),
      };
    }
  }
  let paused = false;
  try {
    ensureWritableDir(targetRoot);
    await metadata.pauseCoverQueueForMove();
    paused = true;
    await cacheManager.pauseForDirectoryChange();
    try {
      // 账号缓存只有 cover/meta 在 cacheRoot 下；chosen_lyrics.json 永远留在 dataDir/accounts/<key>。
      // 不能整个搬 accounts 目录：否则 chosen 会被搬离读取路径，且“恢复默认缓存目录”时同名 key 冲突必失败。
      await moveCacheDirectoryParts(oldRoot, targetRoot, '缓存文件');
      store.setCacheRoot(targetSetting);
    } catch (err) {
      // moveCacheDirectoryParts 内部已尝试回滚，这里只需上报失败。
      throw err;
    }
    logger.log(`cache dir changed ${oldRoot} -> ${targetRoot}`);
    broadcastFiles();
    broadcast(
      'covers:changed',
      store.library.map((song) => song.id),
    );
    return { ok: true, settings: store.getSettings() };
  } catch (err) {
    logger.log(`cache dir change fail ${err && err.message}`);
    return {
      ok: false,
      error: err && err.message ? err.message : '更改缓存目录失败',
      settings: store.getSettings(),
    };
  } finally {
    if (paused) metadata.resumeCoverQueue();
  }
}

async function clearCache(kind) {
  if (kind === 'lyrics') {
    for (const name of fs.readdirSync(store.dirs.meta)) {
      try {
        fs.rmSync(path.join(store.dirs.meta, name), { force: true });
      } catch {
        /* ignore */
      }
    }
    store.clearAllChosenLyrics();
    metadata.resetLyricMemory();
    broadcast('lyrics:cleared', {});
  } else if (kind === 'covers') {
    for (const name of fs.readdirSync(store.dirs.cover)) {
      try {
        fs.rmSync(path.join(store.dirs.cover, name), { force: true });
      } catch {
        /* ignore */
      }
    }
    metadata.resetCoverMemory();
    broadcast('covers:changed', store.library.map((song) => song.id));
  } else if (kind === 'audio') {
    await cacheManager.clearAll();
  } else if (kind === 'downloads') {
    await downloads.clearAll();
  } else if (kind === 'logs') {
    logger.clear();
  } else if (kind === 'web') {
    await session.defaultSession.clearCache();
    try {
      await cloudSession.clearCache();
    } catch {
      /* ignore */
    }
  } else if (kind === 'local') {
    await cacheManager.clearAll();
    await downloads.clearAll();
  }
  logger.log(`cache clear ${kind}`);
  broadcastFiles();
  return cacheInfo();
}

// ------------------------------------------------------------------ IPC
function registerIpc() {
  const handle = (channel, fn) => ipcMain.handle(channel, fn);
  let resizeState = null;
  let lyricMove = null;

  handle('app:info', () => ({
    version: APP_VERSION,
    name: '云音乐',
    platform: process.platform,
    arch: process.arch,
    dataDir: store.dataDir,
    downloadDir: store.dirs.download,
    logFile: logger.file,
    mediaBase: mediaServer.baseUrl,
    userData: app.getPath('userData'),
    isPackaged: app.isPackaged,
    demo: process.env.CLOUDMUSIC_DEMO === '1',
  }));
  handle('app:openDataDir', async () => {
    const err = await shell.openPath(store.dataDir);
    return { ok: !err, error: err || null };
  });
  handle('app:openDownloadDir', async () => {
    const err = await shell.openPath(store.dirs.download);
    return { ok: !err, error: err || null };
  });

  handle('auth:status', async () => {
    try {
      const loggedIn = await cloud.checkAuth();
      authKnown = loggedIn;
      return { loggedIn, known: true };
    } catch (err) {
      return {
        loggedIn: authKnown === true,
        known: authKnown !== null,
        offline: Boolean(err && err.network),
        error: err && err.message ? err.message : '网络不可用',
      };
    }
  });
  handle('auth:login', () => openLoginWindow());
  handle('auth:importCookies', (_, text) => importCookies(text));
  handle('auth:logout', () => logout());

  handle('settings:get', () => store.getSettings());
  handle('settings:set', (_, patch) => {
    const before = store.getSettings();
    const next = store.updateSettings(patch || {});
    if (Object.hasOwn(patch || {}, 'organize')) {
      if (next.organize) nameFixer.schedule(2500);
      else nameFixer.stop();
    }
    if (Object.hasOwn(patch || {}, 'floatVertical') && before.floatVertical !== next.floatVertical) {
      resizeLyricWindowForOrientation(Boolean(next.floatVertical), Boolean(before.floatVertical));
      sendLyricOptions();
    } else if (
      Object.hasOwn(patch || {}, 'floatFontScale') &&
      before.floatFontScale !== next.floatFontScale
    ) {
      sendLyricOptions();
    } else if (Object.hasOwn(patch || {}, 'lyricColor') && before.lyricColor !== next.lyricColor) {
      sendLyricOptions();
    }
    if (Object.hasOwn(patch || {}, 'floatVisible')) {
      if (before.floatVisible !== next.floatVisible) setLyricWindowVisible(next.floatVisible);
    }
    if (next.theme !== before.theme && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setBackgroundColor(darkNow() ? '#0B0B0F' : '#F4F5F7');
      scheduleWindowChrome(0);
    }
    if (before.cacheLimitMb !== next.cacheLimitMb) {
      try {
        cacheManager?.trim();
        broadcastFiles();
      } catch {
        /* ignore */
      }
      logger.log(`cache limit ${next.cacheLimitMb}MB`);
    }
    return store.getSettings();
  });

  handle('library:get', () => ({ songs: store.getLibrary(), scanning: scanner.running }));
  handle('library:scan', async () => {
    if (scanner.running) throw new Error('正在扫描中');
    nameFixer.stop();
    try {
      const result = await scanner.scan();
      nameFixer.schedule(2500);
      favoritesSync?.schedule(900);
      return result;
    } catch (err) {
      broadcast('scan:error', {
        message: err && err.message ? err.message : '扫描失败',
        authRequired: Boolean(err && err.authRequired),
      });
      throw err;
    }
  });
  handle('library:cancelScan', () => {
    scanner.cancel();
    return true;
  });
  handle('library:delete', async (_, songId) => {
    const song = store.deleteSong(songId);
    if (!song) throw new Error('歌曲不存在');
    try {
      await downloads.cancel(songId);
    } catch {
      /* ignore */
    }
    logger.log(`library delete ${song.name}`);
    favoritesSync?.noteLocalChange({ userAction: true });
    broadcastFiles();
    return { song, songs: store.getLibrary(), deleted: store.listDeleted() };
  });
  handle('library:listDeleted', () => store.listDeleted());
  handle('library:restoreDeleted', (_, record) => {
    const song = store.restoreDeleted(record);
    const library = store.getLibrary();
    logger.log(`library restore ${record && record.name}`);
    if (song) favoritesSync?.noteLocalChange({ userAction: true });
    broadcast('library:restored', { song, songs: library, deleted: store.listDeleted() });
    return { song, songs: library, deleted: store.listDeleted() };
  });
  handle('favorites:get', () => store.getFavorites());
  handle('favorites:toggle', (_, song) => {
    const res = store.toggleFavorite(song);
    favoritesSync?.noteLocalChange({ userAction: true });
    logger.log(`fav ${res.favorite ? '+' : '-'} ${song && song.name}`);
    return res;
  });
  handle('favorites:sync', () =>
    favoritesSync ? favoritesSync.requestManual() : { ok: false, message: '收藏同步尚未就绪' },
  );
  handle('favorites:syncState', () => (favoritesSync ? favoritesSync.status() : null));
  handle('recent:list', () => store.getRecent());
  handle('recent:add', (_, songId) => {
    const song = store.getSong(songId);
    if (!song) return { ok: false, items: store.getRecent() };
    return { ok: true, items: store.addRecent(song.id) };
  });
  handle('playback:get', () => store.getPlayback());
  handle('playback:save', (_, state) => store.savePlayback(state));
  // 页面关闭/退出时走同步 IPC，保证最后位置写入后渲染进程才销毁（普通关闭不丢进度）。
  ipcMain.on('playback:save-sync', (event, state) => {
    try {
      event.returnValue = store.savePlayback(state);
    } catch {
      event.returnValue = null;
    }
  });
  handle('files:state', () => fileState());
  handle('files:deleteLocal', async (_, songId) => {
    await cacheManager.deleteCached(songId);
    await downloads.deleteDownloaded(songId);
    logger.log(`delete local ${songId}`);
    broadcastFiles();
    return fileState();
  });

  handle('covers:prefetch', (_, ids) => {
    if (!Array.isArray(ids) || ids.length === 0) return true;
    const songs = [];
    for (const id of ids.slice(0, 500)) {
      const song = store.getSong(id);
      if (song) songs.push(song);
    }
    if (ids.length <= 3) {
      // 当前播放/刚搜索到的少量歌曲走“直通车”，不和后台的大队列抢时间。
      for (const song of songs) metadata.ensureCover(song).catch(() => {});
    } else {
      metadata.enqueueCoverPrefetch(songs, { front: false });
    }
    return true;
  });

  handle('downloads:list', () => downloads.listJobs());
  handle('downloads:start', (_, songId) => downloads.start(songId));
  handle('downloads:pause', (_, songId) => downloads.pause(songId));
  handle('downloads:resume', (_, songId) => downloads.resume(songId));
  handle('downloads:cancel', async (_, songId) => {
    await downloads.cancel(songId);
    return true;
  });
  handle('downloads:openFolder', async () => {
    const err = await shell.openPath(store.dirs.download);
    return { ok: !err, error: err || null };
  });

  handle('lyrics:get', async (_, songId, durationMs, force) => {
    const song = store.getSong(songId);
    if (!song) throw new Error('歌曲不存在');
    return metadata.getLyric(song, Number(durationMs) || 0, { force: Boolean(force) });
  });
  handle('lyrics:getCached', (_, songId) => {
    const song = store.getSong(songId);
    return song ? metadata.getCachedLyric(song) : null;
  });
  // 切歌瞬间的同步本地读取：点歌/自动下一首时把已缓存或已改过的歌词和歌一起渲染出来。
  ipcMain.on('lyrics:get-cached-sync', (event, songId) => {
    try {
      const song = store.getSong(songId);
      event.returnValue = song ? metadata.getCachedLyric(song) : null;
    } catch {
      event.returnValue = null;
    }
  });
  handle('lyrics:search', (_, title, artist, durationMs) =>
    metadata.searchLyrics(title, artist, Number(durationMs) || 0),
  );
  handle('lyrics:choose', (_, songId, lrc, source) => {
    const song = store.getSong(songId);
    if (!song) throw new Error('歌曲不存在');
    if (!lrc || !String(lrc).trim()) throw new Error('歌词为空');
    store.chooseLyric(song, String(lrc), source || '自定义');
    logger.log(`lyrics chosen ${song.name} src=${source || '自定义'}`);
    return { lrc: String(lrc), source: source || '自定义', chosen: true };
  });
  handle('lyrics:clearChosen', (_, songId) => {
    const song = store.getSong(songId);
    if (!song) throw new Error('歌曲不存在');
    store.clearChosenLyric(song);
    return { ok: true };
  });

  handle('cache:info', () => cacheInfo());
  handle('cache:clear', (_, kind) => clearCache(kind));
  handle('cache:auto', (_, songId) => {
    cacheManager.autoCache(songId);
    return true;
  });
  handle('storage:chooseDownloadDir', async () => {
    const picked = await pickDirectory('选择下载文件夹', store.dirs.download, 'CloudMusicDownloads');
    if (!picked) return { ok: true, canceled: true, settings: store.getSettings() };
    return applyDownloadDirectory(picked);
  });
  handle('storage:resetDownloadDir', () => applyDownloadDirectory(''));
  handle('storage:chooseCacheDir', async () => {
    const picked = await pickDirectory('选择缓存文件夹', store.cacheRoot, 'CloudMusicCache');
    if (!picked) return { ok: true, canceled: true, settings: store.getSettings() };
    return applyCacheDirectory(picked);
  });
  handle('storage:resetCacheDir', () => applyCacheDirectory(''));

  handle('player:nowPlaying', (_, state) => {
    if (!state || typeof state !== 'object') return true;
    if (state.songId != null) {
      cacheManager.setCurrentSong(state.songId, { local: state.local !== false });
    }
    trayState = {
      title: typeof state.title === 'string' ? state.title : trayState.title,
      artist: typeof state.artist === 'string' ? state.artist : trayState.artist,
      playing: Boolean(state.playing),
    };
    if (tray) {
      const label = trayState.title
        ? `${trayState.title}${trayState.artist ? ` - ${trayState.artist}` : ''}${trayState.playing ? '' : '（已暂停）'}`
        : '云音乐';
      try {
        tray.setToolTip(label.slice(0, 120));
      } catch {
        /* ignore */
      }
    }
    return true;
  });
  handle('player:prefetch', async (_, songId) => {
    if (!songId) return false;
    try {
      await cloud.resolveSong(String(songId), { force: false });
      return true;
    } catch {
      return false;
    }
  });
  handle('log:add', (_, message) => {
    if (typeof message === 'string' && message.trim()) logger.log(message.slice(0, 600));
    return true;
  });

  handle('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
    return true;
  });
  handle('window:toggleMaximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });
  handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
    return true;
  });
  handle('window:isMaximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return Boolean(win && win.isMaximized());
  });
  ipcMain.on('window:resize-start', (event, direction, screenX, screenY) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win.isMaximized()) return;
    const dir = String(direction || '');
    if (!['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].includes(dir)) return;
    const [minWidth, minHeight] = win.getMinimumSize();
    resizeState = {
      win,
      senderId: event.sender.id,
      direction: dir,
      startX: Number(screenX) || 0,
      startY: Number(screenY) || 0,
      startBounds: win.getBounds(),
      minWidth: Math.max(120, minWidth || 0),
      minHeight: Math.max(80, minHeight || 0),
    };
  });
  ipcMain.on('window:resize-move', (event, screenX, screenY) => {
    const session = resizeState;
    if (!session || session.senderId !== event.sender.id) return;
    const win = session.win;
    if (!win || win.isDestroyed()) {
      resizeState = null;
      return;
    }
    const dx = (Number(screenX) || 0) - session.startX;
    const dy = (Number(screenY) || 0) - session.startY;
    const start = session.startBounds;
    const dir = session.direction;
    let x = start.x;
    let y = start.y;
    let width = start.width;
    let height = start.height;
    if (dir.includes('e')) width = Math.max(session.minWidth, start.width + dx);
    if (dir.includes('w')) {
      const right = start.x + start.width;
      width = Math.max(session.minWidth, start.width - dx);
      x = right - width;
    }
    if (dir.includes('s')) height = Math.max(session.minHeight, start.height + dy);
    if (dir.includes('n')) {
      const bottom = start.y + start.height;
      height = Math.max(session.minHeight, start.height - dy);
      y = bottom - height;
    }
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
  });
  ipcMain.on('window:resize-end', (event) => {
    if (resizeState && resizeState.senderId === event.sender.id) {
      if (resizeState.win === lyricWindow && lyricWindow && !lyricWindow.isDestroyed()) {
        try {
          lyricBoundsMemory[lyricOrientationKey(Boolean(store.settings.floatVertical))] =
            lyricWindow.getBounds();
        } catch {
          /* ignore */
        }
      }
      resizeState = null;
    }
  });
  // 桌面歌词自定义拖动：按下拖动才移动窗口，未移动的点击用于展开/收起背景面板。
  ipcMain.on('lyrics-window:move-start', (event, screenX, screenY) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win !== lyricWindow) return;
    lyricMove = {
      win,
      senderId: event.sender.id,
      startX: Number(screenX) || 0,
      startY: Number(screenY) || 0,
      bounds: win.getBounds(),
    };
    resizeState = null;
  });
  ipcMain.on('lyrics-window:move-move', (event, screenX, screenY) => {
    const session = lyricMove;
    if (!session || session.senderId !== event.sender.id) return;
    if (!session.win || session.win.isDestroyed()) {
      lyricMove = null;
      return;
    }
    const dx = (Number(screenX) || 0) - session.startX;
    const dy = (Number(screenY) || 0) - session.startY;
    session.win.setBounds({
      x: Math.round(session.bounds.x + dx),
      y: Math.round(session.bounds.y + dy),
      width: session.bounds.width,
      height: session.bounds.height,
    });
  });
  ipcMain.on('lyrics-window:move-end', (event) => {
    if (!lyricMove || lyricMove.senderId !== event.sender.id) return;
    if (lyricWindow && lyricMove.win === lyricWindow && !lyricWindow.isDestroyed()) {
      try {
        lyricBoundsMemory[lyricOrientationKey(Boolean(store.settings.floatVertical))] =
          lyricWindow.getBounds();
      } catch {
        /* ignore */
      }
    }
    lyricMove = null;
  });

  handle('desktopLyrics:setVisible', (_, visible) => setLyricWindowVisible(visible));
  handle('desktopLyrics:update', (_, payload) => {
    if (!payload || typeof payload !== 'object') return false;
    lyricPayload = {
      current: String(payload.current || ''),
      next: String(payload.next || ''),
      progress: Math.min(1, Math.max(0, Number(payload.progress) || 0)),
      color: normalizeLyricColor(payload.color),
      twoLines: Boolean(payload.twoLines),
      vertical: Boolean(payload.vertical),
      fontScale: normalizeFloatFontScale(store.settings.floatFontScale),
      palette: LYRIC_COLORS,
      playing: Boolean(payload.playing),
      advancing: Boolean(payload.advancing),
      spanMs: Math.max(0, Number(payload.spanMs) || 0),
      title: String(payload.title || ''),
      active: Boolean(payload.active),
    };
    if (lyricWindow && !lyricWindow.isDestroyed()) {
      lyricWindow.webContents.send('lyric:update', lyricPayload);
    }
    return true;
  });
  handle('desktopLyrics:setOptions', (_, payload) => {
    const before = store.getSettings();
    const patch = {};
    if (payload && typeof payload.vertical === 'boolean') patch.floatVertical = payload.vertical;
    if (payload && typeof payload.color === 'string') {
      patch.lyricColor = normalizeLyricColor(payload.color, before.lyricColor);
    }
    if (payload && payload.fontScale != null) {
      patch.floatFontScale = normalizeFloatFontScale(payload.fontScale, before.floatFontScale);
    }
    if (Object.keys(patch).length === 0) {
      return {
        vertical: Boolean(before.floatVertical),
        color: before.lyricColor,
        fontScale: normalizeFloatFontScale(before.floatFontScale),
        palette: LYRIC_COLORS,
      };
    }
    const next = store.updateSettings(patch);
    if (before.floatVertical !== next.floatVertical) {
      resizeLyricWindowForOrientation(Boolean(next.floatVertical), Boolean(before.floatVertical));
      sendLyricOptions();
    } else if (
      before.lyricColor !== next.lyricColor ||
      before.floatFontScale !== next.floatFontScale
    ) {
      sendLyricOptions();
    }
    logger.log(
      `desktop lyrics options vertical=${Boolean(next.floatVertical)} color=${next.lyricColor} font=${next.floatFontScale}`,
    );
    return {
      vertical: Boolean(next.floatVertical),
      color: next.lyricColor,
      fontScale: normalizeFloatFontScale(next.floatFontScale),
      palette: LYRIC_COLORS,
    };
  });
  handle('desktopLyrics:control', (_, command) => {
    const cmd = String(command || '');
    if (!['prev', 'next', 'toggle'].includes(cmd)) return false;
    // 浮窗上的 上一首/暂停/下一首 复用托盘到主窗口的播放控制通道。
    broadcast('tray:command', cmd);
    logger.log(`desktop lyrics control ${cmd}`);
    return true;
  });
  handle('desktopLyrics:setMouseThrough', (event, through) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed() || win !== lyricWindow) return false;
    try {
      win.setIgnoreMouseEvents(Boolean(through), { forward: true });
      logger.verbose(`desktop lyrics mouse through=${Boolean(through)}`);
    } catch {
      return false;
    }
    return true;
  });
  ipcMain.on('lyrics-window:close', () => {
    if (lyricWindow && !lyricWindow.isDestroyed()) lyricWindow.close();
  });
}
