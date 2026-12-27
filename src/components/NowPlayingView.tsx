/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  ArrowLeft,
  Captions,
  CircleCheck,
  CirclePause,
  CirclePlay,
  Download,
  Heart,
  ListMusic,
  LoaderCircle,
  Pause,
  Pencil,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  AudioLines,
  MessageCircle,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import { displayInfo, formatSize, formatTime } from '../../shared/naming.js';
import { LYRIC_COLORS, effectiveLyricColor } from '../../shared/lyricColors.js';
import type {
  AppInfo,
  DownloadJob,
  ParsedLyric,
  Settings,
  Song,
} from '../types';
import { lyricTitleOnly, type ActiveLyric } from '../utils';
import { CoverImage } from './CoverImage';
import { LyricsPanel } from './LyricsPanel';
import { SeekBar } from './SeekBar';
import { AudioFxModal, useAudioFxState } from './AudioFxModal';
import { AudioVisualizer } from './AudioVisualizer';
import { updateFx } from '../audioFx';
import { SpeedControl } from './SpeedControl';
import { SleepControl } from './SleepControl';
import { OnlineCommentsModal } from './OnlineCommentsModal';
import { api } from '../api';

export type PlayMode = 0 | 1 | 2;

export function modeLabel(mode: number): string {
  return mode === 1 ? '随机播放' : mode === 2 ? '单曲循环' : '顺序播放';
}

export function ModeIcon({ mode, size = 18 }: { mode: number; size?: number }) {
  if (mode === 1) return <Shuffle size={size} />;
  if (mode === 2) return <Repeat1 size={size} />;
  return <Repeat size={size} />;
}

interface NowPlayingViewProps {
  info: AppInfo | null;
  song: Song | null;
  settings: Settings;
  theme: 'dark' | 'light';
  coverSrc: (songId: string) => string;
  isFavorite: boolean;
  isLocal: boolean;
  job?: DownloadJob;
  isPlaying: boolean;
  buffering: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  playMode: number;
  lyric: {
    raw: string | null;
    parsed: ParsedLyric;
    source: string;
    loading: boolean;
    chosen: boolean;
  };
  activeLyric: ActiveLyric;
  lyricOffsetMs: number;
  lyricColor: string;
  floatVisible: boolean;
  floatTwoLines: boolean;
  queueOpen: boolean;
  queueCount: number;
  queueUpcomingCount: number;
  onOpenQueue: () => void;
  onBack: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (ms: number) => void;
  onToggleFavorite: () => void;
  onCycleMode: () => void;
  onVolume: (value: number) => void;
  onToggleMute: () => void;
  onDownloadAction: () => void;
  onOpenLyricsSearch: () => void;
  onToggleDesktopLyrics: () => void;
  onToggleTwoLines: () => void;
  onOffset: (delta: number) => void;
  onColor: (color: string) => void;
  onSeekLine: (ms: number) => void;
}

