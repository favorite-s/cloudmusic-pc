/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { Copy, Minus, Square, X } from 'lucide-react';

interface TitleBarProps {
  maximized: boolean;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

export function TitleBar({ maximized, onMinimize, onToggleMaximize, onClose }: TitleBarProps) {
  return (
    <header className="titlebar">
      <div className="titlebar-brand">
        <img className="titlebar-icon" src="./icon.png" alt="" draggable={false} />
        <span className="titlebar-name">云音乐</span>
        <span className="titlebar-badge">电脑版</span>
      </div>
      <div className="titlebar-drag" />
      <div className="window-controls">
        <button className="window-control" onClick={onMinimize} title="最小化" aria-label="最小化">
          <Minus size={15} />
        </button>
        <button
          className="window-control"
          onClick={onToggleMaximize}
          title={maximized ? '还原' : '最大化'}
          aria-label={maximized ? '还原' : '最大化'}
        >
          {maximized ? <Copy size={13} /> : <Square size={13} />}
        </button>
        <button
          className="window-control window-control-close"
          onClick={onClose}
          title="关闭"
          aria-label="关闭"
        >
          <X size={15} />
        </button>
      </div>
    </header>
  );
}
