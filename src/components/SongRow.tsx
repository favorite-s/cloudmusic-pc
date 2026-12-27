/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { memo, type CSSProperties } from 'react';
import {
  Captions,
  CircleCheck,
  CirclePause,
  CirclePlay,
  Download,
  Ellipsis,
  Heart,
  RotateCcw,
} from 'lucide-react';
import { displayInfo, formatSize } from '../../shared/naming.js';
import type { DownloadJob, Song } from '../types';
import { CoverImage } from './CoverImage';

interface SongRowProps {
  song: Song;
  index: number;
  organize: boolean;
  coverSrc: (songId: string) => string;
  isFavorite: boolean;
  isLocal: boolean;
  hasLocalLyric?: boolean;
  job?: DownloadJob;
  isCurrent: boolean;
  isPlaying: boolean;
  revealed?: boolean;
  onPlay: (song: Song) => void;
  onToggleFavorite: (song: Song) => void;
  onDownloadAction: (song: Song) => void;
  onOpenMenu: (song: Song, x: number, y: number) => void;
}

function DownloadIcon({
  isLocal,
  job,
}: {
  isLocal: boolean;
  job?: DownloadJob;
}) {
  if (isLocal) return <CircleCheck size={19} />;
  if (job?.state === 'downloading') return <CirclePause size={19} />;
  if (job?.state === 'paused') return <CirclePlay size={19} />;
  if (job?.state === 'failed') return <RotateCcw size={18} />;
  return <Download size={18} />;
}

function JobProgress({
  isLocal,
  job,
}: {
  isLocal: boolean;
  job?: DownloadJob;
}) {
  if (!job || isLocal || job.total <= 0) return null;
  const percent = Math.max(0, Math.min(100, (job.bytes / job.total) * 100));
  return (
    <div
      className={`song-progress ${job.state === 'paused' ? 'paused' : ''} ${
        job.state === 'failed' ? 'failed' : ''
      }`}
      style={{ '--song-progress': `${percent}%` } as CSSProperties}
      aria-hidden="true"
    />
  );
}

export const SongRow = memo(function SongRow({
  song,
  index,
  organize,
  coverSrc,
  isFavorite,
  isLocal,
  hasLocalLyric = false,
  job,
  isCurrent,
  isPlaying,
  revealed = false,
  onPlay,
  onToggleFavorite,
  onDownloadAction,
  onOpenMenu,
}: SongRowProps) {
  const info = displayInfo(song, organize);
  const progressPercent = job && job.total > 0 ? Math.round((job.bytes / job.total) * 100) : 0;
  let downloadTitle = '下载到本地';
  if (isLocal) downloadTitle = '已在本地（手动下载 / 本机扫描 / 自动缓存）';
  else if (job?.state === 'downloading') downloadTitle = `下载中 ${progressPercent}%，点击暂停`;
  else if (job?.state === 'paused') downloadTitle = `已暂停 ${progressPercent}%，点击继续`;
  else if (job?.state === 'failed') downloadTitle = '下载失败，点击重试';

  return (
    <div
        className={`song-row ${isCurrent ? 'current' : ''} ${revealed ? 'revealed' : ''}`}
      data-song-id={song.id}
      onClick={() => onPlay(song)}
      onContextMenu={(event) => {
        event.preventDefault();
        onOpenMenu(song, event.clientX, event.clientY);
      }}
    >
      <div className="song-index">
        {isCurrent ? (
          <span className={`equalizer ${isPlaying ? 'playing' : ''}`} aria-label="当前歌曲">
            <i />
            <i />
            <i />
          </span>
        ) : (
          index + 1
        )}
      </div>
      <CoverImage
        className="song-cover"
        src={coverSrc(song.id)}
        alt={info.displayTitle}
      />
      <div className="song-main">
        <div className="song-title">{info.displayTitle}</div>
        <div className="song-artist">
          {info.displayArtist}
          {hasLocalLyric && (
            <span className="song-local-lyric" title="歌词已保存在本机，换号/退出后仍可使用">
              <Captions size={12} />
              本地歌词
            </span>
          )}
        </div>
      </div>
      <div className="song-size">{formatSize(song.size)}</div>
      <button
        className={`row-icon-button download ${isLocal ? 'local' : job ? 'active' : ''} ${
          job?.state === 'failed' ? 'failed' : ''
        }`}
        title={downloadTitle}
        aria-label={downloadTitle}
        disabled={isLocal}
        onClick={(event) => {
          event.stopPropagation();
          onDownloadAction(song);
        }}
      >
        <DownloadIcon isLocal={isLocal} job={job} />
      </button>
      <button
        className={`row-icon-button fav ${isFavorite ? 'active' : ''}`}
        title={isFavorite ? '取消喜欢' : '喜欢'}
        aria-label={isFavorite ? '取消喜欢' : '喜欢'}
        onClick={(event) => {
          event.stopPropagation();
          onToggleFavorite(song);
        }}
      >
        <Heart size={18} fill={isFavorite ? 'currentColor' : 'none'} />
      </button>
      <button
        className="row-icon-button more"
        title="更多操作"
        aria-label="更多操作"
        onClick={(event) => {
          event.stopPropagation();
          const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
          onOpenMenu(song, rect.right - 4, rect.bottom + 4);
        }}
      >
        <Ellipsis size={19} />
      </button>
      <JobProgress isLocal={isLocal} job={job} />
    </div>
  );
});
