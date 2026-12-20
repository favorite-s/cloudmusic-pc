/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import type { ToastItem } from '../types';

interface ToastsProps {
  items: ToastItem[];
  onDismiss: (id: number) => void;
}

export function Toasts({ items, onDismiss }: ToastsProps) {
  if (!items.length) return null;
  return (
    <div className="toast-stack" aria-live="polite">
      {items.map((toast) => {
        const Icon =
          toast.kind === 'success' ? CircleCheck : toast.kind === 'error' ? CircleAlert : Info;
        return (
          <div key={toast.id} className={`toast toast-${toast.kind}`}>
            <div className="toast-icon">
              <Icon size={18} />
            </div>
            <div className="toast-text">
              <div className="toast-title">{toast.title}</div>
              {toast.message && <div className="toast-message">{toast.message}</div>}
            </div>
            <button
              className="toast-close"
              onClick={() => onDismiss(toast.id)}
              aria-label="关闭通知"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
