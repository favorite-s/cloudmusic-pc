/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import type {
  AppInfo,
  AutoLaunchStatus,
  AuthActionResult,
  AuthStatus,
  CacheInfo,
  DeletedRecord,
  DownloadJob,
  FavoriteItem,
  FavoritesSyncResult,
  FavoritesSyncStatus,
  FileState,
  LocalLyricRecord,
  LocalMusicStatus,
  LyricResponse,
  LyricSearchResult,
  LeaderboardChart,
  LeaderboardResult,
  OnlineConfig,
  OnlineCommentsResult,
  OnlineProgress,
  OnlineSearchResult,
  OnlineSearchUpdate,
  OnlineSource,
  OnlineTestResult,
  PlaybackState,
  Playlist,
  RecentItem,
  Settings,
  ShortcutStatus,
  Song,
  StorageChangeResult,
  UpdateCheckResult,
} from './types';

interface ImportedOnlineSource {
  name: string;
  type: 'lx';
  baseUrl: string;
  fileName?: string;
  importedKind: 'url' | 'local';
}
interface CloudMusicApi {
  on(channel: string, callback: (payload: any) => void): () => void;
  app: {
    info(): Promise<AppInfo>;
    openDataDir(): Promise<{ ok: boolean; error: string | null }>;
    openDownloadDir(): Promise<{ ok: boolean; error: string | null }>;
    autoLaunchStatus(): Promise<AutoLaunchStatus>;
  };
  shortcuts: {
    status(): Promise<ShortcutStatus>;
    setSuspended(active: boolean): Promise<ShortcutStatus>;
    reapply(): Promise<ShortcutStatus>;
  };
  update: {
    check(): Promise<UpdateCheckResult>;
    openRelease(url?: string): Promise<{ ok: boolean; url: string; skipped?: boolean; error?: string }>;
  };
  auth: {
    status(): Promise<AuthStatus>;
    login(): Promise<boolean>;
    importCookies(text: string): Promise<AuthActionResult>;
    logout(): Promise<{ loggedIn: boolean }>;
  };
  legal: {
    status(): Promise<{ version: string; accepted: boolean; acceptedAt: number }>;
    accept(version: string): Promise<{ version: string; accepted: boolean; acceptedAt: number }>;
    reject(): Promise<{ ok: boolean }>;
  };
  cloud: {
    status(): Promise<AuthStatus>;
    switchProvider(provider: 'tianyi' | 'mcloud'): Promise<AuthStatus>;
    organize(): Promise<{ ok: boolean; total: number; already: number; moved: number; renamed: number; took: number }>;
  };
  mcloud: {
    login(): Promise<boolean>;
    importAuth(text: string): Promise<AuthActionResult>;
    organize(): Promise<{ ok: boolean; total: number; already: number; moved: number; renamed: number; took: number }>;
  };
  settings: {
    get(): Promise<Settings>;
    set(patch: Partial<Settings>): Promise<Settings>;
  };
  library: {
    get(): Promise<{ songs: Song[]; scanning: boolean }>;
    scan(): Promise<import('./types').ScanResult>;
    cancelScan(): Promise<boolean>;
    delete(songId: string): Promise<{ song: Song; songs: Song[]; deleted: DeletedRecord[] }>;
    listDeleted(): Promise<DeletedRecord[]>;
    restoreDeleted(record: DeletedRecord): Promise<{ song: Song | null; songs: Song[]; deleted: DeletedRecord[] }>;
  };
  favorites: {
    get(): Promise<FavoriteItem[]>;
    toggle(song: Song): Promise<{ favorite: boolean; items: FavoriteItem[] }>;
    sync(): Promise<FavoritesSyncResult>;
    syncState(): Promise<FavoritesSyncStatus | null>;
  };
  recent: {
    list(): Promise<RecentItem[]>;
    add(songId: string): Promise<{ ok: boolean; items: RecentItem[] }>;
  };
  playback: {
    get(): Promise<PlaybackState>;
    save(state: Partial<PlaybackState>): Promise<PlaybackState>;
    saveSync(state: Partial<PlaybackState>): PlaybackState | null;
  };
  files: {
    state(): Promise<FileState>;
    deleteLocal(songId: string): Promise<FileState>;
  };
  localMusic: {
    status(): Promise<LocalMusicStatus>;
    chooseFolder(): Promise<LocalMusicStatus>;
    rescan(): Promise<LocalMusicStatus>;
    clear(): Promise<LocalMusicStatus>;
  };
  localLyrics: {
    get(songId: string): Promise<LocalLyricRecord | null>;
    setOffset(songId: string, offsetMs: number): Promise<LocalLyricRecord | null>;
  };
  online: {
  config(): Promise<OnlineConfig>;
  pickSourceFile(): Promise<{ fileName: string; name: string; baseUrl: string; batchSources?: ImportedOnlineSource[]; count?: number; format?: string } | null>;
  importScriptText(payload: { name?: string; text: string }): Promise<{ sources: ImportedOnlineSource[]; count: number; format: string; fileName: string; name: string; baseUrl: string }>;
    saveConfig(patch: Partial<OnlineConfig>): Promise<OnlineConfig>;
    test(draft?: Partial<OnlineSource>): Promise<OnlineTestResult[]>;
    search(keyword: string): Promise<OnlineSearchResult>;
    suggest(keyword: string): Promise<string[]>;
  comments(key: string, options?: { tab?: 'hot' | 'latest'; page?: number }): Promise<OnlineCommentsResult>;
  commentsForSong(
    song: { key?: string; name: string; artist?: string },
    options?: { tab?: 'hot' | 'latest'; page?: number },
  ): Promise<OnlineCommentsResult>;
  leaderboardCharts(): Promise<LeaderboardChart[]>;
  leaderboard(chartId: string): Promise<LeaderboardResult>;
  leaderboardCovers(ids: string[]): Promise<Record<string, string>>;
  onLeaderboardUpdated(
    callback: (payload: { chartId: string; sizes: Record<string, { sizeBytes: number; resolvedQuality?: string }> }) => void,
  ): () => void;
    prepare(key: string): Promise<{ song: Song }>;
    /** 在线试听断流：用试听时记录的原始 Track 重新向在线源取链，绝不按云盘 fileId 解析。 */
    refreshPreview(songId: string, reason?: string): Promise<{ ok: boolean; song: Song; local?: boolean }>;
    upload(key: string): Promise<{ song: Song; songs: Song[]; name: string; folderId: string; existing?: boolean }>;
    onSearchUpdated(callback: (payload: OnlineSearchUpdate) => void): () => void;
  };
  playlists: {
    list(): Promise<Playlist[]>;
    create(name: string): Promise<Playlist>;
    rename(id: string, name: string): Promise<Playlist>;
    remove(id: string): Promise<boolean>;
    addSongs(id: string, songIds: string[]): Promise<{ playlist: Playlist; added: number }>;
    removeSong(id: string, songId: string): Promise<Playlist>;
  };
  covers: {
    prefetch(ids: string[]): Promise<boolean>;
  };
  downloads: {
    list(): Promise<Record<string, DownloadJob>>;
    start(songId: string): Promise<DownloadJob | null>;
    pause(songId: string): Promise<DownloadJob | null>;
    resume(songId: string): Promise<DownloadJob | null>;
    cancel(songId: string): Promise<boolean>;
    openFolder(): Promise<{ ok: boolean; error: string | null }>;
  };
  lyrics: {
    get(songId: string, durationMs: number, force?: boolean): Promise<LyricResponse>;
    getOffset(songId: string): Promise<number>;
    setOffset(songId: string, offsetMs: number): Promise<{ offsetMs: number; updatedAt?: number; device?: boolean }>;
    getCached(songId: string): Promise<LyricResponse | null>;
    getCachedSync(songId: string): LyricResponse | null;
    search(title: string, artist: string, durationMs: number): Promise<LyricSearchResult[]>;
    choose(songId: string, lrc: string, source?: string): Promise<LyricResponse>;
    clearChosen(songId: string): Promise<{ ok: boolean }>;
  };
  cache: {
    info(): Promise<CacheInfo>;
    clear(kind: 'lyrics' | 'covers' | 'audio' | 'downloads' | 'logs' | 'web' | 'local'): Promise<CacheInfo>;
    auto(songId: string): Promise<boolean>;
  };
  storage: {
    chooseDownloadDir(): Promise<StorageChangeResult>;
    resetDownloadDir(): Promise<StorageChangeResult>;
    chooseCacheDir(): Promise<StorageChangeResult>;
    resetCacheDir(): Promise<StorageChangeResult>;
  };
  player: {
    nowPlaying(state: {
      songId?: string;
      local?: boolean;
      title?: string;
      artist?: string;
      playing?: boolean;
    }): Promise<boolean>;
    prefetch(songId: string): Promise<boolean>;
  };
  desktopLyrics: {
    setVisible(visible: boolean): Promise<Settings>;
    update(payload: {
      current: string;
      next: string;
      progress: number;
      color: string;
      twoLines: boolean;
    vertical?: boolean;
    playing: boolean;
    advancing?: boolean;
    spanMs?: number;
    title: string;
      active: boolean;
    }): Promise<boolean>;
  };
  windowControls: {
    minimize(): Promise<boolean>;
    toggleMaximize(): Promise<boolean>;
    close(): Promise<boolean>;
    isMaximized(): Promise<boolean>;
    startResize(direction: string, screenX: number, screenY: number): void;
    resizeMove(screenX: number, screenY: number): void;
    endResize(): void;
  };
  onlineWindow: {
    /** 打开在线搜索独立窗口（原生窗口，可拖动/缩放）；已打开则聚焦。 */
    open(query?: string): Promise<boolean>;
    /** 关闭当前独立搜索窗口。 */
    closeSelf(): Promise<boolean>;
    /** 停靠回主窗口的在线搜索弹窗（会关闭当前独立窗口）。 */
    dockToMain(query?: string): Promise<boolean>;
  };
  log(message: string): Promise<boolean>;
}

declare global {
  interface Window {
    cloudmusic: CloudMusicApi;
  }
}

export {};
