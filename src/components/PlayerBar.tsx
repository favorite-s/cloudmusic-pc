/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  Captions,
  CircleCheck,
  CirclePause,
  CirclePlay,
  Download,
  Heart,
  ListMusic,
  LoaderCircle,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  AudioLines,
  SlidersHorizontal,
  MessageCircle,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { displayInfo, formatTime } from '../../shared/naming.js';
import { effectiveLyricColor } from '../../shared/lyricColors.js';
import type { DownloadJob, Song } from '../types';
import { CoverImage } from './CoverImage';
import { ModeIcon } from './NowPlayingView';
import { SeekBar } from './SeekBar';
import { AudioFxModal, useAudioFxState } from './AudioFxModal';
import { updateFx } from '../audioFx';
import { SpeedControl } from './SpeedControl';
import { SleepControl } from './SleepControl';
import { OnlineCommentsModal } from './OnlineCommentsModal';
import { api } from '../api';

interface PlayerBarProps {
  song: Song | null;
  organize: boolean;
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
  floatVisible: boolean;
  lyricCurrent: string;
  lyricNext: string;
  lyricProgress: number;
  lyricActive: boolean;
  lyricColor: string;
  theme: 'dark' | 'light';
  queueOpen: boolean;
  queueCount: number;
  queueUpcomingCount: number;
  onOpenQueue: () => void;
  onOpenPlayer: () => void;
  onTogglePlay: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (ms: number) => void;
  onToggleFavorite: () => void;
  onCycleMode: () => void;
  onVolume: (value: number) => void;
  onToggleMute: () => void;
  onDownloadAction: () => void;
  onToggleDesktopLyrics: () => void;
}

/**
 * 底部播放条歌词：放得下就正常显示，放不下（当前行或下一句）就在容器内
 * 往返滚动，鼠标悬停 title 仍能看全文。
 *
 * 用 Range 量纯文字宽度（不含扫光的左右 10px 内边距），外层溢出裁切，
 * 内层 track 做 translateX 动画；扫光渐变仍在内层文字上，滚动时不丢扫光。
 */
function MarqueeLine({
  text,
  className,
  style,
  syncProgress,
}: {
  text: string;
  className?: string;
  style?: CSSProperties;
  /** 有值时由歌词扫光进度驱动横向跟随，不再使用独立的来回滚动动画。 */
  syncProgress?: number;
}) {
  const lineRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [metrics, setMetrics] = useState({ distance: 0, textWidth: 0, lineWidth: 0 });

  useLayoutEffect(() => {
    const line = lineRef.current;
    const textEl = textRef.current;
    if (!line || !textEl) return;
    let disposed = false;
    let frame = 0;
    const measure = () => {
      if (disposed) return;
      const range = document.createRange();
      range.selectNodeContents(textEl);
      const textWidth = range.getBoundingClientRect().width;
      const lineWidth = line.clientWidth;
      const nextMetrics = {
        distance: textWidth > lineWidth + 1 ? Math.max(1, Math.ceil(textWidth - lineWidth)) : 0,
        textWidth,
        lineWidth,
      };
      setMetrics((prev) =>
        prev.distance === nextMetrics.distance && prev.textWidth === nextMetrics.textWidth && prev.lineWidth === nextMetrics.lineWidth
          ? prev
          : nextMetrics,
      );
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(schedule);
      observer.observe(line);
      observer.observe(textEl);
    }
    window.addEventListener('resize', schedule);
    try {
      void document.fonts?.ready.then(() => {
        if (!disposed) schedule();
      });
    } catch {
      /* ignore */
    }
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', schedule);
    };
  }, [text]);

  const { distance, textWidth, lineWidth } = metrics;
  const duration = distance > 0 ? Math.min(30, Math.max(8, distance / 26 + 6)) : 0;
  const synced = syncProgress != null && Number.isFinite(syncProgress);
  const progress = synced ? Math.min(1, Math.max(0, syncProgress)) : 0;
  let offset = 0;
  if (synced && lineWidth > 0 && textWidth > 0) {
    // 保持原来的左侧起始对齐：短句不移动；超长句随真实扫光进度单向向左滚动，
    // 唱到末尾恰好停到完整末字，不再回滚，也不会越出歌词栏遮挡其它控件。
    offset = textWidth <= lineWidth ? 0 : -distance * progress;
  }
  return (
    <span ref={lineRef} className={`pb-lyric-line ${distance > 0 ? 'overflowing' : ''} ${synced ? 'sweep-synced' : ''}`}>
      <span
        className="pb-lyric-track"
        style={
          synced
            ? ({ ...style, transform: `translateX(${offset.toFixed(2)}px)` } as CSSProperties)
            : distance > 0
            ? ({
                '--pb-marquee-distance': `${distance}px`,
                '--pb-marquee-duration': `${duration}s`,
              } as CSSProperties)
            : undefined
        }
      >
        <span ref={textRef} className={className} style={style}>
          {text}
        </span>
      </span>
    </span>
  );
}

