/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import type {
  AppInfo,
  AuthActionResult,
  AuthStatus,
  CacheInfo,
  DeletedRecord,
  DownloadJob,
  FavoriteItem,
  FavoritesSyncResult,
  FavoritesSyncStatus,
  FileState,
  LyricResponse,
  LyricSearchResult,
  PlaybackState,
  RecentItem,
  Settings,
  Song,
  StorageChangeResult,
} from './types';

interface CloudMusicApi {
  on(channel: string, callback: (payload: any) => void): () => void;
  app: {
    info(): Promise<AppInfo>;
    openDataDir(): Promise<{ ok: boolean; error: string | null }>;
    openDownloadDir(): Promise<{ ok: boolean; error: string | null }>;
  };
  auth: {
    status(): Promise<AuthStatus>;
    login(): Promise<boolean>;
    importCookies(text: string): Promise<AuthActionResult>;
    logout(): Promise<{ loggedIn: boolean }>;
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
  log(message: string): Promise<boolean>;
}

declare global {
  interface Window {
    cloudmusic: CloudMusicApi;
  }
}

export {};
