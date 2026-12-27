/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useMemo, useState } from 'react';
import { ListMusic, LoaderCircle, Play, Plus, Trash2, X } from 'lucide-react';
import { Modal } from './Modal';
import { api } from '../api';
import { displayInfo } from '../../shared/naming.js';
import type { Playlist, Song } from '../types';

interface PlaylistsModalProps {
  open: boolean;
  onClose: () => void;
  songs: Song[];
  onPlay: (song: Song, playlistSongs: Song[]) => void;
}

/** 自建歌单：本机保存 songId；添加当前云盘曲库里的歌，点歌即按歌单顺序播放。 */
export function PlaylistsModal({ open, onClose, songs, onPlay }: PlaylistsModalProps) {
  const [lists, setLists] = useState<Playlist[]>([]);
  const [activeId, setActiveId] = useState('');
  const [newName, setNewName] = useState('');
  const [editName, setEditName] = useState('');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [deleteArmed, setDeleteArmed] = useState(false);

  const byId = useMemo(() => new Map(songs.map((song) => [song.id, song])), [songs]);
  const active = lists.find((item) => item.id === activeId) || null;
  const playlistSongs = active ? active.songIds.map((id) => byId.get(id)).filter(Boolean) as Song[] : [];

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError('');
    void api.playlists
      .list()
      .then((next) => {
        if (cancelled) return;
        setLists(next || []);
        setActiveId((prev) => (next.some((item) => item.id === prev) ? prev : next[0]?.id || ''));
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : '读取歌单失败'));
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    setEditName(active?.name || '');
    setDeleteArmed(false);
    setQuery('');
    setAdding(false);
  }, [activeId]);

  const replaceList = (next: Playlist) => setLists((prev) => prev.map((item) => (item.id === next.id ? next : item)));

  const createList = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const created = await api.playlists.create(newName.trim() || `新歌单 ${lists.length + 1}`);
      setLists((prev) => [created, ...prev]);
      setActiveId(created.id);
      setNewName('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建歌单失败');
    } finally {
      setBusy(false);
    }
  };

  const renameList = async () => {
    if (!active || busy || !editName.trim() || editName.trim() === active.name) return;
    setBusy(true);
    try {
      replaceList(await api.playlists.rename(active.id, editName.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名失败');
    } finally {
      setBusy(false);
    }
  };

  const deleteList = async () => {
    if (!active || busy) return;
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    setBusy(true);
    try {
      await api.playlists.remove(active.id);
      const rest = lists.filter((item) => item.id !== active.id);
      setLists(rest);
      setActiveId(rest[0]?.id || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除歌单失败');
    } finally {
      setBusy(false);
    }
  };

  const addSong = async (song: Song) => {
    if (!active || busy) return;
    try {
      const result = await api.playlists.addSongs(active.id, [song.id]);
      replaceList(result.playlist);
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加歌曲失败');
    }
  };

  const removeSong = async (songId: string) => {
    if (!active || busy) return;
    try {
      replaceList(await api.playlists.removeSong(active.id, songId));
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除歌曲失败');
    }
  };

  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const inList = new Set(active?.songIds || []);
    return songs
      .filter((song) => {
        if (inList.has(song.id)) return false;
        const info = displayInfo(song, true);
        return `${song.name} ${info.title} ${info.artist}`.toLowerCase().includes(q);
      })
      .slice(0, 24);
  }, [query, songs, active]);

  return (
    <Modal open={open} onClose={onClose} title="我的歌单" className="playlists-modal">
      <div className="pl-layout">
        <aside className="pl-side">
          <div className="pl-create">
            <input
              type="text"
              value={newName}
              maxLength={40}
              placeholder="新歌单名称"
              onChange={(event) => setNewName(event.target.value)}
              onKeyDown={(event) => event.key === 'Enter' && void createList()}
            />
            <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => void createList()}>
              <Plus size={13} /> 新建
            </button>
          </div>
          <div className="pl-list">
            {lists.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`pl-item ${item.id === activeId ? 'active' : ''}`}
                onClick={() => setActiveId(item.id)}
              >
                <ListMusic size={14} />
                <span>{item.name}</span>
                <em>{item.songIds.length}</em>
              </button>
            ))}
            {lists.length === 0 && <p className="pl-hint">还没有歌单，输入名称新建一个。</p>}
          </div>
        </aside>
        <section className="pl-main">
          {error && <div className="online-upload-notice error"><span>{error}</span></div>}
          {!active ? (
            <div className="pl-empty">
              <ListMusic size={28} />
              <strong>自建歌单保存在本机</strong>
              <span>新建后可从当前云盘曲库添加歌曲；不影响云盘文件与共享收藏名单。</span>
            </div>
          ) : (
            <>
              <div className="pl-head">
                <input
                  className="pl-name-input"
                  value={editName}
                  maxLength={40}
                  onChange={(event) => setEditName(event.target.value)}
                  onBlur={() => void renameList()}
                  onKeyDown={(event) => event.key === 'Enter' && void renameList()}
                  aria-label="歌单名称"
                />
                <button type="button" className="btn btn-glass btn-small" onClick={() => setAdding((value) => !value)}>
                  <Plus size={13} /> {adding ? '收起添加' : '添加歌曲'}
                </button>
                <button
                  type="button"
                  className={`btn btn-glass btn-small pl-delete ${deleteArmed ? 'armed' : ''}`}
                  onClick={() => void deleteList()}
                  onBlur={() => setDeleteArmed(false)}
                >
                  <Trash2 size={13} /> {deleteArmed ? '再点确认删除' : '删除歌单'}
                </button>
              </div>
              {adding && (
                <div className="pl-add">
                  <input
                    type="search"
                    value={query}
                    placeholder="搜索云盘曲库中的歌名 / 歌手，添加到当前歌单…"
                    onChange={(event) => setQuery(event.target.value)}
                    autoFocus
                  />
                  {query.trim() && (
                    <div className="pl-add-list">
                      {candidates.map((song) => {
                        const info = displayInfo(song, true);
                        return (
                          <div key={song.id} className="pl-add-row">
                            <span>{info.displayTitle}</span>
                            <em>{info.displayArtist}</em>
                            <button type="button" className="btn btn-glass btn-small" onClick={() => void addSong(song)}>
                              <Plus size={12} /> 加入
                            </button>
                          </div>
                        );
                      })}
                      {candidates.length === 0 && <p className="pl-hint">没有可添加的匹配歌曲。</p>}
                    </div>
                  )}
                </div>
              )}
              <div className="pl-songs">
                {playlistSongs.length === 0 && (
                  <div className="pl-empty compact">
                    <span>歌单还是空的，点「添加歌曲」从云盘曲库选歌。</span>
                  </div>
                )}
                {playlistSongs.map((song, index) => {
                  const info = displayInfo(song, true);
                  return (
                    <div key={song.id} className="pl-song-row">
                      <span className="pl-song-index">{index + 1}</span>
                      <button
                        type="button"
                        className="pl-song-play"
                        title="从这首歌开始播放歌单"
                        onClick={() => {
                          onPlay(song, playlistSongs);
                          onClose();
                        }}
                      >
                        <Play size={13} />
                        <span>{info.displayTitle}</span>
                      </button>
                      <em>{info.displayArtist}</em>
                      <button
                        type="button"
                        className="icon-button pl-song-remove"
                        title="从歌单移除（不删除云盘文件）"
                        onClick={() => void removeSong(song.id)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  );
                })}
              </div>
              {busy && <LoaderCircle size={14} className="spin" />}
            </>
          )}
        </section>
      </div>
    </Modal>
  );
}
