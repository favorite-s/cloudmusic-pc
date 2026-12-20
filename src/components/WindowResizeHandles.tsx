/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useCallback, type PointerEvent as ReactPointerEvent } from 'react';

const DIRECTIONS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
type ResizeDirection = (typeof DIRECTIONS)[number];

/** 无边框窗口的四边/四角拉伸热区。显示调整光标，并把指针位置交给主进程改窗口大小。 */
export function WindowResizeHandles({ disabled = false }: { disabled?: boolean }) {
  const startResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, direction: ResizeDirection) => {
      if (event.button !== 0) return;
      const handle = event.currentTarget;
      event.preventDefault();
      event.stopPropagation();
      const controls = window.cloudmusic?.windowControls;
      if (!controls) return;
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        /* pointer capture 不可用时仍依赖 window 监听 */
      }
      controls.startResize(direction, event.screenX, event.screenY);
      let finished = false;
      const onMove = (moveEvent: PointerEvent) => {
        if (finished) return;
        controls.resizeMove(moveEvent.screenX, moveEvent.screenY);
      };
      const finish = () => {
        if (finished) return;
        finished = true;
        controls.endResize();
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        handle.removeEventListener('lostpointercapture', finish);
        try {
          handle.releasePointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
      handle.addEventListener('lostpointercapture', finish);
    },
    [],
  );

  if (disabled) return null;
  return (
    <div className="resize-handles" aria-hidden="true">
      {DIRECTIONS.map((direction) => (
        <div
          key={direction}
          className={`resize-handle resize-${direction}`}
          onPointerDown={(event) => startResize(event, direction)}
        />
      ))}
    </div>
  );
}
