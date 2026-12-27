/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useState } from 'react';
import { FolderOpen, HardDrive, LoaderCircle, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { ConfirmOptions, LocalMusicStatus } from '../types';

interface LocalMusicSettingsProps {
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
}

const EMPTY_STATUS: LocalMusicStatus = {
  folder: '',
  scannedAt: 0,
  songs: [],
  totalBytes: 0,
  scanning: false,
  error: '',
};

export function LocalMusicSettings({ pushToast, askConfirm }: LocalMusicSettingsProps) {
  const [status, setStatus] = useState<LocalMusicStatus>(EMPTY_STATUS);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api.localMusic
      .status()
      .then((next) => {
        if (!cancelled && next) setStatus(next);
      })
      .catch(() => {});
    const off = api.on('localMusic:changed', (next: LocalMusicStatus) => {
      if (next) {
        setStatus(next);
        if (!next.scanning) setBusy(false);
      }
    });
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  const scanning = busy || status.scanning;

  const chooseFolder = async () => {
    if (scanning) return;
    setBusy(true);
    try {
      const result = await api.localMusic.chooseFolder();
      if (result) setStatus(result);
      if (result?.canceled) return;
      if (result?.error) {
        pushToast('error', '扫描本地音乐失败', result.error);
      } else {
        pushToast('success', '本地音乐扫描完成', `找到 ${result?.songs.length || 0} 首本机音频`);
      }
    } catch (err) {
      pushToast('error', '扫描本地音乐失败', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const rescan = async () => {
    if (scanning) return;
    setBusy(true);
    try {
      const result = await api.localMusic.rescan();
      if (result) setStatus(result);
      if (result?.error) pushToast('error', '重新扫描失败', result.error);
      else pushToast('success', '本地音乐已重新扫描', `共 ${result?.songs.length || 0} 首`);
    } catch (err) {
      pushToast('error', '重新扫描失败', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const clearScan = async () => {
    if (scanning) return;
    const ok = await askConfirm({
      title: '清除本地音乐扫描？',
      message:
        '只会清空扫描得到的本机音乐列表，不会删除电脑里的音频文件；已下载歌曲和保存在本机的歌词不受影响。',
      confirmText: '清除扫描结果',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await api.localMusic.clear();
      if (result) setStatus(result);
      pushToast('success', '已清除本地音乐扫描结果');
    } catch (err) {
      pushToast('error', '清除扫描结果失败', err instanceof Error ? err.message : '');
    } finally {
      setBusy(false);
    }
  };

  const count = status.songs.length;
  return (
    <section className="settings-card glass local-music-settings">
      <div className="settings-card-head">
        <div>
          <h2>本地音乐</h2>
          <p>
            独立扫描电脑上一个音乐文件夹（含子文件夹）里的音频，加入侧栏的“本地音乐”；只在本机保存，不跟账号走，也不会上传。
            与上方云盘扫描互不影响：顶部的“扫描”仍然只扫描云盘。
          </p>
        </div>
        <HardDrive size={20} className="settings-card-icon" />
      </div>
      <div className="local-music-status" title={status.folder || ''}>
        {status.scanning ? (
          <span>
            <LoaderCircle size={14} className="spin" /> 正在扫描本地音乐…
          </span>
        ) : status.folder ? (
          <>
            <span>已扫描 {count} 首</span>
            <span className="local-music-folder">{status.folder}</span>
          </>
        ) : (
          <span>还没有扫描本地音乐文件夹</span>
        )}
      </div>
      {status.error && <div className="local-music-error">{status.error}</div>}
      <div className="local-music-actions">
        <button className="btn btn-primary" onClick={() => void chooseFolder()} disabled={scanning}>
          {scanning ? (
            <LoaderCircle size={15} className="spin" />
          ) : (
            <FolderOpen size={15} />
          )}
          <span>{status.folder ? '选择其它文件夹并扫描' : '选择文件夹并扫描'}</span>
        </button>
        {status.folder && (
          <button className="btn btn-glass" onClick={() => void rescan()} disabled={scanning}>
            <RefreshCw size={15} />
            <span>重新扫描</span>
          </button>
        )}
        {status.folder && (
          <button className="btn btn-glass" onClick={() => void clearScan()} disabled={scanning}>
            <Trash2 size={15} />
            <span>清除扫描结果</span>
          </button>
        )}
      </div>
    </section>
  );
}
