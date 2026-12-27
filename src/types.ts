/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
export interface Song {
  id: string;
  name: string;
  size: number;
  artist?: string;
  title?: string;
  addedAt?: number;
  /** 在线试听临时合成歌曲：不写云盘曲库 / 本地音乐 / 最近播放。 */
  online?: boolean;
  onlineKey?: string;
  onlineCoverUrl?: string;
}

export type OnlineSourceType = 'flac' | 'gd' | 'lx' | 'builtin';

export interface OnlineSource {
  id: string;
  name: string;
  type: OnlineSourceType;
  baseUrl: string;
  token: string;
  gdSource: string;
  enabled: boolean;
}

export interface OnlineConfig {
  enabled: boolean;
  quality: 0 | 1 | 2;
  sources: OnlineSource[];
}

export interface OnlineTrack {
  key: string;
  sourceId: string;
  sourceKind: OnlineSourceType;
  sourceLabel: string;
  sourceDetail: string;
  id: string;
  name: string;
  artist: string;
  album: string;
  coverUrl: string;
  durationMs: number;
  qualitySummary: string;
  sizeBytes?: number;
  resolvedQuality?: string;
}

export interface OnlineSearchResult {
  tracks: OnlineTrack[];
  errors: string[];
  searchId?: number;
  lxPending?: number;
}

export interface OnlineSearchUpdate {
  searchId: number;
  tracks: OnlineTrack[];
  complete: boolean;
}

export interface OnlineCommentReply {
  id: string;
  text: string;
  userName: string;
  avatar: string;
  timeStr: string;
  likedCount: number;
}

export interface Playlist {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  songIds: string[];
}

export interface OnlineComment extends OnlineCommentReply {
  replies: OnlineCommentReply[];
}

export interface OnlineCommentsResult {
  source: 'kw' | 'netease';
  sourceLabel: string;
  matched: { id: string | number; name: string; artist: string } | null;
  total: number;
  page: number;
  pageSize: number;
  maxPage: number;
  comments: OnlineComment[];
}

export interface LeaderboardChart {
  id: string;
  name: string;
}

export interface LeaderboardResult {
  chartId: string;
  name: string;
  info: string;
  pub: string;
  tracks: OnlineTrack[];
}

export interface OnlineTestResult {
  id: string;
  name: string;
  ok: boolean;
  message: string;
}

export interface OnlineProgress {
  kind: 'preview' | 'upload';
  key: string;
  percent: number;
  stage: string;
}

export interface FavoriteItem {
  id: string;
  name: string;
  clean: string;
  size: number;
  time: number;
}

export interface FavoritesSyncStatus {
  state: 'idle' | 'syncing' | 'pending' | 'ok' | 'error';
  message: string;
  dirty: boolean;
  syncedOnce: boolean;
  lastFile: string;
  lastSyncAt: number;
  lastError: string;
  count: number;
  revision: number;
  updatedAt: number;
  manual?: boolean;
  userAction?: boolean;
}

export interface FavoritesSyncResult {
  ok: boolean;
  message?: string;
  queued?: boolean;
  cancelled?: boolean;
}

export interface DeletedRecord {
  id: string;
  name: string;
  size: number;
  /** 9.9.8：删除/恢复时间（毫秒，云同步墓碑用；旧记录为 0/缺失） */
  deletedAt?: number;
  restoredAt?: number;
}

export type ThemeMode = 'dark' | 'light' | 'system';
export type TabKey = 'local' | 'favorites' | 'recent' | 'localmusic' | 'downloaded';

export interface RecentItem {
  id: string;
  time: number;
}

export interface Settings {
  theme: ThemeMode;
  organize: boolean;
  mergeSameName: boolean;
  syncToast: boolean;
  preload: boolean;
  cacheLimitMb: number;
  diag: boolean;
  diagVerbose: boolean;
  closeToTray: boolean;
  autoLaunch: boolean;
  startMinimized: boolean;
  globalShortcutsEnabled: boolean;
  shortcutDefaultsVersion: number;
  shortcutPlayPause: string;
  shortcutPrevious: string;
  shortcutNext: string;
  shortcutShowWindow: string;
  shortcutToggleDesktopLyrics: string;
  lyricOffsetMs: number;
  lyricColor: string;
  floatTwoLines: boolean;
  floatVertical: boolean;
  floatFontScale: number;
  floatVisible: boolean;
  sortMode: number;
  tab: TabKey;
  volume: number;
  downloadDir: string;
  cacheDir: string;
}

