/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, LoaderCircle, ShieldAlert } from 'lucide-react';
import { api } from '../api';
import { LEGAL_NOTICE_SECTIONS, LEGAL_NOTICE_TITLE, LEGAL_NOTICE_VERSION } from '../../shared/legalNotice.js';

interface LegalConsentScreenProps {
  onAccepted: () => void;
}

/** 首次启动/声明更新后的强制阅读页：未滚到正文底部不能勾选，勾选并同意后才能进入应用。 */
export function LegalConsentScreen({ onAccepted }: LegalConsentScreenProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [reachedBottom, setReachedBottom] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState<'accept' | 'reject' | ''>('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);

  const checkBottom = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const ratio = max === 0 ? 1 : Math.min(1, Math.max(0, el.scrollTop / max));
    setProgress(ratio);
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= 8) setReachedBottom(true);
  }, []);

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = 0;
    setReachedBottom(false);
    setAgreed(false);
    // 字体加载/窗口缩放后重新判断内容是否已经完整可见。
    const frame = requestAnimationFrame(checkBottom);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(checkBottom) : null;
    observer?.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [checkBottom]);

  const accept = async () => {
    if (!reachedBottom || !agreed || busy) return;
    setBusy('accept');
    setError('');
    try {
      const res = await api.legal.accept(LEGAL_NOTICE_VERSION);
      if (res && res.accepted) onAccepted();
      else setError('同意状态保存失败，请重试');
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存同意状态失败');
    } finally {
      setBusy('');
    }
  };

  const reject = async () => {
    if (busy) return;
    setBusy('reject');
    try {
      await api.legal.reject();
    } catch {
      /* 主进程退出时 IPC 可能先断开 */
    }
  };

  return (
    <main className="legal-consent-shell">
      <section className="legal-consent-card" role="dialog" aria-modal="true" aria-labelledby="legal-consent-title">
        <header className="legal-consent-head">
          <div className="legal-consent-icon"><ShieldAlert size={25} /></div>
          <div>
            <h1 id="legal-consent-title">{LEGAL_NOTICE_TITLE}</h1>
            <p>云音乐电脑版 · 请完整阅读以下全部条款后再决定是否使用</p>
          </div>
        </header>

        <div
          ref={scrollerRef}
          className="legal-consent-scroll"
          tabIndex={0}
          role="region"
          aria-label="使用前须知与免责声明全文，请滚动至底部"
          onScroll={checkBottom}
        >
          {LEGAL_NOTICE_SECTIONS.map((section) => (
            <article key={section.title}>
              <h2>{section.title}</h2>
              <p>{section.body}</p>
            </article>
          ))}
          <div className="legal-consent-end">—— 声明结束 ——</div>
        </div>

        <div className={`legal-consent-progress ${reachedBottom ? 'done' : ''}`} role="status" aria-live="polite">
          {reachedBottom ? <CheckCircle2 size={15} /> : <ChevronDown size={15} />}
          <span>{reachedBottom ? '已读完全部声明' : `请向下滚动阅读完整声明（${Math.round(progress * 100)}%）`}</span>
        </div>

        <label className={`legal-consent-check ${!reachedBottom ? 'disabled' : ''}`}>
          <input
            type="checkbox"
            checked={agreed}
            disabled={!reachedBottom || busy !== ''}
            onChange={(event) => setAgreed(event.target.checked)}
          />
          <span>我已完整阅读并理解上述全部声明，自愿承担使用本软件的相关责任</span>
        </label>
        {error && <div className="legal-consent-error" role="alert">{error}</div>}

        <footer className="legal-consent-actions">
          <button type="button" className="btn btn-glass" onClick={() => void reject()} disabled={busy !== ''}>
            {busy === 'reject' && <LoaderCircle size={15} className="spin" />}
            不同意并退出
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void accept()} disabled={!reachedBottom || !agreed || busy !== ''}>
            {busy === 'accept' ? <LoaderCircle size={15} className="spin" /> : <CheckCircle2 size={15} />}
            我已阅读并同意
          </button>
        </footer>
        <div className="legal-consent-version">声明版本：{LEGAL_NOTICE_VERSION}</div>
      </section>
    </main>
  );
}
