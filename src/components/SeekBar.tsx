/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from 'react';

interface SeekBarProps {
  value: number;
  max: number;
  step?: number;
  onCommit: (value: number) => void;
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
  /** 音量这种需要拖动时实时生效的场景。 */
  live?: boolean;
}

export function SeekBar({
  value,
  max,
  step = 1,
  onCommit,
  ariaLabel,
  disabled,
  className,
  live = false,
}: SeekBarProps) {
  const safeMax = Math.max(1, max || 0);
  const [drag, setDrag] = useState<number | null>(null);
  const dragRef = useRef<number | null>(null);
  dragRef.current = drag;
  const dragging = drag != null;

  const commitDrag = useCallback(() => {
    const current = dragRef.current;
    if (current == null) return;
    // 先清掉 ref，避免 window 的 pointerup 与 input 的 onPointerUp 重复提交。
    dragRef.current = null;
    onCommit(current);
    setDrag(null);
  }, [onCommit]);

  useEffect(() => {
    if (!dragging) return;
    window.addEventListener('pointerup', commitDrag, { once: true });
    window.addEventListener('pointercancel', commitDrag, { once: true });
    return () => {
      window.removeEventListener('pointerup', commitDrag);
      window.removeEventListener('pointercancel', commitDrag);
    };
  }, [dragging, commitDrag]);

  const displayed = live ? value : dragging ? (drag as number) : value;
  const clamped = Math.min(safeMax, Math.max(0, displayed || 0));
  const percent = Math.min(100, Math.max(0, (clamped / safeMax) * 100));
  const style = { '--seek-progress': `${percent}%` } as CSSProperties;

  const commitKeyboard = () => {
    commitDrag();
  };

  return (
    <input
      className={`seekbar ${className || ''}`}
      type="range"
      min={0}
      max={safeMax}
      step={step}
      value={clamped}
      disabled={disabled}
      aria-label={ariaLabel}
      style={style}
      onChange={(event) => {
        const next = Number(event.target.value);
        if (live) onCommit(next);
        else {
          // 立即写入 ref：极快的点击可能在 effect 挂上 window pointerup 之前就结束。
          dragRef.current = next;
          setDrag(next);
        }
      }}
      onPointerUp={commitDrag}
      onKeyUp={commitKeyboard}
      onBlur={commitKeyboard}
    />
  );
}
