/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useState } from 'react';
import { ArrowLeft, RotateCcw, Trash2 } from 'lucide-react';
import { displayInfo, formatSize } from '../../shared/naming.js';
import type { DeletedRecord } from '../types';

interface DeletedViewProps {
  records: DeletedRecord[];
  organize: boolean;
  onBack: () => void;
  onRestore: (record: DeletedRecord) => Promise<void> | void;
}

export function DeletedView({ records, organize, onBack, onRestore }: DeletedViewProps) {
  const [restoring, setRestoring] = useState<string | null>(null);
  const handleRestore = async (record: DeletedRecord) => {
    const key = `${record.id}:${record.name}`;
    setRestoring(key);
    try {
      await onRestore(record);
    } finally {
      setRestoring(null);
    }
  };
  return (
    <section className="view deleted-view">
      <div className="page-top">
        <button className="icon-button glass-circle" onClick={onBack} title="返回设置">
          <ArrowLeft size={20} />
        </button>
        <div className="page-top-text">
          <span className="eyebrow">曲库整理</span>
          <h1>已从曲库删除的歌曲</h1>
        </div>
      </div>
      <div className="deleted-scroll">
        {records.length === 0 ? (
          <div className="empty-state deleted-empty">
            <div className="empty-icon">
              <Trash2 size={30} />
            </div>
            <h3>没有已从曲库删除的歌曲</h3>
            <p>在歌曲上点右键或 ··· 菜单，可以把歌曲从曲库移除；移除的歌会出现在这里，随时可以恢复。</p>
          </div>
        ) : (
          <>
            <p className="deleted-hint">
              共 {records.length} 首 · 点右侧「恢复」重新加入曲库，下次扫描也不会再跳过。
            </p>
            <div className="deleted-list">
              {records.map((record) => {
                const info = displayInfo(record, organize);
                const key = `${record.id}:${record.name}`;
                return (
                  <div className="deleted-row glass" key={key}>
                    <div className="deleted-info">
                      <div className="deleted-title">{info.displayTitle}</div>
                      <div className="deleted-sub">
                        {info.displayArtist} · {formatSize(record.size)}
                      </div>
                    </div>
                    <button
                      className="btn btn-glass"
                      disabled={restoring === key}
                      onClick={() => void handleRestore(record)}
                    >
                      <RotateCcw size={15} className={restoring === key ? 'spin' : ''} />
                      恢复
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
