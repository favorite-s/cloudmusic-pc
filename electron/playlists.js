/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import path from 'node:path';

/** 本机自建歌单：只存 songId 列表，播放时从当前云盘曲库解析；不写共享名单、不影响云盘文件。 */
export class Playlists {
  constructor({ dataDir, logger }) {
    this.file = path.join(dataDir, 'playlists.json');
    this.logger = logger || null;
    this.items = this.#load();
  }

  #load() {
    try {
      if (!fs.existsSync(this.file)) return [];
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
        .map((item) => ({
          id: item.id,
          name: item.name.slice(0, 40),
          createdAt: Number(item.createdAt) || Date.now(),
          updatedAt: Number(item.updatedAt) || Number(item.createdAt) || Date.now(),
          songIds: Array.isArray(item.songIds) ? [...new Set(item.songIds.map(String).filter(Boolean))] : [],
        }));
    } catch {
      return [];
    }
  }

  #save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.items, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
    } catch (err) {
      try {
        this.logger && this.logger.log && this.logger.log(`playlists save fail ${err && err.message}`);
      } catch {
        /* ignore */
      }
    }
  }

  list() {
    return this.items.map((item) => ({ ...item, songIds: [...item.songIds] }));
  }

  create(name) {
    const clean = String(name || '').trim().slice(0, 40) || `新歌单 ${this.items.length + 1}`;
    const now = Date.now();
    const item = { id: `pl-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`, name: clean, createdAt: now, updatedAt: now, songIds: [] };
    this.items.unshift(item);
    this.#save();
    return { ...item, songIds: [] };
  }

  rename(id, name) {
    const item = this.items.find((entry) => entry.id === id);
    if (!item) throw new Error('歌单不存在');
    const clean = String(name || '').trim().slice(0, 40);
    if (!clean) throw new Error('歌单名不能为空');
    item.name = clean;
    item.updatedAt = Date.now();
    this.#save();
    return { ...item, songIds: [...item.songIds] };
  }

  remove(id) {
    this.items = this.items.filter((entry) => entry.id !== id);
    this.#save();
  }

  addSongs(id, songIds) {
    const item = this.items.find((entry) => entry.id === id);
    if (!item) throw new Error('歌单不存在');
    const before = item.songIds.length;
    const incoming = (Array.isArray(songIds) ? songIds : [songIds]).map(String).filter(Boolean);
    item.songIds = [...new Set([...item.songIds, ...incoming])];
    item.updatedAt = Date.now();
    this.#save();
    return { playlist: { ...item, songIds: [...item.songIds] }, added: item.songIds.length - before };
  }

  removeSong(id, songId) {
    const item = this.items.find((entry) => entry.id === id);
    if (!item) throw new Error('歌单不存在');
    item.songIds = item.songIds.filter((value) => value !== String(songId));
    item.updatedAt = Date.now();
    this.#save();
    return { ...item, songIds: [...item.songIds] };
  }
}
