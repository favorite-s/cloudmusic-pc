/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  CircleAlert,
  CheckCircle2,
  LoaderCircle,
  MessageCircle,
  History,
  Move,
  Music2,
  Play,
  Search,
  Settings2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import { displayInfo, formatSize, formatTime } from '../../shared/naming.js';
import { groupingTitleKey } from '../utils';
import type {
  ConfirmOptions,
  OnlineConfig,
  OnlineProgress,
  OnlineTrack,
  Song,
} from '../types';
import { OnlineSearchIcon } from './OnlineSearchIcon';
import { OnlineCommentsModal } from './OnlineCommentsModal';

/** 搜索结果最多展示 100 首（各源可能返回更多，仅截取前 100）。 */
const MAX_SEARCH_RESULTS = 100;

interface OnlineSearchModalProps {
  librarySongs: Song[];
  mergeSameName: boolean;
  organize: boolean;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
  onPreview: (key: string) => Promise<boolean>;
  onUploaded: (payload: { song: Song; songs: Song[]; name: string; locateExisting?: boolean }) => void;
  onOpenLibrary?: () => void;
  onRequestLogin: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
  hidden?: boolean;
  initialQuery?: string;
  /** 独立系统窗口模式：原生标题栏负责拖动/缩放，不显示页内拖动与遮罩关闭。 */
  standalone?: boolean;
  /** 独立窗口 → 停靠回主窗口的在线搜索弹窗（带上当前搜索词）。 */
  onDockToMain?: (query: string) => void;
  /** 主窗口弹窗 → 弹出为独立系统窗口。 */
  onPopOut?: (query: string) => void;
}

/** 网盘里是否已有同一首歌：按“分组标题 + 大小”精确匹配云盘曲库（同名同大小直接复用，不另存 (2)）。 */
function findExistingLibrarySong(track: OnlineTrack, songs: Song[]): Song | null {
  if (!track || !track.sizeBytes || !Array.isArray(songs) || songs.length === 0) return null;
  const key = groupingTitleKey({
    id: `online-${track.key}`,
    name: track.name,
    size: 0,
    artist: track.artist,
    title: track.name,
  });
  return songs.find((song) => Number(song.size) === Number(track.sizeBytes) && groupingTitleKey(song) === key) || null;
}

