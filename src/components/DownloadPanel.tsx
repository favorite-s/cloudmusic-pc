/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { FolderOpen, Pause, Play, X } from 'lucide-react';
import type { DownloadJob } from '../types';
import { formatBytes } from '../utils';

interface DownloadPanelProps {
  open: boolean;
  jobs: Record<string, DownloadJob>;
  downloadedCount: number;
  onPause: (songId: string) => void;
  onResume: (songId: string) => void;
  onCancel: (songId: string) => void;
  onOpenFolder: () => void;
  onClose: () => void;
}

function stateLabel(job: DownloadJob): string {
  if (job.state === 'downloading') return '下载中';
  if (job.state === 'paused') return '已暂停';
  return job.error ? `失败：${job.error}` : '下载失败';
}

export function DownloadPanel({
  open,
  jobs,
  downloadedCount,
  onPause,
  onResume,
  onCancel,
  onOpenFolder,
  onClose,
}: DownloadPanelProps) {
  if (!open) return null;
  const list = Object.values(jobs).sort((a, b) => {
    const rank = { downloading: 0, paused: 1, failed: 2 } as const;
    return rank[a.state] - rank[b.state];
  });
  return (
    <>
      <div className="menu-backdrop" onClick={onClose} />
      <aside className="download-panel glass" aria-label="下载管理">
        <div className="download-panel-head">
          <div>
            <h2>下载管理</h2>
            <p>已下载 {downloadedCount} 首 · 文件保存在本机下载文件夹</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="关闭下载管理">
            <X size={17} />
          </button>
        </div>
        <div className="download-panel-body">
          {list.length === 0 ? (
            <div className="download-empty">
              <p>没有进行中的下载任务。</p>
              <button className="btn btn-glass" onClick={onOpenFolder}>
                <FolderOpen size={16} />
                打开下载文件夹
              </button>
            </div>
          ) : (
            list.map((job) => {
              const percent = job.total > 0 ? Math.min(100, Math.max(0, (job.bytes / job.total) * 100)) : 0;
              return (
                <div key={job.songId} className={`download-item state-${job.state}`}>
                  <div className="download-item-title">{job.title}</div>
                  <div className="download-item-meta">
                    <span>{stateLabel(job)}</span>
                    <span>
                      {formatBytes(job.bytes)} / {formatBytes(job.total)}
                    </span>
                  </div>
                  <div className="download-item-progress">
                    <span style={{ width: `${percent}%` }} />
                  </div>
                  <div className="download-item-actions">
                    {job.state === 'downloading' ? (
                      <button className="btn btn-glass btn-small" onClick={() => onPause(job.songId)}>
                        <Pause size={14} />
                        暂停
                      </button>
                    ) : (
                      <button className="btn btn-glass btn-small" onClick={() => onResume(job.songId)}>
                        <Play size={14} />
                        {job.state === 'failed' ? '重试' : '继续'}
                      </button>
                    )}
                    <button className="btn btn-ghost-danger btn-small" onClick={() => onCancel(job.songId)}>
                      取消
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
        {list.length > 0 && (
          <div className="download-panel-foot">
            <button className="btn btn-glass" onClick={onOpenFolder}>
              <FolderOpen size={16} />
              打开下载文件夹
            </button>
          </div>
        )}
      </aside>
    </>
  );
}
