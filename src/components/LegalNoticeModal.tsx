/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { createPortal } from 'react-dom';
import { LEGAL_NOTICE_SECTIONS, LEGAL_NOTICE_TITLE, LEGAL_NOTICE_VERSION } from '../../shared/legalNotice.js';
import { Modal } from './Modal';

interface LegalNoticeModalProps {
  open: boolean;
  onClose: () => void;
}

/** 设置 → 关于里的只读声明查看器：正文直接复用首次启动声明的同一份数据源。 */
export function LegalNoticeModal({ open, onClose }: LegalNoticeModalProps) {
  if (!open) return null;
  return createPortal(
    <Modal
      open
      onClose={onClose}
      title={LEGAL_NOTICE_TITLE}
      subtitle="与首次启动弹窗完全相同的声明正文；仅供随时查阅。"
      className="legal-notice-modal"
    >
      <div className="legal-notice-viewer" tabIndex={0} role="region" aria-label="使用条款与免责声明全文">
        {LEGAL_NOTICE_SECTIONS.map((section) => (
          <article key={section.title}>
            <h3>{section.title}</h3>
            <p>{section.body}</p>
          </article>
        ))}
        <div className="legal-notice-end">—— 声明结束 ——</div>
      </div>
      <div className="legal-notice-foot">
        <span>声明版本：{LEGAL_NOTICE_VERSION}</span>
        <button type="button" className="btn btn-primary" onClick={onClose}>关闭</button>
      </div>
    </Modal>,
    document.body,
  );
}
