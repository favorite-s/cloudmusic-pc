/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  Download,
  Heart,
  Pause,
  Play,
  Trash2,
  RotateCcw,
} from 'lucide-react';
import type { ContextMenuState, DownloadJob, Song } from '../types';

interface ContextMenuProps {
  menu: ContextMenuState | null;
  isFavorite: boolean;
  isLocal: boolean;
  job?: DownloadJob;
  onClose: () => void;
  onPlay: (song: Song) => void;
  onToggleFavorite: (song: Song) => void;
  onDownloadAction: (song: Song) => void;
  onDeleteLocal: (song: Song) => void;
  onDeleteLibrary: (song: Song) => void;
}

export function ContextMenu({
  menu,
  isFavorite,
  isLocal,
  job,
  onClose,
  onPlay,
  onToggleFavorite,
  onDownloadAction,
  onDeleteLocal,
  onDeleteLibrary,
}: ContextMenuProps) {
  if (!menu) return null;
  const { song } = menu;
  const x = Math.min(menu.x, window.innerWidth - 230);
  const y = Math.min(menu.y, window.innerHeight - 330);
  const downloadLabel = isLocal
    ? '已在本地'
    : job?.state === 'downloading'
      ? '暂停下载'
      : job?.state === 'paused'
        ? '继续下载'
        : job?.state === 'failed'
          ? '重试下载'
          : '下载到本地';
  const DownloadIcon =
    job?.state === 'downloading'
      ? Pause
      : job?.state === 'paused'
        ? Play
        : job?.state === 'failed'
          ? RotateCcw
          : Download;
  return (
    <>
      <div className="menu-backdrop" onClick={onClose} onContextMenu={(e) => e.preventDefault()} />
      <div
        className="context-menu glass"
        style={{ left: Math.max(8, x), top: Math.max(8, y) }}
        role="menu"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          className="context-item"
          onClick={() => {
            onPlay(song);
            onClose();
          }}
        >
          <Play size={16} />
          播放
        </button>
        <button
          className="context-item"
          onClick={() => {
            onToggleFavorite(song);
            onClose();
          }}
        >
          <Heart size={16} fill={isFavorite ? 'currentColor' : 'none'} />
          {isFavorite ? '取消喜欢' : '喜欢'}
        </button>
        <button
          className="context-item"
          disabled={isLocal}
          onClick={() => {
            onDownloadAction(song);
            onClose();
          }}
        >
          <DownloadIcon size={16} />
          {downloadLabel}
        </button>
        <div className="context-divider" />
        <button
          className="context-item"
          disabled={!isLocal}
          onClick={() => {
            onDeleteLocal(song);
            onClose();
          }}
        >
          <Trash2 size={16} />
          删除本地文件
        </button>
        <button
          className="context-item danger"
          onClick={() => {
            onDeleteLibrary(song);
            onClose();
          }}
        >
          <Trash2 size={16} />
          从曲库删除
        </button>
      </div>
    </>
  );
}
