/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import path from 'node:path';
import { cleanName, isAudioName, songKey } from '../shared/naming.js';
import {
  DEFAULT_LYRIC_COLOR,
  FLOAT_FONT_SCALE_DEFAULT,
  normalizeFloatFontScale,
  normalizeLyricColor,
} from '../shared/lyricColors.js';
import {
  DEFAULT_SHORTCUT_SETTINGS,
  LEGACY_SHORTCUT_DEFAULTS,
  SHORTCUT_ACTIONS,
  SHORTCUT_DEFAULTS_VERSION,
  SHORTCUT_SETTING_KEYS,
  normalizeShortcut,
} from '../shared/shortcuts.js';
import { normalizeQueueIds } from '../shared/playQueue.js';
import {
  favoriteAddedAt,
  favoriteItemKey,
  normalizeFavoriteRemoved,
} from './favoritesSync.js';

const MIN_SONG = 2 * 1024 * 1024;
const MAX_SONG = 150 * 1024 * 1024;
/** 三端统一：歌词时间偏移按歌曲保存，范围 ±30 秒。 */
export const LYRIC_OFFSET_LIMIT = 30000;

function clampLyricOffset(value) {
  const n = Math.round(Number(value) || 0);
  return Math.max(-LYRIC_OFFSET_LIMIT, Math.min(LYRIC_OFFSET_LIMIT, n));
}

export const DEFAULT_SETTINGS = {
  theme: 'dark',
  organize: true,
  mergeSameName: true,
  syncToast: true,
  preload: true,
  cacheLimitMb: 120,
  diag: true,
  diagVerbose: false,
  closeToTray: false,
  autoLaunch: false,
  startMinimized: false,
  globalShortcutsEnabled: true,
  shortcutDefaultsVersion: SHORTCUT_DEFAULTS_VERSION,
  ...DEFAULT_SHORTCUT_SETTINGS,
  lyricOffsetMs: 0,
  lyricColor: DEFAULT_LYRIC_COLOR,
  floatTwoLines: true,
  floatVertical: false,
  floatFontScale: FLOAT_FONT_SCALE_DEFAULT,
  floatVisible: false,
  sortMode: 0,
  tab: 'local',
  volume: 0.8,
  downloadDir: '',
  cacheDir: '',
};

const SETTING_KEYS = new Set(Object.keys(DEFAULT_SETTINGS));

function safeId(id) {
  return String(id == null ? '' : id).replace(/[^A-Za-z0-9_.-]/g, '_');
}

/** 账号缓存目录 key：天翼沿用稳定账号标识的 16 位 hex；移动必须带 mcloud_ 前缀，两 provider 互不相交。 */
function normalizeAccountKey(value) {
  const key = String(value == null ? '' : value).trim().toLowerCase();
  return /^(?:[0-9a-f]{16}|mcloud_[0-9a-f]{16})$/.test(key) ? key : 'guest';
}

function normalizeSong(item) {
  if (!item || typeof item !== 'object') return null;
  const id = item.id == null ? '' : String(item.id);
  const name = typeof item.name === 'string' ? item.name : '';
  const size = Number(item.size) || 0;
  if (!id || !name) return null;
  const song = { id, name, size };
  if (Number.isFinite(Number(item.addedAt)) && Number(item.addedAt) > 0) {
    song.addedAt = Number(item.addedAt);
  }
  if (typeof item.artist === 'string' && item.artist) song.artist = item.artist;
  if (typeof item.title === 'string' && item.title) song.title = item.title;
  return song;
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  let fd = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, file);
  } catch (err) {
    try {
      if (fd != null) fs.closeSync(fd);
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    // 不直接覆盖旧文件：临时文件写入/fsync/rename 任一步失败都保留最后一次成功版本。
    throw err;
  }
}

