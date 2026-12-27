/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 歌词搜索内存 LRU：默认 24 条查询 / 10 分钟；仅由上层写入成功且非空的结果。
 * 纯内存、可用假时钟单测；返回值均为深拷贝，调用方修改不会污染缓存。
 */

export const LYRIC_SEARCH_CACHE_TTL_MS = 10 * 60 * 1000;
export const LYRIC_SEARCH_CACHE_MAX = 24;

export class LyricSearchCache {
  constructor({ ttlMs = LYRIC_SEARCH_CACHE_TTL_MS, maxEntries = LYRIC_SEARCH_CACHE_MAX, now = () => Date.now() } = {}) {
    this.ttlMs = Math.max(1, Number(ttlMs) || LYRIC_SEARCH_CACHE_TTL_MS);
    this.maxEntries = Math.max(1, Math.floor(Number(maxEntries) || LYRIC_SEARCH_CACHE_MAX));
    this.now = typeof now === 'function' ? now : () => Date.now();
    this.entries = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get size() {
    return this.entries.size;
  }

  get(key, atMs = this.now()) {
    const k = String(key == null ? '' : key);
    const entry = this.entries.get(k);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    if (entry.expiresAt <= atMs) {
      this.entries.delete(k);
      this.misses += 1;
      return null;
    }
    // 真正的 LRU：命中后移到 Map 尾部（最近使用）。
    this.entries.delete(k);
    this.entries.set(k, entry);
    this.hits += 1;
    return structuredClone(entry.value);
  }

  set(key, value, atMs = this.now()) {
    const k = String(key == null ? '' : key);
    if (!k) return;
    if (value == null) return;
    if (Array.isArray(value) && value.length === 0) return;
    if (this.entries.has(k)) this.entries.delete(k);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(k, { value: structuredClone(value), expiresAt: atMs + this.ttlMs });
  }

  clear() {
    this.entries.clear();
    this.hits = 0;
    this.misses = 0;
  }
}

/** 查询键按大小写/空白规范化；时长参与键，避免同一歌名不同时长复用错误 diffMs。 */
export function lyricSearchCacheKey(title, artist, durationMs = 0) {
  const norm = (value) => String(value == null ? '' : value).normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return `${norm(title)}\u0000${norm(artist)}\u0000${Math.max(0, Math.round(Number(durationMs) || 0))}`;
}