export interface AppInfo {
  version: string;
  name: string;
  platform: string;
  arch: string;
  dataDir: string;
  downloadDir: string;
  logFile: string;
  mediaBase: string;
  userData: string;
  isPackaged: boolean;
  demo?: boolean;
}

export interface DownloadJob {
  songId: string;
  title: string;
  state: 'downloading' | 'paused' | 'failed';
  bytes: number;
  total: number;
  error?: string | null;
}

export interface FileState {
  cachedIds: string[];
  downloadedIds: string[];
  /** 设备级下载歌曲（独立于当前账号云盘曲库；旧数据可能缺省） */
  downloadedSongs?: Song[];
  /** 有设备级歌词的歌曲 id（下载 + 扫描的本地音乐） */
  localLyricIds?: string[];
}

export interface LocalMusicStatus {
  folder: string;
  scannedAt: number;
  songs: Song[];
  totalBytes: number;
  scanning: boolean;
  error: string;
  canceled?: boolean;
}

export interface LocalLyricRecord {
  id: string;
  lrc?: string;
  source?: string;
  chosen?: boolean;
  offsetMs?: number;
  updatedAt?: number;
}

export interface PlaybackState {
  songId?: string;
  position?: number;
  duration?: number;
  playing?: boolean;
  mode?: number;
  volume?: number;
  queueIds?: string[];
  ts?: number;
}

export interface ShortcutFailure {
  action: string;
  label: string;
  accelerator: string;
  reason: string;
}

export interface ShortcutStatus {
  supported: boolean;
  enabled: boolean;
  suspended: boolean;
  registered: Array<{ action: string; label: string; accelerator: string }>;
  failures: ShortcutFailure[];
}

export interface AutoLaunchStatus {
  supported: boolean;
  ok: boolean;
  enabled: boolean;
  path: string;
  error: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  status: 'available' | 'latest' | 'ahead' | 'error';
  currentVersion: string;
  latestVersion?: string;
  title?: string;
  notes?: string;
  releaseUrl: string;
  publishedAt?: string;
  checkedAt: number;
  message: string;
}

export interface LyricLine {
  ms: number;
  text: string;
}

export interface ParsedLyric {
  synced: boolean;
  lines: LyricLine[];
}

export interface LyricResponse {
  lrc: string | null;
  source: string;
  chosen: boolean;
  fetched?: boolean;
  notFound?: boolean;
  /** 网络类临时失败（不是确认无歌词）：不写持久 miss，前端可稍后自动重试。 */
  transient?: boolean;
}

export interface LyricSearchResult {
  id: string;
  source: string;
  label: string;
  lyric: string;
  endMs: number;
  diffMs: number;
}

export interface ScanProgress {
  running: boolean;
  found: number;
  folders: number;
  pages: number;
  phase: 'start' | 'scanning' | 'done' | 'cancelled' | 'error';
}

export interface ScanResult {
  cancelled: boolean;
  songs: Song[];
  count: number;
  errors?: number;
  partial?: boolean;
  empty?: boolean;
  took?: number;
  message?: string;
}

export interface CacheInfo {
  dataDir: string;
  cacheDir: string;
  defaultCacheDir: string;
  downloadDir: string;
  defaultDownloadDir: string;
  cover: { count: number; bytes: number };
  lyrics: { count: number; bytes: number };
  audio: { count: number; bytes: number; limitBytes: number };
  download: { count: number; bytes: number };
  logs: { file: string; exists: boolean; bytes: number };
  web: { bytes: number };
}

export interface AuthStatus {
  loggedIn: boolean;
  known?: boolean;
  offline?: boolean;
  error?: string;
  provider?: 'tianyi' | 'mcloud';
  providerLabel?: string;
  account?: string;
  providers?: {
    tianyi: { loggedIn: boolean };
    mcloud: { loggedIn: boolean; account?: string; owner?: string };
  };
}

export interface AuthActionResult {
  ok: boolean;
  loggedIn: boolean;
  error?: string;
}

export interface StorageChangeResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  settings?: Settings;
}

export interface ToastItem {
  id: number;
  kind: 'info' | 'success' | 'error';
  title: string;
  message?: string;
}

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

export interface ContextMenuState {
  song: Song;
  x: number;
  y: number;
}
