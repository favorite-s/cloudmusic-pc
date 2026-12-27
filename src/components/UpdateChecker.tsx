/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FileText,
  Info,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { api } from '../api';
import type { AppInfo, UpdateCheckResult } from '../types';
import { Modal } from './Modal';

interface UpdateCheckerProps {
  info: AppInfo | null;
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
  onOpenTerms?: () => void;
}

function formatPublished(value?: string): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' });
  } catch {
    return '';
  }
}

/**
 * 轻量更新检查：只在用户点击时访问公开 Release 接口；展示更新说明，并由系统浏览器打开发布页。
 * 没有静默下载、没有自动安装、不上传设备信息。
 */
export function UpdateChecker({ info, pushToast, onOpenTerms }: UpdateCheckerProps) {
  const [checking, setChecking] = useState(false);
  const [opening, setOpening] = useState(false);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [modalOpen, setModalOpen] = useState(false);

  const checkForUpdate = async () => {
    if (checking) return;
    setChecking(true);
    try {
      const next = await api.update.check();
      setResult(next);
      if (next.status === 'available') {
        setModalOpen(true);
      } else if (next.status === 'error') {
        pushToast('error', '检查更新失败', next.message || '请稍后重试或打开发布页查看。');
      } else {
        pushToast(
          next.status === 'latest' ? 'success' : 'info',
          next.status === 'latest' ? '已是最新版本' : '当前版本较新',
          next.message || '',
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : '请检查网络后重试';
      setResult({
        ok: false,
        status: 'error',
        currentVersion: info?.version || '',
        releaseUrl: 'https://github.com/favorite-s/cloudmusic-pc/releases',
        checkedAt: Date.now(),
        message: `检查更新失败：${message}`,
      });
      pushToast('error', '检查更新失败', message);
    } finally {
      setChecking(false);
    }
  };

  const openRelease = async (url?: string) => {
    if (opening) return;
    setOpening(true);
    try {
      const res = await api.update.openRelease(url);
      if (!res.ok) {
        pushToast('error', '打开发布页失败', res.error || '请手动访问 GitHub Releases 页面。');
      } else if (!res.skipped) {
        pushToast('info', '已打开发布页', '请在浏览器里查看 GitHub Releases 的更新说明。');
      }
    } catch (err) {
      pushToast('error', '打开发布页失败', err instanceof Error ? err.message : '');
    } finally {
      setOpening(false);
    }
  };

  const published = formatPublished(result?.publishedAt);
  const hasUpdate = result?.status === 'available';
  const checkedTime = result?.checkedAt
    ? new Date(result.checkedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '';

  return (
    <>
      <div className="update-checker">
        <div className="update-checker-text">
          <div className="switch-row-title">检查更新</div>
          <div className="switch-row-desc">
            {!result
              ? '只在点击时访问 GitHub 上的公开 Release 核对版本；不会静默下载、安装或上传设备信息。'
              : result.message}
            {result && result.status !== 'error' && checkedTime ? `（检查于 ${checkedTime}）` : ''}
          </div>
          {result?.status === 'available' ? (
            <div className="update-available-line">
              <Sparkles size={14} />
              发现新版本 v{result.latestVersion}
              {published ? ` · ${published}` : ''}
            </div>
          ) : null}
          {result?.status === 'error' ? (
            <div className="update-error-line" role="alert">
              <AlertTriangle size={14} />
              {result.message}
            </div>
          ) : null}
          {result?.status === 'latest' ? (
            <div className="update-ok-line">
              <CheckCircle2 size={14} />
              当前安装的 v{result.currentVersion} 已是最新版本。
            </div>
          ) : null}
          {result?.status === 'ahead' ? (
            <div className="update-info-line">
              <Info size={14} />
              当前 v{result.currentVersion} 比线上最新 v{result.latestVersion} 更新，通常是尚未发布的本地版本。
            </div>
          ) : null}
        </div>
        <div className="update-actions">
          {hasUpdate ? (
            <button
              type="button"
              className="btn btn-glass btn-small"
              onClick={() => setModalOpen(true)}
            >
              查看更新说明
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-primary btn-small"
            onClick={() => void checkForUpdate()}
            disabled={checking}
          >
            <RefreshCw size={14} className={checking ? 'spin' : ''} />
            {checking ? '检查中…' : '检查更新'}
          </button>
          <button
            type="button"
            className="btn btn-glass btn-small"
            onClick={() => void openRelease(result?.status === 'available' ? result.releaseUrl : undefined)}
            disabled={opening}
          >
            <ExternalLink size={14} />
            打开发布页
          </button>
          {onOpenTerms && (
            <button type="button" className="btn btn-glass btn-small" onClick={onOpenTerms}>
              <FileText size={14} />
              使用条款
            </button>
          )}
        </div>
      </div>

      <Modal
        open={modalOpen && hasUpdate}
        onClose={() => setModalOpen(false)}
        title={result?.latestVersion ? `发现新版本 v${result.latestVersion}` : '发现新版本'}
        subtitle={`当前版本 v${result?.currentVersion || info?.version || ''}${
          published ? ` · 新版本发布于 ${published}` : ''
        }`}
        className="update-modal"
        wide
      >
        <div className="update-modal-top">
          <span className="update-modal-badge">
            <Sparkles size={14} />
            新版本可用
          </span>
          <span className="update-modal-hint">更新由你决定，云音乐不会自动下载或安装。</span>
        </div>
        <div className="update-notes" tabIndex={0} aria-label="更新说明">
          {result?.notes?.trim() || '这个版本没有附带更新说明，可以到发布页查看完整信息。'}
        </div>
        <div className="update-modal-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void openRelease(result?.releaseUrl)}
            disabled={opening}
          >
            <ExternalLink size={15} />
            {opening ? '正在打开…' : '打开发布页'}
          </button>
          <button type="button" className="btn btn-glass" onClick={() => setModalOpen(false)}>
            稍后再说
          </button>
        </div>
      </Modal>
    </>
  );
}
