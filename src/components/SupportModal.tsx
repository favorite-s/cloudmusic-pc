/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useState } from 'react';
import { Heart } from 'lucide-react';
import { Modal } from './Modal';
import { SUPPORT_BODY, SUPPORT_QR_ALT, SUPPORT_QR_NOTE, SUPPORT_TITLE } from '../supportCopy';

export function SupportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [qrFailed, setQrFailed] = useState(false);

  useEffect(() => {
    if (open) setQrFailed(false);
  }, [open]);

  return (
    <Modal open={open} onClose={onClose} title={SUPPORT_TITLE} className="support-modal">
      <div className="support-modal-body">
        <p className="support-lead">{SUPPORT_BODY}</p>
        {qrFailed ? (
          <div className="support-fallback" role="alert">
            <Heart size={26} aria-hidden="true" />
            <strong>收款码图片未能加载</strong>
            <span>请确认安装目录完整，或重新安装后再试。这不影响云盘音乐的任何功能。</span>
          </div>
        ) : (
          <div className="support-qr-frame">
            <img
              src="./support-qr.jpg"
              alt={SUPPORT_QR_ALT}
              draggable={false}
              decoding="async"
              onError={() => setQrFailed(true)}
            />
          </div>
        )}
        <p className="support-note">{SUPPORT_QR_NOTE}</p>
        <button type="button" className="btn btn-primary support-modal-ok" onClick={onClose}>
          关闭
        </button>
      </div>
    </Modal>
  );
}