export function OnlineSearchModal({
  librarySongs,
  mergeSameName,
  organize,
  askConfirm,
  pushToast,
  onPreview,
  onUploaded,
  onOpenLibrary,
  onRequestLogin,
  onOpenSettings,
  onClose,
  hidden = false,
  initialQuery = '',
  standalone = false,
  onDockToMain,
  onPopOut,
}: OnlineSearchModalProps) {
  const [config, setConfig] = useState<OnlineConfig | null>(null);
  const [configError, setConfigError] = useState('');
  const [query, setQuery] = useState(initialQuery);
  const [searchedKeyword, setSearchedKeyword] = useState('');
  const [tracks, setTracks] = useState<OnlineTrack[]>([]);
  const [totalFound, setTotalFound] = useState(0);
  const [errors, setErrors] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [inputFocused, setInputFocused] = useState(false);
  const [history, setHistory] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('cloudmusic.online.searchHistory.v1');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string').slice(0, 10) : [];
    } catch {
      return [];
    }
  });
  const [previewKey, setPreviewKey] = useState('');
  const [uploadKey, setUploadKey] = useState('');
  const [uploadNotice, setUploadNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
    needsLogin?: boolean;
  } | null>(null);
  const [commentTrack, setCommentTrack] = useState<OnlineTrack | null>(null);
  // 在线搜索浮窗：按住标题栏可拖动，位置记住；双击标题栏回中（“停靠”回默认居中）。
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>(() => {
    try {
      const raw = window.localStorage.getItem('cloudmusic.onlineSearch.window.v1');
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Number.isFinite(Number(parsed.x)) && Number.isFinite(Number(parsed.y))) {
        return { x: Number(parsed.x), y: Number(parsed.y) };
      }
    } catch {
      /* ignore */
    }
    return { x: 0, y: 0 };
  });
  const [draggingWindow, setDraggingWindow] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number; pointerId: number } | null>(null);
  const clampDrag = (x: number, y: number) => {
    const maxX = Math.max(0, window.innerWidth / 2 - 120);
    const maxY = Math.max(0, window.innerHeight / 2 - 70);
    return { x: Math.max(-maxX, Math.min(maxX, x)), y: Math.max(-maxY, Math.min(maxY, y)) };
  };
  const persistDrag = (pos: { x: number; y: number }) => {
    try {
      window.localStorage.setItem('cloudmusic.onlineSearch.window.v1', JSON.stringify(pos));
    } catch {
      /* ignore */
    }
  };
  useEffect(() => {
    const onResize = () => setDragOffset((prev) => clampDrag(prev.x, prev.y));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const onWindowDragStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target && target.closest('button, input, textarea, select, a')) return;
    event.preventDefault();
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      baseX: dragOffset.x,
      baseY: dragOffset.y,
      pointerId: event.pointerId,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    setDraggingWindow(true);
  };
  const onWindowDragMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dragRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const next = clampDrag(start.baseX + (event.clientX - start.startX), start.baseY + (event.clientY - start.startY));
    setDragOffset(next);
  };
  const onWindowDragEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setDraggingWindow(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    setDragOffset((prev) => {
      persistDrag(prev);
      return prev;
    });
  };
  const resetWindowPosition = () => {
    const center = { x: 0, y: 0 };
    setDragOffset(center);
    persistDrag(center);
  };
  const [progress, setProgress] = useState<OnlineProgress | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchIdRef = useRef(0);
  const awaitingResultRef = useRef(false);
  const suggestSeqRef = useRef(0);
  const closeSuggestTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api.online
      .config()
      .then((next) => {
        if (!cancelled) setConfig(next);
      })
      .catch((err) => {
        if (!cancelled) setConfigError(err instanceof Error ? err.message : '读取在线源配置失败');
      });
    const timer = window.setTimeout(() => inputRef.current?.focus(), 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  // 在线搜索联想词（防抖 180ms；只请求公开建议接口，失败静默）。
  useEffect(() => {
    const ready = Boolean(
      config && config.enabled && (config.sources || []).some((source) => source.enabled),
    );
    if (!ready || !inputFocused) return;
    const kw = query.trim();
    if (!kw) {
      setSuggestions([]);
      return;
    }
    const seq = ++suggestSeqRef.current;
    const timer = window.setTimeout(() => {
      void api.online
        .suggest(kw)
        .then((list) => {
          if (seq !== suggestSeqRef.current) return;
          setSuggestions(Array.isArray(list) ? list.filter((item) => typeof item === 'string').slice(0, 12) : []);
          setSuggestOpen(true);
        })
        .catch(() => {
          if (seq === suggestSeqRef.current) setSuggestions([]);
        });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [query, config, inputFocused]);

  const rememberKeyword = (kw: string) => {
    const text = kw.trim();
    if (!text) return;
    setHistory((prev) => {
      const next = [text, ...prev.filter((item) => item !== text)].slice(0, 10);
      try {
        window.localStorage.setItem('cloudmusic.online.searchHistory.v1', JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const clearHistory = () => {
    setHistory([]);
    try {
      window.localStorage.removeItem('cloudmusic.online.searchHistory.v1');
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    const off = api.on('online:progress', (payload: OnlineProgress) => {
      if (payload && payload.key) setProgress(payload);
    });
    return () => off();
  }, []);

  useEffect(() => {
    const off = api.online.onSearchUpdated((payload) => {
      if (!payload || !payload.searchId) return;
      // 首个源先返回时最终 IPC 调用尚未 resolve；先认领本次 searchId，让部分结果立即上屏。
      if (awaitingResultRef.current && searchIdRef.current === 0) searchIdRef.current = payload.searchId;
      if (payload.searchId !== searchIdRef.current) return;
      const all = Array.isArray(payload.tracks) ? payload.tracks : [];
      setTracks(all.slice(0, MAX_SEARCH_RESULTS));
      setTotalFound((previous) => Math.max(previous, all.length));
      setEnriching(!payload.complete);
    });
    return () => off();
  }, []);

  const enabledSources = (config?.sources || []).filter((source) => source.enabled);
  // 是否启用可选搜索由主进程配置决定；界面只负责展示当前可用状态。
  const onlineReady = Boolean(config && config.enabled);
  const noSources = Boolean(config && config.sources.length === 0);
  const disabled = Boolean(config && !config.enabled);
  const busy = searching || Boolean(previewKey) || Boolean(uploadKey);

  const runSearch = async (keywordOverride?: string) => {
    const kw = String(keywordOverride !== undefined ? keywordOverride : query).trim();
    if (!kw) {
      pushToast('info', '请输入歌名或歌手');
      inputRef.current?.focus();
      return;
    }
    if (!onlineReady || searching) return;
    if (keywordOverride !== undefined) setQuery(kw);
    rememberKeyword(kw);
    setSuggestOpen(false);
    setInputFocused(false);
    setSearching(true);
    setErrors([]);
    setTracks([]);
    setTotalFound(0);
    setEnriching(false);
    setUploadNotice(null);
    setCommentTrack(null);
    setSearchedKeyword(kw);
    searchIdRef.current = 0;
    awaitingResultRef.current = true;
    try {
      const result = await api.online.search(kw);
      awaitingResultRef.current = false;
      searchIdRef.current = result.searchId || 0;
      const allTracks = Array.isArray(result.tracks) ? result.tracks : [];
      const cappedTracks = allTracks.slice(0, MAX_SEARCH_RESULTS);
      setTracks(cappedTracks);
      setTotalFound(allTracks.length);
      setErrors(result.errors || []);
      setEnriching(Boolean(result.lxPending && cappedTracks.some((track) => track.sourceKind === 'lx')));
    } catch (err) {
      awaitingResultRef.current = false;
      setErrors([err instanceof Error ? err.message : '搜索失败']);
    } finally {
      setSearching(false);
    }
  };

  // 从排行榜/主窗口带着关键词打开（或独立窗口“停靠回主窗口”）时自动执行一次搜索，保留同词结果体验。
  const initialQueryAutoRef = useRef('');
  useEffect(() => {
    const seed = initialQuery.trim();
    if (!seed || !onlineReady || searching || initialQueryAutoRef.current === seed) return;
    initialQueryAutoRef.current = seed;
    void runSearch(seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery, onlineReady]);

  const handlePreview = async (track: OnlineTrack) => {
    if (busy) return;
    setPreviewKey(track.key);
    setProgress(null);
    try {
      await onPreview(track.key);
    } catch (err) {
      pushToast('error', '在线试听失败', err instanceof Error ? err.message : '');
    } finally {
      setPreviewKey('');
      setProgress(null);
    }
  };

  const handleUpload = async (track: OnlineTrack) => {
    if (busy) return;
    const already = findExistingLibrarySong(track, librarySongs);
    if (already) {
      setUploadNotice({ kind: 'success', text: `已在云盘音乐中：${already.name}` });
      pushToast('info', '已在云盘音乐中', '同一首歌无需重复上传，已定位到云盘音乐。');
      onUploaded({ song: already, songs: librarySongs, name: already.name, locateExisting: true });
      return;
    }
    if (mergeSameName && librarySongs.length) {
      const key = groupingTitleKey({
        id: `online-${track.key}`,
        name: track.name,
        size: 0,
        artist: track.artist,
        title: track.name,
      });
      const conflicts = librarySongs.filter((song) => groupingTitleKey(song) === key);
      if (conflicts.length > 0) {
        const some = conflicts
          .slice(0, 4)
          .map(
            (song) =>
              `· ${displayInfo(song, organize).displayTitle}${song.artist ? ` — ${song.artist}` : ''}（${formatSize(song.size)}）`,
          )
          .join('\n');
        const ok = await askConfirm({
          title: '上传后可能与旧版合并',
          message:
            `云盘里已有 ${conflicts.length} 首同名歌曲：\n${some}${conflicts.length > 4 ? '\n· …' : ''}\n\n` +
            '同一首歌（同名同大小）会直接复用已有文件，不再另存为 (2)；只有同名但大小不同才会另存为带 (2) 的新文件，不覆盖旧文件。当前开启“同名合并”时，列表只显示组内代表（有收藏时取收藏版本中体积最大，否则取体积最大）；旧版已收藏时可能仍显示旧版。\n' +
            '若想两版都显示，可取消后到 设置 → 曲库与播放 关闭“同名合并”。',
          confirmText: '继续上传',
        });
        if (!ok) return;
      }
    }
    setUploadKey(track.key);
    setUploadNotice(null);
    setProgress(null);
    try {
      const result = await api.online.upload(track.key);
      setUploadNotice({
        kind: 'success',
        text: result.existing ? `已在云盘音乐中：${result.name}` : `上传成功：${result.name}`,
      });
      pushToast(result.existing ? 'info' : 'success', result.existing ? '已在云盘音乐中' : '已上传到 /云盘音乐', result.name);
      onUploaded({ song: result.song, songs: result.songs, name: result.name });
    } catch (err) {
      const message = err instanceof Error ? err.message : '未知错误';
      setUploadNotice({
        kind: 'error',
        text: `「${track.name || '这首歌'}」没有上传成功：${message}`,
        needsLogin: /PC 会话|SSO|登录|会话|重新登录/.test(message),
      });
      pushToast('error', '上传失败', message);
    } finally {
      setUploadKey('');
      setProgress(null);
    }
  };

  const progressFor = (kind: 'preview' | 'upload', key: string): OnlineProgress | null =>
    progress && progress.kind === kind && progress.key === key ? progress : null;

  return (
    <div
      className={`modal-layer online-modal-layer ${standalone ? 'standalone' : ''}`}
      style={hidden ? { display: 'none' } : undefined}
      aria-hidden={hidden || undefined}
      onMouseDown={(event) => {
        if (!standalone && event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        className={`modal-card modal-wide online-modal-card ${draggingWindow ? 'window-dragging' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="在线搜索"
        style={dragOffset.x || dragOffset.y ? { transform: `translate(${dragOffset.x}px, ${dragOffset.y}px)` } : undefined}
      >
        <div
          className="modal-head online-modal-head"
          title={standalone ? '独立窗口：拖动系统标题栏移动/缩放' : '按住标题栏拖动窗口，双击标题栏恢复居中'}
          onPointerDown={standalone ? undefined : onWindowDragStart}
          onPointerMove={standalone ? undefined : onWindowDragMove}
          onPointerUp={standalone ? undefined : onWindowDragEnd}
          onPointerCancel={standalone ? undefined : onWindowDragEnd}
          onDoubleClick={(event) => {
            if (!standalone && !(event.target as HTMLElement | null)?.closest('button, input, a')) resetWindowPosition();
          }}
        >
          <div className="online-modal-title">
            <span className="online-modal-icon">
            <OnlineSearchIcon size={24} />
            </span>
            <div>
              <h2 className="modal-title">在线搜索</h2>
              <p className="modal-subtitle">
 搜索 / 试听 / 上传到自己的天翼云盘 /云盘音乐。在线源由你自行添加。
                {standalone ? (
                  <span className="online-drag-hint">独立窗口 · 可自由移动 / 缩放 / 最小化</span>
                ) : (
                  <span className="online-drag-hint">
                    <Move size={11} /> 按住标题栏拖动 · 双击回中
                  </span>
                )}
              </p>
            </div>
          </div>
          <div className="online-modal-head-actions">
            {standalone && onDockToMain && (
              <button
                type="button"
                className="btn btn-glass btn-small"
                onClick={() => onDockToMain(query.trim())}
                title="合并回主窗口：变成一个主窗口内的在线搜索弹窗"
              >
                停靠回主窗口
              </button>
            )}
            {!standalone && onPopOut && (
              <button
                type="button"
                className="btn btn-glass btn-small"
                onClick={() => onPopOut(query.trim())}
                title="拖出为独立系统窗口，可像正常窗口一样移动/缩放"
              >
                弹出独立窗口
              </button>
            )}
            <button
              className="icon-button modal-close"
              onClick={onClose}
              disabled={busy}
              aria-label="关闭在线搜索"
              title="关闭"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="online-search-bar">
          <div className="online-suggest-anchor">
            <label className="online-search-field">
              <Search size={17} />
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSuggestOpen(true);
                }}
                onFocus={() => {
                  if (closeSuggestTimerRef.current) {
                    window.clearTimeout(closeSuggestTimerRef.current);
                    closeSuggestTimerRef.current = null;
                  }
                  setInputFocused(true);
                  setSuggestOpen(true);
                }}
                onBlur={() => {
                  closeSuggestTimerRef.current = window.setTimeout(() => {
                    setInputFocused(false);
                    setSuggestOpen(false);
                  }, 160);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void runSearch();
                  if (event.key === 'Escape' && !busy) {
                    if (suggestOpen) {
                      setSuggestOpen(false);
                      return;
                    }
                    onClose();
                  }
                }}
                placeholder="输入歌名或歌手，回车搜索"
                spellCheck={false}
                disabled={searching}
              />
              {query && !searching && (
                <button
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    setQuery('');
                    setSuggestions([]);
                    setSuggestOpen(true);
                    inputRef.current?.focus();
                  }}
                  aria-label="清除搜索词"
                  title="清除"
                >
                  <X size={14} />
                </button>
              )}
            </label>
            {onlineReady && suggestOpen && inputFocused && (
              (query.trim() && suggestions.length > 0) || (!query.trim() && history.length > 0) ? (
                <div className="online-suggest-panel" role="listbox" aria-label="搜索建议">
                  {query.trim() ? (
                    suggestions.map((item) => (
                      <button
                        key={item}
                        type="button"
                        className="online-suggest-item"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void runSearch(item)}
                      >
                        <Search size={13} />
                        <span>{item}</span>
                      </button>
                    ))
                  ) : (
                    <>
                      <div className="online-suggest-head">
                        <span>
                          <History size={13} /> 最近搜索
                        </span>
                        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={clearHistory}>
                          清除
                        </button>
                      </div>
                      {history.map((item) => (
                        <button
                          key={item}
                          type="button"
                          className="online-suggest-item"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => void runSearch(item)}
                        >
                          <History size={13} />
                          <span>{item}</span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              ) : null
            )}
          </div>
          <button className="btn btn-primary online-search-submit" onClick={() => void runSearch()} disabled={!onlineReady || searching || !query.trim()}>
            {searching ? <LoaderCircle size={16} className="spin" /> : <Search size={16} />}
            <span>{searching ? '搜索中…' : '搜索'}</span>
          </button>
          <button className="btn btn-glass online-open-settings" onClick={onOpenSettings} title="设置 → 在线音乐源">
            <Settings2 size={15} />
            <span>管理在线音乐源</span>
          </button>
        </div>

        {configError && <div className="online-search-notice error">{configError}</div>}
        {noSources && !configError && (
          <div className="online-search-setup">
              <OnlineSearchIcon size={32} />
            <div>
              <strong>尚未配置在线连接</strong>
              <p>尚未添加在线源。请到 设置 → 在线音乐源 自行添加兼容接口或可信的 LX 脚本，也可直接导入脚本文本或合集。</p>
            </div>
            <button className="btn btn-primary" onClick={onOpenSettings}>
              <Settings2 size={15} />
              <span>去设置添加在线音乐源</span>
            </button>
          </div>
        )}
        {disabled && !noSources && (
          <div className="online-search-notice">
            在线搜索当前已关闭。请到 设置 → 在线音乐源 打开“启用在线搜索”。
          </div>
        )}

        {onlineReady && errors.length > 0 && tracks.length > 0 && (
          <div className="online-search-partial-hint" role="status">
            <CircleAlert size={13} />
            <span>部分源暂不可用已忽略</span>
          </div>
        )}

        {onlineReady && errors.length > 0 && tracks.length === 0 && (
          <div className="online-search-errors">
            <strong>搜索未返回结果：</strong>
            {errors.map((message, index) => (
              <div key={`${message}-${index}`} className="online-search-error-row">
                <XCircle size={13} />
                <span>{message}</span>
              </div>
            ))}
          </div>
        )}

          {searchedKeyword && (!searching || tracks.length > 0) && onlineReady && (
            <div className="online-search-summary">
              <span>
                {searching ? '已找到' : '搜到'} <strong>{Math.max(totalFound, tracks.length)}</strong> 首
                {!searching && totalFound > MAX_SEARCH_RESULTS ? ` · 最多显示前 ${MAX_SEARCH_RESULTS} 首` : ''}
                {tracks.length > 0 ? ` · 来自 ${new Set(tracks.map((track) => track.sourceId)).size} 个连接` : ''}
                {searching && tracks.length > 0 ? ' · 其余源仍在搜索，可先试听' : ''}
                {!searching && enriching ? ' · 正在获取大小并去重…' : ''}
                {!searching && errors.length > 0 && tracks.length === 0 ? ' · 音源暂不可用' : ''}
            </span>
            <span className="online-search-summary-kw">关键词：{searchedKeyword}</span>
          </div>
        )}

        {uploadNotice && (
          <div className={`online-upload-notice ${uploadNotice.kind}`} role="status">
            {uploadNotice.kind === 'error' ? <XCircle size={15} /> : <CheckCircle2 size={15} />}
            <span>{uploadNotice.text}</span>
  {uploadNotice.kind === 'error' && uploadNotice.needsLogin && (
              <button className="btn btn-glass btn-small" onClick={onRequestLogin}>
    重新登录
    </button>
  )}
  {uploadNotice.kind === 'success' && onOpenLibrary && (
    <button type="button" className="btn btn-glass btn-small" onClick={onOpenLibrary}>
      去云盘音乐查看
    </button>
  )}
            <button
              className="icon-button online-upload-notice-close"
              onClick={() => setUploadNotice(null)}
              aria-label="关闭上传提示"
              title="关闭"
            >
              <X size={14} />
            </button>
          </div>
        )}

        <div className="modal-body online-modal-body">
          {searching && tracks.length === 0 && (
            <div className="online-search-loading">
              <LoaderCircle size={22} className="spin" />
              <span>正在通过已启用的在线源搜索，先返回的结果会立即显示…</span>
            </div>
          )}
          {!searching && tracks.length === 0 && searchedKeyword && onlineReady && !errors.length && (
            <div className="online-search-empty">
              <Music2 size={28} />
              <strong>没有搜到歌曲</strong>
              <span>换个歌名或歌手再试试；也可以检查在线源连接是否可用。</span>
            </div>
          )}
          {tracks.length > 0 && (
            <div className="online-result-list">
              {tracks.map((track, index) => {
                const previewing = previewKey === track.key;
                const uploading = uploadKey === track.key;
                const alreadyInCloud = Boolean(findExistingLibrarySong(track, librarySongs));
                const preview = progressFor('preview', track.key);
                const upload = progressFor('upload', track.key);
                return (
                  <div key={track.key} className={`online-result-row ${previewing || uploading ? 'busy' : ''}`}>
                    <div className="online-result-index">{index + 1}</div>
                    <div className="online-result-cover">
                      <Music2 size={20} />
                      {track.coverUrl && (
                        <img
                          src={track.coverUrl}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          onError={(event) => {
                            event.currentTarget.style.display = 'none';
                          }}
                        />
                      )}
                    </div>
                    <div className="online-result-info">
                      <div className="online-result-title" title={track.name}>
                        {track.name || '未知歌曲'}
                      </div>
                      <div className="online-result-meta" title={`${track.artist} · ${track.album}`}>
                        <span>{track.artist || '未知歌手'}</span>
                        {track.album ? <span> · {track.album}</span> : null}
                        {track.durationMs > 0 ? <span> · {formatTime(Math.round(track.durationMs / 1000))}</span> : null}
                      </div>
                      <div className="online-result-tags">
                        <span className="online-result-source">{track.sourceLabel}</span>
                        {track.sourceDetail ? <span>{track.sourceDetail}</span> : null}
                        {track.qualitySummary ? <span>{track.qualitySummary}</span> : null}
                      </div>
                      {(preview || upload) && (
                        <div className="online-result-progress">
                          <span>{upload ? upload.stage : preview?.stage || '正在准备试听…'}</span>
                          {upload && (
                            <span className="online-result-progress-bar" aria-hidden="true">
                              <span style={{ width: `${Math.max(0, Math.min(100, upload.percent))}%` }} />
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="online-result-actions">
                      <button
                        className="btn btn-glass btn-small"
                        disabled={busy && !previewing}
                        onClick={() => void handlePreview(track)}
                        title="使用主播放器试听；不写入云盘曲库 / 本地音乐 / 最近播放"
                      >
                        {previewing ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />}
                        <span>{previewing ? '准备中…' : '试听'}</span>
                      </button>
                      <button
                        className="btn btn-glass btn-small"
                        disabled={busy && !previewing && !uploading}
                        onClick={() => setCommentTrack(track)}
                        title="查看这首歌的评论"
                      >
                        <MessageCircle size={14} />
                        <span>评论</span>
                      </button>
                      <button
                        className={`btn ${alreadyInCloud ? 'btn-glass online-upload-check' : 'btn-primary'} btn-small`}
                        disabled={busy && !uploading}
                        onClick={() => void handleUpload(track)}
                        title={
                          alreadyInCloud
                            ? '云盘里已有同一首歌：点击直接定位到云盘音乐，不会重复上传'
                            : '下载校验后上传到你的 /云盘音乐，并立即加入云盘曲库'
                        }
                      >
                        {uploading ? (
                          <LoaderCircle size={14} className="spin" />
                        ) : alreadyInCloud ? (
                          <CheckCircle2 size={14} />
                        ) : (
                          <Upload size={14} />
                        )}
                        <span>{uploading ? `${upload?.percent || 0}%` : alreadyInCloud ? '已在云盘' : '上传到云盘'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="online-modal-foot">
          <span>
            <CheckCircle2 size={13} />
            试听不写曲库；上传先下载并校验（≥2MB、有效音频头）；同一首歌（同名同大小）直接复用，不另存为 (2)；同名不同大小才自动另存 (2)。
          </span>
          <span>在线接口可用性、限速与版权由你自行确认；电脑版不改共享收藏名单 JSON。</span>
        </div>
      </div>
      <OnlineCommentsModal track={commentTrack} onClose={() => setCommentTrack(null)} />
    </div>
  );
}
