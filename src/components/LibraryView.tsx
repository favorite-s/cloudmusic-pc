/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import {
  ArrowUpDown,
  Check,
  CircleAlert,
  CircleCheck,
  Cloud,
  CloudDownload,
  CloudOff,
  Globe,
  HardDrive,
  Heart,
  History,
  ListMusic,
  LoaderCircle,
  RefreshCw,
  Search,
  SearchX,
  Smartphone,
  X,
} from 'lucide-react';
import type {
  AuthStatus,
  DownloadJob,
  FavoritesSyncStatus,
  FileState,
  ScanProgress,
  Settings,
  Song,
  TabKey,
} from '../types';
import { formatSize } from '../../shared/naming.js';
import { SORT_LABELS, type FavoriteLookup } from '../utils';
import { SongRow } from './SongRow';

interface LibraryViewProps {
  settings: Settings;
  auth: AuthStatus & { checking?: boolean };
  favoritesSync: FavoritesSyncStatus | null;
  tab: TabKey;
  displayedSongs: Song[];
  filteredCount: number;
  tabTotal: number;
  localCount: number;
  localTotalBytes: number;
  statusLine: string;
  scanning: boolean;
  scanProgress: ScanProgress & { cancelling?: boolean };
  onScan: () => void;
  onOpenOnlineSearch: () => void;
  onCancelScan: () => void;
  search: string;
  searchRef: RefObject<HTMLInputElement | null>;
  onSearch: (value: string) => void;
  onClearSearch: () => void;
  sortMode: number;
  sortOpen: boolean;
  onToggleSort: () => void;
  onCloseSort: () => void;
  onSelectSort: (mode: number) => void;
  favoriteLookup: FavoriteLookup;
  fileState: FileState;
  downloads: Record<string, DownloadJob>;
  currentSongId: string | null;
  revealedSongId?: string | null;
  isPlaying: boolean;
  locateTick: number;
  coverSrc: (songId: string) => string;
  onPlay: (song: Song) => void;
  onToggleFavorite: (song: Song) => void;
  onDownloadAction: (song: Song) => void;
  onOpenMenu: (song: Song, x: number, y: number) => void;
  hasMore: boolean;
  onLoadMore: () => void;
  activeDownloadCount: number;
  onOpenDownloadPanel: () => void;
  onOpenLogin: () => void;
  onOpenProviderLogin?: (provider: 'tianyi' | 'mcloud') => void;
  onSyncFavorites: () => void;
  onSelectTab: (tab: TabKey) => void;
}

const TAB_TITLES: Record<TabKey, string> = {
  local: '云盘音乐',
  favorites: '我喜欢的',
  recent: '最近播放',
  localmusic: '本地音乐',
  downloaded: '已下载',
};

const TAB_EYEBROWS: Record<TabKey, string> = {
  local: '天翼云盘 · 云盘曲库',
  favorites: '我的收藏',
  recent: '播放记录',
  localmusic: '本机歌曲 · 本机歌词',
  downloaded: '下载管理 · 文件',
};

