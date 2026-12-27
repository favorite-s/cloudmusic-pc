/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { LoaderCircle } from 'lucide-react';
import { displayInfo, parseLrc } from '../shared/naming.js';
import { api } from './api';
import type {
  AppInfo,
  AuthStatus,
  ConfirmOptions,
  ContextMenuState,
  DeletedRecord,
  DownloadJob,
  FavoriteItem,
  FavoritesSyncStatus,
  FileState,
  LyricResponse,
  LocalMusicStatus,
  ParsedLyric,
  PlaybackState,
  RecentItem,
  ScanProgress,
  ScanResult,
  Settings,
  Song,
  TabKey,
  ToastItem,
} from './types';
import {
  activeLyric,
  buildFavoriteLookup,
  downloadedDisplaySongs,
  favoriteDisplaySongs,
  filterSongs,
  groupingTitleKey,
  localDisplaySongs,
  mergeSongs,
  sortSongs,
  type ActiveLyric,
} from './utils';
import { TitleBar } from './components/TitleBar';
import { WindowResizeHandles } from './components/WindowResizeHandles';
import { Sidebar } from './components/Sidebar';
import { LibraryView } from './components/LibraryView';
import { NowPlayingView, type PlayMode } from './components/NowPlayingView';
import { PlayerBar } from './components/PlayerBar';
import { SettingsView } from './components/SettingsView';
import { DeletedView } from './components/DeletedView';
import { LoginModal } from './components/LoginModal';
import { LyricsSearchModal } from './components/LyricsSearchModal';
import { OnlineSearchModal } from './components/OnlineSearchModal';
import { LeaderboardView } from './components/LeaderboardView';
import { PlaylistsModal } from './components/PlaylistsModal';
import { attachAudio } from './audioFx';
import { setSleepExpireHandler } from './sleepTimer';
import { ConfirmDialog } from './components/ConfirmDialog';
import { Toasts } from './components/Toasts';
import { DownloadPanel } from './components/DownloadPanel';
import { ContextMenu } from './components/ContextMenu';
import { QueuePanel } from './components/QueuePanel';
import { LegalConsentScreen } from './components/LegalConsent';
import {
  addQueueNext,
  clearQueueAfter,
  countQueueUpcoming,
  ensureQueueCurrent,
  moveQueueId,
  normalizeQueueIds,
  pickForwardQueueId,
  removeQueueId,
} from '../shared/playQueue.js';

type Screen = 'library' | 'player' | 'settings' | 'deleted' | 'leaderboard';

const STANDALONE_ONLINE_SEARCH = (() => {
  try {
    return new URLSearchParams(window.location.search).get('standaloneSearch') === '1';
  } catch {
    return false;
  }
})();
const STANDALONE_ONLINE_QUERY = (() => {
  try {
    return new URLSearchParams(window.location.search).get('query') || '';
  } catch {
    return '';
  }
})();

interface AuthState extends AuthStatus {
  checking: boolean;
}

interface LyricState {
  raw: string | null;
  parsed: ParsedLyric;
  source: string;
  loading: boolean;
  chosen: boolean;
}

interface ScanState extends ScanProgress {
  cancelling: boolean;
}

interface Controls {
  togglePlay: () => void;
  play: () => void;
  pause: () => void;
  next: () => void;
  prev: () => void;
  autoNext: () => void;
  seekTo: (ms: number) => void;
  onAudioError: () => void;
  onPlayReject: (error: unknown) => void;
}

const EMPTY_PARSED: ParsedLyric = { synced: false, lines: [] };

function emptyLyric(loading = false): LyricState {
  return { raw: null, parsed: EMPTY_PARSED, source: '', loading, chosen: false };
}

/** 本地缓存/用户选过的歌词 → 界面状态；没有内容返回 null（继续走联网兜底）。 */
function lyricFromCache(local: LyricResponse | null): LyricState | null {
  if (!local || !local.lrc) return null;
  return {
    raw: local.lrc,
    parsed: parseLrc(local.lrc),
    source: local.source || '',
    loading: false,
    chosen: Boolean(local.chosen),
  };
}

// ---------------------------------------------------------------------------
// 首页歌单 ↔ 正在播放（封面 + 歌词）的页面过渡
// 使用 Chromium View Transitions：封面从列表小图连续放大成唱片封面；
// 主内容轻滑淡入、底部播放条收起/展开；不支持或用户开启“减少动态效果”时直接切换。
// ---------------------------------------------------------------------------

