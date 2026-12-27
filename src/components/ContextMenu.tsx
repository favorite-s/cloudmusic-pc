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
  ListPlus,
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
  /** 设置里扫描的本机音频：不参与下载/收藏/云盘删除。 */
  isScannedLocal?: boolean;
  job?: DownloadJob;
  onClose: () => void;
  onPlay: (song: Song) => void;
  onPlayNext: (song: Song) => void;
  onToggleFavorite: (song: Song) => void;
  onDownloadAction: (song: Song) => void;
  onDeleteLocal: (song: Song) => void;
  onDeleteLibrary: (song: Song) => void;
}

export function ContextMenu({
  menu,
  isFavorite,
  isLocal,
  isScannedLocal = false,
  job,
  onClose,
  onPlay,
  onPlayNext,
  onToggleFavorite,
  onDownloadAction,
  onDeleteLocal,
  onDeleteLibrary,
}: ContextMenuProps) {
  if (!menu) return null;
  const { song } = menu;
  const x = Math.min(menu.x, window.innerWidth - 230);
  const y = Math.min(menu.y, window.innerHeight - 380);
  const downloadLabel = isScannedLocal
    ? '本机扫描歌曲'
    : isLocal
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
            onPlayNext(song);
            onClose();
          }}
        >
          <ListPlus size={16} />
          下一首播放
        </button>
        {!isScannedLocal && (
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
        )}
        <button
          className="context-item"
          disabled={isLocal || isScannedLocal}
          onClick={() => {
            onDownloadAction(song);
            onClose();
          }}
        >
          <DownloadIcon size={16} />
          {downloadLabel}
        </button>
        {!isScannedLocal && <div className="context-divider" />}
        {!isScannedLocal && (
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
        )}
        {!isScannedLocal && (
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
        )}
      </div>
    </>
  );
}