export function NowPlayingView({
  info,
  song,
  settings,
  theme,
  coverSrc,
  isFavorite,
  isLocal,
  job,
  isPlaying,
  buffering,
  positionMs,
  durationMs,
  volume,
  muted,
  playMode,
  lyric,
  activeLyric,
  lyricOffsetMs,
  lyricColor,
  floatVisible,
  floatTwoLines,
  queueOpen,
  queueCount,
  queueUpcomingCount,
  onOpenQueue,
  onBack,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onToggleFavorite,
  onCycleMode,
  onVolume,
  onToggleMute,
  onDownloadAction,
  onOpenLyricsSearch,
  onToggleDesktopLyrics,
  onToggleTwoLines,
  onOffset,
  onColor,
  onSeekLine,
}: NowPlayingViewProps) {
  const [fxOpen, setFxOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const fx = useAudioFxState();
  const sweepColor = effectiveLyricColor(lyricColor, theme);
  if (!song) {
    return (
      <section className="view now-playing no-song">
        <div className="np-shell">
          <div className="np-top">
            <button className="icon-button glass-circle" onClick={onBack} title="返回音乐库">
              <ArrowLeft size={20} />
            </button>
            <span className="np-top-label">正在播放</span>
          </div>
          <div className="np-empty">
            <div className="np-empty-orb">
              <Play size={34} />
            </div>
            <h2>还没有在播放的歌曲</h2>
            <p>回到音乐库，点一首歌开始播放。</p>
            <button className="btn btn-primary" onClick={onBack}>
              回到音乐库
            </button>
          </div>
        </div>
      </section>
    );
  }

  const infoForSong = displayInfo(song, settings.organize);
  const cover = coverSrc(song.id);
  const percent =
    durationMs > 0 ? Math.min(100, Math.max(0, (positionMs / durationMs) * 100)) : 0;
  const progress = job && job.total > 0 ? Math.min(100, Math.round((job.bytes / job.total) * 100)) : 0;
  let downloadLabel = '下载到本地';
  let DownloadIcon = Download;
  let downloadTone = '';
  if (isLocal) {
    downloadLabel = '已在本地';
    DownloadIcon = CircleCheck;
    downloadTone = 'local';
  } else if (job?.state === 'downloading') {
    downloadLabel = `下载中 ${progress}%`;
    DownloadIcon = CirclePause;
    downloadTone = 'active';
  } else if (job?.state === 'paused') {
    downloadLabel = `继续下载 ${progress}%`;
    DownloadIcon = CirclePlay;
    downloadTone = 'active';
  } else if (job?.state === 'failed') {
    downloadLabel = '重试下载';
    DownloadIcon = RotateCcw;
    downloadTone = 'failed';
  }
  const mode = modeLabel(playMode);
  const source = lyricTitleOnly(lyric.source) || '自动匹配';

  return (
    <section className="view now-playing">
      <div
        className="np-backdrop"
        style={{ backgroundImage: `url("${cover}")` }}
        aria-hidden="true"
      />
      <div className="np-overlay" aria-hidden="true" />
      {fx.visualizer && (
        <div className="np-visualizer-bg" aria-hidden="true">
          <AudioVisualizer height="100%" />
        </div>
      )}
      <div className="np-shell">
        <div className="np-top">
          <button className="icon-button glass-circle" onClick={onBack} title="返回音乐库">
            <ArrowLeft size={20} />
          </button>
          <div className="np-top-title">
            <span className="eyebrow">正在播放</span>
            <strong>
              {infoForSong.displayArtist} · {infoForSong.displayTitle}
            </strong>
          </div>
          <button
            type="button"
            className={`np-tool np-queue-button ${queueOpen ? 'active' : ''}`}
            onClick={onOpenQueue}
            title={`播放队列：共 ${queueCount} 首，接下来 ${queueUpcomingCount} 首`}
            aria-label={`播放队列，共 ${queueCount} 首`}
            aria-expanded={queueOpen}
          >
            <ListMusic size={15} />
            播放队列
          </button>
          <div className="np-top-eq" aria-hidden="true">
            <span className={isPlaying ? 'on' : ''} />
            <span className={isPlaying ? 'on' : ''} />
            <span className={isPlaying ? 'on' : ''} />
          </div>
        </div>

        <div className="np-columns">
          <section className="np-left">
            <div className="np-disc-wrap">
              <div className="np-disc-glow" aria-hidden="true" />
              <div
                key={song.id}
                className={`np-disc ${isPlaying ? 'spinning' : ''}`}
                style={{ '--disc-progress': `${percent}%` } as CSSProperties}
              >
                <CoverImage
                  className="np-cover-img"
                  src={cover}
                  alt={infoForSong.displayTitle}
                  eager
                />
              </div>
            </div>

            <div className="np-song-info">
              <h1 title={infoForSong.displayTitle}>{infoForSong.displayTitle}</h1>
              <p>
                {infoForSong.displayArtist}
                <span className="np-dot">·</span>
                {formatSize(song.size)}
              </p>
            </div>

            <div className="np-seek">
              <span>{formatTime(positionMs / 1000)}</span>
              <SeekBar
                value={positionMs}
                max={durationMs}
                onCommit={onSeek}
                ariaLabel="播放进度"
                disabled={!durationMs}
              />
              <span>{formatTime(durationMs / 1000)}</span>
            </div>

            <div className="np-controls">
              <button
                className="icon-button np-side-control"
                onClick={onCycleMode}
                title={`${mode}（点击切换）`}
                aria-label={mode}
              >
                <ModeIcon mode={playMode} size={19} />
              </button>
              <button
                className="icon-button np-skip"
                onClick={onPrev}
                title="上一首"
                aria-label="上一首"
              >
                <SkipBack size={24} fill="currentColor" />
              </button>
              <button
                className="np-play-button"
                onClick={onTogglePlay}
                title={isPlaying ? '暂停' : '播放'}
                aria-label={isPlaying ? '暂停' : '播放'}
              >
                {buffering && isPlaying ? (
                  <LoaderCircle size={30} className="spin" />
                ) : isPlaying ? (
                  <Pause size={30} fill="currentColor" />
                ) : (
                  <Play size={30} fill="currentColor" className="np-play-icon" />
                )}
              </button>
              <button
                className="icon-button np-skip"
                onClick={onNext}
                title="下一首"
                aria-label="下一首"
              >
                <SkipForward size={24} fill="currentColor" />
              </button>
              <button
                className={`icon-button np-side-control fav ${isFavorite ? 'active' : ''}`}
                onClick={onToggleFavorite}
                title={isFavorite ? '取消喜欢' : '喜欢'}
                aria-label={isFavorite ? '取消喜欢' : '喜欢'}
              >
                <Heart size={20} fill={isFavorite ? 'currentColor' : 'none'} />
              </button>
            </div>

            <div className="np-extra-tools">
              <button type="button" className="np-tool" onClick={() => setFxOpen(true)} title="均衡器 / 环境混响 / 3D 环绕">
                <SlidersHorizontal size={15} />
                音效 · 调音
              </button>
              <SpeedControl variant="player" />
              <SleepControl variant="player" />
              <button
                type="button"
                className={`np-tool np-icon-tool ${fx.visualizer ? 'active' : ''}`}
                onClick={() => updateFx({ visualizer: !fx.visualizer })}
                title={fx.visualizer ? '关闭音频可视化背景' : '音频可视化背景（歌词页）'}
                aria-label="音频可视化背景"
              >
                <AudioLines size={16} />
              </button>
              <button
                type="button"
                className="np-tool"
                onClick={() => setCommentsOpen(true)}
                onMouseEnter={() => {
                  void api.online
                    .commentsForSong(
                      { key: song.onlineKey, name: infoForSong.displayTitle, artist: infoForSong.displayArtist },
                      { tab: 'hot', page: 1 },
                    )
                    .catch(() => {});
                  void api.online
                    .commentsForSong(
                      { key: song.onlineKey, name: infoForSong.displayTitle, artist: infoForSong.displayArtist },
                      { tab: 'latest', page: 1 },
                    )
                    .catch(() => {});
                }}
                title="查看这首歌的评论（云盘歌曲按歌名 + 歌手匹配同名歌曲评论）"
              >
                <MessageCircle size={15} />
                评论
              </button>
            </div>

            <div className="np-secondary">
              <button
                className={`btn btn-glass np-download ${downloadTone}`}
                onClick={onDownloadAction}
                disabled={isLocal}
                title={downloadLabel}
              >
                <DownloadIcon size={16} />
                <span>{downloadLabel}</span>
              </button>
              <div className="np-volume">
                <button
                  className="icon-button"
                  onClick={onToggleMute}
                  title={muted ? '取消静音' : '静音'}
                  aria-label={muted ? '取消静音' : '静音'}
                >
                  {muted || volume <= 0.001 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>
                <SeekBar
                  value={muted ? 0 : volume * 100}
                  max={100}
                  onCommit={(value) => onVolume(value / 100)}
                  ariaLabel="音量"
                  live
                />
                <span className="np-volume-value">
                  {Math.round((muted ? 0 : volume) * 100)}
                </span>
              </div>
            </div>
          </section>

          <section className="np-right">
            <div className="lyrics-card glass">
              <div className="lyrics-card-head">
                <div className="lyrics-card-title">
                  <span className="eyebrow">歌词</span>
                  <strong>{source}</strong>
                </div>
                <div className="lyrics-card-actions">
                  <button className="np-tool" onClick={onOpenLyricsSearch} title="搜索或修改歌词">
                    <Pencil size={15} />
                    换歌词
                  </button>
                  <button
                    className={`np-tool ${floatVisible ? 'active' : ''}`}
                    onClick={onToggleDesktopLyrics}
                    title="显示 / 隐藏桌面歌词"
                  >
                    <Captions size={16} />
                    桌面歌词
                  </button>
                  <button
                    className="np-tool"
                    onClick={onToggleTwoLines}
                    title="桌面歌词单行 / 双行"
                  >
                    {floatTwoLines ? '双行' : '单行'}
                  </button>
                </div>
              </div>
              <div className="lyrics-tuner">
                <div className="lyric-colors" aria-label="歌词颜色">
                  {LYRIC_COLORS.map((item) => (
                    <button
                      key={item.value}
                      className={`lyric-color-dot ${lyricColor === item.value ? 'active' : ''}`}
                      style={{ background: item.value }}
                      title={
                        theme === 'light' && effectiveLyricColor(item.value, theme) !== item.value
                          ? `${item.name}（浅色模式显示为深色）`
                          : item.name
                      }
                      aria-label={`歌词颜色：${item.name}`}
                      onClick={() => onColor(item.value)}
                    />
                  ))}
                </div>
                <div className="lyric-offset">
                  <span className="offset-value">
                    偏移 {(lyricOffsetMs / 1000).toFixed(1)}s
                  </span>
                  <button onClick={() => onOffset(-500)} title="歌词提前 0.5 秒">
                    歌词 -0.5s
                  </button>
                  <button onClick={() => onOffset(500)} title="歌词延后 0.5 秒">
                    歌词 +0.5s
                  </button>
                </div>
              </div>
              <div className="lyrics-body">
                <LyricsPanel
                  parsed={lyric.parsed}
                  loading={lyric.loading}
                  active={activeLyric}
                  color={sweepColor}
                  onSeekLine={onSeekLine}
                  onOpenSearch={onOpenLyricsSearch}
                />
              </div>
            </div>
          </section>
        </div>
      </div>
      <AudioFxModal open={fxOpen} onClose={() => setFxOpen(false)} />
      {commentsOpen && song && (
        <OnlineCommentsModal
          target={{ key: song.onlineKey, name: infoForSong.displayTitle, artist: infoForSong.displayArtist }}
          onClose={() => setCommentsOpen(false)}
        />
      )}
    </section>
  );
}
