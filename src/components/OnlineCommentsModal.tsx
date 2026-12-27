/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useState } from 'react';
import { LoaderCircle, MessageCircle, ThumbsUp, XCircle } from 'lucide-react';
import { api } from '../api';
import { Modal } from './Modal';
import type { OnlineComment, OnlineCommentsResult, OnlineTrack } from '../types';

export interface CommentTarget {
  key?: string;
  name: string;
  artist?: string;
}

export function OnlineCommentsModal({
  track,
  target,
  onClose,
}: {
  track?: OnlineTrack | null;
  target?: CommentTarget | null;
  onClose: () => void;
}) {
  const current: CommentTarget | null = target || (track ? { key: track.key, name: track.name, artist: track.artist } : null);
  const currentId = current ? `${current.key || ''}|${current.name}|${current.artist || ''}` : '';
  const [tab, setTab] = useState<'hot' | 'latest'>('hot');
  const [result, setResult] = useState<OnlineCommentsResult | null>(null);
  const [comments, setComments] = useState<OnlineComment[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!current) return;
    setTab('hot');
    setResult(null);
    setComments([]);
    setError('');
  }, [currentId]);

  const loadComments = (tabValue: 'hot' | 'latest', page: number) => {
    if (current?.key && /^(lx:|builtin:)/.test(current.key)) {
      return api.online.comments(current.key, { tab: tabValue, page });
    }
    return api.online.commentsForSong(
      { key: current?.key, name: current?.name || '', artist: current?.artist || '' },
      { tab: tabValue, page },
    );
  };

  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    setComments([]);
    void loadComments(tab, 1)
      .then((data) => {
        if (cancelled) return;
        setResult(data);
        setComments(data.comments || []);
        if (tab === 'hot' && data.comments.length === 0 && data.total > 0) setTab('latest');
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '获取评论失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [currentId, tab]);

  // 热门评论显示后，后台预取最新评论，切到“最新评论”时直接命中缓存。
  useEffect(() => {
    if (!current || tab !== 'hot') return;
    const timer = window.setTimeout(() => {
      void loadComments('latest', 1).catch(() => {});
    }, 350);
    return () => window.clearTimeout(timer);
  }, [currentId, tab]);

  const loadMore = async () => {
    if (!current || !result || loadingMore || result.page >= result.maxPage) return;
    setLoadingMore(true);
    try {
      const next = await loadComments(tab, result.page + 1);
      setResult(next);
      setComments((prev) => [...prev, ...(next.comments || [])]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载更多评论失败');
    } finally {
      setLoadingMore(false);
    }
  };

  return (
    <Modal
      open={Boolean(current)}
      onClose={onClose}
      title={current ? `「${current.name}」的评论` : '评论'}
      className="online-comments-modal"
    >
      <div className="comments-panel">
        <div className="comments-head">
          <div className="comments-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'hot'}
              className={tab === 'hot' ? 'active' : ''}
              onClick={() => setTab('hot')}
            >
              热门评论
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'latest'}
              className={tab === 'latest' ? 'active' : ''}
              onClick={() => setTab('latest')}
            >
              最新评论
            </button>
          </div>
          {result && (
            <span className="comments-count">
              共 {result.total} 条 · {result.sourceLabel}
            </span>
          )}
        </div>
        {result && result.matched && (
          <div className="comments-note">
            {result.source === 'netease'
              ? '该平台没有公开评论接口，显示同名歌曲'
              : '按歌名 + 歌手自动匹配到小蜗歌曲'}
            「{result.matched.name}
            {result.matched.artist ? ` - ${result.matched.artist}` : ''}」的评论（仅供参考，可能不是同一版本）。
          </div>
        )}
        {loading && (
          <div className="comments-loading">
            <LoaderCircle size={20} className="spin" />
            <span>正在加载评论…</span>
          </div>
        )}
        {!loading && error && (
          <div className="online-upload-notice error">
            <XCircle size={15} />
            <span>{error}</span>
          </div>
        )}
        {!loading && !error && comments.length === 0 && (
          <div className="comments-empty">
            <MessageCircle size={26} />
            <strong>暂无评论</strong>
            <span>这个平台或这首歌暂时没有可显示的热门 / 最新评论。</span>
          </div>
        )}
        {!loading && comments.length > 0 && (
          <div className="comments-list">
            {comments.map((item) => (
              <article key={item.id} className="comment-row">
                <div className="comment-avatar">
                  {item.avatar ? (
                    <img
                      src={item.avatar}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      onError={(event) => {
                        event.currentTarget.style.display = 'none';
                      }}
                    />
                  ) : (
                    <MessageCircle size={17} />
                  )}
                </div>
                <div className="comment-main">
                  <div className="comment-meta">
                    <strong>{item.userName}</strong>
                    <span>{item.timeStr}</span>
                  </div>
                  <p className="comment-text">{item.text}</p>
                  {item.replies.length > 0 && (
                    <div className="comment-replies">
                      {item.replies.map((reply) => (
                        <div key={reply.id} className="comment-reply">
                          {reply.avatar && (
                            <img
                              src={reply.avatar}
                              alt=""
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={(event) => {
                                event.currentTarget.style.display = 'none';
                              }}
                            />
                          )}
                          <div>
                            <strong>{reply.userName}</strong>
                            <span>{reply.text}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="comment-like">
                    <ThumbsUp size={12} /> {item.likedCount}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
        {!loading && !error && result && result.page < result.maxPage && (
          <div className="comments-more">
            <button
              type="button"
              className="btn btn-glass btn-small"
              disabled={loadingMore}
              onClick={() => void loadMore()}
            >
              {loadingMore ? <LoaderCircle size={14} className="spin" /> : null}
              {loadingMore ? '加载中…' : '加载更多评论'}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
