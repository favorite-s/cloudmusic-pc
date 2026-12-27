/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, BarChart3, CheckCircle2, CircleAlert, LoaderCircle, MessageCircle, Music2, Play, Plus, Search, Upload, X, XCircle } from 'lucide-react';
import { api } from '../api';
import type { LeaderboardChart, LeaderboardResult, OnlineConfig, OnlineTrack, Song } from '../types';
import { OnlineCommentsModal } from './OnlineCommentsModal';

const MAX_SEARCH_RESULTS = 100;

interface LeaderboardViewProps {
  onPreview: (key: string) => Promise<unknown> | void;
  onUploaded: (payload: { song: Song; songs: Song[]; name: string }) => void;
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
  onOpenOnlineSources?: () => void;
}

/** 排行榜页：左侧小蜗音乐榜单，右侧榜单歌曲；顶部搜索框直接在页内搜在线音乐并显示结果（最多 100 首）。 */
export function LeaderboardView({ onPreview, onUploaded, pushToast, onOpenOnlineSources }: LeaderboardViewProps) {
  const [charts, setCharts] = useState<LeaderboardChart[]>([]);
  const [chartId, setChartId] = useState('');
  const [result, setResult] = useState<LeaderboardResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [builtinDisabled, setBuiltinDisabled] = useState(false);
  const [previewKey, setPreviewKey] = useState('');
  const [uploadKey, setUploadKey] = useState('');
  const [uploadPercent, setUploadPercent] = useState(0);
  const [commentTrack, setCommentTrack] = useState<OnlineTrack | null>(null);
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [sizes, setSizes] = useState<Record<string, { sizeBytes: number; resolvedQuality?: string }>>({});
  const [query, setQuery] = useState('');
  // 顶部搜索框 → 在线搜索（不弹窗/不跳页）：结果直接显示在本页右侧，可继续搜索、试听、上传。
  const [searchedKeyword, setSearchedKeyword] = useState('');
  const [onlineTracks, setOnlineTracks] = useState<OnlineTrack[]>([]);
  const [onlineTotal, setOnlineTotal] = useState(0);
  const [onlineSearching, setOnlineSearching] = useState(false);
  const [onlineEnriching, setOnlineEnriching] = useState(false);
  const [onlineErrors, setOnlineErrors] = useState<string[]>([]);
  const [onlineConfig, setOnlineConfig] = useState<OnlineConfig | null>(null);
  const [uploadNotice, setUploadNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const seqRef = useRef(0);
  const searchIdRef = useRef(0);
  const awaitingResultRef = useRef(false);
  const inlineSearchSeqRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    void api.online
      .leaderboardCharts()
      .then((list) => {
        if (cancelled) return;
        const safe = Array.isArray(list) ? list : [];
        setCharts(safe);
        setChartId((prev) => prev || safe[0]?.id || '');
        if (safe.length === 0) {
          setLoading(false);
          setBuiltinDisabled(true);
          setError('');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        setError(err instanceof Error ? err.message : '读取榜单失败');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!chartId) return;
    const seq = ++seqRef.current;
    setLoading(true);
    setError('');
    setResult(null);
    void api.online
      .leaderboard(chartId)
      .then((data) => {
        if (seq !== seqRef.current) return;
        setResult(data);
      })
      .catch((err) => {
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : '获取榜单失败');
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false);
      });
  }, [chartId]);

  // 封面单独并发取（不阻塞榜单首屏）；取到后逐张替换占位图。
  useEffect(() => {
    if (!result || !result.tracks.length) return;
    const missing = result.tracks.filter((track) => !track.coverUrl);
    if (missing.length === 0) return;
    let cancelled = false;
    // 只先取首屏可见的前 24 张封面（100 张并发会被封面服务限速），其余显示音符占位；不阻塞榜单首屏。
    const ids = missing.slice(0, 24).map((track) => track.id);
    void api.online
      .leaderboardCovers(ids)
      .then((map) => {
        if (!cancelled && map) setCovers((prev) => ({ ...prev, ...map }));
      })
      .catch(() => {});
    // 剩余的封面在首屏完成后再后台补齐（不占用首屏时间）。
    const rest = missing.slice(24).map((track) => track.id);
    const restTimer = window.setTimeout(() => {
      if (cancelled || rest.length === 0) return;
      void api.online
        .leaderboardCovers(rest)
        .then((map) => {
          if (!cancelled && map) setCovers((prev) => ({ ...prev, ...map }));
        })
        .catch(() => {});
    }, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(restTimer);
    };
  }, [result]);

  // 大小由主进程后台用 LX 源解析（前 30 首），返回后逐步回填。
  useEffect(() => {
    const off = api.online.onLeaderboardUpdated((payload) => {
      if (!payload || !payload.sizes) return;
      setSizes((prev) => ({ ...prev, ...payload.sizes }));
    });
    return () => off();
  }, []);

  useEffect(() => {
    const off = api.on('online:progress', (payload: { kind?: string; key?: string; percent?: number }) => {
      if (payload && payload.kind === 'upload' && payload.key === uploadKey) {
        setUploadPercent(Number(payload.percent) || 0);
      }
    });
    return () => off();
  }, [uploadKey]);

  useEffect(() => {
    let cancelled = false;
    void api.online
      .config()
      .then((cfg) => {
        if (!cancelled) setOnlineConfig(cfg);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const off = api.online.onSearchUpdated((payload) => {
      if (!payload || !payload.searchId) return;
      if (awaitingResultRef.current && searchIdRef.current === 0) searchIdRef.current = payload.searchId;
      if (payload.searchId !== searchIdRef.current) return;
      const all = Array.isArray(payload.tracks) ? payload.tracks : [];
      setOnlineTracks(all.slice(0, MAX_SEARCH_RESULTS));
      setOnlineTotal((prev) => Math.max(prev, all.length));
      setOnlineEnriching(!payload.complete);
    });
    return () => off();
  }, []);

  const clearInlineSearch = () => {
    inlineSearchSeqRef.current += 1;
    awaitingResultRef.current = false;
    searchIdRef.current = 0;
    setSearchedKeyword('');
    setQuery('');
    setOnlineTracks([]);
    setOnlineTotal(0);
    setOnlineSearching(false);
    setOnlineEnriching(false);
    setOnlineErrors([]);
    setUploadNotice(null);
  };

  const runInlineSearch = async (keywordOverride?: string) => {
    const kw = String(keywordOverride !== undefined ? keywordOverride : query).trim();
    if (!kw) {
      pushToast('info', '请输入歌名或歌手');
      return;
    }
    let cfg = onlineConfig;
    if (!cfg) {
      try {
        cfg = await api.online.config();
        setOnlineConfig(cfg);
      } catch {
        /* 交给 search 返回错误 */
      }
    }
    if (cfg && !cfg.enabled) {
      pushToast('info', '在线搜索已关闭', '请到 设置 → 在线源 开启在线搜索。');
      return;
    }
    const seq = ++inlineSearchSeqRef.current;
    if (keywordOverride !== undefined) setQuery(kw);
    setSearchedKeyword(kw);
    setOnlineSearching(true);
    setOnlineErrors([]);
    setOnlineTracks([]);
    setOnlineTotal(0);
    setOnlineEnriching(false);
    setUploadNotice(null);
    searchIdRef.current = 0;
    awaitingResultRef.current = true;
    try {
      const result = await api.online.search(kw);
      awaitingResultRef.current = false;
      if (seq !== inlineSearchSeqRef.current) return;
      searchIdRef.current = result.searchId || 0;
      const all = Array.isArray(result.tracks) ? result.tracks : [];
      const capped = all.slice(0, MAX_SEARCH_RESULTS);
      setOnlineTracks(capped);
      setOnlineTotal(all.length);
      setOnlineErrors(result.errors || []);
      setOnlineEnriching(Boolean(result.lxPending && capped.some((track) => track.sourceKind === 'lx')));
    } catch (err) {
      awaitingResultRef.current = false;
      if (seq === inlineSearchSeqRef.current) {
        setOnlineErrors([err instanceof Error ? err.message : '搜索失败']);
      }
    } finally {
      if (seq === inlineSearchSeqRef.current) setOnlineSearching(false);
    }
  };

  const handlePreview = async (track: OnlineTrack) => {
    if (previewKey || uploadKey) return;
    setPreviewKey(track.key);
    try {
      await onPreview(track.key);
    } catch (err) {
      const message = err instanceof Error ? err.message : '';
      if (/暂无可用音源|在线搜索/.test(message)) {
        pushToast('info', '原音源不可用，已在本页在线搜索', message);
        void runInlineSearch(`${track.name} ${track.artist}`.trim());
      } else {
        pushToast('error', '在线试听失败', message);
      }
    } finally {
      setPreviewKey('');
    }
  };

  const handleUpload = async (track: OnlineTrack) => {
    if (previewKey || uploadKey) return;
    setUploadKey(track.key);
    setUploadPercent(0);
    setUploadNotice(null);
    try {
      const res = await api.online.upload(track.key);
      setUploadNotice({ kind: 'success', text: res.existing ? `已在云盘音乐中：${res.name}` : `上传成功：${res.name}` });
      pushToast(res.existing ? 'info' : 'success', res.existing ? '已在云盘音乐中' : '已上传到 /云盘音乐', res.name);
      onUploaded({ song: res.song, songs: res.songs, name: res.name });
    } catch (err) {
      const message = err instanceof Error ? err.message : '未知错误';
      setUploadNotice({ kind: 'error', text: `「${track.name || '这首歌'}」没有上传成功：${message}` });
      pushToast('error', '上传失败', message);
    } finally {
      setUploadKey('');
      setUploadPercent(0);
    }
  };

  const renderTrackRow = (track: OnlineTrack, index: number) => {
    const previewing = previewKey === track.key;
    const uploading = uploadKey === track.key;
    const cover = covers[track.id] || track.coverUrl;
    const knownSize = sizes[track.key]?.sizeBytes || track.sizeBytes || 0;
    const estimateSize = track.durationMs > 0 ? Math.round((track.durationMs / 1000) * 128000 / 8) : 0;
    const sizeText = knownSize > 0
      ? `${(knownSize / 1048576).toFixed(1)} MB`
      : estimateSize > 0
        ? `约 ${(estimateSize / 1048576).toFixed(1)} MB`
        : '';
    return (
      <div key={track.key} className="lb-track-row">
        <span className="lb-rank">{index + 1}</span>
        <div className="lb-cover">
          {cover ? (
            <img
              src={cover}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={(event) => {
                event.currentTarget.style.display = 'none';
              }}
            />
          ) : (
            <Music2 size={17} />
          )}
        </div>
        <div className="lb-track-info">
          <strong>{track.name}</strong>
          <span>
            {track.artist}
            {track.album ? ` · ${track.album}` : ''}
            {sizeText ? ` · ${sizeText}` : ''}
          </span>
        </div>
        <div className="lb-track-actions">
          <button
            type="button"
            className="btn btn-glass btn-small"
            disabled={Boolean(uploadKey) || (Boolean(previewKey) && !previewing)}
            onClick={() => void handlePreview(track)}
          >
            {previewing ? <LoaderCircle size={13} className="spin" /> : <Play size={13} />}
            <span>{previewing ? '解析中…' : '试听'}</span>
          </button>
          <button
            type="button"
            className="btn btn-glass btn-small"
            disabled={Boolean(uploadKey) || Boolean(previewKey)}
            onClick={() => setCommentTrack(track)}
          >
            <MessageCircle size={13} />
            <span>评论</span>
          </button>
          <button
            type="button"
            className={`btn btn-primary btn-small ${uploading ? 'active' : ''}`}
            disabled={Boolean(previewKey) || (Boolean(uploadKey) && !uploading)}
            onClick={() => void handleUpload(track)}
          >
            {uploading ? (
              <LoaderCircle size={13} className="spin" />
            ) : (
              <Upload size={13} />
            )}
            <span>{uploading ? `${uploadPercent}%` : '上传到云盘'}</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <section className="leaderboard-view view">
      <div className="lb-shell">
        <div className="lb-top">
          <div>
            <span className="eyebrow">排行榜</span>
              <h1>
                <BarChart3 size={24} /> 热门排行榜
              </h1>
          </div>
          <div className="lb-search">
            <Search size={16} />
            <input
              type="search"
              value={query}
              placeholder="搜索在线音乐（回车直接搜索，结果显示在本页）"
              onChange={(event) => {
                const value = event.target.value;
                setQuery(value);
                if (!value.trim() && (searchedKeyword || onlineSearching)) clearInlineSearch();
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void runInlineSearch();
                }
              }}
            />
            <button type="button" className="btn btn-primary btn-small" onClick={() => void runInlineSearch()}>
              在线搜索
            </button>
          </div>
        </div>
        <div className="lb-body">
          <aside className="lb-charts">
            <div className="lb-source">
              <span>{builtinDisabled ? '排行榜' : '小蜗音乐'}</span>
              <em>{builtinDisabled ? '暂未开放' : `流行榜单 · ${charts.length}`}</em>
            </div>
            {charts.map((chart) => (
              <button
                key={chart.id}
                type="button"
                className={`lb-chart-item ${chart.id === chartId ? 'active' : ''}`}
                onClick={() => {
                  clearInlineSearch();
                  setChartId(chart.id);
                }}
              >
                {chart.name}
              </button>
            ))}
          </aside>
          <section className="lb-main">
            <div className="lb-main-head">
              {searchedKeyword ? (
                <>
                  <div>
                    <strong>在线搜索：{searchedKeyword}</strong>
                    <span>搜索结果直接显示在本页，最多显示前 {MAX_SEARCH_RESULTS} 首；按回车可继续搜索，点左侧榜单可返回。</span>
                  </div>
                  <button type="button" className="btn btn-glass btn-small" onClick={clearInlineSearch}>
                    <ArrowLeft size={13} /> 返回榜单
                  </button>
                </>
              ) : (
                <>
                  <div>
                    <strong>{result?.name || charts.find((item) => item.id === chartId)?.name || '排行榜'}</strong>
                    <span>
                      {result?.info || (builtinDisabled
                        ? '排行榜暂未开放，你仍可使用上方搜索框查找、试听和上传音乐。'
                        : '从公开榜单获取；在线试听优先使用你配置的 LX 音源，上传会下载校验后写入 /云盘音乐。')}
                    </span>
                  </div>
                  {result?.pub && <em>更新 {result.pub}</em>}
                </>
              )}
            </div>
            {!searchedKeyword && loading && (
              <div className="lb-loading">
                <LoaderCircle size={22} className="spin" />
                <span>正在加载榜单歌曲…</span>
              </div>
            )}
            {!searchedKeyword && !loading && builtinDisabled && (
              <div className="lb-builtin-disabled" role="status">
                <CircleAlert size={20} />
                <div>
                  <strong>热门排行榜暂未开放</strong>
                  <p>排行榜服务当前未启用，暂时无法查看榜单内容。</p>
                  <p>你仍可以添加自己的在线源，在上方输入歌名或歌手搜索、试听并上传到云盘；也可以直接导入自己的音乐源。</p>
                  {onOpenOnlineSources && (
                    <div className="lb-builtin-actions">
                      <button type="button" className="btn btn-primary btn-small" onClick={onOpenOnlineSources}>
                        <Plus size={14} />
                        添加我自己的在线源
                      </button>
                      <span>支持兼容接口、LX 脚本、.txt 脚本文本与批量合集</span>
                    </div>
                  )}
                </div>
              </div>
            )}
            {!searchedKeyword && !loading && error && !builtinDisabled && (
              <div className="online-upload-notice error">
                <span>{error}</span>
              </div>
            )}
            {!searchedKeyword && !loading && !error && result && (
              <div className="lb-tracks">
                {result.tracks.map((track, index) => renderTrackRow(track, index))}
                <div className="lb-footnote">
                  <CheckCircle2 size={13} />
                  榜单由公开接口提供，热度/排名仅供参考；同文件上传会自动复用，不会重复建 (2)。
                </div>
              </div>
            )}
            {searchedKeyword && (
              <div className="lb-inline-search">
                {onlineSearching && onlineTracks.length === 0 && (
                  <div className="lb-loading">
                    <LoaderCircle size={22} className="spin" />
                    <span>正在搜索在线音乐，先返回的结果会立即显示…</span>
                  </div>
                )}
                {onlineErrors.length > 0 && onlineTracks.length > 0 && (
                  <div className="online-search-partial-hint" role="status">
                    <CircleAlert size={13} />
                    <span>部分源暂不可用已忽略</span>
                  </div>
                )}
                {!onlineSearching && onlineErrors.length > 0 && onlineTracks.length === 0 && (
                  <div className="online-search-errors">
                    <strong>搜索未返回结果：</strong>
                    {onlineErrors.map((message, index) => (
                      <div key={`${message}-${index}`} className="online-search-error-row">
                        <XCircle size={13} />
                        <span>{message}</span>
                      </div>
                    ))}
                  </div>
                )}
                {(!onlineSearching || onlineTracks.length > 0) && (
                  <div className="online-search-summary lb-inline-summary">
                    <span>
                      {onlineSearching ? '已找到' : '搜到'} <strong>{Math.max(onlineTotal, onlineTracks.length)}</strong> 首
                      {!onlineSearching && onlineTotal > MAX_SEARCH_RESULTS ? ` · 最多显示前 ${MAX_SEARCH_RESULTS} 首` : ''}
                      {onlineTracks.length > 0 ? ` · 来自 ${new Set(onlineTracks.map((track) => track.sourceId)).size} 个连接` : ''}
                      {onlineSearching ? ' · 其余源仍在搜索，可先试听' : ''}
                      {!onlineSearching && onlineEnriching ? ' · 正在获取大小并去重…' : ''}
                      {!onlineSearching && onlineErrors.length > 0 && onlineTracks.length === 0 ? ' · 音源暂不可用' : ''}
                    </span>
                    <span className="online-search-summary-kw">关键词：{searchedKeyword}</span>
                  </div>
                )}
                {uploadNotice && (
                  <div className={`online-upload-notice ${uploadNotice.kind}`} role="status">
                    {uploadNotice.kind === 'error' ? <XCircle size={15} /> : <CheckCircle2 size={15} />}
                    <span>{uploadNotice.text}</span>
                    <button
                      type="button"
                      className="icon-button online-upload-notice-close"
                      onClick={() => setUploadNotice(null)}
                      aria-label="关闭上传提示"
                      title="关闭"
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
                {!onlineSearching && onlineTracks.length === 0 && onlineErrors.length === 0 && (
                  <div className="online-search-empty">
                    <Music2 size={28} />
                    <strong>没有搜到歌曲</strong>
                    <span>换个关键词再试试。</span>
                  </div>
                )}
                {onlineTracks.length > 0 && (
                  <div className="lb-tracks">
                    {onlineTracks.map((track, index) => renderTrackRow(track, index))}
                    <div className="lb-footnote">
                      <CheckCircle2 size={13} />
                      在线结果来自你配置的在线源；最多显示前 {MAX_SEARCH_RESULTS} 首，点左侧榜单或“返回榜单”可回到榜单。
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
      <OnlineCommentsModal track={commentTrack} onClose={() => setCommentTrack(null)} />
    </section>
  );
}
