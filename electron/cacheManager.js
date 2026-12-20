/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { pumpRange } from './range-source.js';

/**
 * 自动歌曲缓存（默认 120MB，可在设置里调整；滚动淘汰）。手动下载的文件不在这里，不会被淘汰。
 * 预加载只缓存当前播放/下一首，播放时直接从缓存文件读。
 */
export class CacheManager {
  constructor({ store, cloud, logger, emitFiles, isDownloaded }) {
    this.store = store;
    this.cloud = cloud;
    this.logger = logger;
    this.emitFiles = emitFiles || (() => {});
    this.isDownloaded = isDownloaded || (() => false);
    this.queue = [];
    this.queued = new Set();
    this.running = false;
    this.currentSongId = null;
    this.currentLocal = true;
    this.current = null;
    this.pumpPromise = null;
    this.recentFailures = new Map();
  }

  setCurrentSong(id, options = {}) {
    this.currentSongId = id == null ? null : String(id);
    if (typeof options.local === 'boolean') this.currentLocal = options.local;
    if (this.currentLocal === false) {
      // 当前歌曲正在走网络流播放：不要同时做下一首预加载，避免抢占 CDN 带宽；
      // 正在进行的预加载也先中止（保留 .part，下次本地播放时再续传）。
      this.queue = [];
      this.queued.clear();
      if (this.current) {
        try {
          this.current.controller.abort();
        } catch {
          /* ignore */
        }
      }
    }
  }

  autoCache(songId) {
    if (!this.store.settings.preload) return;
    if (this.currentLocal === false) return;
    const id = String(songId);
    const song = this.store.getSong(id);
    if (!song) return;
    if (this.store.findAutoAudio(song) || this.isDownloaded(song)) return;
    const failedAt = this.recentFailures.get(id);
    if (failedAt && Date.now() - failedAt < 10 * 60 * 1000) return;
    if (this.queued.has(id)) return;
    this.queued.add(id);
    this.queue.push(id);
    this.#pump();
  }

  /** 当前自动缓存上限（字节）：设置 cacheLimitMb，默认 120，范围 10–4096 MB。 */
  limitBytes() {
    const mb = Number(this.store?.settings?.cacheLimitMb);
    const safe = Number.isFinite(mb) && mb > 0 ? Math.min(4096, Math.max(10, Math.round(mb))) : 120;
    return safe * 1024 * 1024;
  }

