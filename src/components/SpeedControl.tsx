/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useRef, useState } from 'react';
import { Gauge, RotateCcw } from 'lucide-react';
import { resetSpeed, updateFx } from '../audioFx';
import { useAudioFxState } from './AudioFxModal';

/**
 * 独立的倍速按钮 + 轻量浮层（参考 LX 的播放倍速弹层）：
 * 只包含当前倍速、音调补偿、重置、0.50–2.00x 滑块；不混进均衡器/混响弹窗。
 */
export function SpeedControl({ variant = 'bar' }: { variant?: 'bar' | 'player' }) {
  const fx = useAudioFxState();
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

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

  return (
    <div className={`speed-control ${variant === 'player' ? 'speed-control-player' : 'speed-control-bar'}`} ref={anchorRef}>
      <button
        type="button"
        className={
          variant === 'bar'
            ? `icon-button pb-tool ${fx.speed !== 1 ? 'active' : ''}`
            : `np-tool np-icon-tool ${fx.speed !== 1 ? 'active' : ''}`
        }
        onClick={() => setOpen((value) => !value)}
        title={`播放倍速：${fx.speed.toFixed(2)}x（点击打开倍速浮层）`}
        aria-label="播放倍速"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Gauge size={variant === 'bar' ? 18 : 16} />
      </button>
      {open && (
        <div className="speed-popover" role="dialog" aria-label="播放倍速与音调补偿">
          <div className="speed-popover-head">
            <strong className="speed-current">{fx.speed.toFixed(2)}x</strong>
            <label className="speed-pitch-check">
              <input
                type="checkbox"
                checked={fx.preservePitch}
                onChange={(event) => updateFx({ preservePitch: event.target.checked })}
              />
              <span>音调补偿</span>
            </label>
            <button type="button" className="speed-reset" onClick={() => resetSpeed()}>
              <RotateCcw size={13} /> 重置
            </button>
          </div>
          <input
            className="speed-range"
            type="range"
            min={50}
            max={200}
            step={5}
            value={Math.round(fx.speed * 100)}
            onChange={(event) => updateFx({ speed: Number(event.target.value) / 100 })}
            aria-label="播放倍速"
          />
          <div className="speed-scale" aria-hidden="true">
            {[
              { value: 0.5, left: '0%' },
              { value: 1, left: '33.333%' },
              { value: 1.25, left: '50%' },
              { value: 1.5, left: '66.667%' },
              { value: 2, left: '100%' },
            ].map((mark) => (
              <span
                key={mark.value}
                className={Math.abs(fx.speed - mark.value) < 0.001 ? 'active' : ''}
                style={{ left: mark.left }}
              >
                {mark.value.toFixed(2)}x
              </span>
            ))}
          </div>
          <p className="speed-hint">
            只调播放速度，不影响音效 / 混响；勾选“音调补偿”时变速不变调。
          </p>
        </div>
      )}
    </div>
  );
}
