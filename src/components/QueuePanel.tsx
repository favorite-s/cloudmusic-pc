/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  GripVertical,
  ListMusic,
  Play,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { displayInfo } from '../../shared/naming.js';
import type { Song } from '../types';

interface QueuePanelProps {
  open: boolean;
  queue: Song[];
  currentId: string | null;
  organize: boolean;
  onPlay: (song: Song) => void;
  onReorder: (fromSongId: string, toSongId: string) => void;
  onRemove: (songId: string) => void;
  onClearAfter: () => void;
  onReplaceWithList: () => void;
  onClose: () => void;
}

interface DragSession {
  fromId: string;
  overId: string;
  pointerId: number;
}

/**
 * 播放队列面板：显式展示整个队列（已播 / 当前 / 接下来），不随搜索或筛选自动重建。
 * 当前歌曲固定在原位置不能拖动/移除；其它歌曲可拖左侧手柄，也可用上下小按钮调整。
 */
export function QueuePanel({
  open,
  queue,
  currentId,
  organize,
  onPlay,
  onReorder,
  onRemove,
  onClearAfter,
  onReplaceWithList,
  onClose,
}: QueuePanelProps) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const queueRef = useRef(queue);
  const currentRef = useRef(currentId);
  queueRef.current = queue;
  currentRef.current = currentId;

  const currentIndex = currentId ? queue.findIndex((song) => song.id === currentId) : -1;
  const upcoming = currentIndex >= 0 ? queue.length - currentIndex - 1 : queue.length;

  useEffect(() => {
    if (!open) {
      dragRef.current = null;
      setDragId(null);
      setOverId(null);
      return;
    }
    // 打开时把当前歌曲滚到面板中间，方便看到“接下来播放”的部分。
    const frame = window.requestAnimationFrame(() => {
      const list = listRef.current;
      if (!list) return;
      const row = list.querySelector<HTMLElement>('.queue-item.current');
      if (row) row.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, currentId]);

  useEffect(() => {
    if (!dragId) return;
    const onMove = (event: PointerEvent) => {
      const session = dragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      const list = listRef.current;
      if (list) {
        const rect = list.getBoundingClientRect();
        if (event.clientY < rect.top + 44) list.scrollTop -= 12;
        else if (event.clientY > rect.bottom - 44) list.scrollTop += 12;
      }
      const under = document.elementFromPoint(event.clientX, event.clientY);
      const row = under instanceof Element ? under.closest<HTMLElement>('[data-queue-id]') : null;
      const targetId = row?.dataset.queueId || '';
      // 当前歌曲是排序锚点：既不能拖它，也不能把别的歌曲拖过它（否则已播/待播语义会互换）。
      const ids = queueRef.current.map((song) => song.id);
      const currentIndex = currentRef.current ? ids.indexOf(currentRef.current) : -1;
      const fromIndex = ids.indexOf(session.fromId);
      const targetIndex = targetId ? ids.indexOf(targetId) : -1;
      const crossesCurrent =
        currentIndex >= 0 &&
        fromIndex >= 0 &&
        targetIndex >= 0 &&
        ((fromIndex < currentIndex && targetIndex > currentIndex) ||
          (fromIndex > currentIndex && targetIndex < currentIndex));
      if (
        targetId &&
        targetId !== currentRef.current &&
        !crossesCurrent &&
        targetId !== session.overId
      ) {
        session.overId = targetId;
        setOverId(targetId);
      }
    };
    const finish = (event: PointerEvent) => {
      const session = dragRef.current;
      if (session && event.pointerId !== session.pointerId) return;
      dragRef.current = null;
      setDragId(null);
      setOverId(null);
      if (!session) return;
      if (session.overId !== session.fromId && session.overId !== currentRef.current) {
        onReorder(session.fromId, session.overId);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
  }, [dragId, onReorder]);

  if (!open) return null;

  const beginDrag = (event: ReactPointerEvent<HTMLButtonElement>, song: Song) => {
    if (event.button !== 0 || song.id === currentId) return;
    event.preventDefault();
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* 捕获失败不影响 window 上的移动处理 */
    }
    dragRef.current = { fromId: song.id, overId: song.id, pointerId: event.pointerId };
    setDragId(song.id);
    setOverId(song.id);
  };

  const moveByButton = (index: number, direction: -1 | 1) => {
    const song = queue[index];
    const target = queue[index + direction];
    if (!song || !target || target.id === currentId) return;
    onReorder(song.id, target.id);
  };

  return (
    <>
      <div className="menu-backdrop" onClick={onClose} />
      <aside className="queue-panel glass" role="dialog" aria-modal="false" aria-label="播放队列">
        <div className="queue-panel-head">
          <div className="queue-heading">
            <span className="queue-heading-icon" aria-hidden="true">
              <ListMusic size={18} />
            </span>
            <div>
              <h2>播放队列</h2>
              <p>
                {queue.length === 0
                  ? '还没有歌曲；在列表里点一首歌即可建立队列'
                  : currentIndex >= 0
                    ? `正在播放第 ${currentIndex + 1} / ${queue.length} 首 · 接下来 ${upcoming} 首`
                    : `共 ${queue.length} 首 · 接下来 ${upcoming} 首`}
              </p>
            </div>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="关闭播放队列" title="关闭">
            <X size={17} />
          </button>
        </div>

        <div className="queue-panel-actions">
          <button
            type="button"
            className="btn btn-glass btn-small"
            onClick={onReplaceWithList}
            title="用当前曲库列表的顺序重建队列（不会自动随搜索变化）"
          >
            <RefreshCw size={13} />
            用当前列表更新
          </button>
          <button
            type="button"
            className="btn btn-glass btn-small"
            onClick={onClearAfter}
            disabled={upcoming <= 0}
            title="移除当前歌曲后面的所有歌曲，保留当前和已播放歌曲"
          >
            <Trash2 size={13} />
            清空后续
          </button>
        </div>

        <div className="queue-panel-body" ref={listRef}>
          {queue.length === 0 ? (
            <div className="queue-empty">
              <span className="queue-empty-icon" aria-hidden="true">
                <ListMusic size={26} />
              </span>
              <p>队列是空的</p>
              <span>在列表中右键歌曲选择“下一首播放”，或用上方按钮按当前列表更新队列。</span>
            </div>
          ) : (
            <ol className="queue-list" aria-label="播放队列歌曲">
              {queue.map((song, index) => {
                const info = displayInfo(song, organize);
                const isCurrent = song.id === currentId;
                const isDragging = song.id === dragId;
                const isDropTarget = dragId !== null && song.id === overId && song.id !== dragId;
                const canMoveUp = index > 0 && queue[index - 1]?.id !== currentId;
                const canMoveDown = index < queue.length - 1 && queue[index + 1]?.id !== currentId;
                return (
                  <li
                    key={song.id}
                    className={`queue-item ${isCurrent ? 'current' : ''} ${isDragging ? 'dragging' : ''} ${
                      isDropTarget ? 'drag-over' : ''
                    }`}
                    data-queue-id={song.id}
                    aria-current={isCurrent ? 'true' : undefined}
                  >
                    <button
                      type="button"
                      className="queue-drag-handle"
                      title={isCurrent ? '正在播放的歌曲固定在当前位置' : '按住拖动调整顺序'}
                      aria-label={
                        isCurrent
                          ? `正在播放：${info.displayTitle}`
                          : `拖动排序：${info.displayTitle}`
                      }
                      disabled={isCurrent}
                      onPointerDown={(event) => beginDrag(event, song)}
                      onKeyDown={(event) => {
                        if (isCurrent) return;
                        if (event.key === 'ArrowUp') {
                          event.preventDefault();
                          moveByButton(index, -1);
                        } else if (event.key === 'ArrowDown') {
                          event.preventDefault();
                          moveByButton(index, 1);
                        }
                      }}
                    >
                      <GripVertical size={15} />
                    </button>

                    <button
                      type="button"
                      className="queue-play"
                      onClick={() => onPlay(song)}
                      title={isCurrent ? '继续播放当前歌曲' : `播放：${info.displayTitle}`}
                    >
                      <span className="queue-eq" aria-hidden="true">
                        {isCurrent ? (
                          <>
                            <i />
                            <i />
                            <i />
                          </>
                        ) : (
                          <Play size={13} />
                        )}
                      </span>
                      <span className="queue-item-text">
                        <span className="queue-item-title">{info.displayTitle}</span>
                        <span className="queue-item-meta">
                          {info.displayArtist}
                          {isCurrent ? ' · 正在播放' : index < currentIndex ? ' · 已播放' : ''}
                        </span>
                      </span>
                    </button>

                    <div className="queue-item-actions">
                      <button
                        type="button"
                        className="icon-button queue-row-btn"
                        onClick={() => moveByButton(index, -1)}
                        disabled={!canMoveUp}
                        title="上移"
                        aria-label={`上移：${info.displayTitle}`}
                      >
                        <ChevronUp size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-button queue-row-btn"
                        onClick={() => moveByButton(index, 1)}
                        disabled={!canMoveDown}
                        title="下移"
                        aria-label={`下移：${info.displayTitle}`}
                      >
                        <ChevronDown size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-button queue-row-btn queue-remove"
                        onClick={() => onRemove(song.id)}
                        disabled={isCurrent}
                        title={isCurrent ? '正在播放的歌曲不能移除' : '从队列移除'}
                        aria-label={`从队列移除：${info.displayTitle}`}
                      >
                        <X size={15} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        <div className="queue-panel-foot">
          <span>拖动左侧手柄排序；右键列表里的歌曲可以“下一首播放”。</span>
        </div>
      </aside>
    </>
  );
}