  async #pump() {
    if (this.running) return this.pumpPromise;
    this.running = true;
    const run = (async () => {
      try {
        while (this.queue.length > 0) {
          const id = this.queue.shift();
          this.queued.delete(id);
          const song = this.store.getSong(id);
          if (!song) continue;
          if (this.store.findAutoAudio(song) || this.isDownloaded(song)) continue;
          await this.#download(song);
        }
      } finally {
        this.running = false;
        this.pumpPromise = null;
      }
    })();
    this.pumpPromise = run;
    await run;
  }

  /** 更改缓存目录前调用：停止队列、中止正在写的预加载，并等文件句柄释放。 */
  async pauseForDirectoryChange() {
    this.queue = [];
    this.queued.clear();
    if (this.current) {
      try {
        this.current.controller.abort();
      } catch {
        /* ignore */
      }
    }
    if (this.pumpPromise) {
      try {
        await this.pumpPromise;
      } catch {
        /* ignore */
      }
    }
  }

  async #download(song) {
    const part = this.store.autoPartPath(song);
    const dest = this.store.autoAudioPath(song);
    if (fs.existsSync(dest)) return;
    let start = 0;
    try {
      if (fs.existsSync(part)) {
        start = fs.statSync(part).size;
        if (start > song.size) {
          fs.rmSync(part, { force: true });
          start = 0;
        }
      }
    } catch {
      start = 0;
    }
    if (start >= song.size) {
      try {
        await fsp.rename(part, dest);
        this.emitFiles();
      } catch {
        /* ignore */
      }
      return;
    }
    const controller = new AbortController();
    this.current = { id: song.id, controller };
    let fh = null;
    try {
      const url = await this.cloud.resolveSong(song.id, { force: false });
      const cookie = await this.cloud.getCookieHeader();
      if (controller.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      fh = await fsp.open(part, 'a');
      await pumpRange({
        cloud: this.cloud,
        songId: song.id,
        url,
        cookie,
        totalSize: song.size,
        start,
        end: song.size - 1,
        purpose: 'preload',
        concurrency: 2,
        logger: this.logger,
        signal: controller.signal,
        onChunk: async (chunk) => {
          await fh.write(chunk);
        },
      });
      await fh.close();
      fh = null;
      if (controller.signal.aborted) throw new Error('aborted');
      await fsp.rename(part, dest);
      this.logger.log(`preload ok ${song.name} ${song.size}`);
      this.recentFailures.delete(song.id);
      this.trim();
      this.emitFiles();
    } catch (err) {
      if (fh) {
        try {
          await fh.close();
        } catch {
          /* ignore */
        }
      }
      if (controller.signal.aborted || (err && err.name === 'AbortError')) {
        this.logger.log(`preload aborted ${song.name}`);
      } else {
        this.recentFailures.set(song.id, Date.now());
        this.logger.log(`preload fail ${song.name} ${err && err.message}`);
      }
    } finally {
      this.current = null;
    }
  }

  trim() {
    const files = [];
    let total = 0;
    for (const name of fs.readdirSync(this.store.dirs.audio)) {
      const complete = name.endsWith('.audio');
      const partial = name.endsWith('.audio.part');
      if (!complete && !partial) continue;
      const file = `${this.store.dirs.audio}/${name}`;
      try {
        const stat = fs.statSync(file);
        const id = complete ? name.slice(0, -'.audio'.length) : name.slice(0, -'.audio.part'.length);
        files.push({ file, id, partial, size: stat.size, time: stat.mtimeMs });
        total += stat.size;
      } catch {
        /* ignore */
      }
    }
    files.sort((a, b) => a.time - b.time);
    const limit = this.limitBytes();
    let changed = false;
    for (const item of files) {
      if (total <= limit) break;
      if (item.id === this.currentSongId) continue;
      if (this.current && item.id === this.current.id) continue;
      try {
        fs.rmSync(item.file, { force: true });
        total -= item.size;
        changed = true;
      } catch {
        /* ignore */
      }
    }
    return changed;
  }

  async clearAll() {
    this.queue = [];
    this.queued.clear();
    if (this.current) {
      try {
        this.current.controller.abort();
      } catch {
        /* ignore */
      }
    }
    // 必须等正在写的任务真正收尾（关闭文件句柄），不能只 sleep 80ms 就删文件。
    if (this.pumpPromise) {
      try {
        await this.pumpPromise;
      } catch {
        /* ignore */
      }
    }
    const errors = [];
    for (const name of fs.readdirSync(this.store.dirs.audio)) {
      try {
        fs.rmSync(`${this.store.dirs.audio}/${name}`, { force: true });
      } catch (err) {
        errors.push(`${name}: ${err && err.message ? err.message : err}`);
      }
    }
    this.emitFiles();
    if (errors.length) throw new Error(`部分自动缓存删除失败：${errors.slice(0, 3).join('；')}`);
  }

  async deleteCached(songId) {
    const id = String(songId);
    if (this.current && this.current.id === id) {
      try {
        this.current.controller.abort();
      } catch {
        /* ignore */
      }
      if (this.pumpPromise) {
        try {
          await this.pumpPromise;
        } catch {
          /* ignore */
        }
      }
    }
    const errors = [];
    try {
      fs.rmSync(this.store.autoAudioPath(id), { force: true });
    } catch (err) {
      errors.push(err && err.message ? err.message : String(err));
    }
    try {
      fs.rmSync(this.store.autoPartPath(id), { force: true });
    } catch (err) {
      errors.push(err && err.message ? err.message : String(err));
    }
    this.emitFiles();
    if (errors.length) throw new Error(`删除自动缓存失败：${errors.join('；')}`);
  }

  summary() {
    let bytes = 0;
    let count = 0;
    for (const name of fs.readdirSync(this.store.dirs.audio)) {
      const complete = name.endsWith('.audio');
      const partial = name.endsWith('.audio.part');
      if (!complete && !partial) continue;
      const file = `${this.store.dirs.audio}/${name}`;
      try {
        bytes += fs.statSync(file).size;
        // 未完成的预加载 .part 也占用同一个缓存目录和上限；只把完整 .audio 计入“首数”。
        if (complete) count += 1;
      } catch {
        /* ignore */
      }
    }
    return { count, bytes };
  }
}