function EmptyState({
  tab,
  search,
  loggedIn,
  checking,
  onOpenLogin,
  onOpenProviderLogin,
  onScan,
  onClearSearch,
  onSelectTab,
}: {
  tab: TabKey;
  search: string;
  loggedIn: boolean;
  checking: boolean;
  onOpenLogin: () => void;
  onOpenProviderLogin?: (provider: 'tianyi' | 'mcloud') => void;
  onScan: () => void;
  onClearSearch: () => void;
  onSelectTab: (tab: TabKey) => void;
}) {
  if (search.trim()) {
    return (
      <div className="empty-state">
        <div className="empty-icon">
          <SearchX size={30} />
        </div>
        <h3>没有找到匹配的歌曲</h3>
        <p>换个歌名或歌手试试，或者清除搜索条件。</p>
        <button className="btn btn-glass" onClick={onClearSearch}>
          清除搜索
        </button>
      </div>
    );
  }
  if (tab === 'favorites') {
    return (
      <div className="empty-state">
        <div className="empty-icon accent">
          <Heart size={30} />
        </div>
        <h3>还没有喜欢的歌曲</h3>
        <p>在歌曲右侧点亮爱心，喜欢的歌会按收藏时间出现在这里。</p>
        <button className="btn btn-glass" onClick={() => onSelectTab('local')}>
          去云盘音乐找找
        </button>
      </div>
    );
  }
  if (tab === 'recent') {
    return (
      <div className="empty-state">
        <div className="empty-icon accent">
          <History size={30} />
        </div>
        <h3>还没有最近播放</h3>
        <p>播放过的歌曲会出现在这里，按最近播放时间排序；最多保留最近 200 首。</p>
        <button className="btn btn-glass" onClick={() => onSelectTab('local')}>
          去云盘音乐听歌
        </button>
      </div>
    );
  }
  if (tab === 'localmusic') {
    return (
      <div className="empty-state">
        <div className="empty-icon accent">
          <HardDrive size={30} />
        </div>
        <h3>还没有本地音乐</h3>
        <p>云盘歌曲手动下载后会出现在这里；也可以在 设置 → 本地音乐 扫描本机音频文件夹。</p>
        <button className="btn btn-glass" onClick={() => onSelectTab('local')}>
          去云盘音乐看看
        </button>
      </div>
    );
  }
  if (tab === 'downloaded') {
    return (
      <div className="empty-state">
        <div className="empty-icon accent">
          <CircleCheck size={30} />
        </div>
        <h3>还没有手动下载的歌曲</h3>
        <p>点列表右侧的下载按钮，歌曲会保存到本机下载文件夹，不受自动缓存淘汰影响。</p>
        <button className="btn btn-glass" onClick={() => onSelectTab('local')}>
          去云盘音乐下载
        </button>
      </div>
    );
  }
  if (!loggedIn) {
    return (
      <div className="empty-state">
        <div className="empty-icon accent">
          <CloudOff size={30} />
        </div>
        <h3>选择云盘账号，开始听歌</h3>
        <p>
          登录你自己的天翼云盘或中国移动云盘账号，扫描云盘里的音频文件并自动整理成曲库。两个账号任选其一即可，之后可在设置中切换。
        </p>
        {onOpenProviderLogin ? (
          <>
            <div className="empty-login-actions">
              <button type="button" className="btn btn-primary empty-login-button" onClick={() => onOpenProviderLogin('tianyi')} disabled={checking}>
                <Cloud size={17} />
                登录天翼云盘
              </button>
              <button type="button" className="btn btn-primary empty-login-button" onClick={() => onOpenProviderLogin('mcloud')} disabled={checking}>
                <Smartphone size={17} />
                登录移动云盘
              </button>
            </div>
            <p className="empty-login-hint">天翼支持官方网页登录或导入自己的 Cookie；移动云盘通过官方网页登录，授权仅加密保存在本机。</p>
          </>
        ) : (
          <button className="btn btn-primary" onClick={onOpenLogin} disabled={checking}>
            {checking ? '正在检查登录…' : '登录 / 导入 Cookie'}
          </button>
        )}
      </div>
    );
  }
  return (
    <div className="empty-state">
      <div className="empty-icon accent">
        <ListMusic size={30} />
      </div>
      <h3>曲库还是空的</h3>
      <p>扫描天翼云盘里的音乐文件，扫描完成后会自动整理、去重并补全封面。</p>
      <button className="btn btn-primary" onClick={onScan}>
        扫描曲库
      </button>
    </div>
  );
}