export function PlayerBar({
  song,
  organize,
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
  floatVisible,
  lyricCurrent,
  lyricNext,
  lyricProgress,
  lyricActive,
  lyricColor,
  theme,
  queueOpen,
  queueCount,
  queueUpcomingCount,
  onOpenQueue,
  onOpenPlayer,
  onTogglePlay,
  onPrev,
  onNext,
  onSeek,
  onToggleFavorite,
  onCycleMode,
  onVolume,
  onToggleMute,
  onDownloadAction,
  onToggleDesktopLyrics,
}: PlayerBarProps) {
  const [fxOpen, setFxOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const fx = useAudioFxState();
  const info = song ? displayInfo(song, organize) : null;
  const currentLyric = lyricCurrent || lyricNext;
  const nextLyric = lyricCurrent ? lyricNext : '';
  const sweepActive = Boolean(lyricActive && lyricCurrent);
  const sweepProgress = Math.min(
    1,
    Math.max(0, Number.isFinite(lyricProgress) ? lyricProgress : 0),
  );
  const sweepStyle = sweepActive
    ? ({
        '--pb-lyric-color': effectiveLyricColor(lyricColor, theme) || 'var(--accent)',
        '--pb-lyric-progress': `${(sweepProgress * 100).toFixed(1)}%`,
      } as CSSProperties)
    : undefined;
  const progress = job && job.total > 0 ? Math.min(100, Math.round((job.bytes / job.total) * 100)) : 0;
  let DownloadIcon = Download;
  let downloadTitle = '下载到本地';
  let downloadState = '';
  if (isLocal) {
    DownloadIcon = CircleCheck;
    downloadTitle = '已在本地';
    downloadState = 'local';
  } else if (job?.state === 'downloading') {
    DownloadIcon = CirclePause;
    downloadTitle = `下载中 ${progress}%，点击暂停`;
    downloadState = 'active';
  } else if (job?.state === 'paused') {
    DownloadIcon = CirclePlay;
    downloadTitle = `已暂停 ${progress}%，点击继续`;
    downloadState = 'active';
  } else if (job?.state === 'failed') {
    downloadTitle = '下载失败，点击重试';
    downloadState = 'failed';
  }
  return (
    <footer className="playerbar glass">
      <div className="pb-left">
        <button
          className="pb-cover-button"
          onClick={onOpenPlayer}
          title={song ? '打开正在播放' : '还没有歌曲'}
          disabled={!song}
        >
          {song ? (
            <CoverImage
              className="pb-cover"
              src={coverSrc(song.id)}
              alt={info?.displayTitle || ''}
            />
          ) : (
            <span className="pb-cover cover-fallback">
              <Play size={18} />
            </span>
          )}
        </button>
        <button
          className={`pb-text ${currentLyric ? 'has-lyric' : ''}`}
          onClick={onOpenPlayer}
          disabled={!song}
        >
          <span className="pb-song">
            <span className="pb-title">{info ? info.displayTitle : '未在播放'}</span>
            <span className="pb-artist">
              {info ? info.displayArtist : '选择一首歌曲开始'}
            </span>
          </span>
          {currentLyric && (
            <span className="pb-lyric" title={currentLyric}>
              <MarqueeLine
                key={`cur:${currentLyric}`}
                text={currentLyric}
                className={`pb-lyric-current ${sweepActive ? 'sweeping' : ''}`}
                style={sweepStyle}
                syncProgress={sweepProgress}
              />
              {nextLyric && (
                <MarqueeLine
                  key={`next:${nextLyric}`}
                  text={nextLyric}
                  className="pb-lyric-next"
                />
              )}
            </span>
          )}
        </button>
        {song && (
          <button
            className={`icon-button pb-heart ${isFavorite ? 'active' : ''}`}
            onClick={onToggleFavorite}
            title={isFavorite ? '取消喜欢' : '喜欢'}
            aria-label={isFavorite ? '取消喜欢' : '喜欢'}
          >
            <Heart size={18} fill={isFavorite ? 'currentColor' : 'none'} />
          </button>
        )}
      </div>

      <div className="pb-center">
        <div className="pb-controls">
          <button
            className="icon-button pb-small"
            onClick={onCycleMode}
            title="切换播放模式"
            aria-label="切换播放模式"
            disabled={!song}
          >
            <ModeIcon mode={playMode} size={17} />
          </button>
          <button
            className="icon-button pb-skip"
            onClick={onPrev}
            title="上一首"
            aria-label="上一首"
            disabled={!song}
          >
            <SkipBack size={20} fill="currentColor" />
          </button>
          <button
            className="pb-play"
            onClick={onTogglePlay}
            title={isPlaying ? '暂停' : '播放'}
            aria-label={isPlaying ? '暂停' : '播放'}
          >
            {buffering && isPlaying ? (
              <LoaderCircle size={22} className="spin" />
            ) : isPlaying ? (
              <Pause size={22} fill="currentColor" />
            ) : (
              <Play size={22} fill="currentColor" className="pb-play-icon" />
            )}
          </button>
          <button
            className="icon-button pb-skip"
            onClick={onNext}
            title="下一首"
            aria-label="下一首"
            disabled={!song}
          >
            <SkipForward size={20} fill="currentColor" />
          </button>
        </div>
        <div className="pb-progress">
          <span>{formatTime(positionMs / 1000)}</span>
          <SeekBar
            value={positionMs}
            max={durationMs}
            onCommit={onSeek}
            ariaLabel="播放进度"
            disabled={!song || !durationMs}
          />
          <span>{formatTime(durationMs / 1000)}</span>
        </div>
      </div>

      <div className="pb-right">
        <button
          className={`icon-button pb-tool pb-queue-button ${queueOpen ? 'active' : ''}`}
          onClick={onOpenQueue}
          title={
            queueCount > 0
              ? `播放队列：共 ${queueCount} 首，接下来 ${queueUpcomingCount} 首`
              : '播放队列'
          }
          aria-label={`播放队列${queueCount > 0 ? `，共 ${queueCount} 首` : ''}`}
          aria-expanded={queueOpen}
        >
          <ListMusic size={18} />
        </button>
        <button
          className={`icon-button pb-tool ${floatVisible ? 'active' : ''}`}
          onClick={onToggleDesktopLyrics}
          title="桌面歌词"
          aria-label="桌面歌词"
        >
          <Captions size={19} />
        </button>
        <button
          className="icon-button pb-tool"
          onClick={() => setFxOpen(true)}
          title="音效 · 均衡器 / 混响 / 3D 环绕"
          aria-label="音效"
        >
          <SlidersHorizontal size={18} />
        </button>
        <SpeedControl variant="bar" />
        <SleepControl variant="bar" />
        <button
          className={`icon-button pb-tool ${fx.visualizer ? 'active' : ''}`}
          onClick={() => updateFx({ visualizer: !fx.visualizer })}
          title={fx.visualizer ? '关闭音频可视化背景' : '音频可视化背景（歌词页）'}
          aria-label="音频可视化背景"
        >
          <AudioLines size={18} />
        </button>
        <button
          className="icon-button pb-tool"
          onClick={() => setCommentsOpen(true)}
          onMouseEnter={() => {
            if (!song || !info) return;
            void api.online
              .commentsForSong(
                { key: song.onlineKey, name: info.displayTitle, artist: info.displayArtist },
                { tab: 'hot', page: 1 },
              )
              .catch(() => {});
            void api.online
              .commentsForSong(
                { key: song.onlineKey, name: info.displayTitle, artist: info.displayArtist },
                { tab: 'latest', page: 1 },
              )
              .catch(() => {});
          }}
          title="查看当前歌曲评论"
          aria-label="评论"
        >
          <MessageCircle size={18} />
        </button>
        <button
          className={`icon-button pb-tool download ${downloadState}`}
          onClick={onDownloadAction}
          title={downloadTitle}
          aria-label={downloadTitle}
          disabled={!song || isLocal}
        >
          <DownloadIcon size={18} />
        </button>
        <div className="pb-volume">
          <button
            className="icon-button"
            onClick={onToggleMute}
            title={muted ? '取消静音' : '静音'}
            aria-label={muted ? '取消静音' : '静音'}
            disabled={!song}
          >
            {muted || volume <= 0.001 ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
          <SeekBar
            value={muted ? 0 : volume * 100}
            max={100}
            onCommit={(value) => onVolume(value / 100)}
            ariaLabel="音量"
            disabled={!song}
            live
          />
        </div>
      </div>
      <AudioFxModal open={fxOpen} onClose={() => setFxOpen(false)} />
      {commentsOpen && song && info && (
        <OnlineCommentsModal
          target={{ key: song.onlineKey, name: info.displayTitle, artist: info.displayArtist }}
          onClose={() => setCommentsOpen(false)}
        />
      )}
    </footer>
  );
}
