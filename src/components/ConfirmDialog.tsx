/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { CircleAlert } from 'lucide-react';
import { Modal } from './Modal';
import type { ConfirmOptions } from '../types';

interface ConfirmDialogProps {
  options: ConfirmOptions | null;
  onResolve: (value: boolean) => void;
}

export function ConfirmDialog({ options, onResolve }: ConfirmDialogProps) {
  return (
    <Modal
      open={Boolean(options)}
      onClose={() => onResolve(false)}
      showClose={false}
      className="confirm-modal"
    >
      {options && (
        <div className="confirm-body">
          <div className={`confirm-mark ${options.danger ? 'danger' : ''}`}>
            <CircleAlert size={22} />
          </div>
          <h2 className="confirm-title">{options.title}</h2>
          {options.message && <p className="confirm-message">{options.message}</p>}
          <div className="confirm-actions">
            <button className="btn btn-glass" onClick={() => onResolve(false)}>
              {options.cancelText || '取消'}
            </button>
            <button
              className={`btn ${options.danger ? 'btn-danger' : 'btn-primary'}`}
              onClick={() => onResolve(true)}
            >
              {options.confirmText || '确定'}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