/** 播放进度用：写临时文件后 fsync，再原子替换；断电时尽量保留最后一次进度。 */
function writeAtomicDurable(file, text) {
  writeAtomic(file, text);
}

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filesDir = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    this.settings = this.#loadSettings();
    this.library = [];
    this.favoriteItems = [];
    /** 同步标准 v2：取消收藏墓碑（favoriteRemoved），与 favorites.json 一起持久化。 */
    this.favoriteRemoved = [];
    this.deletedKeys = new Set();
    this.deletedRecords = [];
    /** 9.9.8：已恢复墓碑（restoredAt），deleted[] 云同步用 */
    this.deletedRestored = [];
    this.nameFixMap = new Map();
    this.nameChecked = new Set();
    this.nameChecksPending = 0;
    this.liveSongs = new Map();
    this.chosenLyrics = {};
    /** 设备级（不跟账号）的下载/本地音乐歌词；换号、退出都不清。 */
    this.localLyrics = {};
    /** 账号级按歌曲保存的歌词偏移（毫秒；不再使用全局 settings.lyricOffsetMs） */
    this.lyricOffsets = {};
    /** 设置里独立“扫描本地音乐”得到的本机音频索引；与云盘曲库无关。 */
    this.localMusic = { folder: '', scannedAt: 0, entries: [] };
    /** 在线音乐源（用户自行添加；公开版不预置任何连接），含可选 Token；只保存在本机。 */
    this.onlineConfig = this.#loadOnlineConfig();
    /** 由主进程注入：下载索引里的歌曲（不在当前账号曲库时 getSong 仍可命中）。 */
    this.extraSongProvider = null;
    this.playback = {};
    this.recent = [];
    // 账号分目录缓存：标题/歌词/自定义歌词按稳定账号 key 隔离；guest 表示退出/未知账号。
    this.accountLabel = '';
    this.legacyOwnerConfirmed = false;
    this.guestLegacyFallback = false;
    this.accountKey = this.#initialAccountKey();
    try {
      if (this.accountKey === 'guest' && !this.legacyOwnerConfirmed) {
        const legacyRoot = this.settings.cacheDir ? path.resolve(this.settings.cacheDir) : this.dataDir;
        // 还没有任何 owner 证据（旧版升级且当时未登录）：只读回退旧全局缓存，不把它搬给未来首个登录账号。
        this.guestLegacyFallback =
          fs.existsSync(path.join(this.dataDir, 'chosen_lyrics.json')) ||
          this.#dirHasEntries(path.join(legacyRoot, 'cover')) ||
          this.#dirHasEntries(path.join(legacyRoot, 'meta'));
      }
    } catch {
      this.guestLegacyFallback = false;
    }
    this.accountDataDir = path.join(this.dataDir, 'accounts', this.accountKey);
    try {
      this.#applyDirs();
    } catch {
      // 自定义目录所在盘符被移除/无权限时回退默认目录，保证还能启动。
      this.settings.cacheDir = '';
      this.settings.downloadDir = '';
      this.#writeJson('settings.json', this.settings);
      this.#applyDirs();
    }
    try {
      if (this.legacyOwnerConfirmed && this.accountKey !== 'guest') {
        this.#migrateLegacyAccountCaches();
      }
    } catch {
      /* ignore：迁移失败时保留旧全局目录，原逻辑仍可用 */
    }

    this.#loadFavorites();
    this.#loadDeleted();
    this.#loadDeletedRestored();
    this.#loadNameFix();
    this.#loadChosenLyrics();
    this.#loadLyricOffsets();
    this.#loadLocalLyrics();
    this.#loadLocalMusic();
    this.#loadPlayback();
    this.#loadRecent();
    this.loadLibrary();
  }

  pathOf(name) {
    return path.join(this.dataDir, name);
  }

  safeId(id) {
    return safeId(id);
  }

  #readJson(name, fallback) {
    try {
      const file = this.pathOf(name);
      if (!fs.existsSync(file)) return fallback;
      const text = fs.readFileSync(file, 'utf8');
      if (!text.trim()) return fallback;
      return JSON.parse(text);
    } catch {
      return fallback;
    }
  }

  #writeJson(name, value) {
    writeAtomic(this.pathOf(name), JSON.stringify(value));
  }

  #initialAccountKey() {
    try {
      const context = this.#readJson('account-context.json', null);
      if (context && typeof context === 'object' && typeof context.key === 'string') {
        this.accountLabel = typeof context.label === 'string' ? context.label : '';
        const key = normalizeAccountKey(context.key);
        this.legacyOwnerConfirmed = key !== 'guest';
        return key;
      }
    } catch {
      /* ignore */
    }
    // 首次升级：还没有 account-context.json 时沿用 v2 收藏同步已记录的 owner，
    // 以便在首次启动就把旧全局 cover/meta/chosen 迁到当前账号目录。
    try {
      const sync = this.#readJson('favorites-sync.json', null);
      if (sync && typeof sync.owner === 'string' && /^[0-9a-f]{16}$/i.test(sync.owner)) {
        this.legacyOwnerConfirmed = true;
        return sync.owner.toLowerCase();
      }
    } catch {
      /* ignore */
    }
    return 'guest';
  }

  getAccountKey() {
    return this.accountKey || 'guest';
  }

  #chosenLyricsPath() {
    return path.join(this.accountDataDir, 'chosen_lyrics.json');
  }

  #dirHasEntries(dir) {
    try {
      return fs.readdirSync(dir).length > 0;
    } catch {
      return false;
    }
  }

  #moveDirContents(from, to) {
    let moved = 0;
    if (!fs.existsSync(from)) return 0;
    try {
      fs.mkdirSync(to, { recursive: true });
    } catch {
      return 0;
    }
    let names = [];
    try {
      names = fs.readdirSync(from);
    } catch {
      return 0;
    }
    for (const name of names) {
      const src = path.join(from, name);
      const dst = path.join(to, name);
      if (fs.existsSync(dst)) continue;
      try {
        fs.renameSync(src, dst);
        moved += 1;
      } catch {
        try {
          fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: false });
          fs.rmSync(src, { recursive: true, force: true });
          moved += 1;
        } catch {
          /* 单个文件迁移失败不影响其它文件 */
        }
      }
    }
    return moved;
  }

  /**
   * 旧全局 data/cover、data/meta、data/chosen_lyrics.json 只在“首次得知 owner 且目标账号目录为空”
   * 时迁入当前 owner 一次；之后 guest/其它 owner 都不会再搬旧目录（已搬空）。
   */
  #migrateLegacyAccountCaches() {
    if (!this.accountKey || this.accountKey === 'guest') return 0;
    const chosenTarget = this.#chosenLyricsPath();
    const markerFile = path.join(this.dataDir, 'accounts', '.legacy-import.json');
    let marker = null;
    try {
      marker = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    } catch {
      marker = null;
    }
    if (marker && marker.ownerKey && marker.ownerKey !== this.accountKey) {
      // 旧全局缓存已经归另一个账号所有，绝不能再搬给当前账号。
      return 0;
    }
    if (marker && marker.ownerKey === this.accountKey && marker.done) return 0;
    if (!marker) {
      const targetHasEntries =
        this.#dirHasEntries(this.dirs.cover) || this.#dirHasEntries(this.dirs.meta) || fs.existsSync(chosenTarget);
      if (targetHasEntries) return 0; // 不能用“另外的账号目录为空”来推断旧缓存属于谁
    }
    const legacyCover = path.join(this.cacheRoot, 'cover');
    const legacyMeta = path.join(this.cacheRoot, 'meta');
    const legacyChosen = path.join(this.dataDir, 'chosen_lyrics.json');
    const hasLegacy =
      this.#dirHasEntries(legacyCover) || this.#dirHasEntries(legacyMeta) || fs.existsSync(legacyChosen);
    if (!hasLegacy) {
      if (!marker) {
        try {
          fs.mkdirSync(path.dirname(markerFile), { recursive: true });
          fs.writeFileSync(markerFile, JSON.stringify({ ownerKey: this.accountKey, done: true, moved: 0, at: Date.now() }));
        } catch {
          /* ignore */
        }
      }
      return 0;
    }
    // 先写归属标记（done=false）；中途崩溃/断电后同 owner 下次可继续搬，其它 owner 不能认领。
    try {
      fs.mkdirSync(path.dirname(markerFile), { recursive: true });
      fs.writeFileSync(
        markerFile,
        JSON.stringify({ ownerKey: this.accountKey, done: false, startedAt: marker?.startedAt || Date.now() }),
      );
    } catch {
      /* ignore */
    }
    let moved = 0;
    moved += this.#moveDirContents(legacyCover, this.dirs.cover);
    moved += this.#moveDirContents(legacyMeta, this.dirs.meta);
    if (fs.existsSync(legacyChosen) && !fs.existsSync(chosenTarget)) {
      try {
        fs.mkdirSync(path.dirname(chosenTarget), { recursive: true });
        fs.renameSync(legacyChosen, chosenTarget);
        moved += 1;
      } catch {
        try {
          fs.copyFileSync(legacyChosen, chosenTarget);
          fs.rmSync(legacyChosen, { force: true });
          moved += 1;
        } catch {
          /* ignore */
        }
      }
    }
    try {
      fs.writeFileSync(
        markerFile,
        JSON.stringify({ ownerKey: this.accountKey, done: true, moved, at: Date.now() }),
      );
    } catch {
      /* ignore */
    }
    return moved;
  }

  /**
   * 切换当前登录账号的缓存目录（不删除旧账号目录）。
   * owner 传 '' 表示退出登录/未知（guest）。返回 changed/previous/migrated 供主进程刷新内存缓存。
   */
  setAccountOwner(owner, { label = '' } = {}) {
    const next = normalizeAccountKey(owner);
    const previous = this.getAccountKey();
    if (next === previous) {
      const nextLabel = label == null ? '' : String(label);
      if (nextLabel && nextLabel !== this.accountLabel) {
        this.accountLabel = nextLabel;
        try {
          this.#writeJson('account-context.json', {
            key: next,
            label: this.accountLabel,
            updatedAt: Date.now(),
          });
        } catch {
          /* ignore */
        }
      }
      return { changed: false, key: next, previous, migrated: 0 };
    }
    // 先把当前账号的曲库落盘（账号快照 + 全局镜像），再切换账号。
    const previousLibrary = this.library.slice();
    try {
      this.saveLibrary();
    } catch {
      /* ignore */
    }
    this.accountKey = next;
    this.accountLabel = label == null ? '' : String(label);
    this.guestLegacyFallback = false;
    try {
      this.#writeJson('account-context.json', {
        key: next,
        label: this.accountLabel,
        updatedAt: Date.now(),
      });
    } catch {
      /* ignore */
    }
    this.#applyDirs();
    // 注意：旧全局缓存只在启动时已有 owner 证据（favorites-sync owner / 非 guest account-context）
    // 的情况下迁移；运行中首次识别 owner 或换号绝不认领旧全局缓存（见 #migrateLegacyAccountCaches）。
    const migrated = 0;
    this.#loadChosenLyrics();
    this.#loadLyricOffsets();
    // 云盘曲库跟账号：换号/退出加载各自快照；guest 没有云盘曲库。
    // 首次登录且之前是 guest/旧版全局曲库时，把旧曲库交给首个账号（升级迁移）。
    try {
      const accountPath = this.#accountLibraryPath();
      if (next === 'guest') {
        this.library = [];
        this.saveLibrary();
      } else if (accountPath && fs.existsSync(accountPath)) {
        this.loadLibrary({ fallbackGlobal: false });
      } else if (previous === 'guest' && previousLibrary.length > 0) {
        this.library = previousLibrary;
        this.saveLibrary();
      } else {
        this.library = [];
        this.saveLibrary();
      }
    } catch {
      this.library = [];
    }
    try {
      // PC 的 lyricOffsetMs 是全局临时偏移，不按账号保存；换号/退出归零。
      this.updateSettings({ lyricOffsetMs: 0 });
    } catch {
      /* ignore */
    }
    return { changed: true, key: next, previous, migrated };
  }

  #loadSettings() {
    const merged = { ...DEFAULT_SETTINGS };
    const saved = this.#readJson('settings.json', {});
    let migratedShortcuts = false;
    if (saved && typeof saved === 'object') {
      for (const key of SETTING_KEYS) {
        if (Object.hasOwn(saved, key)) merged[key] = saved[key];
      }
      if (saved.shortcutDefaultsVersion !== SHORTCUT_DEFAULTS_VERSION) {
        for (const action of SHORTCUT_ACTIONS) {
          const legacy = LEGACY_SHORTCUT_DEFAULTS[action.settingKey];
          if (legacy && saved[action.settingKey] === legacy) {
            merged[action.settingKey] = action.defaultAccelerator;
          }
        }
        merged.shortcutDefaultsVersion = SHORTCUT_DEFAULTS_VERSION;
        migratedShortcuts = true;
      }
    }
    if (!['dark', 'light', 'system'].includes(merged.theme)) merged.theme = 'dark';
    if (!['local', 'favorites', 'recent', 'localmusic', 'downloaded'].includes(merged.tab)) {
      merged.tab = 'local';
    }
    merged.volume = Math.min(1, Math.max(0, Number(merged.volume) || 0));
    merged.cacheLimitMb = Math.min(
      4096,
      Math.max(10, Math.round(Number(merged.cacheLimitMb) || 120)),
    );
    merged.sortMode = Math.min(4, Math.max(0, Number(merged.sortMode) || 0));
    merged.floatVertical = merged.floatVertical === true;
    merged.autoLaunch = merged.autoLaunch === true;
    merged.startMinimized = merged.startMinimized === true;
    merged.globalShortcutsEnabled = merged.globalShortcutsEnabled !== false;
    for (const action of SHORTCUT_ACTIONS) {
      merged[action.settingKey] = normalizeShortcut(
        merged[action.settingKey],
        action.defaultAccelerator,
      );
    }
    merged.lyricColor = normalizeLyricColor(merged.lyricColor);
    merged.floatFontScale = normalizeFloatFontScale(merged.floatFontScale, FLOAT_FONT_SCALE_DEFAULT);
    merged.lyricOffsetMs = Number.isFinite(Number(merged.lyricOffsetMs))
      ? Math.trunc(Number(merged.lyricOffsetMs))
      : 0;
    merged.cacheDir = typeof merged.cacheDir === 'string' ? merged.cacheDir.trim() : '';
    merged.downloadDir = typeof merged.downloadDir === 'string' ? merged.downloadDir.trim() : '';
    if (migratedShortcuts) {
      try {
        this.#writeJson('settings.json', merged);
      } catch {
        /* ignore */
      }
    }
    return merged;
  }

  #applyDirs() {
    this.cacheRoot = this.settings.cacheDir ? path.resolve(this.settings.cacheDir) : this.dataDir;
    const downloadRoot = this.settings.downloadDir
      ? path.resolve(this.settings.downloadDir)
      : path.join(this.dataDir, 'download');
    const accountKey = this.accountKey || 'guest';
    this.accountDataDir = path.join(this.dataDir, 'accounts', accountKey);
    const accountCacheDir = path.join(this.cacheRoot, 'accounts', accountKey);
    if (accountKey === 'guest' && this.guestLegacyFallback) {
      // 没有任何 owner 证据时只读回退旧全局缓存（不搬迁、不认领）；首次登录不会把旧缓存搬给新账号。
      this.accountDataDir = this.dataDir;
      this.dirs = {
        cover: path.join(this.cacheRoot, 'cover'),
        meta: path.join(this.cacheRoot, 'meta'),
        audio: path.join(this.cacheRoot, 'audio'),
        download: downloadRoot,
        logs: path.join(this.dataDir, 'logs'),
      };
    } else {
      this.dirs = {
        cover: path.join(accountCacheDir, 'cover'),
        meta: path.join(accountCacheDir, 'meta'),
        audio: path.join(this.cacheRoot, 'audio'),
        download: downloadRoot,
        logs: path.join(this.dataDir, 'logs'),
      };
    }
    for (const dir of Object.values(this.dirs)) fs.mkdirSync(dir, { recursive: true });
    fs.mkdirSync(this.accountDataDir, { recursive: true });
  }

  /** 由主进程在完成文件迁移后调用；传入空字符串恢复默认。 */
  setCacheRoot(customRoot) {
    this.settings.cacheDir = customRoot ? path.resolve(customRoot) : '';
    this.#writeJson('settings.json', this.settings);
    this.#applyDirs();
  }

  /** 由主进程在完成文件迁移后调用；传入空字符串恢复默认。 */
  setDownloadRoot(customRoot) {
    this.settings.downloadDir = customRoot ? path.resolve(customRoot) : '';
    this.#writeJson('settings.json', this.settings);
    this.#applyDirs();
  }

  getStoragePaths() {
    return {
      cacheDir: this.cacheRoot,
      cacheDirCustom: Boolean(this.settings.cacheDir),
      defaultCacheDir: this.dataDir,
      downloadDir: this.dirs.download,
      downloadDirCustom: Boolean(this.settings.downloadDir),
      defaultDownloadDir: path.join(this.dataDir, 'download'),
    };
  }

  getSettings() {
    return { ...this.settings };
  }

  updateSettings(patch) {
    if (!patch || typeof patch !== 'object') return this.getSettings();
    for (const [key, value] of Object.entries(patch)) {
      if (!SETTING_KEYS.has(key)) continue;
      // 下载/缓存目录必须走专门接口（要先迁移文件、更新各管理器），不能直接改字符串。
      if (key === 'cacheDir' || key === 'downloadDir') continue;
      if (key === 'lyricOffsetMs') {
        this.settings[key] = Math.trunc(Number(value) || 0);
      } else if (key === 'sortMode') {
        this.settings[key] = Math.min(4, Math.max(0, Number(value) || 0));
      } else if (key === 'volume') {
        this.settings[key] = Math.min(1, Math.max(0, Number(value) || 0));
      } else if (key === 'cacheLimitMb') {
        const mb = Math.round(Number(value));
        this.settings[key] = Number.isFinite(mb)
          ? Math.min(4096, Math.max(10, mb))
          : this.settings.cacheLimitMb;
      } else if (key === 'lyricColor') {
        this.settings[key] = normalizeLyricColor(value, this.settings.lyricColor);
      } else if (key === 'floatFontScale') {
        this.settings[key] = normalizeFloatFontScale(value, this.settings.floatFontScale);
      } else if (SHORTCUT_SETTING_KEYS.includes(key)) {
        const action = SHORTCUT_ACTIONS.find((item) => item.settingKey === key);
        this.settings[key] = normalizeShortcut(value, action ? action.defaultAccelerator : '');
      } else if (typeof DEFAULT_SETTINGS[key] === 'boolean') {
        this.settings[key] = Boolean(value);
      } else {
        this.settings[key] = value;
      }
    }
    this.#writeJson('settings.json', this.settings);
    return this.getSettings();
  }

  // ------------------------------------------- device-level lyrics / local music
  #loadLocalLyrics() {
    const raw = this.#readJson('local-lyrics.json', {});
    this.localLyrics = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  #saveLocalLyrics() {
    this.#writeJson('local-lyrics.json', this.localLyrics);
  }

  /** 设备本地歌词（下载歌曲 / 扫描的本地音乐），不跟账号；换号后仍可用。 */
  getLocalLyric(songOrId) {
    const id = songOrId && typeof songOrId === 'object' ? String(songOrId.id || '') : String(songOrId || '');
    if (!id) return null;
    const entry = this.localLyrics[id];
    return entry && typeof entry === 'object' ? { ...entry } : null;
  }

  getLocalLyricIds() {
    return Object.keys(this.localLyrics).filter((id) => Boolean(this.localLyrics[id]?.lrc));
  }

  saveLocalLyric(songOrId, patch = {}) {
    const id = songOrId && typeof songOrId === 'object' ? String(songOrId.id || '') : String(songOrId || '');
    if (!id) return null;
    const existing = this.localLyrics[id] && typeof this.localLyrics[id] === 'object' ? this.localLyrics[id] : {};
    const next = { ...existing, ...patch, id, updatedAt: Date.now() };
    if (typeof next.lrc === 'string' && !next.lrc.trim()) delete next.lrc;
    if (typeof next.offsetMs !== 'undefined') {
      next.offsetMs = clampLyricOffset(next.offsetMs);
    }
    const hadExisting = Object.hasOwn(this.localLyrics, id);
    const previous = existing && Object.keys(existing).length ? { ...existing } : null;
    this.localLyrics[id] = next;
    try {
      this.#saveLocalLyrics();
    } catch (err) {
      // 写盘失败回滚内存，避免界面显示成功但重启后丢失。
      if (hadExisting && previous) this.localLyrics[id] = previous;
      else delete this.localLyrics[id];
      throw err;
    }
    return { ...next };
  }

  removeLocalLyric(songOrId) {
    const id = songOrId && typeof songOrId === 'object' ? String(songOrId.id || '') : String(songOrId || '');
    if (!id || !Object.hasOwn(this.localLyrics, id)) return false;
    const previous = { ...this.localLyrics[id] };
    delete this.localLyrics[id];
    try {
      this.#saveLocalLyrics();
    } catch (err) {
      this.localLyrics[id] = previous;
      throw err;
    }
    return true;
  }

  setLocalLyricOffset(songOrId, offsetMs) {
    return this.saveLocalLyric(songOrId, {
      offsetMs: clampLyricOffset(offsetMs),
    });
  }

  #loadLocalMusic() {
    try {
      const raw = this.#readJson('local-music.json', null);
      const entries = Array.isArray(raw?.entries) ? raw.entries : [];
      this.localMusic = {
        folder: typeof raw?.folder === 'string' ? raw.folder : '',
        scannedAt: Number(raw?.scannedAt) || 0,
        entries: entries
          .filter((entry) => entry && entry.id && entry.name && entry.path)
          .map((entry) => ({
            id: String(entry.id),
            name: String(entry.name),
            size: Number(entry.size) || 0,
            path: String(entry.path),
            mtimeMs: Number(entry.mtimeMs) || 0,
          })),
      };
    } catch {
      this.localMusic = { folder: '', scannedAt: 0, entries: [] };
    }
  }

  #saveLocalMusic() {
    this.#writeJson('local-music.json', this.localMusic);
  }

  #localMusicEntries() {
    return this.localMusic.entries.filter((entry) => {
      try {
        return Boolean(entry.path && fs.existsSync(entry.path));
      } catch {
        return false;
      }
    });
  }

  /** 渲染进程/设置页用：不带本机绝对路径。 */
  getLocalMusicState() {
    const entries = this.#localMusicEntries();
    return {
      folder: this.localMusic.folder || '',
      scannedAt: Number(this.localMusic.scannedAt) || 0,
      songs: entries.map(({ id, name, size, mtimeMs }) => ({ id, name, size, mtimeMs })),
      totalBytes: entries.reduce((sum, entry) => sum + (Number(entry.size) || 0), 0),
    };
  }

  setLocalMusic(folder, entries) {
    this.localMusic = {
      folder: String(folder || ''),
      scannedAt: Date.now(),
      entries: (Array.isArray(entries) ? entries : [])
        .filter((entry) => entry && entry.id && entry.name && entry.path)
        .map((entry) => ({
          id: String(entry.id),
          name: String(entry.name),
          size: Number(entry.size) || 0,
          path: String(entry.path),
          mtimeMs: Number(entry.mtimeMs) || 0,
        })),
    };
    this.#saveLocalMusic();
    return this.getLocalMusicState();
  }

  clearLocalMusic() {
    this.localMusic = { folder: '', scannedAt: 0, entries: [] };
    this.#saveLocalMusic();
    return this.getLocalMusicState();
  }

  findLocalMusicEntry(id) {
    const sid = String(id || '');
    if (!sid) return null;
    return this.localMusic.entries.find((entry) => entry.id === sid) || null;
  }

  getLocalMusicFile(id) {
    const entry = this.findLocalMusicEntry(id);
    if (!entry) return null;
    try {
      return fs.existsSync(entry.path) && fs.statSync(entry.path).size > 0 ? entry.path : null;
    } catch {
      return null;
    }
  }

  // --------------------------------------------------------- online sources
  #loadOnlineConfig() {
    const raw = this.#readJson('online-sources.json', null);
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const quality = Math.trunc(Number(source.quality));
    const sources = Array.isArray(source.sources)
      ? source.sources
          .filter((item) => item && typeof item === 'object')
          .map((item) => ({
            id: String(item.id || ''),
            name: typeof item.name === 'string' ? item.name : '',
      type: item.type === 'flac' ? 'flac' : item.type === 'lx' ? 'lx' : 'gd',
            baseUrl: typeof item.baseUrl === 'string' ? item.baseUrl : '',
            token: typeof item.token === 'string' ? item.token : '',
            gdSource: typeof item.gdSource === 'string' ? item.gdSource : 'netease',
            enabled: item.enabled !== false,
          }))
          .filter((item) => item.id)
      : [];
    return {
      enabled: source.enabled !== false,
      quality: quality === 1 || quality === 2 ? quality : 0,
      sources,
    };
  }

  /** 在线搜索配置（含 token，只供本机渲染层编辑用；绝不写入共享收藏名单或日志）。 */
  getOnlineConfig() {
    return {
      enabled: this.onlineConfig.enabled !== false,
      quality: this.onlineConfig.quality === 1 || this.onlineConfig.quality === 2 ? this.onlineConfig.quality : 0,
      sources: (this.onlineConfig.sources || []).map((source) => ({ ...source })),
    };
  }

  setOnlineConfig(config) {
    const next = config && typeof config === 'object' ? config : {};
    const quality = Math.trunc(Number(next.quality));
    this.onlineConfig = {
      enabled: next.enabled !== false,
      quality: quality === 1 || quality === 2 ? quality : 0,
      sources: Array.isArray(next.sources)
        ? next.sources.map((source) => ({
            id: String(source.id || ''),
            name: typeof source.name === 'string' ? source.name : '',
      type: source.type === 'flac' ? 'flac' : source.type === 'lx' ? 'lx' : 'gd',
            baseUrl: typeof source.baseUrl === 'string' ? source.baseUrl : '',
            token: typeof source.token === 'string' ? source.token : '',
            gdSource: typeof source.gdSource === 'string' ? source.gdSource : 'netease',
            enabled: source.enabled !== false,
          }))
        : [],
    };
    this.#writeJson('online-sources.json', this.onlineConfig);
    return this.getOnlineConfig();
  }

  setExtraSongProvider(provider) {
    this.extraSongProvider = typeof provider === 'function' ? provider : null;
  }

  // ---------------------------------------------------------------- library
  /** 云盘曲库跟账号走：有账号时读写 accounts/<key>/library.json；guest/旧版回退全局 library.json。 */
  #accountLibraryPath() {
    const key = this.getAccountKey();
    return key && key !== 'guest' ? path.join(this.accountDataDir, 'library.json') : '';
  }

  loadLibrary({ fallbackGlobal = true } = {}) {
    const accountPath = this.#accountLibraryPath();
    let fromAccount = false;
    let raw = [];
    if (accountPath && fs.existsSync(accountPath)) {
      try {
        raw = JSON.parse(fs.readFileSync(accountPath, 'utf8'));
        fromAccount = true;
      } catch {
        raw = [];
        fromAccount = true;
      }
    } else if (fallbackGlobal || !accountPath) {
      raw = this.#readJson('library.json', []);
    }
    const list = Array.isArray(raw) ? raw : [];
    const out = [];
    for (const item of list) {
      const song = normalizeSong(item);
      if (!song) continue;
      if (!isAudioName(song.name)) continue;
      if (song.size < MIN_SONG || song.size > MAX_SONG) continue;
      if (this.containsDeleted(song.id, song.name, song.size)) continue;
      this.applyNameFix(song);
      out.push(song);
    }
    this.library = out;
    // 升级：旧版只有一个全局 library.json；首次按当前账号读取时复制一份到账号目录。
    // 之后账号切换只读各自快照，不再把某个账号的曲库带给另一个账号。
    if (accountPath && !fromAccount) {
      try {
        fs.mkdirSync(path.dirname(accountPath), { recursive: true });
        writeAtomic(accountPath, JSON.stringify(this.library));
      } catch {
        /* ignore */
      }
    }
    return this.getLibrary();
  }

  getLibrary() {
    return this.library.map((song) => ({ ...song }));
  }

  getSong(id) {
    const sid = String(id);
    const fromCloud = this.library.find((song) => song.id === sid) || this.liveSongs.get(sid);
    if (fromCloud) return fromCloud;
    const localEntry = this.findLocalMusicEntry(sid);
    if (localEntry && this.getLocalMusicFile(sid)) {
      const { path: _path, mtimeMs: _mtimeMs, ...song } = localEntry;
      return song;
    }
    if (this.extraSongProvider) {
      try {
        const extra = this.extraSongProvider(sid);
        if (extra) return extra;
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  /** 扫描过程中边扫边可用的临时曲目（不落盘；扫描取消时丢弃）。 */
  beginScanLive() {
    this.liveSongs.clear();
  }

  addLiveSongs(songs) {
    for (const song of songs || []) {
      if (song && song.id) this.liveSongs.set(String(song.id), { ...song });
    }
  }

  clearLiveSongs() {
    this.liveSongs.clear();
  }

  setLibrary(songs) {
    this.library = songs.filter(Boolean).map((song) => {
      const copy = { ...song };
      delete copy._;
      return copy;
    });
    this.saveLibrary();
  }

  saveLibrary() {
    this.#writeJson('library.json', this.library);
    const accountPath = this.#accountLibraryPath();
    if (accountPath) {
      try {
        fs.mkdirSync(path.dirname(accountPath), { recursive: true });
        writeAtomic(accountPath, JSON.stringify(this.library));
      } catch {
        /* ignore：账号快照写失败不影响当前内存曲库与全局镜像 */
      }
    }
  }

  /** 在线搜索上传成功后增量加入当前账号曲库（不重扫、不动共享收藏名单）。 */
  addUploadedSong(song) {
    const normalized = normalizeSong(song);
    if (!normalized) return null;
    const index = this.library.findIndex((item) => item.id === normalized.id);
    if (index >= 0) this.library[index] = { ...this.library[index], ...normalized };
    else this.library.push(normalized);
    this.saveLibrary();
    return normalized;
  }

  deleteSong(id) {
    const sid = String(id);
    const index = this.library.findIndex((song) => song.id === sid);
    if (index < 0) return null;
    const [song] = this.library.splice(index, 1);
    this.addDeleted(song);
    this.saveLibrary();
    return song;
  }

  // ---------------------------------------------------------------- deleted
  #loadDeleted() {
    this.deletedKeys.clear();
    this.deletedRecords = [];
    const file = this.pathOf('deleted.txt');
    if (!fs.existsSync(file)) return;
    try {
      const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        if (line.startsWith('{')) {
          try {
            const obj = JSON.parse(line);
            const record = {
              id: obj.id == null ? '' : String(obj.id),
              name: typeof obj.name === 'string' ? obj.name : '',
              size: Number(obj.size) || 0,
              deletedAt: Number(obj.deletedAt) || 0,
            };
            if (record.id || record.name) {
              if (!this.deletedRecords.some((r) => this.#sameDeleted(r, record))) {
                this.deletedRecords.push(record);
              }
            }
          } catch {
            /* ignore broken line */
          }
        } else {
          this.deletedKeys.add(line);
        }
      }
      // 清理旧版本为“有 id 的记录”同时写入的 ns:size:name 键（会导致同名同大小不同 id 互相误伤）。
      const idNameKeys = new Set(
        this.deletedRecords.filter((r) => r.id).map((r) => this.#deletedNameKey(r.name, r.size)),
      );
      for (const key of [...this.deletedKeys]) {
        if (idNameKeys.has(key)) this.deletedKeys.delete(key);
      }
    } catch {
      /* ignore */
    }
  }

  /** 9.9.8：已恢复墓碑（restoredAt），与手机端 restoredAt 事件对应。 */
  #loadDeletedRestored() {
    this.deletedRestored = [];
    const raw = this.#readJson('deleted-restored.json', []);
    const list = Array.isArray(raw) ? raw : raw && Array.isArray(raw.items) ? raw.items : [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const record = {
        id: entry.id == null ? '' : String(entry.id),
        name: typeof entry.name === 'string' ? entry.name : '',
        size: Number(entry.size) || 0,
        restoredAt: Number(entry.restoredAt) || 0,
      };
      if (!record.id && !record.name) continue;
      if (!this.deletedRestored.some((r) => this.#sameDeleted(r, record))) {
        this.deletedRestored.push(record);
      }
    }
  }

  #saveDeletedRestored() {
    this.#writeJson('deleted-restored.json', this.deletedRestored);
  }

  #sameDeleted(a, b) {
    if (!a || !b) return false;
    // 对齐 Android：有 id 的条目只按 id 匹配；只有两边都无 id 的旧记录才用 name+size。
    if (a.id || b.id) return Boolean(a.id && b.id && a.id === b.id);
    return a.name === b.name && a.size === b.size;
  }

  #deletedIdKey(id) {
    return id ? `id:${id}` : null;
  }

  #deletedNameKey(name, size) {
    return name ? `ns:${size}:${name}` : null;
  }

  containsDeleted(id, name, size) {
    const sid = id == null ? '' : String(id);
    if (sid) {
      if (this.deletedKeys.has(this.#deletedIdKey(sid))) return true;
      return this.deletedRecords.some((r) => r.id === sid);
    }
    const b = this.#deletedNameKey(name, Number(size) || 0);
    if (b && this.deletedKeys.has(b)) return true;
    return this.deletedRecords.some(
      (r) => !r.id && r.name === name && (Number(r.size) || 0) === (Number(size) || 0),
    );
  }

  #saveDeleted() {
    const lines = [];
    for (const key of this.deletedKeys) lines.push(key);
    for (const record of this.deletedRecords) {
      lines.push(
        JSON.stringify({
          id: record.id,
          name: record.name,
          size: record.size,
          deletedAt: Number(record.deletedAt) || 0,
        }),
      );
    }
    writeAtomic(this.pathOf('deleted.txt'), lines.join('\n') + (lines.length ? '\n' : ''));
  }

  addDeleted(song, at = Date.now()) {
    const id = song.id == null ? '' : String(song.id);
    const name = typeof song.name === 'string' ? song.name : '';
    const size = Number(song.size) || 0;
    const a = this.#deletedIdKey(id);
    const b = this.#deletedNameKey(name, size);
    if (a) this.deletedKeys.add(a);
    if (!id && b) this.deletedKeys.add(b);
    const record = { id, name, size, deletedAt: Number(at) || Date.now() };
    const existing = this.deletedRecords.find((r) => this.#sameDeleted(r, record));
    if (existing) {
      existing.deletedAt = record.deletedAt;
    } else if (id || name) {
      this.deletedRecords.push(record);
    }
    // 同一首歌再次删除：作废之前的“已恢复”墓碑
    const restoredBefore = this.deletedRestored.length;
    this.deletedRestored = this.deletedRestored.filter((r) => !this.#sameDeleted(r, record));
    if (restoredBefore !== this.deletedRestored.length) this.#saveDeletedRestored();
    this.#saveDeleted();
  }

  listDeleted() {
    return this.deletedRecords.map((record) => ({ ...record }));
  }

  restoreDeleted(record, at = Date.now()) {
    if (!record) return null;
    const target = {
      id: record.id == null ? '' : String(record.id),
      name: typeof record.name === 'string' ? record.name : '',
      size: Number(record.size) || 0,
    };
    const before = this.deletedRecords.length;
    this.deletedRecords = this.deletedRecords.filter((r) => !this.#sameDeleted(r, target));
    let changed = this.deletedRecords.length !== before;
    const a = this.#deletedIdKey(target.id);
    const b = this.#deletedNameKey(target.name, target.size);
    if (a && this.deletedKeys.delete(a)) changed = true;
    if (!target.id && b && this.deletedKeys.delete(b)) changed = true;
    if (!changed) return null;
    this.#saveDeleted();
    // 9.9.8：写“已恢复”墓碑，随共享名单 deleted[] 同步给手机/其它设备
    this.deletedRestored = this.deletedRestored.filter((r) => !this.#sameDeleted(r, target));
    this.deletedRestored.push({
      id: target.id,
      name: target.name,
      size: target.size,
      restoredAt: Number(at) || Date.now(),
    });
    this.#saveDeletedRestored();

    let restored = this.library.find((song) => song.id === target.id) || null;
    if (!restored && target.id && target.name && target.size >= MIN_SONG && target.size <= MAX_SONG) {
      restored = { id: target.id, name: target.name, size: target.size };
      this.applyNameFix(restored);
      this.library.push(restored);
      this.saveLibrary();
    }
    return restored ? { ...restored } : target;
  }

  /** 9.9.8：本机全部删除/恢复墓碑 → 共享名单 deleted[] 的原始条目。 */
  getDeletedEvents() {
    const out = [];
    for (const record of this.deletedRecords) {
      out.push({
        id: record.id,
        name: record.name,
        size: record.size,
        deletedAt: Number(record.deletedAt) || 0,
      });
    }
    for (const record of this.deletedRestored) {
      out.push({
        id: record.id,
        name: record.name,
        size: record.size,
        restoredAt: Number(record.restoredAt) || 0,
      });
    }
    return out;
  }

  /**
   * 9.9.8：应用云同步合并出的远端墓碑事件（{id,name,size,deleted,at}）。
   * 删除 → 写入已删除名单并从曲库移除；恢复 → 移除删除记录、记恢复墓碑并加回曲库。
   */
  applyDeletedEvents(events) {
    let changed = false;
    for (const ev of Array.isArray(events) ? events : []) {
      if (!ev || typeof ev !== 'object') continue;
      const id = ev.id == null ? '' : String(ev.id);
      const name = typeof ev.name === 'string' ? ev.name : '';
      const size = Number(ev.size) || 0;
      const at = Number(ev.at) || 0;
      if (!id && !name) continue;
      const match = { id, name, size };
      if (ev.deleted) {
        const beforeRestored = this.deletedRestored.length;
        this.deletedRestored = this.deletedRestored.filter((r) => !this.#sameDeleted(r, match));
        if (beforeRestored !== this.deletedRestored.length) {
          changed = true;
          this.#saveDeletedRestored();
        }
        const existing = this.deletedRecords.find((r) => this.#sameDeleted(r, match));
        if (existing) {
          existing.deletedAt = at;
          changed = true;
        } else {
          this.deletedRecords.push({ id, name, size, deletedAt: at });
          changed = true;
        }
        const a = this.#deletedIdKey(id);
        const b = this.#deletedNameKey(name, size);
        if (a && !this.deletedKeys.has(a)) {
          this.deletedKeys.add(a);
          changed = true;
        }
        if (!id && b && !this.deletedKeys.has(b)) {
          this.deletedKeys.add(b);
          changed = true;
        }
        const beforeLibrary = this.library.length;
        this.library = this.library.filter((song) => {
          if (id) return song.id !== id;
          return !(song.name === name && (Number(song.size) || 0) === size);
        });
        if (this.library.length !== beforeLibrary) changed = true;
        this.#saveDeleted();
      } else {
        const beforeRecords = this.deletedRecords.length;
        this.deletedRecords = this.deletedRecords.filter((r) => !this.#sameDeleted(r, match));
        if (beforeRecords !== this.deletedRecords.length) changed = true;
        const a = this.#deletedIdKey(id);
        const b = this.#deletedNameKey(name, size);
        if (a && this.deletedKeys.delete(a)) changed = true;
        if (!id && b && this.deletedKeys.delete(b)) changed = true;
        this.deletedRestored = this.deletedRestored.filter((r) => !this.#sameDeleted(r, match));
        this.deletedRestored.push({ id, name, size, restoredAt: at });
        changed = true;
        this.#saveDeleted();
        this.#saveDeletedRestored();
        let restored = this.library.find((song) => song.id === id) || null;
        if (!restored && id && name && size >= MIN_SONG && size <= MAX_SONG) {
          restored = { id, name, size };
          this.applyNameFix(restored);
          this.library.push(restored);
          changed = true;
        }
      }
    }
    if (changed) this.saveLibrary();
    return changed;
  }

  // -------------------------------------------------------------- favorites
  #loadFavorites() {
    const raw = this.#readJson('favorites.json', { items: [] });
    const items = Array.isArray(raw) ? raw : raw && Array.isArray(raw.items) ? raw.items : [];
    const removed = Array.isArray(raw)
      ? []
      : raw && Array.isArray(raw.removed)
        ? raw.removed
        : raw && Array.isArray(raw.favoriteRemoved)
          ? raw.favoriteRemoved
          : [];
    this.favoriteItems = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const id = item.id == null ? '' : String(item.id);
      const name = typeof item.name === 'string' ? item.name : '';
      if (!id && !name) continue;
      const addedAt = favoriteAddedAt(item);
      this.favoriteItems.push({
        id,
        name,
        clean: typeof item.clean === 'string' && item.clean ? item.clean : cleanName(name),
        size: Number(item.size) || 0,
        time: addedAt,
        addedAt,
      });
    }
    this.favoriteRemoved = normalizeFavoriteRemoved(removed);
  }

  #saveFavorites() {
    // 旧格式 {items:[...]} 仍可被旧代码读取；v2 增加 removed（缺字段按空数组）。
    this.#writeJson('favorites.json', { items: this.favoriteItems, removed: this.favoriteRemoved });
  }

  getFavorites() {
    return this.favoriteItems.map((item) => ({ ...item }));
  }

  /** v2：本机 favoriteRemoved 取消收藏墓碑（读取时顺便按标准过滤/规范化）。 */
  getFavoriteRemoved() {
    return this.favoriteRemoved.map((event) => ({ ...event }));
  }

  replaceFavoriteRemoved(events) {
    this.favoriteRemoved = normalizeFavoriteRemoved(events);
    this.#saveFavorites();
    return this.getFavoriteRemoved();
  }

  #matchesFavorite(item, song) {
    if (!item || !song) return false;
    const itemId = item.id == null ? '' : String(item.id);
    if (itemId) {
      // 有 id 的收藏严格按 id 匹配（id 为唯一权威，和 Android / iOS 一致）。
      // 同名/同大小副本不再被连带判为已收藏，避免误改心形、误删收藏或污染分组代表。
      return song.id != null && String(song.id) === itemId;
    }
    if (item.name && song.name && item.name === song.name) return true;
    const clean = cleanName(song.name);
    return Boolean(clean && item.clean && item.clean === clean);
  }

  isFavorite(song) {
    return this.favoriteItems.some((item) => this.#matchesFavorite(item, song));
  }

  #recordFavoriteRemoved(record, at) {
    const id = record && record.id != null ? String(record.id) : '';
    const name = record && typeof record.name === 'string' ? record.name : '';
    const key = favoriteItemKey({ id, name });
    if (!key) return false;
    const removedAt = Number(at) > 0 ? Number(at) : Date.now();
    const size = Number(record && record.size) || 0;
    const existing = this.favoriteRemoved.find((event) => favoriteItemKey(event) === key);
    if (existing) {
      existing.removedAt = Math.max(Number(existing.removedAt) || 0, removedAt);
      if (name) existing.name = name;
      if (id) existing.id = id;
      if (size > 0 || !existing.size) existing.size = size;
    } else {
      this.favoriteRemoved.push({ id, name, size, removedAt });
    }
    return true;
  }

  toggleFavorite(song) {
    if (!song) return { favorite: false, items: this.getFavorites() };
    const was = this.isFavorite(song);
    const now = Date.now();
    if (was) {
      const matched = this.favoriteItems.filter((item) => this.#matchesFavorite(item, song));
      this.favoriteItems = this.favoriteItems.filter((item) => !this.#matchesFavorite(item, song));
      // v2：取消收藏写/更新墓碑（removedAt=now，含 id/name/size）。
      // 先按被移除的收藏条目写，再补一条被点击歌曲自身的 key（旧数据可能按 name/clean 匹配到）。
      const songRecord = {
        id: song.id == null ? '' : String(song.id),
        name: typeof song.name === 'string' ? song.name : '',
        size: Number(song.size) || 0,
      };
      for (const record of matched) this.#recordFavoriteRemoved(record, now);
      this.#recordFavoriteRemoved(songRecord, now);
    } else {
      const added = {
        id: song.id == null ? '' : String(song.id),
        name: song.name || '',
        clean: cleanName(song.name),
        size: Number(song.size) || 0,
        time: now,
        addedAt: now,
      };
      this.favoriteItems.push(added);
      // v2：重新收藏清掉同一 key 的取消墓碑。
      const key = favoriteItemKey(added);
      if (key) {
        this.favoriteRemoved = this.favoriteRemoved.filter(
          (event) => favoriteItemKey(event) !== key,
        );
      }
    }
    this.#saveFavorites();
    return { favorite: !was, items: this.getFavorites() };
  }

  /**
   * 用云端/同步结果整体替换收藏与取消墓碑（v2 合并结果）；保留原始 id/name/size/addedAt，
   * 不去重同名条目；缺 addedAt 按 0，不改时间。removed 省略时保留现有墓碑（兼容旧调用）。
   */
  replaceFavorites(items, removed) {
    const next = [];
    for (const item of Array.isArray(items) ? items : []) {
      if (!item || typeof item !== 'object') continue;
      const id = item.id == null ? '' : String(item.id);
      const name = typeof item.name === 'string' ? item.name : '';
      if (!id && !name) continue;
      const addedAt = favoriteAddedAt(item);
      next.push({
        id,
        name,
        clean: cleanName(name),
        size: Number(item.size) || 0,
        time: addedAt,
        addedAt,
      });
    }
    this.favoriteItems = next;
    if (removed !== undefined) this.favoriteRemoved = normalizeFavoriteRemoved(removed);
    this.#saveFavorites();
    return this.getFavorites();
  }

  clearFavorites() {
    this.favoriteItems = [];
    this.favoriteRemoved = [];
    this.#saveFavorites();
    return [];
  }

  /**
   * v2 账号隔离：退出登录/换账号时清空本机“已删除/已恢复”墓碑（及落盘文件），
   * 避免 A 账号的删除事件被合并进 B 账号的共享名单；云盘名单文件本身不动。
   */
  clearDeletedHistory() {
    this.deletedRecords = [];
    this.deletedKeys = new Set();
    this.deletedRestored = [];
    try {
      this.#saveDeleted();
    } catch {
      /* ignore */
    }
    try {
      this.#saveDeletedRestored();
    } catch {
      /* ignore */
    }
  }

  getFavoritesSyncState() {
    const raw = this.#readJson('favorites-sync.json', null);
    return raw && typeof raw === 'object' ? raw : null;
  }

  setFavoritesSyncState(state) {
    this.#writeJson('favorites-sync.json', state || {});
  }

  // --------------------------------------------------------------- namefix
  #loadNameFix() {
    this.nameFixMap.clear();
    this.nameChecked.clear();
    this.nameChecksPending = 0;
    const raw = this.#readJson('namefix.json', {});
    if (raw && typeof raw === 'object') {
      for (const [key, value] of Object.entries(raw)) {
        if (!value || typeof value !== 'object') continue;
        const artist = value.a == null ? '' : String(value.a);
        const title = value.t == null ? '' : String(value.t);
        if (artist && title) this.nameFixMap.set(key, [artist, title]);
      }
    }
    const checksFile = this.pathOf('namecheck.txt');
    if (fs.existsSync(checksFile)) {
      try {
        for (const line of fs.readFileSync(checksFile, 'utf8').split(/\r?\n/)) {
          const trimmed = line.trim();
          if (trimmed) this.nameChecked.add(trimmed);
        }
      } catch {
        /* ignore */
      }
    }
  }

  #saveNameFix() {
    const root = {};
    for (const [key, pair] of this.nameFixMap) root[key] = { a: pair[0], t: pair[1] };
    this.#writeJson('namefix.json', root);
  }

  #saveNameChecks() {
    writeAtomic(this.pathOf('namecheck.txt'), [...this.nameChecked].join('\n'));
    this.nameChecksPending = 0;
  }

  applyNameFix(song) {
    if (!song || !song.name) return;
    const fix = this.nameFixMap.get(songKey(song.name));
    if (fix) {
      song.artist = fix[0];
      song.title = fix[1];
    }
  }

  hasNameFix(rawName) {
    return this.nameFixMap.has(songKey(rawName));
  }

  isNameChecked(rawName) {
    return this.nameChecked.has(songKey(rawName));
  }

  markNameChecked(rawName) {
    if (!rawName) return;
    if (this.nameChecked.add(songKey(rawName))) {
      this.nameChecksPending += 1;
      if (this.nameChecksPending >= 25) this.#saveNameChecks();
    }
  }

  flushNameChecks() {
    if (this.nameChecksPending > 0) this.#saveNameChecks();
  }

  putNameFix(rawName, artist, title) {
    if (!rawName || !artist || !title) return;
    this.nameFixMap.set(songKey(rawName), [artist, title]);
    this.#saveNameFix();
  }

  // --------------------------------------------------------- chosen lyrics
  #loadChosenLyrics() {
    let raw = {};
    try {
      const text = fs.readFileSync(this.#chosenLyricsPath(), 'utf8');
      raw = text.trim() ? JSON.parse(text) : {};
    } catch {
      raw = {};
    }
    this.chosenLyrics = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  }

  #saveChosenLyrics() {
    try {
      fs.mkdirSync(path.dirname(this.#chosenLyricsPath()), { recursive: true });
      writeAtomic(this.#chosenLyricsPath(), JSON.stringify(this.chosenLyrics));
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------- per-song lyric offsets (account)
  #lyricOffsetsPath() {
    return path.join(this.accountDataDir, 'lyric-offsets.json');
  }

  #loadLyricOffsets() {
    this.lyricOffsets = {};
    try {
      const file = this.#lyricOffsetsPath();
      if (!fs.existsSync(file)) return;
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      for (const [id, value] of Object.entries(raw)) {
        if (!id || id.startsWith('local:') || !value || typeof value !== 'object') continue;
        this.lyricOffsets[id] = {
          offset: clampLyricOffset(value.offset),
          updatedAt: Math.max(0, Math.trunc(Number(value.updatedAt) || 0)),
        };
      }
    } catch {
      this.lyricOffsets = {};
    }
  }

  #saveLyricOffsets() {
    try {
      fs.mkdirSync(path.dirname(this.#lyricOffsetsPath()), { recursive: true });
      writeAtomic(this.#lyricOffsetsPath(), JSON.stringify(this.lyricOffsets));
    } catch {
      /* ignore */
    }
  }

  getLyricOffsetRecord(songId) {
    const id = String(songId == null ? '' : songId);
    const rec = id ? this.lyricOffsets[id] : null;
    return rec && typeof rec === 'object'
      ? { offset: clampLyricOffset(rec.offset), updatedAt: Number(rec.updatedAt) || 0 }
      : null;
  }

  getLyricOffset(songId) {
    return this.getLyricOffsetRecord(songId)?.offset || 0;
  }

  /** 写当前账号下某首歌的偏移（毫秒；三端统一 ±30000）。 */
  setLyricOffset(songId, offsetMs, { updatedAt = Date.now() } = {}) {
    const id = String(songId == null ? '' : songId);
    if (!id || id.startsWith('local:')) return null;
    const rec = {
      offset: clampLyricOffset(offsetMs),
      updatedAt: Math.max(1, Math.trunc(Number(updatedAt) || Date.now())),
    };
    this.lyricOffsets[id] = rec;
    this.#saveLyricOffsets();
    return { ...rec };
  }

  /**
   * 上传/合并用的账号级歌词快照：只含带 id 的用户自定义/修改歌词，以及按歌曲保存的偏移。
   * 导入/下载/在线试听等 `local:` 设备歌曲不写共享同步字段。
   */
  getAccountLyricSyncRows() {
    const lyrics = [];
    for (const [key, entry] of Object.entries(this.chosenLyrics || {})) {
      if (!key.startsWith('i:') || !entry || typeof entry !== 'object') continue;
      const id = key.slice(2);
      if (!id || id.startsWith('local:')) continue;
      const text = typeof entry.lrc === 'string' ? entry.lrc : '';
      if (!text.trim()) continue;
      lyrics.push({ id, text, updatedAt: Math.max(0, Math.trunc(Number(entry.at) || 0)) });
    }
    const offsets = [];
    for (const [id, rec] of Object.entries(this.lyricOffsets || {})) {
      if (!id || id.startsWith('local:') || !rec) continue;
      offsets.push({
        id,
        offset: clampLyricOffset(rec.offset),
        updatedAt: Math.max(0, Math.trunc(Number(rec.updatedAt) || 0)),
      });
    }
    return { lyrics, offsets };
  }

  /** 应用云端较新的自定义歌词到当前账号层（不动设备歌词层、不动收藏名单）。 */
  applySyncedLyrics(rows) {
    if (!Array.isArray(rows)) return 0;
    let applied = 0;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const id = String(row.id == null ? '' : row.id);
      const text = typeof row.text === 'string' ? row.text : '';
      if (!id || id.startsWith('local:') || !text.trim()) continue;
      const at = Math.max(0, Math.trunc(Number(row.updatedAt) || 0));
      this.chosenLyrics[`i:${id}`] = { lrc: text, source: '云端同步', at };
      try {
        this.writeMetaLyric(id, text, '云端同步', true);
      } catch {
        /* ignore */
      }
      applied += 1;
    }
    if (applied > 0) this.#saveChosenLyrics();
    return applied;
  }

  /** 应用云端较新的按歌曲歌词偏移到当前账号层（±30000；缺记录=0）。 */
  applySyncedLyricOffsets(rows) {
    if (!Array.isArray(rows)) return 0;
    let applied = 0;
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue;
      const id = String(row.id == null ? '' : row.id);
      if (!id || id.startsWith('local:')) continue;
      this.lyricOffsets[id] = {
        offset: clampLyricOffset(row.offset),
        updatedAt: Math.max(0, Math.trunc(Number(row.updatedAt) || 0)),
      };
      applied += 1;
    }
    if (applied > 0) this.#saveLyricOffsets();
    return applied;
  }

  clearAllLyricOffsets() {
    this.lyricOffsets = {};
    this.#saveLyricOffsets();
    try {
      for (const name of fs.readdirSync(this.dirs.meta)) {
        if (!name.endsWith('.off')) continue;
        try {
          fs.rmSync(path.join(this.dirs.meta, name), { force: true });
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  getChosenLyric(song) {
    if (!song) return null;
    const keys = [`i:${song.id || ''}`, `n:${song.name || ''}`, `c:${cleanName(song.name)}`];
    for (const key of keys) {
      const hit = this.chosenLyrics[key];
      if (hit && typeof hit.lrc === 'string') return { ...hit };
    }
    return null;
  }

  chooseLyric(song, lrc, source = '自定义') {
    if (!song || !song.id || typeof lrc !== 'string' || !lrc.trim()) return;
    const entry = { lrc, source, at: Date.now() };
    const clean = cleanName(song.name);
    this.chosenLyrics[`i:${song.id}`] = entry;
    if (song.name) this.chosenLyrics[`n:${song.name}`] = entry;
    if (clean) this.chosenLyrics[`c:${clean}`] = entry;
    this.#saveChosenLyrics();
    // 同时写 meta 文件，便于其它逻辑统一读取（和 Android 数据布局保持相似）。
    this.writeMetaLyric(song.id, lrc, source, true);
  }

  clearChosenLyric(song) {
    if (!song) return;
    const keys = [`i:${song.id || ''}`, `n:${song.name || ''}`, `c:${cleanName(song.name)}`];
    let changed = false;
    for (const key of keys) {
      if (Object.hasOwn(this.chosenLyrics, key)) {
        delete this.chosenLyrics[key];
        changed = true;
      }
    }
    if (changed) this.#saveChosenLyrics();
    const safe = this.safeId(song.id);
    for (const name of [`${safe}.lrc`, `${safe}.src`, `${safe}.chosen`, `${safe}.miss`]) {
      try {
        fs.rmSync(path.join(this.dirs.meta, name), { force: true });
      } catch {
        /* ignore */
      }
    }
  }

  clearAllChosenLyrics() {
    this.chosenLyrics = {};
    this.#saveChosenLyrics();
  }

  /**
   * v2 账号隔离：退出登录/换账号时清空本机歌词状态——
   * chosen_lyrics、meta 里的歌词/来源/已选/偏移/未命中缓存，以及全局歌词偏移。
   * 不动云盘共享 JSON（同账号再登录可以重新从云端拉回共享歌词/偏移）。
   */
  clearAccountLyrics() {
    this.clearAllChosenLyrics();
    this.clearAllLyricOffsets();
    try {
      for (const name of fs.readdirSync(this.dirs.meta)) {
        if (!/\.(?:lrc|src|chosen|off|miss)$/i.test(name)) continue;
        try {
          fs.rmSync(path.join(this.dirs.meta, name), { force: true });
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    try {
      this.updateSettings({ lyricOffsetMs: 0 });
    } catch {
      /* ignore */
    }
  }

  writeMetaLyric(songId, lrc, source = '', chosen = false) {
    const safe = this.safeId(songId);
    try {
      fs.writeFileSync(path.join(this.dirs.meta, `${safe}.lrc`), lrc, 'utf8');
      fs.writeFileSync(path.join(this.dirs.meta, `${safe}.src`), source || '', 'utf8');
      if (chosen) fs.writeFileSync(path.join(this.dirs.meta, `${safe}.chosen`), '1', 'utf8');
    } catch {
      /* ignore disk errors */
    }
  }

  readMetaLyric(songId) {
    const safe = this.safeId(songId);
    try {
      const file = path.join(this.dirs.meta, `${safe}.lrc`);
      if (!fs.existsSync(file)) return null;
      const lrc = fs.readFileSync(file, 'utf8');
      if (!lrc.trim()) return null;
      let source = '';
      try {
        source = fs.readFileSync(path.join(this.dirs.meta, `${safe}.src`), 'utf8').trim();
      } catch {
        /* ignore */
      }
      const chosen = fs.existsSync(path.join(this.dirs.meta, `${safe}.chosen`));
      return { lrc, source, chosen };
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- playback
  #loadPlayback() {
    const raw = this.#readJson('playback.json', {});
    this.playback = raw && typeof raw === 'object' ? raw : {};
  }

  #loadRecent() {
    const raw = this.#readJson('recent.json', []);
    const items = Array.isArray(raw) ? raw : raw && Array.isArray(raw.items) ? raw.items : [];
    const seen = new Set();
    const out = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const id = item.id == null ? '' : String(item.id);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, time: Math.max(0, Number(item.time) || 0) });
    }
    out.sort((a, b) => b.time - a.time);
    this.recent = out.slice(0, 200);
  }

  getRecent() {
    return this.recent.map((item) => ({ ...item }));
  }

  addRecent(songId) {
    const id = songId == null ? '' : String(songId);
    if (!id) return this.getRecent();
    const now = Date.now();
    this.recent = [{ id, time: now }, ...this.recent.filter((item) => item.id !== id)].slice(0, 200);
    this.#writeJson('recent.json', this.recent);
    return this.getRecent();
  }

  /** 账号隔离：换号/退出时清空“最近播放”（设备端历史不属于新账号）。 */
  clearRecent() {
    this.recent = [];
    try {
      this.#writeJson('recent.json', []);
    } catch {
      /* ignore */
    }
  }

  getPlayback() {
    const out = { ...this.playback };
    if (Array.isArray(out.queueIds)) out.queueIds = [...out.queueIds];
    return out;
  }

  savePlayback(state) {
    if (!state || typeof state !== 'object') return this.getPlayback();
    const next = { ...this.playback };
    for (const key of ['songId', 'position', 'duration', 'playing', 'mode', 'volume', 'ts', 'updatedAt']) {
      if (Object.hasOwn(state, key)) next[key] = state[key];
    }
    if (next.songId != null) next.songId = String(next.songId);
    if (next.position != null) next.position = Math.max(0, Number(next.position) || 0);
    if (next.duration != null) next.duration = Math.max(0, Number(next.duration) || 0);
    if (Object.hasOwn(next, 'playing')) next.playing = Boolean(next.playing);
    if (next.volume != null) next.volume = Math.min(1, Math.max(0, Number(next.volume) || 0));
    if (next.mode != null) next.mode = [0, 1, 2].includes(Number(next.mode)) ? Number(next.mode) : 0;
    if (Object.hasOwn(state, 'queueIds')) next.queueIds = normalizeQueueIds(state.queueIds);
    this.playback = next;
    writeAtomicDurable(this.pathOf('playback.json'), JSON.stringify(next));
    return { ...next };
  }

  // ---------------------------------------------------------------- local files
  autoAudioPath(songOrId) {
    const id = typeof songOrId === 'object' ? songOrId.id : songOrId;
    return path.join(this.dirs.audio, `${this.safeId(id)}.audio`);
  }

  autoPartPath(songOrId) {
    const id = typeof songOrId === 'object' ? songOrId.id : songOrId;
    return path.join(this.dirs.audio, `${this.safeId(id)}.audio.part`);
  }

  downloadPartPath(songOrId) {
    const id = typeof songOrId === 'object' ? songOrId.id : songOrId;
    return path.join(this.dirs.download, `${this.safeId(id)}.part`);
  }

  coverPath(songOrId) {
    const id = typeof songOrId === 'object' ? songOrId.id : songOrId;
    return path.join(this.dirs.cover, `${this.safeId(id)}.img`);
  }

  getAutoCachedIds() {
    const ids = [];
    try {
      for (const name of fs.readdirSync(this.dirs.audio)) {
        if (!name.endsWith('.audio')) continue;
        const id = name.slice(0, -'.audio'.length);
        if (this.getSong(id)) ids.push(id);
      }
    } catch {
      /* ignore */
    }
    return ids;
  }

  findAutoAudio(song) {
    if (!song) return null;
    const file = this.autoAudioPath(song);
    try {
      return fs.existsSync(file) && fs.statSync(file).isFile() ? file : null;
    } catch {
      return null;
    }
  }
}
