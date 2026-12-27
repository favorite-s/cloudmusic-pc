/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useRef, useState } from 'react';
import { Timer } from 'lucide-react';
import {
  cancelSleepTimer,
  formatSleepRemaining,
  getSleepDeadline,
  setSleepMinutes,
  subscribeSleepTimer,
} from '../sleepTimer';

const OPTIONS = [15, 30, 45, 60, 90];

/** 独立的定时关闭按钮 + 轻量浮层；到点暂停当前播放。 */
export function SleepControl({ variant = 'bar' }: { variant?: 'bar' | 'player' }) {
  const [open, setOpen] = useState(false);
  const [deadline, setDeadline] = useState<number | null>(() => getSleepDeadline());
  const [now, setNow] = useState(() => Date.now());
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => subscribeSleepTimer(() => setDeadline(getSleepDeadline())), []);
  useEffect(() => {
    if (!deadline) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [deadline]);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (anchorRef.current && !anchorRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const active = Boolean(deadline && deadline > Date.now());
  const remaining = active ? Math.max(0, (deadline as number) - now) : 0;

  return (
    <div className={`sleep-control ${variant === 'player' ? 'sleep-control-player' : 'sleep-control-bar'}`} ref={anchorRef}>
      <button
        type="button"
        className={
          variant === 'bar'
            ? `icon-button pb-tool ${active ? 'active' : ''}`
            : `np-tool np-icon-tool ${active ? 'active' : ''}`
        }
        onClick={() => setOpen((value) => !value)}
        title={active ? `定时关闭：还剩 ${formatSleepRemaining(remaining)}` : '定时关闭（睡眠定时）'}
        aria-label="定时关闭"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Timer size={variant === 'bar' ? 18 : 16} />
      </button>
      {open && (
        <div className="speed-popover sleep-popover" role="dialog" aria-label="定时关闭">
          <div className="sleep-head">
            <strong>定时关闭</strong>
            <span>{active ? `还剩 ${formatSleepRemaining(remaining)}` : '到点自动暂停播放'}</span>
          </div>
          <div className="sleep-options">
            {OPTIONS.map((minutes) => (
              <button
                key={minutes}
                type="button"
                className="sleep-option"
                onClick={() => {
                  setSleepMinutes(minutes);
                  setOpen(false);
                }}
              >
                {minutes} 分钟
              </button>
            ))}
          </div>
          {active && (
            <button
              type="button"
              className="sleep-cancel"
              onClick={() => {
                cancelSleepTimer();
                setOpen(false);
              }}
            >
              关闭定时
            </button>
          )}
          <p className="speed-hint">倒计时跨页面保持；到点只暂停播放，不清空队列、不改音量。</p>
        </div>
      )}
    </div>
  );
}