export function LibraryView({
  settings,
  auth,
  favoritesSync,
  tab,
  displayedSongs,
  filteredCount,
  tabTotal,
  localCount,
  localTotalBytes,
  statusLine,
  scanning,
  scanProgress,
  onScan,
  onOpenOnlineSearch,
  onCancelScan,
  search,
  searchRef,
  onSearch,
  onClearSearch,
  sortMode,
  sortOpen,
  onToggleSort,
  onCloseSort,
  onSelectSort,
  favoriteLookup,
  fileState,
  downloads,
  currentSongId,
  revealedSongId,
  isPlaying,
  locateTick,
  coverSrc,
  onPlay,
  onToggleFavorite,
  onDownloadAction,
  onOpenMenu,
  hasMore,
  onLoadMore,
  activeDownloadCount,
  onOpenDownloadPanel,
  onOpenLogin,
  onOpenProviderLogin,
  onSyncFavorites,
  onSelectTab,
}: LibraryViewProps) {
  const localFileSet = useMemo(
    () => new Set([...fileState.cachedIds, ...fileState.downloadedIds]),
    [fileState],
  );
  const localLyricSet = useMemo(
    () => new Set(fileState.localLyricIds || []),
    [fileState.localLyricIds],
  );
  const songAreaRef = useRef<HTMLDivElement | null>(null);
  const lastLocateTickRef = useRef(0);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const loadMoreCallbackRef = useRef(onLoadMore);

  useEffect(() => {
    loadMoreCallbackRef.current = onLoadMore;
  }, [onLoadMore]);

  // 接近列表底部时自动加载下一批；仍保留“继续加载”按钮作为手动兜底。
  useEffect(() => {
    if (!hasMore) return;
    const area = songAreaRef.current;
    const sentinel = loadMoreRef.current;
    if (!area || !sentinel || typeof IntersectionObserver === 'undefined') return;
    let lastTriggeredAt = 0;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        const now = performance.now();
        if (now - lastTriggeredAt < 280) return;
        lastTriggeredAt = now;
        loadMoreCallbackRef.current();
      },
      { root: area, rootMargin: '0px 0px 600px 0px', threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, displayedSongs.length, tab, search]);

  useEffect(() => {
    if (!locateTick || lastLocateTickRef.current === locateTick) return;
    const area = songAreaRef.current;
    if (!area) return;
      const row =
        (revealedSongId ? area.querySelector<HTMLElement>('.song-row.revealed') : null) ||
        area.querySelector<HTMLElement>('.song-row.current');
    if (!row) return;
    lastLocateTickRef.current = locateTick;
    // 自己算滚动位置，让当前歌曲在“表头以下的可见区域”垂直居中。
    // 比 scrollIntoView 更稳：不会被 sticky 表头遮住，也不会因为行加载/尺寸回收而漂到顶部。
    const centerRow = () => {
      const areaNow = songAreaRef.current;
    const rowNow =
      (revealedSongId ? areaNow?.querySelector<HTMLElement>('.song-row.revealed') : null) ||
      areaNow?.querySelector<HTMLElement>('.song-row.current');
      if (!areaNow || !rowNow) return;
      const head = areaNow.querySelector<HTMLElement>('.song-head');
      const headHeight = head ? head.getBoundingClientRect().height : 0;
      const areaRect = areaNow.getBoundingClientRect();
      const rowRect = rowNow.getBoundingClientRect();
      const rowTop = rowRect.top - areaRect.top + areaNow.scrollTop;
      const visibleHeight = Math.max(0, areaNow.clientHeight - headHeight);
      const target = rowTop - headHeight - Math.max(0, (visibleHeight - rowRect.height) / 2);
      const maxScroll = Math.max(0, areaNow.scrollHeight - areaNow.clientHeight);
      areaNow.scrollTop = Math.max(0, Math.min(maxScroll, target));
    };
    centerRow();
    // 列表使用 content-visibility，离屏行第一次渲染后高度会更精确；下一帧再校正一次。
    const raf1 = window.requestAnimationFrame(() => {
      centerRow();
      window.requestAnimationFrame(centerRow);
    });
    return () => window.cancelAnimationFrame(raf1);
  }, [locateTick, displayedSongs, currentSongId, revealedSongId]);

  const subtitle =
    statusLine ||
    (tab === 'local'
      ? `${localCount} 首可用 · 自动整理${settings.organize ? '已开启' : '已关闭'}${
          settings.organize
            ? settings.mergeSameName
              ? ' · 同名合并'
              : ' · 同名版本自动整理'
            : ''
        } · 歌单共 ${formatSize(localTotalBytes)}`
      : tab === 'favorites'
        ? `${tabTotal} 首收藏 · 按最近收藏排序`
        : tab === 'recent'
          ? `${tabTotal} 首最近播放 · 按最近播放时间排序`
          : tab === 'localmusic'
            ? `${tabTotal} 首本地音乐 · 下载歌曲 + 本机扫描 · 歌词保存在本机${
                localLyricSet.size > 0 ? `（已保存 ${localLyricSet.size} 首）` : ''
              }`
            : `${tabTotal} 首手动下载 · 不参与自动缓存淘汰`);

  const showLoginBanner = !scanning && !auth.loggedIn && tab === 'local' && displayedSongs.length > 0;
  const searchRemaining = filteredCount - displayedSongs.length;
  const syncBusy = favoritesSync?.state === 'syncing';
  const autoSyncLabel =
    tab !== 'favorites' || !auth.loggedIn
      ? ''
      : syncBusy || favoritesSync?.state === 'pending'
        ? '自动同步中…'
        : favoritesSync?.lastError
          ? '自动同步未生效'
          : favoritesSync?.syncedOnce
            ? '自动同步'
            : '';

  return (
    <section className="view library-view">
      <div className="library-header">
        <div className="library-header-main">
          <div className="view-heading">
          <div className="eyebrow">
            {tab === 'local'
              ? `${auth.provider === 'mcloud' ? '移动云盘' : '天翼云盘'} · 云盘曲库`
              : TAB_EYEBROWS[tab]}
          </div>
            <div className="view-title-row">
              <h1>{TAB_TITLES[tab]}</h1>
              <span className="count-badge">{filteredCount} 首</span>
            </div>
            <div className="view-subtitle">
              {subtitle}
              {autoSyncLabel ? (
                <span className={`auto-sync-indicator ${favoritesSync?.lastError ? 'failed' : ''}`}>
                  {' '}· {autoSyncLabel}
                </span>
              ) : null}
            </div>
          </div>
          <label className="search-field">
            <Search size={17} />
            <input
              ref={searchRef}
              value={search}
              onChange={(event) => onSearch(event.target.value)}
              placeholder="搜索歌曲、歌手"
              spellCheck={false}
            />
            {search && (
              <button onClick={onClearSearch} aria-label="清除搜索" title="清除搜索">
                <X size={15} />
              </button>
            )}
          </label>
        </div>
        <div className="library-actions">
          <div className="sort-anchor">
            <button
              className={`btn btn-glass header-button ${sortOpen ? 'pressed' : ''}`}
              onClick={onToggleSort}
              title={`排序：${SORT_LABELS[sortMode] || ''}`}
            >
              <ArrowUpDown size={16} />
              <span>排序</span>
            </button>
            {sortOpen && (
              <>
                <div className="menu-backdrop" onClick={onCloseSort} />
                <div className="sort-menu" role="menu">
                  <div className="sort-menu-label">排序方式</div>
                  {SORT_LABELS.map((label, index) => (
                    <button
                      key={label}
                      className={`sort-item ${sortMode === index ? 'active' : ''}`}
                      role="menuitemradio"
                      aria-checked={sortMode === index}
                      onClick={() => onSelectSort(index)}
                    >
                      <span>{label}</span>
                      {sortMode === index && <Check size={16} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          {tab === 'favorites' && (
            <button
              className={`btn btn-glass header-button favorites-sync-button ${favoritesSync?.lastError ? 'sync-failed' : ''}`}
              onClick={onSyncFavorites}
              disabled={!auth.loggedIn || !favoritesSync || syncBusy}
              title={
                !auth.loggedIn
                  ? '登录后会自动同步云盘收藏'
                  : !favoritesSync
                    ? '收藏同步未就绪'
                    : syncBusy
                      ? '正在自动同步云盘收藏…'
                      : favoritesSync.lastError
                        ? `自动同步未生效：${favoritesSync.lastError}；点此手动同步重试`
                        : '收藏会自动同步；自动同步未生效时可点此手动同步'
              }
            >
              {syncBusy ? (
                <LoaderCircle size={16} className="spin" />
              ) : (
                <CloudDownload size={16} />
              )}
              <span>{syncBusy ? '同步中' : '手动同步'}</span>
            </button>
          )}
          <button
            className="btn btn-glass header-button online-search-head-button"
            onClick={onOpenOnlineSearch}
            title="在线搜索歌曲 / 试听 / 上传到云盘"
          >
            <Globe size={16} />
            <span>在线搜索</span>
          </button>
          <button
            className={`btn header-button ${scanning ? 'btn-danger-soft' : 'btn-primary'}`}
            onClick={scanning ? onCancelScan : onScan}
            disabled={scanning && scanProgress.cancelling}
            title={scanning ? '取消扫描' : '扫描云盘曲库'}
          >
            {scanning ? (
              <LoaderCircle size={16} className="spin" />
            ) : (
              <RefreshCw size={16} />
            )}
            <span>{scanning ? '取消扫描' : '扫描'}</span>
          </button>
          <button
            className="btn btn-glass header-button icon-only download-manager-button"
            onClick={onOpenDownloadPanel}
            title="下载管理"
            aria-label="下载管理"
          >
            <CircleCheck size={17} />
            {activeDownloadCount > 0 && (
              <span className="btn-badge">{activeDownloadCount}</span>
            )}
          </button>
        </div>
      </div>

      {scanning && (
        <div className="scan-banner">
          <div className="scan-banner-main">
            <LoaderCircle size={16} className="spin" />
            <span>
              {scanProgress.cancelling
                ? '正在取消扫描…'
                : `正在扫描云盘 · 已找到 ${scanProgress.found} 首 · ${scanProgress.folders} 个文件夹 · ${scanProgress.pages} 页`}
            </span>
          </div>
          <div className="scan-banner-bar" aria-hidden="true">
            <span />
          </div>
        </div>
      )}

      {showLoginBanner && (
        <div className="login-banner">
          <div className="login-banner-text">
            {auth.offline ? (
              <CloudOff size={16} />
            ) : (
              <CircleAlert size={16} />
            )}
            <span>
              {auth.offline
                ? '网络不可用，暂时无法连接天翼云盘；本地缓存仍可播放。'
                : '未登录或登录已过期：在线播放、扫描和下载不可用；本地缓存仍可播放。'}
            </span>
          </div>
          <button className="btn btn-glass btn-small" onClick={onOpenLogin}>
            登录
          </button>
        </div>
      )}

      <div className="song-area" ref={songAreaRef}>
        {scanning && displayedSongs.length === 0 ? (
          <div className="scan-loading">
            <div className="scan-loading-orb">
              <LoaderCircle size={30} className="spin" />
            </div>
            <h3>正在浏览云盘文件夹…</h3>
            <p>找到 {scanProgress.found} 首音乐，扫描过程中会边扫边显示。</p>
          </div>
        ) : displayedSongs.length === 0 ? (
          <EmptyState
            tab={tab}
            search={search}
            loggedIn={auth.loggedIn}
            checking={Boolean(auth.checking)}
            onOpenLogin={onOpenLogin}
            onOpenProviderLogin={onOpenProviderLogin}
            onScan={onScan}
            onClearSearch={onClearSearch}
            onSelectTab={onSelectTab}
          />
        ) : (
          <>
            <div className="song-head">
              <div className="song-index">#</div>
              <div />
              <div>歌曲</div>
              <div className="song-head-right">大小</div>
              <div className="song-head-icon" title="下载">
                <CircleCheck size={14} />
              </div>
              <div className="song-head-icon" title="喜欢">
                <Heart size={14} />
              </div>
              <div />
            </div>
            <div className="song-list">
              {displayedSongs.map((song, index) => (
                <SongRow
                  key={song.id}
                  song={song}
                  index={index}
                  organize={settings.organize}
                  coverSrc={coverSrc}
                  isFavorite={favoriteLookup.has(song)}
                  isLocal={localFileSet.has(song.id) || tab === 'localmusic'}
                  hasLocalLyric={localLyricSet.has(song.id)}
                  job={downloads[song.id]}
                  isCurrent={currentSongId === song.id}
                  isPlaying={isPlaying}
                  revealed={revealedSongId === song.id}
                  onPlay={onPlay}
                  onToggleFavorite={onToggleFavorite}
                  onDownloadAction={onDownloadAction}
                  onOpenMenu={onOpenMenu}
                />
              ))}
            </div>
            {hasMore ? (
              <div className="load-more-wrap" ref={loadMoreRef}>
                <button
                  className="btn btn-glass load-more"
                  onClick={onLoadMore}
                  title="滚动到接近底部会自动加载，也可以点击"
                >
                  继续加载
                  <span>还剩 {searchRemaining} 首</span>
                </button>
              </div>
            ) : (
              <div className="list-end">已显示全部 {displayedSongs.length} 首</div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
