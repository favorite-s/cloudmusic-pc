/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock3,
  LoaderCircle,
  Pencil,
  RotateCcw,
  Search,
  Sparkles,
} from 'lucide-react';
import { displayInfo } from '../../shared/naming.js';
import { parseLrc } from '../../shared/naming.js';
import { PREVIEW_REFRESH_MS, projectPreviewPosition } from '../../shared/lyricTiming.js';
import { api } from '../api';
import type { LyricResponse, LyricSearchResult, Song } from '../types';
import { activeLyric } from '../utils';
import { LyricsPanel } from './LyricsPanel';
import { Modal } from './Modal';
import { neutralLyricLabel } from '../utils';

interface LyricsSearchModalProps {
  open: boolean;
  song: Song | null;
  durationMs: number;
  positionMs: number;
  /** 正在实际推进播放（isPlaying && !buffering）；暂停/缓冲时预览不自行外推。 */
  playing: boolean;
  offsetMs: number;
  onClose: () => void;
  onApplied: (result: LyricResponse, songId?: string) => void;
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
}

type Mode = 'results' | 'edit' | 'custom';

export function LyricsSearchModal({
  open,
  song,
  durationMs,
  positionMs,
  playing,
  offsetMs,
  onClose,
  onApplied,
  pushToast,
}: LyricsSearchModalProps) {
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [results, setResults] = useState<LyricSearchResult[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<Mode>('results');
  const [editText, setEditText] = useState('');
  const [editSource, setEditSource] = useState('');
  const [applying, setApplying] = useState(false);
  const requestRef = useRef(0);
  const [previewNow, setPreviewNow] = useState(() => Date.now());
  const sampledAtRef = useRef(Date.now());

  const runSearch = async (searchTitle = title, searchArtist = artist) => {
    const cleanTitle = searchTitle.trim();
    if (!cleanTitle) {
      setError('先填写歌名');
      return;
    }
    const req = ++requestRef.current;
    setLoading(true);
    setError('');
    setMode('results');
    try {
      const list = await api.lyrics.search(cleanTitle, searchArtist.trim(), durationMs);
      if (req !== requestRef.current) return;
      setResults(list);
      setSelectedId(list[0]?.id || null);
      if (list.length === 0) setError('没搜到，改个歌名或歌手再试。');
    } catch (err) {
      if (req !== requestRef.current) return;
      setError(err instanceof Error ? err.message : '歌词搜索失败');
    } finally {
      if (req === requestRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const info = song ? displayInfo(song, true) : null;
    const nextTitle = info?.displayTitle || '';
    const nextArtist = info?.displayArtist === '未知歌手' ? '' : info?.displayArtist || '';
    setTitle(nextTitle);
    setArtist(nextArtist);
    setMode('results');
    setError('');
    setResults([]);
    setSelectedId(null);
    if (nextTitle) void runSearch(nextTitle, nextArtist);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, song?.id]);

  useEffect(() => {
    if (!open) {
      requestRef.current += 1;
    }
  }, [open]);

  const selected = results.find((item) => item.id === selectedId) || null;
  const previewParsed = selected ? parseLrc(selected.lyric) : { synced: false, lines: [] };
  // 预览与正式播放共用同一个 lyricFrame（经 activeLyric）与同一份原文/用户 offset。
  // 父组件约每 100ms 给出真实进度；候选卡再以约 80ms 节拍平滑外推，暂停/缓冲不推进。
  useEffect(() => {
    sampledAtRef.current = Date.now();
    setPreviewNow(sampledAtRef.current);
  }, [positionMs, playing, offsetMs, durationMs, selectedId, mode, open]);
  useEffect(() => {
    if (!open || mode !== 'results' || !selectedId) return;
    const timer = window.setInterval(() => setPreviewNow(Date.now()), PREVIEW_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [open, mode, selectedId, playing]);
  const previewPositionMs = projectPreviewPosition(positionMs, sampledAtRef.current, previewNow, playing);
  const previewActive = activeLyric(previewParsed, previewPositionMs, offsetMs, durationMs);

  const apply = async (lrc: string, source: string) => {
    if (!song) return;
    if (!lrc.trim()) {
      setError('歌词内容是空的');
      return;
    }
    setApplying(true);
    setError('');
    try {
      const result = await api.lyrics.choose(song.id, lrc, source);
      onApplied(result, song.id);
      pushToast('success', '歌词已更新', source);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存歌词失败');
    } finally {
      setApplying(false);
    }
  };

  const restoreAuto = async () => {
    if (!song) return;
    setApplying(true);
    setError('');
    try {
      await api.lyrics.clearChosen(song.id);
      const result = await api.lyrics.get(song.id, durationMs, true);
      onApplied(result, song.id);
      if (result.lrc) {
        pushToast('success', '已恢复自动匹配歌词', result.source || '');
        onClose();
      } else {
        pushToast('info', '没有自动匹配到歌词', '可以继续手动选一版。');
        setError('自动匹配没有找到可用歌词。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复自动匹配失败');
    } finally {
      setApplying(false);
    }
  };

  const beginEdit = (source: 'edit' | 'custom') => {
    if (source === 'edit') {
      if (!selected) {
        setError('先在左侧选一版歌词');
        return;
      }
      setEditText(selected.lyric);
      setEditSource(`${neutralLyricLabel(selected.label)}（已修改）`);
    } else {
      setEditText('');
      setEditSource('自定义');
    }
    setError('');
    setMode(source);
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!applying) onClose();
      }}
      title="换歌词"
      subtitle="来自多个公开歌词源；按与当前歌曲时长的接近程度排序。"
      wide
      className="lyrics-modal"
      closeOnBackdrop={!applying}
    >
      <div className="lyrics-search-row">
        <label className="field">
          <span>歌名</span>
          <input
            className="text-input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === 'Enter') void runSearch();
            }}
            spellCheck={false}
          />
        </label>
        <label className="field">
          <span>歌手</span>
          <input
            className="text-input"
            value={artist}
            onChange={(event) => setArtist(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === 'Enter') void runSearch();
            }}
            spellCheck={false}
          />
        </label>
        <button
          className="btn btn-primary lyrics-search-button"
          onClick={() => void runSearch()}
          disabled={loading || !title.trim()}
        >
          {loading ? <LoaderCircle size={16} className="spin" /> : <Search size={16} />}
          搜索
        </button>
      </div>

      {mode === 'results' ? (
        <div className="lyrics-search-grid">
          <div className="lyrics-results" aria-label="歌词版本">
            {loading ? (
              <div className="lyrics-results-state">
                <LoaderCircle size={22} className="spin" />
                正在搜索多个歌词源…
              </div>
            ) : results.length === 0 ? (
              <div className="lyrics-results-state">
                {error || '没有搜到歌词。改个关键词再试。'}
              </div>
            ) : (
              results.map((item) => {
                const active = item.id === selectedId;
                const fit = durationMs > 0 && item.diffMs <= 2000;
                return (
                  <button
                    key={item.id}
                    className={`lyric-result ${active ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedId(item.id);
                      setError('');
                    }}
                  >
                    <span className="lyric-result-label">
                      {fit && <Check size={14} />}
                  {neutralLyricLabel(item.label)}
                    </span>
                    <span className={`lyric-result-meta ${fit ? 'fit' : ''}`}>
                      {fit
                        ? '时长吻合'
                        : durationMs > 0
                          ? `差 ${Math.round(item.diffMs / 1000)}s`
                          : '已匹配'}
                      <Clock3 size={12} />
                      结尾 {Math.floor(item.endMs / 60000)}:
                      {String(Math.floor((item.endMs % 60000) / 1000)).padStart(2, '0')}
                    </span>
                  </button>
                );
              })
            )}
          </div>
          <div className="lyrics-preview">
            {selected ? (
              <>
                <div className="lyrics-preview-head">
                  <div>
                    <strong>{neutralLyricLabel(selected.label)}</strong>
                    <span>
                      共 {parseLrc(selected.lyric).lines.length} 行 · 与当前时长差{' '}
                      {durationMs > 0 ? `${Math.round(selected.diffMs / 1000)} 秒` : '未知'}
                    </span>
                  </div>
                  <div className="lyrics-preview-actions">
                    <button
                      className="btn btn-ghost btn-small"
                      onClick={() => void restoreAuto()}
                      disabled={applying}
                      title="删除手动选择/修改，重新自动匹配"
                    >
                      <RotateCcw size={13} />
                      恢复自动匹配
                    </button>
                    <Sparkles size={18} />
                  </div>
                </div>
                <div className="lyrics-preview-body">
                  <LyricsPanel
                    parsed={previewParsed}
                    loading={false}
                    active={previewActive}
                    color="#0A84FF"
                    onOpenSearch={() => {}}
                  />
                </div>
              </>
            ) : (
              <div className="lyrics-results-state">
                <Sparkles size={22} />
                {results.length === 0 ? '没有可预览的候选版本。' : '选择左侧任意一版歌词在这里预览。'}
                {results.length === 0 && (
                  <div className="lyrics-empty-actions">
                    <button className="btn btn-glass btn-small" onClick={() => beginEdit('custom')} disabled={applying}>
                      <Pencil size={14} />
                      自定义歌词
                    </button>
                    <button className="btn btn-ghost btn-small" onClick={() => void restoreAuto()} disabled={applying}>
                      <RotateCcw size={14} />
                      恢复自动匹配
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="lyrics-editor">
          <div className="lyrics-editor-head">
            <div>
              <strong>{mode === 'edit' ? '修改歌词' : '粘贴自定义歌词'}</strong>
              <span>
                每行可以写 [mm:ss.xx]歌词，也可以只粘贴纯文本；纯文本会按无时间轴显示。
              </span>
            </div>
            <button className="btn btn-glass btn-small" onClick={() => setMode('results')} disabled={applying}>
              返回版本列表
            </button>
          </div>
          <textarea
            className="text-input lyrics-editor-area"
            value={editText}
            onChange={(event) => setEditText(event.target.value)}
            placeholder={'[00:12.34]第一句歌词\n[00:18.00]第二句歌词\n…'}
            spellCheck={false}
          />
          <div className="lyrics-editor-actions">
            <span className="lyrics-editor-source">来源：{editSource}</span>
            <button
              className="btn btn-primary"
              onClick={() => void apply(editText, editSource)}
              disabled={applying || !editText.trim()}
            >
              {applying && <LoaderCircle size={16} className="spin" />}
              保存并使用
            </button>
          </div>
        </div>
      )}

      {error && <div className="login-error lyrics-error">{error}</div>}

      {mode === 'results' && (
        <div className="lyrics-modal-foot">
          <div className="lyrics-modal-foot-right">
            <button
              className="btn btn-glass lyrics-choice-button"
              onClick={() => beginEdit('edit')}
              disabled={applying || !selected}
            >
              <Pencil size={15} />
              修改
            </button>
            <button
              className="btn btn-primary lyrics-choice-button"
              onClick={() => {
                if (selected) void apply(selected.lyric, selected.label);
              }}
              disabled={applying || !selected}
            >
              {applying ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
              使用
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