type ViewTransitionLike = {
  ready: Promise<void>;
  finished: Promise<void>;
};
type ViewTransitionDocument = Document & {
  startViewTransition?: (callback: () => void) => ViewTransitionLike;
};

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function rowCoverElement(songId: string): HTMLElement | null {
  try {
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(String(songId))
        : String(songId).replace(/["\\]/g, '\\$&');
    return document.querySelector<HTMLElement>(
      `.song-row[data-song-id="${escaped}"] .song-cover`,
    );
  } catch {
    return null;
  }
}

function markRowCoverForMorph(songId: string): HTMLElement | null {
  const cover = rowCoverElement(songId);
  if (cover) cover.style.viewTransitionName = 'np-art';
  return cover;
}

let viewTransitionSerial = 0;

/** 标记本次 View Transition 的类型，给 CSS 用；返回序号，结束后只清理自己那一次。 */
function beginViewTransition(kind: 'player' | 'section'): number {
  const serial = ++viewTransitionSerial;
  const root = document.documentElement;
  root.dataset.vtKind = kind;
  root.style.removeProperty('--vt-old-x');
  root.style.removeProperty('--vt-new-x');
  root.style.removeProperty('--vt-new-y');
  return serial;
}

function cleanupViewTransition(serial: number): void {
  if (serial !== viewTransitionSerial) return;
  const root = document.documentElement;
  delete root.dataset.vtKind;
  root.style.removeProperty('--vt-old-x');
  root.style.removeProperty('--vt-new-x');
  root.style.removeProperty('--vt-new-y');
}

/** 列表/播放条 → 正在播放：旧行封面和 .np-disc 共享 np-art，连续变形放大。 */
function transitionToPlayer(songId: string, update: () => void): void {
  const doc = document as ViewTransitionDocument;
  if (!doc.startViewTransition || prefersReducedMotion()) {
    update();
    return;
  }
  const serial = beginViewTransition('player');
  let oldCover: HTMLElement | null = null;
  let updated = false;
  try {
    oldCover = markRowCoverForMorph(songId);
    const transition = doc.startViewTransition(() => {
      // 同时把 currentId / screen 等同一事件里的 React 更新立即提交，保证新快照完整。
      flushSync(update);
      updated = true;
    });
    transition.finished
      .catch(() => {})
      .finally(() => {
        if (oldCover) oldCover.style.viewTransitionName = '';
        cleanupViewTransition(serial);
      });
  } catch {
    if (oldCover) oldCover.style.viewTransitionName = '';
    cleanupViewTransition(serial);
    if (!updated) update();
  }
}

/** 正在播放 → 列表：旧唱片封面与新行封面共享 np-art，回来的页面轻轻落在原位。 */
function transitionFromPlayer(songId: string, update: () => void): void {
  const doc = document as ViewTransitionDocument;
  if (!doc.startViewTransition || prefersReducedMotion()) {
    update();
    return;
  }
  const serial = beginViewTransition('player');
  let newCover: HTMLElement | null = null;
  let updated = false;
  try {
    const transition = doc.startViewTransition(() => {
      flushSync(update);
      updated = true;
      // 新列表已挂载；在快照前给对应行封面补上同名，旧 .np-disc 的 np-art 由 CSS 提供。
      newCover = markRowCoverForMorph(songId);
    });
    transition.finished
      .catch(() => {})
      .finally(() => {
        if (newCover) newCover.style.viewTransitionName = '';
        cleanupViewTransition(serial);
      });
  } catch {
    cleanupViewTransition(serial);
    if (!updated) update();
  }
}

/** 侧栏页面切换：主内容按方向轻滑交叉淡入，侧栏/标题栏/底部播放条保持不动。 */
function transitionSection(update: () => void, direction: -1 | 0 | 1 = 0): void {
  const doc = document as ViewTransitionDocument;
  if (!doc.startViewTransition || prefersReducedMotion()) {
    update();
    return;
  }
  const serial = beginViewTransition('section');
  const root = document.documentElement;
  root.style.setProperty('--vt-old-x', direction ? `${-direction * 18}px` : '0px');
  root.style.setProperty('--vt-new-x', direction ? `${direction * 18}px` : '0px');
  root.style.setProperty('--vt-new-y', direction ? '0px' : '8px');
  let updated = false;
  try {
    const transition = doc.startViewTransition(() => {
      flushSync(update);
      updated = true;
    });
    transition.finished
      .catch(() => {})
      .finally(() => cleanupViewTransition(serial));
  } catch {
    cleanupViewTransition(serial);
    if (!updated) update();
  }
}

/** 侧栏从上到下的视觉顺序：排行榜 0 → 云盘音乐 1 → 喜欢 2 → 最近 3 → 本地音乐 4 → 已下载 5 → 已删除 6 → 设置 7 → 正在播放 8。 */
function navigationIndex(screen: Screen, tab: TabKey): number {
  if (screen === 'leaderboard') return 0;
  if (screen === 'library') {
    return tab === 'local'
      ? 1
      : tab === 'favorites'
        ? 2
        : tab === 'recent'
          ? 3
          : tab === 'localmusic'
            ? 4
            : 5;
  }
  if (screen === 'deleted') return 6;
  if (screen === 'settings') return 7;
  return 8;
}

function normalizeMode(mode: unknown): PlayMode {
  const n = Number(mode);
  return n === 1 ? 1 : n === 2 ? 2 : 0;
}

/** 用一组歌曲构造队列 id，并确保当前歌曲在队列里。 */
function queueIdsFromSongs(list: Song[], currentId?: string | null): string[] {
  return ensureQueueCurrent(
    normalizeQueueIds((list || []).map((song) => song?.id)),
    currentId || '',
  );
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('input, textarea, select, button, a, [contenteditable="true"], [role="button"]'));
}

export default function App() {
  const [booted, setBooted] = useState(false);
  const [legal, setLegal] = useState<{ accepted: boolean } | null>(null);
  const [bootError, setBootError] = useState('');
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [songs, setSongs] = useState<Song[]>([]);
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [favoritesSync, setFavoritesSync] = useState<FavoritesSyncStatus | null>(null);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [deleted, setDeleted] = useState<DeletedRecord[]>([]);
  const [files, setFiles] = useState<FileState>({
    cachedIds: [],
    downloadedIds: [],
    downloadedSongs: [],
    localLyricIds: [],
  });
  const [localMusic, setLocalMusic] = useState<LocalMusicStatus>({
    folder: '',
    scannedAt: 0,
    songs: [],
    totalBytes: 0,
    scanning: false,
    error: '',
  });
  const [downloads, setDownloads] = useState<Record<string, DownloadJob>>({});
  const [covers, setCovers] = useState<Record<string, number>>({});
  const [auth, setAuth] = useState<AuthState>({ loggedIn: false, checking: true });
  const [screen, setScreen] = useState<Screen>('library');
  const screenRef = useRef<Screen>(screen);
  screenRef.current = screen;
  // 记录进入歌词页前的页面：从排行榜试听进入歌词页后，返回应回到排行榜而不是云盘音乐。
  const playerBackRef = useRef<Screen>('library');
  const [deletedBack, setDeletedBack] = useState<Screen>('library');
  const [tab, setTab] = useState<TabKey>('local');
  const [search, setSearch] = useState('');
  /** 真正驱动列表过滤/分组的防抖查询：输入保持即时响应，非空输入约 110ms 后再生效。 */
  const [appliedSearch, setAppliedSearch] = useState('');
  const [sortMode, setSortMode] = useState(0);
  const [limit, setLimit] = useState(150);
  const [locateTick, setLocateTick] = useState(0);
  const [tabLocateNonce, setTabLocateNonce] = useState(0);
  const pendingLocateRef = useRef<'startup' | 'tab' | null>('startup');
  const uploadRevealRef = useRef<{ id: string; titleKey: string } | null>(null);
  const [sortOpen, setSortOpen] = useState(false);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [lyricsOpen, setLyricsOpen] = useState(false);
  // 在线搜索独立窗口：启动即是全窗在线搜索（原生窗口可拖动/缩放）；主窗口内不再默认弹模态。
  const [onlineOpen, setOnlineOpen] = useState(STANDALONE_ONLINE_SEARCH);
  const onlineOpenRef = useRef(onlineOpen);
  onlineOpenRef.current = onlineOpen;
  const [onlineSeed, setOnlineSeed] = useState(STANDALONE_ONLINE_QUERY);
  useEffect(() => {
    if (STANDALONE_ONLINE_SEARCH) return;
    // 独立搜索窗点“停靠回主窗口”：主窗口打开同一关键词的在线搜索弹窗并定位回中。
    const off = api.on('online:open-modal', (payload: { query?: string } | null) => {
      setOnlineSeed(payload && payload.query ? String(payload.query) : '');
      setOnlineOpen(true);
    });
    return () => off();
  }, []);
  useEffect(() => {
    if (STANDALONE_ONLINE_SEARCH) document.title = '在线搜索 · 云音乐';
  }, []);
  const [playlistsOpen, setPlaylistsOpen] = useState(false);
  const [settingsFocus, setSettingsFocus] = useState('');
  const [onlineSongs, setOnlineSongs] = useState<Song[]>([]);
  const [revealedSongId, setRevealedSongId] = useState<string | null>(null);
  const [uploadRevealTick, setUploadRevealTick] = useState(0);
  const [confirmOptions, setConfirmOptions] = useState<ConfirmOptions | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [scan, setScan] = useState<ScanState>({
    running: false,
    found: 0,
    folders: 0,
    pages: 0,
    phase: 'done',
    cancelling: false,
  });
  const [statusLine, setStatusLine] = useState('');

  const [currentId, setCurrentId] = useState<string | null>(null);
  const [queueIds, setQueueIds] = useState<string[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [muted, setMuted] = useState(false);
  const [playMode, setPlayMode] = useState<PlayMode>(0);
  const [sourceNonce, setSourceNonce] = useState(0);
  const [lyricState, setLyricState] = useState<LyricState>(emptyLyric());
  const [lyricReloadTick, setLyricReloadTick] = useState(0);
  const [lyricOffset, setLyricOffset] = useState(0);
  const [lyricColor, setLyricColor] = useState('#1DB954');
  const [floatVisible, setFloatVisible] = useState(false);
  const [floatTwoLines, setFloatTwoLines] = useState(true);
  const [maximized, setMaximized] = useState(false);
  const [systemDark, setSystemDark] = useState(() =>
    window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : true,
  );

  const audioRef = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    // 播放器音效链：本机 Web Audio（均衡器/混响/3D/倍速/可视化）；失败时自动退化为原始音频。
    attachAudio(audioRef.current);
  }, [booted, appInfo?.mediaBase]);
  useEffect(() => {
    setSleepExpireHandler(() => {
      const audio = audioRef.current;
      if (audio && !audio.paused) audio.pause();
    });
    return () => setSleepExpireHandler(null);
  }, [booted]);
  const searchRef = useRef<HTMLInputElement>(null);
  const toastSeqRef = useRef(0);
  const toastTimersRef = useRef<Map<number, number>>(new Map());
  const confirmResolveRef = useRef<((value: boolean) => void) | null>(null);
  const currentIdRef = useRef<string | null>(null);
  const positionRef = useRef(0);
  const durationRef = useRef(0);
  const volumeRef = useRef(0.8);
  const playModeRef = useRef<PlayMode>(0);
  const wantPlayRef = useRef(false);
  const pendingSeekRef = useRef<number | null>(null);
  // 最近一次写入磁盘的播放状态签名：暂停/无变化时 1 秒定时器不再重复写盘。
  const playbackSigRef = useRef('');
  const retryRef = useRef(0);
  const searchDebounceRef = useRef<number | null>(null);
  useEffect(() => {
    if (searchDebounceRef.current !== null) window.clearTimeout(searchDebounceRef.current);
    if (!search.trim()) {
      searchDebounceRef.current = null;
      setAppliedSearch('');
      return;
    }
    searchDebounceRef.current = window.setTimeout(() => {
      searchDebounceRef.current = null;
      setAppliedSearch(search);
    }, 110);
    return () => {
      if (searchDebounceRef.current !== null) window.clearTimeout(searchDebounceRef.current);
    };
  }, [search]);
  const queueRef = useRef<Song[]>([]);
  const queueIdsRef = useRef<string[]>([]);
  const queueHydratedRef = useRef(false);
  // “下一首播放”的显式意图：随机模式下也优先播它一次，不改变整条队列的随机语义。
  const pinnedNextRef = useRef<string | null>(null);
  // 随机模式下已预选的下一首：预加载/自动缓存/实际切歌都优先消费同一首，避免缓存错歌。
  const plannedNextRef = useRef<string | null>(null);
  const songsRef = useRef<Song[]>([]);
  const songPoolRef = useRef<Song[]>([]);
  const deviceLocalSetRef = useRef<Set<string>>(new Set());
  const authRef = useRef<AuthState>(auth);
  useEffect(() => {
    let alive = true;
    void api.legal
      .status()
      .then((status) => { if (alive) setLegal({ accepted: Boolean(status && status.accepted) }); })
      .catch(() => { if (alive) setLegal({ accepted: false }); });
    return () => { alive = false; };
  }, []);
  const localSetRef = useRef<Set<string>>(new Set());
  const downloadsRef = useRef<Record<string, DownloadJob>>({});
  const settingsRef = useRef<Settings | null>(null);
  const organizeRef = useRef(true);
  const lyricRequestRef = useRef(0);
  // 当前歌曲的歌词是否已拿到（同步预填 / 本地缓存 / 手动选择）；避免切歌后等时长再闪一次 loading。
  const lyricLoadedSongRef = useRef<string | null>(null);
  const lyricAttemptedKeyRef = useRef('');
  const lyricTransientRetriesRef = useRef(0);
  const controlsRef = useRef<Controls>({
    togglePlay: () => {},
    play: () => {},
    pause: () => {},
    next: () => {},
    prev: () => {},
    autoNext: () => {},
    seekTo: () => {},
    onAudioError: () => {},
    onPlayReject: () => {},
  });
  const prevDownloadedRef = useRef<Set<string>>(new Set());
  const floatInitRef = useRef(false);
  const lastAudioWaitLogRef = useRef(0);
  const waitingSinceRef = useRef(0);

  // ----------------------------------------------------------- derived state
  const effectiveTheme: 'dark' | 'light' = settings
    ? settings.theme === 'system'
      ? systemDark
        ? 'dark'
        : 'light'
      : settings.theme
    : 'dark';
  const organize = settings?.organize ?? true;
  const mergeSameName = settings?.mergeSameName ?? false;
  // 设置项改为“同名歌曲合并”（默认关）：开启合并时 organizeSongs 才去重；
  // 关闭时同名各自显示。内部继续用 showDuplicates（= 是否保留同名多版本）复用旧筛选链路。
  const showDuplicates = !mergeSameName;

  const favLookup = useMemo(() => buildFavoriteLookup(favorites), [favorites]);
  const recentLookup = useMemo(
    () => new Map(recent.map((item) => [item.id, item.time])),
    [recent],
  );
  const downloadedSet = useMemo(() => new Set(files.downloadedIds), [files.downloadedIds]);
  const downloadedSongs = useMemo(() => {
    const listed = Array.isArray(files.downloadedSongs) ? files.downloadedSongs : [];
    if (listed.length > 0) return listed;
    // 兼容旧主进程返回值：只有 downloadedIds 时从当前曲库映射（新主进程始终带独立的设备级元数据）。
    if (files.downloadedIds.length > 0) {
      return songs.filter((song) => files.downloadedIds.includes(song.id));
    }
    return [];
  }, [files.downloadedSongs, files.downloadedIds, songs]);
  const localMusicSongs = useMemo(
    () => (Array.isArray(localMusic.songs) ? localMusic.songs : []),
    [localMusic.songs],
  );
  const localMusicIds = useMemo(
    () => new Set(localMusicSongs.map((song) => song.id)),
    [localMusicSongs],
  );
  const onlineSongIds = useMemo(() => new Set(onlineSongs.map((song) => song.id)), [onlineSongs]);
  // 本地音乐 = 设备本机可播歌曲：手动下载 + 设置里扫描的本机音频（设备级，不跟账号）。
  const deviceSongs = useMemo(() => {
    const seen = new Set<string>();
    const out: Song[] = [];
    for (const song of [...downloadedSongs, ...localMusicSongs]) {
      if (!song || !song.id || seen.has(song.id)) continue;
      seen.add(song.id);
      out.push(song);
    }
    return out;
  }, [downloadedSongs, localMusicSongs]);
  const songPool = useMemo(() => {
    const seen = new Set(songs.map((song) => song.id));
    const out = [...songs, ...deviceSongs.filter((song) => !seen.has(song.id))];
    for (const song of onlineSongs) {
      if (song && song.id && !seen.has(song.id)) {
        seen.add(song.id);
        out.push(song);
      }
    }
    return out;
  }, [songs, deviceSongs, onlineSongs]);
  const favoriteGroupCount = useMemo(
    () => favoriteDisplaySongs(songs, favorites, { organize, mergeSameName, search: '' }).length,
    [songs, favorites, organize, mergeSameName],
  );
  const localSet = useMemo(
    () => new Set([...files.cachedIds, ...files.downloadedIds, ...localMusicIds, ...onlineSongIds]),
    [files.cachedIds, files.downloadedIds, localMusicIds, onlineSongIds],
  );
  // 设备级歌曲：云盘手动下载 + 设置里扫描的本机音乐；这些歌曲的歌词偏移随本机歌词保存。
  const deviceLocalSet = useMemo(
    () => new Set([...files.downloadedIds, ...localMusicIds, ...onlineSongIds]),
    [files.downloadedIds, localMusicIds, onlineSongIds],
  );
  const currentIsLocal = Boolean(currentId && localSet.has(currentId));

  const visibleSongs = useMemo(
    () => {
      if (tab === 'favorites') {
        return favoriteDisplaySongs(songs, favorites, { organize, mergeSameName, search: appliedSearch });
      }
      if (tab === 'local') {
        return localDisplaySongs(songs, {
          organize,
          mergeSameName,
          favoriteLookup: favLookup,
          sortMode,
          search: appliedSearch,
        });
      }
      if (tab === 'localmusic') {
        return localDisplaySongs(deviceSongs, {
          organize,
          mergeSameName,
          favoriteLookup: favLookup,
          sortMode,
          search: appliedSearch,
        });
      }
      if (tab === 'downloaded') {
        return downloadedDisplaySongs(downloadedSongs, downloadedSet, {
          organize,
          mergeSameName,
          favoriteLookup: favLookup,
          sortMode,
          search: appliedSearch,
        });
      }
      return filterSongs(songs, sortMode, {
        tab,
        search: appliedSearch,
        organize,
        showDuplicates,
        recentLookup,
        favLookup,
        downloadedIds: downloadedSet,
      });
    },
    [
      songs,
      downloadedSongs,
      deviceSongs,
      favorites,
      sortMode,
      tab,
      appliedSearch,
      organize,
      showDuplicates,
      mergeSameName,
      recentLookup,
      favLookup,
      downloadedSet,
    ],
  );
  const displayedSongs = useMemo(() => visibleSongs.slice(0, limit), [visibleSongs, limit]);
  const fallbackQueue = useMemo(
    () =>
      localDisplaySongs(songs, {
        organize,
        mergeSameName,
        favoriteLookup: favLookup,
        sortMode,
        search: '',
      }),
    [songs, sortMode, organize, mergeSameName, favLookup],
  );
  // 用户从列表点歌时，用“当前可见列表”作为新的播放队列；搜索/切页本身不会改队列。
  const listQueueSongs = visibleSongs.length > 0 ? visibleSongs : fallbackQueue;
  const queueById = useMemo(() => new Map(songPool.map((song) => [song.id, song])), [songPool]);
  const playQueueSongs = useMemo(() => {
    const out: Song[] = [];
    for (const id of queueIds) {
      const song = queueById.get(id);
      if (song) out.push(song);
    }
    return out;
  }, [queueIds, queueById]);
  const queueUpcomingCount = useMemo(
    () => countQueueUpcoming(playQueueSongs.map((song) => song.id), currentId),
    [playQueueSongs, currentId],
  );
  const localPlanSongs = useMemo(
    () =>
      localDisplaySongs(songs, {
        organize,
        mergeSameName,
        favoriteLookup: favLookup,
        sortMode: 0,
        search: '',
      }),
    [songs, organize, mergeSameName, favLookup],
  );
  const localCount = localPlanSongs.length;
  // 本地音乐页 = 下载歌曲 + 设置里扫描的本机音频；设备级不跟账号。
  const localMusicDisplayCount = useMemo(
    () =>
      localDisplaySongs(deviceSongs, {
        organize,
        mergeSameName,
        favoriteLookup: favLookup,
        sortMode: 0,
        search: '',
      }).length,
    [deviceSongs, organize, mergeSameName, favLookup],
  );
  // 已下载页按“先筛选已下载候选，再选展示代表”的实际列表计数；候选来自设备级下载索引，换号不消失。
  const downloadedDisplayCount = useMemo(
    () =>
      downloadedDisplaySongs(downloadedSongs, downloadedSet, {
        organize,
        mergeSameName,
        favoriteLookup: favLookup,
        sortMode: 0,
        search: '',
      }).length,
    [downloadedSongs, downloadedSet, organize, mergeSameName, favLookup],
  );
  // “歌单共 X MB”= 当前云盘音乐歌单实际显示的全部歌曲（669 首为组代表版本）之和，
  // 不是只算已加载的当前页；切换合并/收藏/扫描重算，搜索不改变整张歌单大小。
  const localTotalBytes = useMemo(
    () => localPlanSongs.reduce((sum, song) => sum + (Number(song.size) || 0), 0),
    [localPlanSongs],
  );
  const currentSong = useMemo(
    () => (currentId ? songPool.find((song) => song.id === currentId) || null : null),
    [currentId, songPool],
  );
  const currentInfo = currentSong ? displayInfo(currentSong, organize) : null;
  const active: ActiveLyric = useMemo(
    () => activeLyric(lyricState.parsed, positionMs, lyricOffset, durationMs),
    [lyricState.parsed, positionMs, lyricOffset, durationMs],
  );
  const songTitle = currentInfo?.displayTitle || '云音乐';
  const floatCurrent = active.currentText || songTitle;
  const floatNext = active.nextText || '';
  const floatActive = Boolean(active.active && active.currentText);
  // 当前句总时长：桌面歌词浮窗按真实时间在本地逐帧推进扫光，不再依赖 ~100ms 一次的 IPC。
  const floatLineSpanMs = useMemo(() => {
    if (!active.active || active.index < 0) return 0;
    const lines = lyricState.parsed.lines || [];
    const start = lines[active.index]?.ms;
    if (typeof start !== 'number') return 0;
    const nextStart = lines[active.index + 1]?.ms;
    const end = typeof nextStart === 'number' ? nextStart : Math.max(durationMs, start + 1);
    return Math.max(1, end - start);
  }, [active.active, active.index, lyricState.parsed, durationMs]);

  // Keep refs in sync for callbacks and async handoffs.
  currentIdRef.current = currentId;
  positionRef.current = positionMs;
  durationRef.current = durationMs;
  volumeRef.current = volume;
  playModeRef.current = playMode;
  queueRef.current = playQueueSongs;
  songsRef.current = songs;
  songPoolRef.current = songPool;
  deviceLocalSetRef.current = deviceLocalSet;
  authRef.current = auth;
  localSetRef.current = localSet;
  downloadsRef.current = downloads;
  settingsRef.current = settings;
  organizeRef.current = organize;

  // --------------------------------------------------------------- helpers
  const pushToast = useCallback(
    (kind: ToastItem['kind'], title: string, message?: string) => {
      const id = ++toastSeqRef.current;
      setToasts((prev) => [...prev.slice(-3), { id, kind, title, message }]);
      const timer = window.setTimeout(
        () => {
          setToasts((prev) => prev.filter((toast) => toast.id !== id));
          toastTimersRef.current.delete(id);
        },
        kind === 'error' ? 6500 : 4500,
      );
      toastTimersRef.current.set(id, timer);
    },
    [],
  );
  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer) window.clearTimeout(timer);
    toastTimersRef.current.delete(id);
    setToasts((prev) => prev.filter((toast) => toast.id !== id));
  }, []);
  const askConfirm = useCallback(
    (options: ConfirmOptions) =>
      new Promise<boolean>((resolve) => {
        confirmResolveRef.current = resolve;
        setConfirmOptions(options);
      }),
    [],
  );
  const resolveConfirm = useCallback((value: boolean) => {
    setConfirmOptions(null);
    const resolve = confirmResolveRef.current;
    confirmResolveRef.current = null;
    if (resolve) resolve(value);
  }, []);
  const updateSettings = useCallback(
    async (patch: Partial<Settings>) => {
      try {
        const next = await api.settings.set(patch);
        setSettings(next);
        return next;
      } catch (err) {
        pushToast('error', '设置保存失败', err instanceof Error ? err.message : String(err));
        return undefined;
      }
    },
    [pushToast],
  );
  // 显式播放队列：数组只存 id，真正的歌曲由曲库映射；队列顺序变化立即落盘。
  const applyQueueIds = useCallback(
    (ids: string[], options: { persist?: boolean } = {}) => {
      const next = normalizeQueueIds(ids);
      queueIdsRef.current = next;
      plannedNextRef.current = null;
      const byId = new Map(songPoolRef.current.map((song) => [song.id, song]));
      queueRef.current = next
        .map((id) => byId.get(id))
        .filter((song): song is Song => Boolean(song));
      queueHydratedRef.current = true;
      setQueueIds(next);
      if (options.persist !== false) {
        void api.playback.save({ queueIds: next }).catch(() => {});
      }
    },
    [],
  );
  const handleQueueNextPlay = useCallback(
    (song: Song) => {
      if (!song) return;
      if (currentIdRef.current === song.id) {
        applyQueueIds(addQueueNext(queueIdsRef.current, currentIdRef.current, song.id));
        setCtxMenu(null);
        pushToast('info', '这首歌正在播放', displayInfo(song, organizeRef.current).displayTitle);
        return;
      }
      pinnedNextRef.current = song.id;
      plannedNextRef.current = null;
      const before = queueIdsRef.current;
      const next = addQueueNext(before, currentIdRef.current, song.id);
      applyQueueIds(next);
      setCtxMenu(null);
      const title = displayInfo(song, organizeRef.current).displayTitle;
      pushToast('success', '已加入下一首播放', title);
    },
    [applyQueueIds, pushToast],
  );
  const handleQueueReorder = useCallback(
    (fromSongId: string, toSongId: string) => {
      if (!fromSongId || !toSongId || fromSongId === toSongId) return;
      if (fromSongId === currentIdRef.current) return; // 当前歌曲固定，不能拖走
      if (toSongId === currentIdRef.current) return;
      const ids = queueIdsRef.current;
      const fromIndex = ids.indexOf(fromSongId);
      const toIndex = ids.indexOf(toSongId);
      if (fromIndex < 0 || toIndex < 0) return;
      const currentIndex = currentIdRef.current ? ids.indexOf(currentIdRef.current) : -1;
      // 当前歌曲是“已播 / 待播”的锚点：其它歌曲可以互相同侧排序，但不能跨过当前歌。
      if (
        currentIndex >= 0 &&
        ((fromIndex < currentIndex && toIndex > currentIndex) ||
          (fromIndex > currentIndex && toIndex < currentIndex))
      ) {
        return;
      }
      pinnedNextRef.current = null;
      applyQueueIds(moveQueueId(ids, fromIndex, toIndex));
    },
    [applyQueueIds],
  );
  const handleQueueRemove = useCallback(
    (songId: string) => {
      if (!songId || songId === currentIdRef.current) return;
      pinnedNextRef.current = null;
      applyQueueIds(removeQueueId(queueIdsRef.current, songId));
    },
    [applyQueueIds],
  );
  const handleQueueClearAfter = useCallback(() => {
    const before = queueIdsRef.current;
    const next = clearQueueAfter(before, currentIdRef.current);
    if (next.length === before.length) {
      pushToast('info', '没有可清空的后续歌曲');
      return;
    }
    pinnedNextRef.current = null;
    applyQueueIds(next);
    pushToast('success', '已清空后续队列', '当前歌曲和已播放歌曲保留。');
  }, [applyQueueIds, pushToast]);
  const handleQueueReplaceWithList = useCallback(() => {
    // 这里严格用“当前列表”（含搜索 / 分类筛选）重建；搜索无结果时不偷偷退回全库。
    if (!visibleSongs.length) {
      pushToast('info', '当前列表没有歌曲', '请清空搜索或切换到有歌曲的列表后再更新队列。');
      return;
    }
    const next = queueIdsFromSongs(visibleSongs, currentIdRef.current);
    pinnedNextRef.current = null;
    applyQueueIds(next);
    pushToast('success', '播放队列已更新', `已按当前列表重建 ${next.length} 首的队列。`);
  }, [applyQueueIds, pushToast, visibleSongs]);
  const handleToggleQueue = useCallback(() => {
    setQueueOpen((prev) => !prev);
    setDownloadsOpen(false);
    setSortOpen(false);
    setCtxMenu(null);
  }, []);
  const fetchAuthStatus = useCallback(async () => {
    setAuth((prev) => ({ ...prev, checking: true }));
    try {
      const result = await api.auth.status();
      setAuth({
        loggedIn: Boolean(result.loggedIn),
        checking: false,
        offline: Boolean(result.offline),
        known: result.known,
        provider: result.provider,
        providerLabel: result.providerLabel,
        account: result.account,
        providers: result.providers,
      });
    } catch {
      setAuth({ loggedIn: false, checking: false, offline: true });
    }
  }, []);
  const handleLoggedIn = useCallback(() => {
    void fetchAuthStatus();
  }, [fetchAuthStatus]);
  const handleOpenLogin = useCallback(() => {
    if (authRef.current.loggedIn) {
      // 已登录不再重复进登录页；账号入口统一到设置页顶部。
      setSettingsFocus('account');
      setScreen('settings');
      return;
    }
    if (authRef.current.provider === 'mcloud') {
      setSettingsFocus('account');
      setScreen('settings');
      return;
    }
    setQueueOpen(false);
    setLoginOpen(true);
  }, []);
  const handleProviderLogin = useCallback(
    async (provider: 'tianyi' | 'mcloud') => {
      if (authRef.current.checking) return;
      setQueueOpen(false);
      setCtxMenu(null);
      try {
        const status = await api.cloud.switchProvider(provider);
        if (status) {
          setAuth((prev) => ({
            ...prev,
            ...status,
            checking: false,
            offline: Boolean(status.offline),
            loggedIn: Boolean(status.loggedIn),
          }));
        }
        const label = provider === 'mcloud' ? '移动云盘' : '天翼云盘';
        if (status?.loggedIn) {
          pushToast('success', `已切换到${label}账号`, '该账号已登录，正在恢复曲库与收藏。');
          return;
        }
        if (provider === 'mcloud') {
          const ok = await api.mcloud.login();
          if (ok) pushToast('success', '移动云盘登录成功', '正在恢复该账号的曲库与收藏。');
        } else {
          setLoginOpen(true);
        }
      } catch (err) {
        pushToast('error', `${provider === 'mcloud' ? '移动云盘' : '天翼云盘'}登录失败`, err instanceof Error ? err.message : '');
      }
    },
    [pushToast],
  );

  // ------------------------------------------------------------- playback
  const handlePlayReject = useCallback(
    (error: unknown) => {
      const err = error as { name?: string; message?: string } | null;
      if (!err || err.name === 'AbortError' || err.name === 'NotSupportedError') return;
      if (err.name === 'NotAllowedError') {
        pushToast('info', '需要点击播放', '系统阻止了自动播放。');
        return;
      }
      void api.log(`play reject ${err.name || ''} ${err.message || ''}`).catch(() => {});
    },
    [pushToast],
  );

  const persistPlayback = useCallback((patch: Partial<PlaybackState> = {}) => {
    const state: Partial<PlaybackState> = {
      songId: currentIdRef.current || undefined,
      position: Math.round(positionRef.current),
      duration: Math.round(durationRef.current),
      playing: wantPlayRef.current,
      mode: playModeRef.current,
      volume: volumeRef.current,
      ts: Date.now(),
      ...patch,
    };
    const sig = `${state.songId || ''}|${state.position}|${state.duration}|${state.playing ? 1 : 0}|${state.mode}|${state.volume}`;
    if (sig === playbackSigRef.current) return;
    playbackSigRef.current = sig;
    void api.playback.save(state).catch(() => {
      if (playbackSigRef.current === sig) playbackSigRef.current = '';
    });
  }, []);

  /** 退出/关窗时用同步 IPC 落盘，确保最后播放位置在渲染进程销毁前写完。 */
  const flushPlayback = useCallback(() => {
    const state: Partial<PlaybackState> = {
      songId: currentIdRef.current || undefined,
      position: Math.round(positionRef.current),
      duration: Math.round(durationRef.current),
      playing: wantPlayRef.current,
      mode: playModeRef.current,
      volume: volumeRef.current,
      ts: Date.now(),
    };
    playbackSigRef.current = `${state.songId || ''}|${state.position}|${state.duration}|${state.playing ? 1 : 0}|${state.mode}|${state.volume}`;
    try {
      if (typeof api.playback.saveSync === 'function') api.playback.saveSync(state);
      else void api.playback.save(state).catch(() => {});
    } catch {
      /* ignore */
    }
  }, []);

  const seekTo = useCallback((ms: number, resume = false) => {
    const audio = audioRef.current;
    if (!audio) return;
    let target = Math.max(0, Number.isFinite(ms) ? ms : 0);
    if (Number.isFinite(audio.duration)) {
      target = Math.min(target, Math.max(0, audio.duration * 1000 - 50));
    }
    try {
      audio.currentTime = target / 1000;
    } catch {
      /* ignore */
    }
    positionRef.current = target;
    setPositionMs(target);
    if (resume) {
      // 进度条提交（点击/拖动结束）时如果当前是暂停状态，直接开始播放。
      wantPlayRef.current = true;
      if (audio.error || !audio.getAttribute('src')) {
        pendingSeekRef.current = target;
        retryRef.current = 0;
        setBuffering(true);
        setSourceNonce((n) => n + 1);
      } else if (audio.paused || audio.ended) {
        void audio.play().catch(handlePlayReject);
      }
    }
    // 拖动进度条/点歌词跳转后立即记忆新位置；暂停时 playing 仍为 false。
    persistPlayback({ position: Math.round(target) });
  }, [handlePlayReject, persistPlayback]);

  const seekFromProgress = useCallback(
    (ms: number) => seekTo(ms, true),
    [seekTo],
  );

  const playSong = useCallback(
    (song: Song, options: { openPlayer?: boolean; keepQueue?: boolean } = {}) => {
      if (!song) return;
      setRevealedSongId(null);
      const openPlayer = options.openPlayer !== false;
      if (!authRef.current.loggedIn && !localSetRef.current.has(song.id)) {
        pushToast(
          'info',
          '请先登录天翼云盘',
          '在线播放需要登录；已缓存、已下载或本地扫描的歌曲可以直接播放。',
        );
        setLoginOpen(true);
        return;
      }
      if (!options.keepQueue) {
        // 从列表 / 搜索结果 / 右键“播放”点歌：以这份列表作为新的播放上下文（仅显式点歌才替换）。
        pinnedNextRef.current = null;
        const source = listQueueSongs.length ? listQueueSongs : [song];
        applyQueueIds(queueIdsFromSongs(source, song.id));
      }
      const audio = audioRef.current;
      const wasSame = currentIdRef.current === song.id;
      if (!wasSame) {
        plannedNextRef.current = null;
        currentIdRef.current = song.id;
        positionRef.current = 0;
        durationRef.current = 0;
        pendingSeekRef.current = 0;
        retryRef.current = 0;
        wantPlayRef.current = true;
        lyricRequestRef.current += 1;
        // 切歌同一拍读取本地歌词（已改过/已选优先、其次已缓存），不等音频 metadata，不先闪“匹配中”。
        let preloadedLyric: LyricState = emptyLyric(true);
        try {
          preloadedLyric = lyricFromCache(api.lyrics.getCachedSync(song.id)) || preloadedLyric;
        } catch {
          /* 本地读取失败则保持 loading，随后走异步本地/联网兜底 */
        }
        lyricLoadedSongRef.current = preloadedLyric.raw ? song.id : null;
        lyricAttemptedKeyRef.current = '';
        setCurrentId(song.id);
        setPositionMs(0);
        setDurationMs(0);
        setBuffering(true);
        setLyricState(preloadedLyric);
        api.log(`play ${song.name}`).catch(() => {});
        // 刚切歌就退出/断电也不能记成上一首或从 0 开始。
        persistPlayback({ songId: song.id, position: 0, duration: 0, playing: true });
      } else {
        wantPlayRef.current = true;
        persistPlayback({ playing: true });
        if (audio) {
          if (audio.error || !audio.getAttribute('src')) {
            pendingSeekRef.current = positionRef.current;
            retryRef.current = 0;
            setBuffering(true);
            setSourceNonce((n) => n + 1);
          } else {
            void audio.play().catch(handlePlayReject);
          }
        }
      }
      // 最近播放：立即置顶，同时落盘（主进程负责去重和最多保留 200 首）。
      // 在线试听是临时合成歌曲（local:online:…），不写入最近播放、本地音乐或云盘曲库。
      if (!song.online && !String(song.id).startsWith('local:online:')) {
        setRecent((prev) => [
          { id: song.id, time: Date.now() },
          ...prev.filter((item) => item.id !== song.id),
        ].slice(0, 200));
        void api.recent
          .add(song.id)
          .then((result) => {
            if (result && Array.isArray(result.items)) setRecent(result.items);
          })
          .catch(() => {});
      }
      setSortOpen(false);
      setDownloadsOpen(false);
      setCtxMenu(null);
      if (openPlayer) {
        if (screenRef.current !== 'player') playerBackRef.current = screenRef.current;
        transitionToPlayer(song.id, () => setScreen('player'));
      }
    },
    [applyQueueIds, handlePlayReject, listQueueSongs, persistPlayback, pushToast],
  );

  const handlePlayFromQueue = useCallback(
    (song: Song) => {
      if (!song) return;
      pinnedNextRef.current = null;
      playSong(song, { openPlayer: false, keepQueue: true });
    },
    [playSong],
  );

  // 在线试听：主进程把音频准备到本机后，作为临时设备歌曲交给现有主播放器 / 歌词页。
  // 合成 id 为 local:online:…，不写云盘曲库、本地音乐、最近播放；上传到云盘后才进入曲库。
  const playOnlineTrack = useCallback(
    async (key: string): Promise<boolean> => {
      try {
        const result = await api.online.prepare(key);
        if (!result || !result.song) throw new Error('没有返回可试听的歌曲');
        const song = result.song;
        setOnlineSongs((prev) => [...prev.filter((item) => item.id !== song.id), song].slice(-8));
        // 同一次事件循环内立刻可被 queue / songPool / 播放鉴权命中，不等 React 重渲染。
        songPoolRef.current = [...songPoolRef.current.filter((item) => item.id !== song.id), song];
        localSetRef.current.add(song.id);
        deviceLocalSetRef.current.add(song.id);
        setRevealedSongId(null);
        applyQueueIds([song.id]);
        playSong(song, { openPlayer: true, keepQueue: true });
        return true;
      } catch (err) {
        pushToast('error', '在线试听失败', err instanceof Error ? err.message : '');
        return false;
      }
    },
    [applyQueueIds, playSong, pushToast],
  );

  // 在线搜索/排行榜上传成功：立即刷新当前账号云盘曲库，但默认留在原页面（不打断继续搜索）。
  // 只有点击“✓ 已在云盘”（locateExisting）或上传提示里的“去云盘音乐查看”才跳转定位/高亮。
  const handleOnlineUploaded = useCallback(
    (payload: { song?: Song; songs?: Song[]; name?: string; locateExisting?: boolean }) => {
      if (!payload || !payload.song) return;
      if (Array.isArray(payload.songs)) setSongs(payload.songs);
      // 以主进程落盘后的曲库为准再对齐一次，确保上传成功后立刻显示（无需手动扫描）。
      void api.library
        .get()
        .then((fresh) => {
          if (fresh && Array.isArray(fresh.songs)) setSongs(fresh.songs);
        })
        .catch(() => {});
      uploadRevealRef.current = {
        id: payload.song.id,
        titleKey: groupingTitleKey(payload.song),
      };
      pendingLocateRef.current = null;
      setRevealedSongId(null);
      setSortOpen(false);
      setDownloadsOpen(false);
      setQueueOpen(false);
      setCtxMenu(null);
      setLimit(150);
      if (payload.locateExisting) {
        setOnlineOpen(false);
        setSearch('');
        setTab('local');
        setScreen('library');
        void updateSettings({ tab: 'local' });
        setUploadRevealTick((n) => n + 1);
      }
    },
    [updateSettings],
  );

  // 上传成功后点提示里的“去云盘音乐查看”：只在这里主动跳转并定位，普通上传完成不再自动跳。
  const handleOpenUploadedInLibrary = useCallback(() => {
    setOnlineOpen(false);
    setSearch('');
    setAppliedSearch('');
    setAppliedSearch('');
    setSortOpen(false);
    setDownloadsOpen(false);
    setQueueOpen(false);
    setCtxMenu(null);
    setLimit(150);
    setTab('local');
    setScreen('library');
    void updateSettings({ tab: 'local' });
    setUploadRevealTick((n) => n + 1);
  }, [updateSettings]);

  const openPlayerFromBar = useCallback(() => {
    const id = currentIdRef.current;
    if (screenRef.current !== 'player') playerBackRef.current = screenRef.current;
    if (id) transitionToPlayer(id, () => setScreen('player'));
    else setScreen('player');
  }, []);

  const handleLeavePlayer = useCallback(() => {
    const id = currentIdRef.current;
    const back = playerBackRef.current || 'library';
    const apply = () => setScreen(back);
    // 从在线搜索试听进入歌词页再返回：搜索浮窗仍在（只是隐藏），不做整页 View Transition 截图动画，
    // 直接恢复搜索页；避免大弹窗 + 模糊层参与转场造成“返回顿一下”。
    if (onlineOpenRef.current || back === 'leaderboard') {
      apply();
      return;
    }
    if (id) transitionFromPlayer(id, apply);
    else apply();
  }, []);

  /**
   * 根据当前播放模式选出“向前”的下一首；预加载 / 滚动缓存 / 自动下一首 / 手动下一首共用。
   * 随机模式下首次选出后写入 plannedNextRef，后续预加载和真正切歌都消费同一首。
   */
  const pickNextForward = useCallback((): Song | null => {
    const queue = queueRef.current;
    if (!queue.length) return null;
    const picked = pickForwardQueueId(
      queue.map((song) => song.id),
      currentIdRef.current,
      playModeRef.current,
      {
        pinnedId: pinnedNextRef.current || '',
        plannedId: plannedNextRef.current || '',
        random: Math.random(),
      },
    );
    if (pinnedNextRef.current && picked.source !== 'pinned') {
      // 队列变化后已失效的 pinned 不能继续挡住随机预选。
      if (!queue.some((song) => song.id === pinnedNextRef.current)) pinnedNextRef.current = null;
    }
    if (picked.source === 'random' || picked.source === 'planned') {
      plannedNextRef.current = picked.nextId || null;
    }
    return queue.find((song) => song.id === picked.nextId) || null;
  }, []);

  /** 预加载 / 滚动缓存的下一首：单曲循环没有下一首；其它模式与实际切歌目标保持一致。 */
  const getUpcomingSong = useCallback((): Song | null => {
    if (playModeRef.current === 2) return null;
    const next = pickNextForward();
    if (!next || next.id === currentIdRef.current) return null;
    return next;
  }, [pickNextForward]);

  const goRelative = useCallback(
    (direction: 1 | -1, auto = false) => {
      const queue = queueRef.current;
      if (!queue.length) {
        pushToast('info', '播放队列为空', '在列表里点一首歌，或右键歌曲选择“下一首播放”。');
        return;
      }
      const idx = queue.findIndex((song) => song.id === currentIdRef.current);
      let next: Song | undefined;
      if (direction > 0) {
        // 顺序 / 随机 / 单曲循环的手动下一首都走同一选曲函数；随机复用已预选的 planned 目标。
        next = pickNextForward() || undefined;
      } else {
        next =
          idx >= 0
            ? queue[(idx - 1 + queue.length) % queue.length]
            : queue[queue.length - 1];
      }
      if (!next) return;
      if (next.id === pinnedNextRef.current) pinnedNextRef.current = null;
      plannedNextRef.current = null;
      if (next.id === currentIdRef.current) {
        const audio = audioRef.current;
        wantPlayRef.current = true;
        if (audio) {
          try {
            audio.currentTime = 0;
          } catch {
            /* ignore */
          }
          void audio.play().catch(handlePlayReject);
        }
        if (!auto) persistPlayback({ position: 0 });
        return;
      }
      playSong(next, { openPlayer: false, keepQueue: true });
    },
    [handlePlayReject, persistPlayback, pickNextForward, playSong, pushToast],
  );

  const handleNext = useCallback(() => {
    goRelative(1, false);
  }, [goRelative]);
  const handlePrev = useCallback(() => {
    goRelative(-1, false);
  }, [goRelative]);
  const handleAutoNext = useCallback(() => {
    if (playModeRef.current === 2) {
      const audio = audioRef.current;
      wantPlayRef.current = true;
      if (audio) {
        try {
          audio.currentTime = 0;
        } catch {
          /* ignore */
        }
        void audio.play().catch(handlePlayReject);
      }
      return;
    }
    goRelative(1, true);
  }, [goRelative, handlePlayReject]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!currentIdRef.current) {
      const queue = queueRef.current;
      if (queue.length) playSong(queue[0], { openPlayer: false, keepQueue: true });
      else if (listQueueSongs.length) playSong(listQueueSongs[0], { openPlayer: false });
      else pushToast('info', '曲库为空', '先登录并扫描云盘，或导入曲库。');
      return;
    }
    if (!audio) return;
    if (audio.paused || audio.ended) {
      wantPlayRef.current = true;
      persistPlayback({ playing: true });
      if (audio.error || !audio.getAttribute('src')) {
        pendingSeekRef.current = positionRef.current;
        retryRef.current = 0;
        setBuffering(true);
        setSourceNonce((n) => n + 1);
      } else {
        void audio.play().catch(handlePlayReject);
      }
    } else {
      wantPlayRef.current = false;
      audio.pause();
      persistPlayback();
    }
  }, [handlePlayReject, listQueueSongs, persistPlayback, playSong, pushToast]);

  const cycleMode = useCallback(() => {
    const next = ((playModeRef.current + 1) % 3) as PlayMode;
    playModeRef.current = next;
    plannedNextRef.current = null;
    setPlayMode(next);
    persistPlayback({ mode: next });
    void api.log(`play mode ${next}`).catch(() => {});
  }, [persistPlayback]);

  const handleVolume = useCallback(
    (value: number) => {
      const next = Math.min(1, Math.max(0, value));
      volumeRef.current = next;
      setVolume(next);
      const audio = audioRef.current;
      if (audio) {
        audio.volume = next;
        if (next > 0 && audio.muted) {
          audio.muted = false;
          setMuted(false);
        }
      }
      persistPlayback({ volume: next });
    },
    [persistPlayback],
  );

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (audioRef.current) audioRef.current.muted = next;
      return next;
    });
  }, []);

  const stopPlayback = useCallback(() => {
    lyricRequestRef.current += 1;
    lyricLoadedSongRef.current = null;
    lyricAttemptedKeyRef.current = '';
    pinnedNextRef.current = null;
    plannedNextRef.current = null;
    wantPlayRef.current = false;
    currentIdRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    positionRef.current = 0;
    durationRef.current = 0;
    setCurrentId(null);
    setIsPlaying(false);
    setBuffering(false);
    setPositionMs(0);
    setDurationMs(0);
    setLyricState(emptyLyric(false));
    setLyricsOpen(false);
    setScreen('library');
    // 主动停止（如退出登录）后不再恢复上一次歌曲。
    persistPlayback({ songId: undefined, position: 0, duration: 0, playing: false });
  }, [persistPlayback]);

  // 重扫/远端删除把当前歌从曲库移除后，停止“幽灵播放”（currentSong=null 但音频还在放）。
  useEffect(() => {
    if (!booted || !currentId) return;
    if (songPool.some((song) => song.id === currentId)) return;
    stopPlayback();
  }, [booted, currentId, songPool, stopPlayback]);

  const handleAudioError = useCallback(() => {
    const audio = audioRef.current;
    const id = currentIdRef.current;
    if (!audio || !id) return;
    const code = audio.error ? audio.error.code : 0;
    if (!wantPlayRef.current) {
      setBuffering(false);
      setIsPlaying(false);
      void api.log(`audio error while paused id=${id} code=${code}`).catch(() => {});
      return;
    }
    if (retryRef.current < 2) {
      retryRef.current += 1;
      pendingSeekRef.current = positionRef.current;
      setBuffering(true);
      const retryNo = retryRef.current;
      void api.log(`audio error retry ${retryNo} id=${id} code=${code}`).catch(() => {});
      if (id.startsWith('local:online:')) {
        // 断流续链：只让在线服务用原始 Track 重新 resolve；不调用云盘解析，不重置 wantPlay。
        // 解析期间若用户暂停/换歌，下一次加载按最新意图处理，旧回调不得重新播放。
        void api.online
          .refreshPreview(id, `audio-error-${retryNo}`)
          .catch((err) => {
            void api
              .log(`online relink failed id=${id} ${err instanceof Error ? err.message : String(err)}`)
              .catch(() => {});
          })
          .finally(() => {
            if (currentIdRef.current !== id) return;
            // 暂停中仍刷新源，但 wantPlayRef=false 时加载 effect 不会 play()。
            setSourceNonce((n) => n + 1);
          });
        return;
      }
      setSourceNonce((n) => n + 1);
      return;
    }
    wantPlayRef.current = false;
    persistPlayback({ playing: false });
    setIsPlaying(false);
    setBuffering(false);
    setLyricState((prev) => ({ ...prev, loading: false }));
    void api.log(`audio error fatal id=${id} code=${code}`).catch(() => {});
    pushToast(
      'error',
      '播放失败',
      id.startsWith('local:online:')
        ? '在线试听续链失败，请检查网络或原音源是否仍可用，再点击播放重试。'
        : '已尝试重新取链仍无法播放。请检查登录状态、网络，或点击播放重试。',
    );
  }, [persistPlayback, pushToast]);

  // --------------------------------------------------------------- scan/login
  const scanAuthRequiredRef = useRef(false);

  const handleScan = useCallback(async () => {
    if (!authRef.current.loggedIn) {
      setLoginOpen(true);
      pushToast('info', authRef.current.provider === 'mcloud' ? '请先登录移动云盘' : '请先登录天翼云盘', '登录后才能扫描云盘曲库。');
      return;
    }
    setSortOpen(false);
    setDownloadsOpen(false);
    setQueueOpen(false);
    setCtxMenu(null);
    setTab('local');
    setSearch('');
    setAppliedSearch('');
    setLimit(150);
    setScreen('library');
    setStatusLine('');
    void updateSettings({ tab: 'local' });
    scanAuthRequiredRef.current = false;
    setScan({
      running: true,
      found: 0,
      folders: 1,
      pages: 0,
      phase: 'start',
      cancelling: false,
    });
    try {
      const result: ScanResult = await api.library.scan();
      setSongs(result.songs || []);
      setScan((prev) => ({
        ...prev,
        running: false,
        cancelling: false,
        found: result.count ?? (result.songs ? result.songs.length : 0),
        phase: result.cancelled ? 'cancelled' : 'done',
      }));
      if (result.cancelled) {
        setStatusLine('已取消扫描，保留原曲库');
        return;
      }
      if (result.empty) {
        setStatusLine(result.message || '扫描完成，未找到音乐文件');
        pushToast('info', '没有找到音乐文件', result.message || '云盘里没有符合条件的音频。');
        return;
      }
      if (result.partial) {
        setStatusLine(`扫描完成，共 ${result.count} 首（部分页面读取失败）`);
        pushToast(
          'info',
          '扫描完成，但有部分页面失败',
          `共 ${result.count} 首，${result.errors || 0} 个目录/页码读取失败。可以稍后重扫。`,
        );
      } else {
        setStatusLine(`扫描完成，共 ${result.count} 首`);
        pushToast('success', '扫描完成', `曲库现有 ${result.count} 首歌曲`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '扫描失败';
      setScan((prev) => ({ ...prev, running: false, cancelling: false, phase: 'error' }));
      if (scanAuthRequiredRef.current) {
        setAuth((prev) => ({ ...prev, loggedIn: false, checking: false }));
      }
      pushToast('error', '扫描失败', message);
      try {
        const lib = await api.library.get();
        setSongs(lib.songs || []);
      } catch {
        /* ignore */
      }
    }
  }, [pushToast, updateSettings]);

  const handleCancelScan = useCallback(async () => {
    if (!scan.running || scan.cancelling) return;
    setScan((prev) => ({ ...prev, cancelling: true }));
    try {
      await api.library.cancelScan();
    } catch (err) {
      setScan((prev) => ({ ...prev, cancelling: false }));
      pushToast('error', '取消扫描失败', err instanceof Error ? err.message : '');
    }
  }, [pushToast, scan.cancelling, scan.running]);

  const handleLogout = useCallback(async () => {
    const ok = await askConfirm({
      title: '退出登录？',
      message:
        '会退出当前账号并清空本机“我喜欢的”收藏、已删除记录和账号同步状态（重新登录后会从云盘名单恢复）；云盘音乐曲库随账号保存、退出后隐藏，手动下载歌曲、本地音乐和本机歌词会保留，本账号的封面/歌词缓存也保留。需要重新登录才能在线播放或扫描云盘。',
      confirmText: '退出登录',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.auth.logout();
      stopPlayback();
      applyQueueIds([]);
      setQueueOpen(false);
      setAuth({ loggedIn: false, checking: false });
      setFavorites([]);
      setFavoritesSync(null);
      pushToast('info', '已退出登录', '云盘收藏与曲库已随账号收起；“本地音乐”和已下载歌曲、本机歌词仍保留在本机。');
    } catch (err) {
      pushToast('error', '退出登录失败', err instanceof Error ? err.message : '');
    }
  }, [applyQueueIds, askConfirm, pushToast, stopPlayback]);

  // ----------------------------------------------------------- favorites etc.
  const handleToggleFavorite = useCallback(
    async (song: Song) => {
      if (song.online || String(song.id).startsWith('local:online:')) {
        pushToast('info', '在线试听歌曲', '在线试听歌曲不参与收藏；上传到云盘后再收藏。');
        return;
      }
      if (localMusicIds.has(song.id) && !songs.some((item) => item.id === song.id)) {
        pushToast('info', '本地扫描歌曲', '本机扫描的歌曲不参与云盘收藏与同步。');
        return;
      }
      try {
        const result = await api.favorites.toggle(song);
        setFavorites(result.items);
      } catch (err) {
        pushToast('error', '收藏操作失败', err instanceof Error ? err.message : '');
      }
    },
    [localMusicIds, pushToast, songs],
  );

  const handleSyncFavorites = useCallback(async () => {
    try {
      const result = await api.favorites.sync();
      const items = await api.favorites.get();
      setFavorites(items || []);
      if (result && result.ok) {
        pushToast('success', '云盘同步完成', result.message || '已与云端共享名单同步。');
      } else if (result && result.queued) {
        pushToast('info', '正在同步', '请稍候再试。');
      } else {
        pushToast('error', '云盘同步失败', (result && result.message) || '请稍后重试。');
      }
    } catch (err) {
      pushToast('error', '云盘同步失败', err instanceof Error ? err.message : String(err));
    }
  }, [pushToast]);

  const handleSelectTab = useCallback(
    (nextTab: TabKey) => {
      const apply = () => {
        pendingLocateRef.current = 'tab';
        // 上传后留在搜索页时已记住待定位新歌：稍后点「云盘音乐」仍高亮；切到其它 tab 才清掉。
        if (nextTab !== 'local') uploadRevealRef.current = null;
        setRevealedSongId(null);
        setTabLocateNonce((value) => value + 1);
        setTab(nextTab);
        setLimit(150);
        setScreen('library');
        setSortOpen(false);
        setDownloadsOpen(false);
        setQueueOpen(false);
        setCtxMenu(null);
        void updateSettings({ tab: nextTab });
      };
      if (screen === 'player') {
        // 正在播放页也可以通过侧栏直接切到歌单页：沿用封面收回/播放条上浮的退场。
        const id = currentIdRef.current;
        if (id) transitionFromPlayer(id, apply);
        else transitionSection(apply, 0);
        return;
      }
      if (screen === 'library' && tab === nextTab) {
        apply();
        return;
      }
      const direction = Math.sign(
        navigationIndex('library', nextTab) - navigationIndex(screen, tab),
      ) as -1 | 0 | 1;
      transitionSection(apply, direction);
    },
    [updateSettings, screen, tab],
  );

  const openDeleted = useCallback(
    (from: 'library' | 'settings') => {
      const apply = () => {
        setDeletedBack(from);
        setSortOpen(false);
        setDownloadsOpen(false);
        setQueueOpen(false);
        setCtxMenu(null);
        setScreen('deleted');
      };
      if (screen === 'player') {
        const id = currentIdRef.current;
        if (id) transitionFromPlayer(id, apply);
        else transitionSection(apply, 0);
        return;
      }
      const direction = Math.sign(6 - navigationIndex(screen, tab)) as -1 | 0 | 1;
      transitionSection(apply, direction);
    },
    [screen, tab],
  );

  const openSettings = useCallback(() => {
    if (screen === 'settings') return;
    const apply = () => {
      setSortOpen(false);
      setDownloadsOpen(false);
      setQueueOpen(false);
      setCtxMenu(null);
      setScreen('settings');
    };
    if (screen === 'player') {
      const id = currentIdRef.current;
      if (id) transitionFromPlayer(id, apply);
      else transitionSection(apply, 0);
      return;
    }
    transitionSection(apply, Math.sign(7 - navigationIndex(screen, tab)) as -1 | 0 | 1);
  }, [screen, tab]);

  const handleLeaveSettings = useCallback(() => {
    const direction = Math.sign(
      navigationIndex('library', tab) - navigationIndex('settings', tab),
    ) as -1 | 0 | 1;
    transitionSection(() => setScreen('library'), direction);
  }, [tab]);

  const handleLeaveDeleted = useCallback(() => {
    const target = deletedBack === 'settings' ? 7 : navigationIndex('library', tab);
    transitionSection(
      () => setScreen(deletedBack),
      Math.sign(target - navigationIndex('deleted', tab)) as -1 | 0 | 1,
    );
  }, [deletedBack, tab]);

  // 排行榜入口也走和其它侧栏页面一致的 View Transition（之前直接 setScreen 导致无切换动画）。
  const openLeaderboard = useCallback(() => {
    if (screen === 'leaderboard') return;
    const apply = () => {
      setSortOpen(false);
      setDownloadsOpen(false);
      setQueueOpen(false);
      setCtxMenu(null);
      setScreen('leaderboard');
    };
    if (screen === 'player') {
      const id = currentIdRef.current;
      if (id) transitionFromPlayer(id, apply);
      else transitionSection(apply, 0);
      return;
    }
    const direction = Math.sign(0 - navigationIndex(screen, tab)) as -1 | 0 | 1;
    transitionSection(apply, direction);
  }, [screen, tab]);

  // 启动后自动找到当前歌曲：必要时切回云盘音乐并加载到当前行，再让列表滚动定位。
  useEffect(() => {
    const mode = pendingLocateRef.current;
    if (!booted || !mode || screen !== 'library') return;
    if (!currentId || !songPool.some((song) => song.id === currentId)) {
      pendingLocateRef.current = null;
      return;
    }
    const index = visibleSongs.findIndex((song) => song.id === currentId);
    if (index < 0) {
      const targetTab: TabKey = songs.some((song) => song.id === currentId) ? 'local' : 'localmusic';
      if (mode === 'startup' && (tab !== targetTab || search.trim())) {
        if (search) {
    setSearch('');
    setAppliedSearch('');
          setLimit(150);
        }
        if (tab !== targetTab) {
          setTab(targetTab);
          setLimit(150);
          void updateSettings({ tab: targetTab });
        }
        return;
      }
      pendingLocateRef.current = null;
      return;
    }
    pendingLocateRef.current = null;
    if (index >= limit) {
      setLimit(Math.min(visibleSongs.length, index + 40));
    }
    setLocateTick((tick) => tick + 1);
  }, [
    booted,
    screen,
    currentId,
    songs,
    songPool,
    visibleSongs,
    tab,
    search,
    limit,
    tabLocateNonce,
    updateSettings,
  ]);

  // 在线搜索上传成功后：等曲库/可见列表刷新，定位并高亮新歌（同名合并时定位同组代表行）。
  useEffect(() => {
    const pending = uploadRevealRef.current;
    if (!pending || !booted || screen !== 'library' || tab !== 'local' || search.trim()) return;
    const hit =
      visibleSongs.find((song) => song.id === pending.id) ||
      (pending.titleKey ? visibleSongs.find((song) => groupingTitleKey(song) === pending.titleKey) : null);
    if (!hit) return;
    uploadRevealRef.current = null;
    const index = visibleSongs.findIndex((song) => song.id === hit.id);
    setRevealedSongId(hit.id);
    if (index >= limit) setLimit(Math.min(visibleSongs.length, index + 40));
    setLocateTick((tick) => tick + 1);
    window.setTimeout(() => {
      setRevealedSongId((current) => (current === hit.id ? null : current));
    }, 6000);
  }, [uploadRevealTick, visibleSongs, screen, tab, search, limit, booted]);

  const handleSelectSort = useCallback(
    (mode: number) => {
      setSortMode(mode);
      setSortOpen(false);
      setLimit(150);
      void updateSettings({ sortMode: mode });
    },
    [updateSettings],
  );

  const handleCycleTheme = useCallback(() => {
    const current = settingsRef.current?.theme || 'dark';
    const next = current === 'dark' ? 'light' : current === 'light' ? 'system' : 'dark';
    void updateSettings({ theme: next });
  }, [updateSettings]);

  // --------------------------------------------------------------- downloads
  const handleDownloadAction = useCallback(
    async (song: Song) => {
      if (!song) return;
      if (localSetRef.current.has(song.id)) return;
      if (!authRef.current.loggedIn) {
        setLoginOpen(true);
        pushToast('info', '请先登录天翼云盘', '下载歌曲需要登录。');
        return;
      }
      const job = downloadsRef.current[song.id];
      try {
        if (job?.state === 'downloading') {
          await api.downloads.pause(song.id);
        } else if (job?.state === 'paused' || job?.state === 'failed') {
          const nextJob = await api.downloads.resume(song.id);
          if (nextJob && nextJob.songId) {
            setDownloads((prev) => ({ ...prev, [nextJob.songId]: nextJob }));
          }
        } else {
          const nextJob = await api.downloads.start(song.id);
          if (nextJob && nextJob.songId) {
            setDownloads((prev) => ({ ...prev, [nextJob.songId]: nextJob }));
          }
        }
      } catch (err) {
        pushToast('error', '下载操作失败', err instanceof Error ? err.message : '');
      }
    },
    [pushToast],
  );

  const pauseDownload = useCallback(
    async (songId: string) => {
      try {
        await api.downloads.pause(songId);
      } catch (err) {
        pushToast('error', '暂停下载失败', err instanceof Error ? err.message : '');
      }
    },
    [pushToast],
  );
  const resumeDownload = useCallback(
    async (songId: string) => {
      if (!authRef.current.loggedIn) {
        setLoginOpen(true);
        pushToast('info', '请先登录天翼云盘', '继续下载需要登录。');
        return;
      }
      try {
        const job = await api.downloads.resume(songId);
        if (job && job.songId) setDownloads((prev) => ({ ...prev, [job.songId]: job }));
      } catch (err) {
        pushToast('error', '继续下载失败', err instanceof Error ? err.message : '');
      }
    },
    [pushToast],
  );
  const cancelDownload = useCallback(
    async (songId: string) => {
      try {
        await api.downloads.cancel(songId);
      } catch (err) {
        pushToast('error', '取消下载失败', err instanceof Error ? err.message : '');
      }
    },
    [pushToast],
  );
  const handleOpenDownloadFolder = useCallback(async () => {
    try {
      await api.downloads.openFolder();
    } catch {
      /* ignore */
    }
  }, []);

  // ----------------------------------------------------------- context menu
  const openContextMenu = useCallback((song: Song, x: number, y: number) => {
    setSortOpen(false);
    setDownloadsOpen(false);
    setQueueOpen(false);
    setCtxMenu({ song, x, y });
  }, []);

  const handleDeleteLocal = useCallback(
    async (song: Song) => {
      if (localMusicIds.has(song.id)) {
        pushToast('info', '本机扫描歌曲', '请在 设置 → 本地音乐 里清除扫描结果或重新扫描。');
        return;
      }
      const ok = await askConfirm({
        title: '删除本地文件？',
        message: `会删除《${displayInfo(song, organizeRef.current).displayTitle}》的自动缓存和手动下载文件，曲库记录和收藏都会保留。`,
        confirmText: '删除本地文件',
        danger: true,
      });
      if (!ok) return;
      try {
        const state = await api.files.deleteLocal(song.id);
        setFiles(state);
        pushToast('success', '已删除本地文件', displayInfo(song, organizeRef.current).displayTitle);
      } catch (err) {
        pushToast('error', '删除本地文件失败', err instanceof Error ? err.message : '');
      }
    },
    [askConfirm, localMusicIds, pushToast],
  );

  const handleDeleteFromLibrary = useCallback(
    async (song: Song) => {
      const ok = await askConfirm({
        title: '从曲库删除？',
        message: `《${displayInfo(song, organizeRef.current).displayTitle}》会从曲库列表移除，并记录到「已从曲库删除」里，可以随时恢复。`,
        confirmText: '从曲库删除',
        danger: true,
      });
      if (!ok) return;
      try {
        const result = await api.library.delete(song.id);
        setSongs(result.songs);
        setDeleted(result.deleted);
        // 删除请求等待期间用户可能已经切歌或重排队列：在 await 之后重新取最新快照再决定接替歌曲。
        const queueNow = queueRef.current;
        const removedIndex = queueNow.findIndex((item) => item.id === song.id);
        const nextSong =
          removedIndex >= 0 ? queueNow[(removedIndex + 1) % queueNow.length] : queueNow[0] || null;
        pinnedNextRef.current = null;
        applyQueueIds(removeQueueId(queueIdsRef.current, song.id));
        if (currentIdRef.current === song.id) {
          if (nextSong && nextSong.id !== song.id) {
            playSong(nextSong, { openPlayer: false, keepQueue: true });
          } else {
            stopPlayback();
          }
        }
        pushToast('success', '已从曲库删除', displayInfo(song, organizeRef.current).displayTitle);
      } catch (err) {
        pushToast('error', '删除失败', err instanceof Error ? err.message : '');
      }
    },
    [applyQueueIds, askConfirm, playSong, pushToast, stopPlayback],
  );

  const handleRestoreDeleted = useCallback(
    async (record: DeletedRecord) => {
      try {
        const result = await api.library.restoreDeleted(record);
        setSongs(result.songs);
        setDeleted(result.deleted);
        if (result.song) {
          pushToast('success', '已恢复到曲库', displayInfo(record, organizeRef.current).displayTitle);
        } else {
          pushToast('info', '该记录已不在删除名单', '可能已在其它设备恢复，曲库已刷新。');
        }
      } catch (err) {
        pushToast('error', '恢复失败', err instanceof Error ? err.message : '');
      }
    },
    [pushToast],
  );

  // ---------------------------------------------------------- lyrics actions
  const applyLyric = useCallback((result: LyricResponse) => {
    lyricRequestRef.current += 1;
    const parsed = result.lrc ? parseLrc(result.lrc) : EMPTY_PARSED;
    lyricLoadedSongRef.current = result.lrc && currentIdRef.current ? String(currentIdRef.current) : null;
    lyricAttemptedKeyRef.current = '';
    setLyricState({
      raw: result.lrc,
      parsed,
      source: result.source || '',
      loading: false,
      chosen: Boolean(result.chosen),
    });
  }, []);

  const handleLyricOffset = useCallback(
    (delta: number) => {
      const next = Math.max(-30000, Math.min(30000, lyricOffset + delta));
      setLyricOffset(next);
      const playingId = currentIdRef.current;
      if (!playingId) return;
      // 三端统一：偏移针对“这首歌”，不是全局。设备歌曲写设备层（设备层 canonical）；
      // 云盘歌曲写当前账号按歌曲的偏移并复用收藏名单同步。
      const saving = deviceLocalSet.has(playingId)
        ? api.localLyrics.setOffset(playingId, next)
        : api.lyrics.setOffset(playingId, next);
      void saving.catch((err) =>
        api.log(`lyric offset save fail ${err instanceof Error ? err.message : ''}`),
      );
    },
    [deviceLocalSet, lyricOffset],
  );

  const handleLyricColor = useCallback(
    (color: string) => {
      setLyricColor(color);
      void updateSettings({ lyricColor: color });
    },
    [updateSettings],
  );

  const handleSeekLine = useCallback(
    (ms: number) => {
      seekTo(Math.max(0, ms - lyricOffset));
    },
    [lyricOffset, seekTo],
  );

  const handleOpenLyricsSearch = useCallback(() => {
    if (!currentSong) {
      pushToast('info', '还没有歌曲', '先播放一首歌再换歌词。');
      return;
    }
    setQueueOpen(false);
    setLyricsOpen(true);
  }, [currentSong, pushToast]);

  const handleToggleDesktopLyrics = useCallback(async () => {
    try {
      const next = await api.desktopLyrics.setVisible(!floatVisible);
      setSettings(next);
      setFloatVisible(next.floatVisible);
    } catch (err) {
      pushToast('error', '桌面歌词操作失败', err instanceof Error ? err.message : '');
    }
  }, [floatVisible, pushToast]);

  const handleToggleTwoLines = useCallback(async () => {
    const next = !floatTwoLines;
    setFloatTwoLines(next);
    const saved = await updateSettings({ floatTwoLines: next });
    if (!saved) setFloatTwoLines(!next);
  }, [floatTwoLines, updateSettings]);

  // ------------------------------------------------------------------ boot
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [
          info,
          savedSettings,
          library,
          favoriteItems,
          deletedItems,
          playback,
          fileState,
          jobs,
          recentItems,
          favoriteSyncState,
          localMusicState,
        ] = await Promise.all([
          api.app.info(),
          api.settings.get(),
          api.library.get(),
          api.favorites.get(),
          api.library.listDeleted(),
          api.playback.get(),
          api.files.state(),
          api.downloads.list(),
          api.recent.list(),
          api.favorites.syncState().catch(() => null),
          api.localMusic.status().catch(() => null),
        ]);
        if (cancelled) return;
        setAppInfo(info);
        setSettings(savedSettings);
        setSongs(library.songs || []);
        setFavorites(favoriteItems || []);
        setFavoritesSync(favoriteSyncState || null);
        setDeleted(deletedItems || []);
        setFiles(fileState);
        prevDownloadedRef.current = new Set(fileState.downloadedIds || []);
        if (localMusicState) setLocalMusic(localMusicState);
        setDownloads(jobs || {});
        setSortMode(savedSettings.sortMode);
        setTab(savedSettings.tab);
        // 偏移按歌曲读取（当前歌曲由下方 offset effect 载入）；旧全局值仅由主进程一次性迁移后清零。
        setLyricOffset(0);
        setLyricColor(savedSettings.lyricColor);
        setFloatVisible(savedSettings.floatVisible);
        setFloatTwoLines(savedSettings.floatTwoLines);

        const mode = normalizeMode(playback.mode);
        playModeRef.current = mode;
        setPlayMode(mode);
        const savedVolume =
          typeof playback.volume === 'number'
            ? Math.min(1, Math.max(0, playback.volume))
            : Math.min(1, Math.max(0, savedSettings.volume));
        volumeRef.current = savedVolume;
        setVolume(savedVolume);

        const bootSongs: Song[] = [
          ...(library.songs || []),
          ...(fileState.downloadedSongs || []),
          ...(localMusicState?.songs || []),
        ];
        const savedSong = playback.songId
          ? bootSongs.find((song: Song) => song.id === String(playback.songId))
          : null;
        let initialRecent: RecentItem[] = Array.isArray(recentItems) ? recentItems : [];
        if (savedSong) {
          currentIdRef.current = savedSong.id;
          setCurrentId(savedSong.id);
          const savedPos = Math.max(0, Number(playback.position) || 0);
          positionRef.current = savedPos;
          setPositionMs(savedPos);
          const savedDuration = Math.max(0, Number(playback.duration) || 0);
          durationRef.current = savedDuration;
          setDurationMs(savedDuration);
          pendingSeekRef.current = savedPos;
          retryRef.current = 0;
          // 启动只恢复上次歌曲与断点，不自动播放（即使用户上次关窗时正在放）；
          // 用户点播放按钮后才从断点继续。避免“一开启就出声”。
          wantPlayRef.current = false;
          setIsPlaying(false);
          setBuffering(false);
          persistPlayback({
            songId: savedSong.id,
            position: savedPos,
            duration: savedDuration,
            playing: false,
          });
          // 启动恢复的歌也先直接读本地歌词，避免“歌已经回来了歌词还在匹配”。
          try {
            const cachedLyric = lyricFromCache(api.lyrics.getCachedSync(savedSong.id));
            if (cachedLyric) {
              lyricLoadedSongRef.current = savedSong.id;
              setLyricState(cachedLyric);
            }
          } catch {
            /* ignore：交给下面的异步读取/联网兜底 */
          }
          // 保证当前歌曲一定出现在“最近播放”里（比如从旧数据升级或手动改过播放记录时）。
          if (!initialRecent.some((item) => item.id === savedSong.id)) {
            initialRecent = [{ id: savedSong.id, time: Date.now() }, ...initialRecent].slice(0, 200);
            void api.recent
              .add(savedSong.id)
              .then((result) => {
                if (!cancelled && result && Array.isArray(result.items)) setRecent(result.items);
              })
              .catch(() => {});
          }
        }
        setRecent(initialRecent);

        // 新版有持久化队列时原样恢复（过滤已不在曲库的歌，当前歌缺失则补回队首）；
        // 旧版没有 queueIds 字段则留给下面的首轮初始化 effect，用当前列表建立默认队列。
        if (Array.isArray(playback.queueIds)) {
          const byId = new Map(bootSongs.map((song: Song) => [song.id, song]));
          const savedQueue = normalizeQueueIds(playback.queueIds).filter((id) => byId.has(id));
          const initialQueue = ensureQueueCurrent(savedQueue, savedSong ? savedSong.id : '');
          queueIdsRef.current = initialQueue;
          queueRef.current = initialQueue
            .map((id) => byId.get(id))
            .filter((song): song is Song => Boolean(song));
          queueHydratedRef.current = true;
          setQueueIds(initialQueue);
        }

        setBooted(true);
        void fetchAuthStatus();
        void api.windowControls
          .isMaximized()
          .then((value) => {
            if (!cancelled) setMaximized(Boolean(value));
          })
          .catch(() => {});
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchAuthStatus]);

  // 旧版升级：没有持久化队列时，首次启动用当前可见列表建立显式队列；之后搜索/切页不会改它。
  useEffect(() => {
    if (!booted || queueHydratedRef.current) return;
    const source = listQueueSongs.length ? listQueueSongs : currentSong ? [currentSong] : [];
    if (!source.length) {
      if (!songs.length) queueHydratedRef.current = true;
      return;
    }
    applyQueueIds(queueIdsFromSongs(source, currentIdRef.current));
  }, [booted, listQueueSongs, currentSong, songs.length, applyQueueIds]);

  // 歌曲从曲库移除（本机删除 / 手机端同步删除）后，把失效 id 从队列里清掉。
  useEffect(() => {
    if (!booted || !queueHydratedRef.current) return;
    const valid = new Set(songPool.map((song) => song.id));
    const current = queueIdsRef.current;
    const pruned = current.filter((id) => valid.has(id));
    if (pruned.length === current.length) return;
    applyQueueIds(pruned);
  }, [booted, songPool, applyQueueIds]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
    document.documentElement.style.colorScheme = effectiveTheme;
  }, [effectiveTheme]);

  // 切换页面或曲库分类时收起播放队列，避免浮层跨页残留。
  useEffect(() => {
    setQueueOpen(false);
  }, [screen, tab]);

  useEffect(
    () => () => {
      for (const timer of toastTimersRef.current.values()) window.clearTimeout(timer);
      toastTimersRef.current.clear();
    },
    [],
  );

  // Keep local UI flags in sync when settings are updated from anywhere.
  useEffect(() => {
    if (!settings) return;
    setSortMode(settings.sortMode);
    setLyricColor(settings.lyricColor);
    setFloatVisible(settings.floatVisible);
    setFloatTwoLines(settings.floatTwoLines);
    setTab((prev) => (prev === settings.tab ? prev : settings.tab));
  }, [settings]);

  useEffect(() => {
    if (!booted || floatInitRef.current) return;
    floatInitRef.current = true;
    if (settings?.floatVisible) {
      void api.desktopLyrics.setVisible(true).catch(() => {});
    }
  }, [booted, settings?.floatVisible]);

  // ------------------------------------------------------- main-process events
  useEffect(() => {
    const offs: Array<() => void> = [];
    offs.push(
      api.on('scan:progress', (progress: ScanProgress) => {
        setScan((prev) => ({
          ...prev,
          running: progress.running,
          found: progress.found,
          folders: progress.folders,
          pages: progress.pages,
          phase: progress.phase,
          cancelling:
            progress.phase === 'done' ||
            progress.phase === 'cancelled' ||
            progress.phase === 'error'
              ? false
              : prev.cancelling,
        }));
      }),
    );
    offs.push(
      api.on('scan:batch', (payload: { songs?: Song[] }) => {
        if (!payload || !Array.isArray(payload.songs)) return;
        setSongs((prev) => mergeSongs(prev, payload.songs as Song[]));
      }),
    );
    offs.push(
      api.on('scan:done', (result: ScanResult) => {
        setSongs(result.songs || []);
        setScan((prev) => ({
          ...prev,
          running: false,
          cancelling: false,
          found: result.count ?? (result.songs ? result.songs.length : 0),
          phase: 'done',
        }));
      }),
    );
    offs.push(
      api.on('scan:error', (payload: { message?: string; authRequired?: boolean }) => {
        scanAuthRequiredRef.current = Boolean(payload && payload.authRequired);
        setScan((prev) => ({
          ...prev,
          running: false,
          cancelling: false,
          phase: 'error',
        }));
        if (payload?.authRequired) {
          setAuth((prev) => ({ ...prev, loggedIn: false, checking: false }));
        }
      }),
    );
    offs.push(
      api.on('covers:changed', (ids: unknown) => {
        if (!Array.isArray(ids)) return;
        setCovers((prev) => {
          const next = { ...prev };
          for (const id of ids) {
            if (typeof id === 'string') next[id] = (next[id] || 0) + 1;
          }
          return next;
        });
      }),
    );
    offs.push(
      api.on('downloads:changed', (jobs: Record<string, DownloadJob>) => {
        setDownloads(jobs || {});
      }),
    );
    offs.push(api.on('files:changed', (state: FileState) => setFiles(state)));
    offs.push(
      api.on('localMusic:changed', (status: LocalMusicStatus) => {
        if (status) setLocalMusic(status);
      }),
    );
    offs.push(
      api.on('library:uploaded', (payload: { song?: Song; songs?: Song[]; name?: string }) => {
        handleOnlineUploaded(payload || {});
      }),
    );
    offs.push(
      api.on(
        'library:uploadsSynced',
        (payload: { added?: number; updated?: number; addedNames?: string[] }) => {
          const added = Number(payload && payload.added) || 0;
          const updated = Number(payload && payload.updated) || 0;
          if (!added && !updated) return;
          void api.library
            .get()
            .then((fresh) => {
              if (fresh && Array.isArray(fresh.songs)) setSongs(fresh.songs);
            })
            .catch(() => {});
          const names = (payload && payload.addedNames) || [];
          pushToast(
            'success',
            '云盘音乐已同步',
            added > 0
              ? `新增 ${added} 首${names.length ? `：${names.slice(0, 3).join('、')}${added > 3 ? ' 等' : ''}` : ''}`
              : `更新 ${updated} 首`,
          );
        },
      ),
    );
    offs.push(
  api.on('auth:changed', (payload: { loggedIn?: boolean; provider?: 'tianyi' | 'mcloud' }) => {
  const loggedIn = Boolean(payload && payload.loggedIn);
  const was = authRef.current.loggedIn;
  setAuth((prev) => ({
    ...prev,
    provider: payload?.provider || prev.provider || 'tianyi',
    providerLabel: (payload?.provider || prev.provider) === 'mcloud' ? '移动云盘' : '天翼云盘',
    loggedIn,
    checking: false,
    offline: false,
  }));
  if (payload?.provider || loggedIn) {
    void api.cloud.status().then((status) => {
      setAuth((prev) => ({
        ...prev,
        loggedIn: Boolean(status.loggedIn),
        checking: false,
        offline: Boolean(status.offline),
        known: status.known,
        provider: status.provider,
        providerLabel: status.providerLabel,
        account: status.account,
        providers: status.providers,
      }));
    }).catch(() => {});
  }
        if (was && !loggedIn) {
          pushToast('info', '登录状态已失效', '请重新登录后再进行在线播放、扫描或下载。');
        }
      }),
    );
    offs.push(
      api.on('library:songUpdated', (updated: Song) => {
        if (!updated || !updated.id) return;
        setSongs((prev) =>
          prev.map((song) => (song.id === updated.id ? { ...song, ...updated } : song)),
        );
      }),
    );
    offs.push(
      api.on(
        'library:syncChanged',
        (payload: { songs?: Song[]; deleted?: DeletedRecord[] }) => {
          // 9.9.8：云同步把手机端的删除/恢复事件应用到了本机曲库，刷新本地列表与已删除名单
          if (!payload || typeof payload !== 'object') return;
          if (Array.isArray(payload.songs)) setSongs(payload.songs);
          if (Array.isArray(payload.deleted)) setDeleted(payload.deleted);
        },
      ),
    );
    offs.push(api.on('window:maximized', (value: boolean) => setMaximized(Boolean(value))));
    offs.push(
      api.on('desktopLyrics:visible', (payload: { visible?: boolean }) => {
        const visible = Boolean(payload && payload.visible);
        setFloatVisible(visible);
        setSettings((prev) => (prev ? { ...prev, floatVisible: visible } : prev));
      }),
    );
    offs.push(
      api.on(
        'desktopLyrics:options',
        (payload: { vertical?: boolean; color?: string; fontScale?: number }) => {
        // 桌面歌词浮窗右上角的“方向 / 色卡”改动会回写设置，主窗口同步状态，避免下一帧扫光把它冲掉。
        if (!payload || typeof payload !== 'object') return;
        const patch: Partial<Settings> = {};
        if (typeof payload.color === 'string') patch.lyricColor = payload.color;
        if (typeof payload.vertical === 'boolean') patch.floatVertical = payload.vertical;
        if (typeof payload.fontScale === 'number') patch.floatFontScale = payload.fontScale;
        if (Object.keys(patch).length === 0) return;
        if (typeof patch.lyricColor === 'string') setLyricColor(patch.lyricColor);
        setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
        },
      ),
    );
    offs.push(
      api.on('tray:command', (command: string) => {
        if (command === 'toggle') controlsRef.current.togglePlay();
        else if (command === 'next') controlsRef.current.next();
        else if (command === 'prev') controlsRef.current.prev();
      }),
    );
    offs.push(
      api.on('favorites:changed', (items: FavoriteItem[]) => {
        setFavorites(Array.isArray(items) ? items : []);
      }),
    );
    offs.push(
      api.on('favorites:sync', (payload: FavoritesSyncStatus) => {
        if (!payload || typeof payload !== 'object') return;
        setFavoritesSync(payload);
        // 用户点收藏后的自动同步给一次简短反馈；启动/定时同步保持安静。
        if (payload.userAction && !payload.manual && settingsRef.current?.syncToast !== false) {
          if (payload.state === 'ok') {
            pushToast('success', '云盘同步完成', '收藏 / 删除记录已同步到云盘。');
          } else if (payload.state === 'error') {
            pushToast('error', '云盘自动同步失败', '自动同步未生效时可在收藏页或设置里点“手动同步”重试。');
          }
        }
      }),
    );
    offs.push(
  api.on('account:changed', (payload?: { provider?: 'tianyi' | 'mcloud' }) => {
  // 账号切换（含直接换号）：先停掉旧账号的播放/歌词界面与内存数据，再按新账号重读。
  stopPlayback();
        applyQueueIds([]);
        setQueueOpen(false);
        setDeleted([]);
        setFavorites([]);
  setFavoritesSync(null);
  setCovers({});
  void api.cloud.status().then((status) => {
    setAuth((prev) => ({
      ...prev,
      loggedIn: Boolean(status.loggedIn),
      checking: false,
      offline: Boolean(status.offline),
      known: status.known,
      provider: status.provider || payload?.provider || 'tianyi',
      providerLabel: status.providerLabel,
      account: status.account,
      providers: status.providers,
    }));
  }).catch(() => {});
        void api.settings
          .get()
          .then((next) => {
            if (!next) return;
            setSettings(next);
          })
          .catch(() => {});
        void api.library
          .get()
          .then((result) => setSongs(result.songs || []))
          .catch(() => {});
        void api.recent
          .list()
          .then((result: unknown) =>
            setRecent(
              Array.isArray(result)
                ? result
                : result && Array.isArray((result as { items?: unknown[] }).items)
                  ? ((result as { items: RecentItem[] }).items || [])
                  : [],
            ),
          )
          .catch(() => {});
        void api.files
          .state()
          .then((next) => setFiles(next))
          .catch(() => {});
        void api.downloads
          .list()
          .then((jobs) => setDownloads(jobs || {}))
          .catch(() => {});
      }),
    );
    offs.push(
      api.on('lyrics:cleared', () => {
        // 设置里清空歌词缓存后：当前歌词必须立刻失效并重新匹配，不能继续显示旧歌词。
        lyricRequestRef.current += 1;
        lyricLoadedSongRef.current = null;
        lyricAttemptedKeyRef.current = '';
        lyricTransientRetriesRef.current = 0;
        setLyricState(emptyLyric(Boolean(currentIdRef.current)));
        setLyricReloadTick((n) => n + 1);
      }),
    );
    return () => {
      for (const off of offs) off();
    };
  }, [applyQueueIds, handleOnlineUploaded, pushToast, stopPlayback]);

  // ---------------------------------------------------------- audio pipeline
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const requestPlay = (reason: string) => {
      if (!wantPlayRef.current || !audio.paused || !audio.getAttribute('src')) return;
      const id = currentIdRef.current || '';
      void audio.play().then(
        () => { void api.log(`audio play accepted reason=${reason} id=${id} ready=${audio.readyState}`).catch(() => {}); },
        (err) => {
          void api.log(`audio play rejected reason=${reason} id=${id} ${err && err.name ? err.name : ''} ${err && err.message ? String(err.message).slice(0, 120) : ''}`).catch(() => {});
          controlsRef.current.onPlayReject(err);
        },
      );
    };
    const onPlay = () => {
      setIsPlaying(true);
      void api.log(`audio play event id=${currentIdRef.current || ''} ready=${audio.readyState}`).catch(() => {});
    };
    const onPause = () => {
      setIsPlaying(false);
      if (!audio.ended) void api.log(`audio pause event id=${currentIdRef.current || ''} pos=${Math.round(audio.currentTime * 1000)}`).catch(() => {});
    };
    const onTimeUpdate = () => {
      const ms = audio.currentTime * 1000;
      if (Number.isFinite(ms)) {
        positionRef.current = ms;
        setPositionMs(ms);
      }
    };
    const applyDuration = () => {
      const ms = Number.isFinite(audio.duration) ? audio.duration * 1000 : 0;
      durationRef.current = ms;
      setDurationMs(ms);
    };
    const onLoadedMetadata = () => {
      applyDuration();
      if (pendingSeekRef.current != null) {
        const saved = Math.max(0, pendingSeekRef.current);
        pendingSeekRef.current = null;
        const max = Number.isFinite(audio.duration)
          ? Math.max(0, audio.duration * 1000 - 50)
          : saved;
        const target = Math.min(saved, max);
        if (target > 0) {
          try {
            audio.currentTime = target / 1000;
          } catch {
            /* ignore */
          }
          positionRef.current = target;
          setPositionMs(target);
        }
      }
      if (wantPlayRef.current && audio.paused) requestPlay('loadedmetadata');
    };
    const onPlaying = () => {
      void api.log(`audio playing id=${currentIdRef.current || ''} pos=${Math.round(audio.currentTime * 1000)}`).catch(() => {});
      const waited = waitingSinceRef.current ? Date.now() - waitingSinceRef.current : 0;
      waitingSinceRef.current = 0;
      if (waited > 300) {
        void api
          .log(
            `audio resume id=${currentIdRef.current || ''} waited=${waited}ms pos=${Math.round(positionRef.current)}`,
          )
          .catch(() => {});
      }
      setBuffering(false);
      setIsPlaying(true);
    };
    const onWaiting = () => {
      setBuffering(true);
      const now = Date.now();
      if (!waitingSinceRef.current) waitingSinceRef.current = now;
      if (now - lastAudioWaitLogRef.current > 2500) {
        lastAudioWaitLogRef.current = now;
        const id = currentIdRef.current;
        if (id) {
          let ahead = 0;
          try {
            const t = audio.currentTime;
            for (let i = 0; i < audio.buffered.length; i += 1) {
              if (audio.buffered.start(i) - 0.3 <= t && t <= audio.buffered.end(i) + 0.1) {
                ahead = Math.max(0, audio.buffered.end(i) - t);
                break;
              }
            }
          } catch {
            /* ignore */
          }
          void api
            .log(
              `audio wait id=${id} pos=${Math.round(positionRef.current)} ahead=${ahead.toFixed(1)}s ready=${audio.readyState}`,
            )
            .catch(() => {});
        }
      }
    };
    const onCanPlay = () => {
      setBuffering(false);
      // 首次 play() 偶发被切源/音频上下文启动打断时，数据可播后按用户意图自动续上。
      if (wantPlayRef.current && audio.paused) requestPlay('canplay-retry');
    };
    const onEnded = () => {
      if (audio.error) return;
      wantPlayRef.current = false;
      controlsRef.current.autoNext();
    };
    const onError = () => controlsRef.current.onAudioError();
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('timeupdate', onTimeUpdate);
    audio.addEventListener('durationchange', applyDuration);
    audio.addEventListener('loadedmetadata', onLoadedMetadata);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('canplay', onCanPlay);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('timeupdate', onTimeUpdate);
      audio.removeEventListener('durationchange', applyDuration);
      audio.removeEventListener('loadedmetadata', onLoadedMetadata);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('canplay', onCanPlay);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
    };
  }, [booted]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!currentId || !appInfo) {
      if (!currentId) {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      }
      return;
    }
    currentIdRef.current = currentId;
    const url = `${appInfo.mediaBase}/stream/${encodeURIComponent(currentId)}?s=${sourceNonce}&t=${Date.now()}`;
    audio.src = url;
    audio.volume = volumeRef.current;
    audio.muted = muted;
    audio.loop = playModeRef.current === 2;
    setBuffering(true);
    audio.load();
    if (wantPlayRef.current) {
      void audio.play().catch(handlePlayReject);
    }
    // volume/muted intentionally read at load time; their own effects sync later changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, appInfo?.mediaBase, sourceNonce, handlePlayReject]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = muted;
    }
  }, [volume, muted]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.loop = playMode === 2;
  }, [playMode]);

  useEffect(() => {
    if (!isPlaying) return;
    let raf = 0;
    let last = 0;
    const tick = (time: number) => {
      if (time - last >= 100) {
        last = time;
        const audio = audioRef.current;
        if (audio) {
          const ms = audio.currentTime * 1000;
          if (Number.isFinite(ms)) {
            positionRef.current = ms;
            setPositionMs(ms);
          }
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [isPlaying]);

  // 歌词：切歌后立刻只读本地（用户选过/改过的优先，其次自动缓存），不等音频 metadata。
  // 正常点歌/自动下一首在 playSong 里已同步预填，这里兜底启动恢复等路径并处理未命中。
  useEffect(() => {
    lyricRequestRef.current += 1;
    lyricTransientRetriesRef.current = 0;
    if (!currentSong) {
      lyricLoadedSongRef.current = null;
      lyricAttemptedKeyRef.current = '';
      setLyricState(emptyLyric(false));
      return;
    }
    if (lyricLoadedSongRef.current === currentSong.id) return; // playSong 已同步预填
    lyricLoadedSongRef.current = null;
    lyricAttemptedKeyRef.current = '';
    setLyricState(emptyLyric(true));
    const requestId = lyricRequestRef.current;
    void api.lyrics
      .getCached(currentSong.id)
      .then((local) => {
        if (requestId !== lyricRequestRef.current) return;
        if (lyricLoadedSongRef.current === currentSong.id) return;
        const next = lyricFromCache(local);
        if (!next) return;
        lyricLoadedSongRef.current = currentSong.id;
        setLyricState(next);
      })
      .catch(() => {});
  }, [currentSong?.id]);

  // 歌词：本地没有缓存时，等音频时长可用再联网匹配（命中本地时不再进这里，也不再有 120ms 等待）。
  const durationSeconds = Math.round((Number.isFinite(durationMs) ? durationMs : 0) / 1000);
  useEffect(() => {
    if (!currentSong || durationSeconds <= 0) return;
    if (lyricLoadedSongRef.current === currentSong.id) return;
    const key = `${currentSong.id}|${durationSeconds}`;
    if (lyricAttemptedKeyRef.current === key) return;
    const requestId = ++lyricRequestRef.current;
    lyricAttemptedKeyRef.current = key;
    setLyricState((prev) => ({ ...prev, loading: true }));
    void api.lyrics
      .get(currentSong.id, durationSeconds * 1000, false)
      .then((result) => {
        if (requestId !== lyricRequestRef.current) return;
        if (lyricLoadedSongRef.current === currentSong.id) return;
        const parsed = result.lrc ? parseLrc(result.lrc) : EMPTY_PARSED;
        setLyricState({
          raw: result.lrc,
          parsed,
          source: result.source || '',
          loading: false,
          chosen: Boolean(result.chosen),
        });
        if (result.lrc) {
          lyricLoadedSongRef.current = currentSong.id;
          lyricTransientRetriesRef.current = 0;
        } else if (result.transient && lyricTransientRetriesRef.current < 3) {
          // 网络类临时失败：8 秒后自动重试（最多 3 次），不用等用户换歌或手动重搜。
          lyricTransientRetriesRef.current += 1;
          window.setTimeout(() => {
            if (requestId !== lyricRequestRef.current) return;
            if (lyricLoadedSongRef.current === currentSong.id) return;
            lyricAttemptedKeyRef.current = '';
            setLyricReloadTick((n) => n + 1);
          }, 8000);
        }
      })
      .catch((err) => {
        if (requestId !== lyricRequestRef.current) return;
        setLyricState((prev) => ({ ...prev, loading: false }));
        void api.log(`lyric load fail ${err instanceof Error ? err.message : ''}`).catch(() => {});
      });
    // currentSong is intentionally represented by id/name; avoid refetching on position updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    currentSong?.id,
    currentSong?.name,
    currentSong?.artist,
    currentSong?.title,
    durationSeconds,
    lyricReloadTick,
  ]);

  // 三端统一：歌词偏移按歌曲保存（±30000），不是全局。
  // 设备歌曲读设备层（下载 / 本机扫描 / 在线试听），云盘歌曲读当前账号按歌曲的偏移；无记录=0。
  useEffect(() => {
    if (!currentId) return;
    let cancelled = false;
    const loading = deviceLocalSet.has(currentId)
      ? api.localLyrics.get(currentId).then((record) => Number(record?.offsetMs) || 0)
      : api.lyrics.getOffset(currentId);
    void loading
      .then((value) => {
        if (!cancelled) setLyricOffset(Math.max(-30000, Math.min(30000, Number(value) || 0)));
      })
      .catch(() => {
        if (!cancelled) setLyricOffset(0);
      });
    return () => {
      cancelled = true;
    };
  }, [currentId, deviceLocalSet, lyricReloadTick]);

  // 换歌词弹窗固定属于打开时的歌曲：切歌立即关闭，避免异步保存把 A 的歌词套到 B 上。
  useEffect(() => {
    setLyricsOpen(false);
  }, [currentId]);

  // 每秒落盘一次（含 fsync）；关闭/退出时同步落盘，断电最多丢约 1 秒进度。
  useEffect(() => {
    if (!booted) return;
    const timer = window.setInterval(() => persistPlayback(), 1000);
    const onBeforeUnload = () => flushPlayback();
    const onPageHide = () => flushPlayback();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushPlayback();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      document.removeEventListener('visibilitychange', onVisibility);
      flushPlayback();
    };
  }, [booted, persistPlayback, flushPlayback]);

  useEffect(() => {
    if (!booted) return;
    const prev = prevDownloadedRef.current;
    const now = new Set(files.downloadedIds);
    const fresh = [...now].filter((id) => !prev.has(id));
    prevDownloadedRef.current = now;
    for (const id of fresh.slice(0, 3)) {
      const song = songPoolRef.current.find((item) => item.id === id);
      pushToast(
        'success',
        '下载完成',
        song ? displayInfo(song, organizeRef.current).displayTitle : id,
      );
    }
  }, [files.downloadedIds, booted, pushToast]);

  useEffect(() => {
    if (!appInfo || displayedSongs.length === 0) return;
    void api.covers.prefetch(displayedSongs.slice(0, 200).map((song) => song.id)).catch(() => {});
  }, [appInfo, displayedSongs]);

  useEffect(() => {
    if (!appInfo || !currentId) return;
    void api.covers.prefetch([currentId]).catch(() => {});
  }, [appInfo, currentId]);

  // 下一首滚动缓存：目标与自动下一首一致（顺序=下一首；随机=同一预选；单曲循环不预加载）。
  // 在线流也会在当前播放稳定后后台缓存；只有 buffering 时暂缓，避免和当前歌抢带宽。
  useEffect(() => {
    if (!isPlaying || buffering || !currentId || !auth.loggedIn) return;
    const next = getUpcomingSong();
    if (!next || next.id === currentId) return;
    // 已在本机（下载 / 本机扫描 / 已缓存）的下一首不需要再缓存或解析云链接。
    if (localSetRef.current.has(next.id)) return;
    const prefetchTimer = window.setTimeout(() => {
      void api.player.prefetch(next.id).catch(() => {});
    }, 300);
    let cacheTimer: number | undefined;
    if (settingsRef.current?.preload) {
      // 本机当前歌不占下载带宽：更早启动下一首后台缓存；在线流先留出起播窗口再让路并发缓存。
      const cacheDelay = currentIsLocal ? 500 : 1800;
      cacheTimer = window.setTimeout(() => {
        if (!authRef.current.loggedIn) return;
        // 随机模式预选若已变化（模式/队列），旧定时器目标也不应再缓存。
        if (playModeRef.current === 1 && plannedNextRef.current !== next.id) return;
        void api.cache.auto(next.id).catch(() => {});
      }, cacheDelay);
    }
    return () => {
      window.clearTimeout(prefetchTimer);
      if (cacheTimer) window.clearTimeout(cacheTimer);
    };
  }, [
    isPlaying,
    buffering,
    currentId,
    auth.loggedIn,
    settings?.preload,
    currentIsLocal,
    playMode,
    queueIds,
    getUpcomingSong,
  ]);

  useEffect(() => {
    if (!floatVisible) return;
    void api.desktopLyrics
      .update({
        current: floatCurrent,
        next: floatNext,
        progress: active.progress,
        color: lyricColor,
        twoLines: floatTwoLines,
        vertical: Boolean(settings?.floatVertical),
        playing: isPlaying,
        advancing: isPlaying && !buffering,
        spanMs: floatLineSpanMs,
        title: songTitle,
        active: floatActive,
      })
      .catch(() => {});
  }, [
    floatVisible,
    floatCurrent,
    floatNext,
    active.progress,
    lyricColor,
    floatTwoLines,
    settings?.floatVertical,
    isPlaying,
    buffering,
    floatLineSpanMs,
    songTitle,
    floatActive,
  ]);

  useEffect(() => {
    if (!currentInfo) return;
    void api.player
      .nowPlaying({
        songId: currentSong?.id,
        local: currentIsLocal,
        title: currentInfo.displayTitle,
        artist: currentInfo.displayArtist,
        playing: isPlaying,
      })
      .catch(() => {});
  }, [
    currentSong?.id,
    currentInfo?.displayTitle,
    currentInfo?.displayArtist,
    isPlaying,
    currentIsLocal,
  ]);

  // Windows media overlay / media keys.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.metadata = currentSong
        ? new MediaMetadata({
            title: currentInfo?.displayTitle || currentSong.name,
            artist: currentInfo?.displayArtist || '未知歌手',
            album: '云音乐 · 天翼云盘',
            artwork: appInfo
              ? [
                  {
                    src: `${appInfo.mediaBase}/cover/${encodeURIComponent(currentSong.id)}?v=${
                      covers[currentSong.id] || 0
                    }`,
                    sizes: '512x512',
                    type: 'image/jpeg',
                  },
                ]
              : [],
          })
        : null;
    } catch {
      /* ignore */
    }
    ms.playbackState = !currentSong ? 'none' : isPlaying ? 'playing' : 'paused';
  }, [currentSong, currentInfo?.displayTitle, currentInfo?.displayArtist, appInfo, covers, isPlaying]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        /* ignore unsupported actions */
      }
    };
    set('play', () => controlsRef.current.play());
    set('pause', () => controlsRef.current.pause());
    set('previoustrack', () => controlsRef.current.prev());
    set('nexttrack', () => controlsRef.current.next());
    set('seekto', (details) => {
      if (typeof details.seekTime === 'number') controlsRef.current.seekTo(details.seekTime * 1000);
    });
    set('stop', () => controlsRef.current.pause());
    return () => {
      set('play', null);
      set('pause', null);
      set('previoustrack', null);
      set('nexttrack', null);
      set('seekto', null);
      set('stop', null);
    };
  }, []);

  // Handlers object used by audio events and the tray.
  controlsRef.current = {
    togglePlay,
    next: handleNext,
    prev: handlePrev,
    autoNext: handleAutoNext,
    seekTo,
    onAudioError: handleAudioError,
    onPlayReject: handlePlayReject,
    play: () => {
      if (!currentIdRef.current) {
        togglePlay();
        return;
      }
      const audio = audioRef.current;
      if (!audio) return;
      wantPlayRef.current = true;
      if (audio.error || !audio.getAttribute('src')) {
        pendingSeekRef.current = positionRef.current;
        retryRef.current = 0;
        setBuffering(true);
        setSourceNonce((n) => n + 1);
      } else {
        void audio.play().catch(handlePlayReject);
      }
    },
    pause: () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        wantPlayRef.current = false;
        audio.pause();
        persistPlayback();
      }
    },
  };

  // Keyboard shortcuts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const targetEl = event.target instanceof HTMLElement ? event.target : null;
      // 设置页录音快捷键时由录制控件独占按键，不能被全局播放/搜索快捷键截走。
      if (targetEl && targetEl.closest('[data-shortcut-capture="true"]')) return;
      const modalOpen = loginOpen || lyricsOpen || Boolean(confirmOptions);
      if (event.key === 'Escape') {
        if (queueOpen) {
          setQueueOpen(false);
          return;
        }
        if (!modalOpen) {
          setSortOpen(false);
          setDownloadsOpen(false);
          setCtxMenu(null);
        }
        return;
      }
      if (modalOpen) return;
      const typing = isTypingTarget(event.target);
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        if (screen === 'library' && !typing) {
          event.preventDefault();
          searchRef.current?.focus();
        }
        return;
      }
      if (typing || event.repeat) return;
      if (event.code === 'Space' && !isInteractiveTarget(event.target)) {
        event.preventDefault();
        controlsRef.current.togglePlay();
        return;
      }
      if (event.altKey && event.key === 'ArrowRight') {
        event.preventDefault();
        controlsRef.current.next();
      } else if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        controlsRef.current.prev();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmOptions, loginOpen, lyricsOpen, queueOpen, screen]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    window.addEventListener('blur', close);
    return () => window.removeEventListener('blur', close);
  }, [ctxMenu]);

  // ------------------------------------------------------------------ render
  if (!legal || !legal.accepted) {
    return (
      <div className="app legal-app" data-theme={effectiveTheme}>
        <TitleBar
          maximized={maximized}
          onMinimize={() => void api.windowControls.minimize()}
          onToggleMaximize={() => void api.windowControls.toggleMaximize()}
          onClose={() => void api.windowControls.close()}
        />
        {legal ? (
          <LegalConsentScreen onAccepted={() => setLegal({ accepted: true })} />
        ) : (
          <div className="legal-consent-shell">
            <LoaderCircle size={26} className="spin" />
          </div>
        )}
      </div>
    );
  }

  if (!booted || !settings || !appInfo) {
    return (
      <div className="boot-screen">
        <img className="boot-icon" src="./icon.png" alt="" draggable={false} />
        <h1>云音乐</h1>
        {bootError ? (
          <>
            <p className="boot-error">启动失败：{bootError}</p>
            <button className="btn btn-glass" onClick={() => window.location.reload()}>
              重新加载
            </button>
          </>
        ) : (
          <>
            <p>天翼云盘音乐 · 电脑版</p>
            <LoaderCircle size={22} className="spin boot-spin" />
          </>
        )}
      </div>
    );
  }

  const activeCount = Object.values(downloads).filter(
    (job) => job.state === 'downloading',
  ).length;
  const floatingPanel = downloadsOpen;
  const isPlayerScreen = screen === 'player';
  const currentJob = currentSong ? downloads[currentSong.id] : undefined;

  return (
    <div className="app" data-theme={effectiveTheme}>
      <TitleBar
        maximized={maximized}
        onMinimize={() => void api.windowControls.minimize()}
        onToggleMaximize={() =>
          void api.windowControls
            .toggleMaximize()
            .then((value) => setMaximized(Boolean(value)))
            .catch(() => {})
        }
        onClose={() => void api.windowControls.close()}
      />

      <div className="app-body">
        <Sidebar
          tab={tab}
          screen={screen}
          localCount={localCount}
          favCount={favoriteGroupCount}
          recentCount={recent.length}
          localMusicCount={localMusicDisplayCount}
          downloadedCount={downloadedDisplayCount}
          deletedCount={deleted.length}
          info={appInfo}
          settings={settings}
          auth={auth}
          currentSong={currentSong}
          isPlaying={isPlaying}
          coverSrc={(id) =>
            `${appInfo.mediaBase}/cover/${encodeURIComponent(id)}?v=${covers[id] || 0}`
          }
          onSelectTab={handleSelectTab}
          onOpenPlayer={openPlayerFromBar}
          onOpenSettings={openSettings}
          onOpenDeleted={() => openDeleted('library')}
          onOpenLeaderboard={openLeaderboard}
          onOpenPlaylists={() => setPlaylistsOpen(true)}
          onOpenLogin={handleOpenLogin}
          onCycleTheme={handleCycleTheme}
        />

        <main className="main">
          {screen === 'library' && (
            <LibraryView
              settings={settings}
              auth={auth}
              favoritesSync={favoritesSync}
              tab={tab}
              displayedSongs={displayedSongs}
              filteredCount={visibleSongs.length}
              tabTotal={
                tab === 'favorites'
                  ? favoriteGroupCount
                  : tab === 'recent'
                    ? recent.length
                    : tab === 'localmusic'
                      ? localMusicDisplayCount
                      : tab === 'downloaded'
                        ? downloadedDisplayCount
                        : localCount
              }
              localCount={localCount}
              localTotalBytes={localTotalBytes}
              statusLine={scan.running ? '' : statusLine}
              scanning={scan.running}
  scanProgress={scan}
  onScan={() => void handleScan()}
              onOpenOnlineSearch={() => {
                // 在线搜索直接合并进排行榜页：顶部搜索框搜索，结果显示在当页；不再弹窗/另开窗口。
                openLeaderboard();
              }}
  onCancelScan={() => void handleCancelScan()}
              search={search}
              searchRef={searchRef}
              onSearch={(value) => {
                setSearch(value);
                if (!value.trim()) setAppliedSearch('');
                setLimit(150);
              }}
              onClearSearch={() => {
                setSearch('');
                setAppliedSearch('');
                setLimit(150);
              }}
              sortMode={sortMode}
              sortOpen={sortOpen}
              onToggleSort={() => {
                setSortOpen((prev) => !prev);
                setDownloadsOpen(false);
                setQueueOpen(false);
                setCtxMenu(null);
              }}
              onCloseSort={() => setSortOpen(false)}
              onSelectSort={handleSelectSort}
              favoriteLookup={favLookup}
              fileState={files}
              downloads={downloads}
  currentSongId={currentId}
  revealedSongId={revealedSongId}
  isPlaying={isPlaying}
              locateTick={locateTick}
              coverSrc={(id) =>
                `${appInfo.mediaBase}/cover/${encodeURIComponent(id)}?v=${covers[id] || 0}`
              }
              onPlay={(song) => playSong(song)}
              onToggleFavorite={(song) => void handleToggleFavorite(song)}
              onDownloadAction={(song) => void handleDownloadAction(song)}
              onOpenMenu={openContextMenu}
              hasMore={visibleSongs.length > displayedSongs.length}
              onLoadMore={() => setLimit((prev) => prev + 150)}
              activeDownloadCount={activeCount}
              onOpenDownloadPanel={() => {
                setDownloadsOpen((prev) => !prev);
                setSortOpen(false);
                setQueueOpen(false);
                setCtxMenu(null);
              }}
              onOpenLogin={handleOpenLogin}
              onOpenProviderLogin={(provider) => void handleProviderLogin(provider)}
              onSyncFavorites={() => void handleSyncFavorites()}
              onSelectTab={handleSelectTab}
            />
          )}

          {screen === 'player' && (
            <NowPlayingView
              info={appInfo}
              song={currentSong}
              settings={settings}
              theme={effectiveTheme}
              coverSrc={(id) =>
                `${appInfo.mediaBase}/cover/${encodeURIComponent(id)}?v=${covers[id] || 0}`
              }
              isFavorite={currentSong ? favLookup.has(currentSong) : false}
              isLocal={currentSong ? localSet.has(currentSong.id) : false}
              job={currentJob}
              isPlaying={isPlaying}
              buffering={buffering}
              positionMs={positionMs}
              durationMs={durationMs}
              volume={volume}
              muted={muted}
              playMode={playMode}
              lyric={{
                raw: lyricState.raw,
                parsed: lyricState.parsed,
                source: lyricState.source,
                loading: lyricState.loading,
                chosen: lyricState.chosen,
              }}
              activeLyric={active}
              lyricOffsetMs={lyricOffset}
              lyricColor={lyricColor}
              floatVisible={floatVisible}
              floatTwoLines={floatTwoLines}
              queueOpen={queueOpen}
              queueCount={playQueueSongs.length}
              queueUpcomingCount={queueUpcomingCount}
              onOpenQueue={handleToggleQueue}
              onBack={handleLeavePlayer}
              onTogglePlay={togglePlay}
              onPrev={handlePrev}
              onNext={handleNext}
              onSeek={seekFromProgress}
              onToggleFavorite={() => {
                if (currentSong) void handleToggleFavorite(currentSong);
              }}
              onCycleMode={cycleMode}
              onVolume={handleVolume}
              onToggleMute={toggleMute}
              onDownloadAction={() => {
                if (currentSong) void handleDownloadAction(currentSong);
              }}
              onOpenLyricsSearch={handleOpenLyricsSearch}
              onToggleDesktopLyrics={() => void handleToggleDesktopLyrics()}
              onToggleTwoLines={() => void handleToggleTwoLines()}
              onOffset={handleLyricOffset}
              onColor={handleLyricColor}
              onSeekLine={handleSeekLine}
            />
          )}

          {(screen === 'leaderboard' || (screen === 'player' && playerBackRef.current === 'leaderboard')) && (
            <div
              className="leaderboard-keep"
              style={screen === 'player' ? { display: 'none' } : undefined}
              aria-hidden={screen === 'player' || undefined}
            >
              <LeaderboardView
                onPreview={playOnlineTrack}
                onUploaded={handleOnlineUploaded}
                pushToast={pushToast}
                onOpenOnlineSources={() => {
                  setSettingsFocus('online');
                  openSettings();
                }}
              />
            </div>
          )}

          {screen === 'settings' && (
            <SettingsView
              info={appInfo}
              settings={settings}
              auth={auth}
              deletedCount={deleted.length}
              favoritesSync={favoritesSync}
              favoriteGroupCount={favoriteGroupCount}
              onBack={handleLeaveSettings}
              onUpdateSettings={updateSettings}
              onSyncFavorites={() => void handleSyncFavorites()}
              onOpenLogin={handleOpenLogin}
              onLogout={() => void handleLogout()}
              onOpenDeleted={() => openDeleted('settings')}
              askConfirm={askConfirm}
              pushToast={pushToast}
              onOpenDataDir={() => void api.app.openDataDir()}
              onOpenDownloadDir={() => void api.app.openDownloadDir()}
  onSyncSettings={setSettings}
  focusSection={settingsFocus}
  onFocusSection={() => setSettingsFocus('')}
            />
          )}

          {screen === 'deleted' && (
            <DeletedView
              records={deleted}
              organize={organize}
              onBack={handleLeaveDeleted}
              onRestore={handleRestoreDeleted}
            />
          )}
        </main>
      </div>

      {!isPlayerScreen && (
        <PlayerBar
          song={currentSong}
          organize={organize}
          coverSrc={(id) =>
            `${appInfo.mediaBase}/cover/${encodeURIComponent(id)}?v=${covers[id] || 0}`
          }
          isFavorite={currentSong ? favLookup.has(currentSong) : false}
          isLocal={currentSong ? localSet.has(currentSong.id) : false}
          job={currentJob}
          isPlaying={isPlaying}
          buffering={buffering}
          positionMs={positionMs}
          durationMs={durationMs}
          volume={volume}
          muted={muted}
          playMode={playMode}
          floatVisible={floatVisible}
          lyricCurrent={active.currentText}
          lyricNext={active.nextText}
          lyricProgress={active.progress}
          lyricActive={active.active}
          lyricColor={lyricColor}
          theme={effectiveTheme}
          queueOpen={queueOpen}
          queueCount={playQueueSongs.length}
          queueUpcomingCount={queueUpcomingCount}
          onOpenQueue={handleToggleQueue}
          onOpenPlayer={openPlayerFromBar}
          onTogglePlay={togglePlay}
          onPrev={handlePrev}
          onNext={handleNext}
          onSeek={seekFromProgress}
          onToggleFavorite={() => {
            if (currentSong) void handleToggleFavorite(currentSong);
          }}
          onCycleMode={cycleMode}
          onVolume={handleVolume}
          onToggleMute={toggleMute}
          onDownloadAction={() => {
            if (currentSong) void handleDownloadAction(currentSong);
          }}
          onToggleDesktopLyrics={() => void handleToggleDesktopLyrics()}
        />
      )}

      <audio ref={audioRef} preload="metadata" />

      <QueuePanel
        open={queueOpen}
        queue={playQueueSongs}
        currentId={currentId}
        organize={organize}
        onPlay={handlePlayFromQueue}
        onReorder={handleQueueReorder}
        onRemove={handleQueueRemove}
        onClearAfter={handleQueueClearAfter}
        onReplaceWithList={handleQueueReplaceWithList}
        onClose={() => setQueueOpen(false)}
      />

      <DownloadPanel
        open={floatingPanel}
        jobs={downloads}
        downloadedCount={downloadedDisplayCount}
        onPause={(id) => void pauseDownload(id)}
        onResume={(id) => void resumeDownload(id)}
        onCancel={(id) => void cancelDownload(id)}
        onOpenFolder={() => void handleOpenDownloadFolder()}
        onClose={() => setDownloadsOpen(false)}
      />

      <ContextMenu
        menu={ctxMenu}
        isFavorite={ctxMenu ? favLookup.has(ctxMenu.song) : false}
        isLocal={ctxMenu ? localSet.has(ctxMenu.song.id) : false}
        isScannedLocal={
          ctxMenu
            ? localMusicIds.has(ctxMenu.song.id) && !downloadedSet.has(ctxMenu.song.id)
            : false
        }
        job={ctxMenu ? downloads[ctxMenu.song.id] : undefined}
        onClose={() => setCtxMenu(null)}
        onPlay={(song) => playSong(song)}
        onPlayNext={(song) => handleQueueNextPlay(song)}
        onToggleFavorite={(song) => void handleToggleFavorite(song)}
        onDownloadAction={(song) => void handleDownloadAction(song)}
        onDeleteLocal={(song) => void handleDeleteLocal(song)}
        onDeleteLibrary={(song) => void handleDeleteFromLibrary(song)}
      />

      {onlineOpen && (
        <OnlineSearchModal
          librarySongs={songs}
          mergeSameName={mergeSameName}
          organize={organize}
          askConfirm={askConfirm}
          pushToast={pushToast}
          onPreview={playOnlineTrack}
          onUploaded={handleOnlineUploaded}
          onOpenLibrary={handleOpenUploadedInLibrary}
          onRequestLogin={() => setLoginOpen(true)}
          onOpenSettings={() => {
            setOnlineOpen(false);
            setSettingsFocus('online');
            openSettings();
          }}
          onClose={() => {
            if (STANDALONE_ONLINE_SEARCH) void api.onlineWindow.closeSelf();
            else setOnlineOpen(false);
          }}
          hidden={screen === 'player'}
          initialQuery={onlineSeed}
          standalone={STANDALONE_ONLINE_SEARCH}
          onDockToMain={
            STANDALONE_ONLINE_SEARCH
              ? (query) => {
                  void api.onlineWindow.dockToMain(query).then(() => api.onlineWindow.closeSelf());
                }
              : undefined
          }
          onPopOut={
            STANDALONE_ONLINE_SEARCH
              ? undefined
              : (query) => {
                  setOnlineOpen(false);
                  void api.onlineWindow.open(query);
                }
          }
        />
      )}

      <PlaylistsModal
        open={playlistsOpen}
        onClose={() => setPlaylistsOpen(false)}
        songs={songs}
        onPlay={(song, playlistSongs) => {
          pinnedNextRef.current = null;
          applyQueueIds(queueIdsFromSongs(playlistSongs, song.id));
          playSong(song, { keepQueue: true, openPlayer: true });
        }}
      />

      <LoginModal
        open={loginOpen}
        auth={auth}
        onClose={() => setLoginOpen(false)}
        onLoggedIn={handleLoggedIn}
        pushToast={pushToast}
      />

      <LyricsSearchModal
        key={currentSong?.id || 'none'}
        open={lyricsOpen}
        song={currentSong}
        durationMs={durationMs}
        positionMs={positionMs}
        playing={isPlaying && !buffering}
        offsetMs={lyricOffset}
        onClose={() => setLyricsOpen(false)}
        onApplied={(result, songId) => {
          if (songId && currentIdRef.current !== songId) return;
          applyLyric(result);
        }}
        pushToast={pushToast}
      />

      <ConfirmDialog options={confirmOptions} onResolve={resolveConfirm} />
      <Toasts items={toasts} onDismiss={dismissToast} />
      <WindowResizeHandles disabled={maximized} />
    </div>
  );
}
