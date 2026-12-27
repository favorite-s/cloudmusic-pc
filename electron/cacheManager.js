/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pumpRange } from './range-source.js';
import { EntityGuard } from './transferGuard.js';

/**
 * 自动歌曲缓存（默认 120MB，可在设置里调整；滚动淘汰）。手动下载的文件不在这里，不会被淘汰。
 * 预加载只缓存当前播放/下一首，播放时直接从缓存文件读。
 */
export class CacheManager {
  constructor({ store, cloud, logger, emitFiles, isDownloaded, isManualActive }) {
    this.store = store;
    this.cloud = cloud;
    this.logger = logger;
    this.emitFiles = emitFiles || (() => {});
    this.isDownloaded = isDownloaded || (() => false);
    this.isManualActive = typeof isManualActive === 'function' ? isManualActive : () => false;
    this.queue = [];
    this.queued = new Set();
    this.running = false;
    this.currentSongId = null;
    this.currentLocal = true;
    this.current = null;
    this.pumpPromise = null;
    this.recentFailures = new Map();
    this.statuses = new Map();
  }

  setCurrentSong(id, options = {}) {
    this.currentSongId = id == null ? null : String(id);
    if (typeof options.local === 'boolean') this.currentLocal = options.local;
    // 当前歌曲在走网络流时也要允许下一首预加载：否则第一首在线播放永远没有本地“种子”，
    // 滚动缓存无法启动。渲染端会在 isPlaying && !buffering 后才请求 autoCache，
    // 缓冲期间暂缓发起；预加载并发 2 低于在线流并发 6，避免明显抢占。
  }

  autoCache(songId) {
    if (!this.store.settings.preload) return;
    const id = String(songId);
    const song = this.store.getSong(id);
    if (!song) return;
    if (this.store.findAutoAudio(song) || this.isDownloaded(song)) return;
    if (this.isManualActive(id)) return;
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
          if (this.isManualActive(id)) continue;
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

  statusList() {
    return [...this.statuses.values()].map((item) => ({ ...item }));
  }

  /** 手动下载同一首歌前让路：撤下排队或中止自动缓存并等待旧 worker/句柄退出。 */
  async yieldToManual(songId) {
    const id = String(songId || '');
    this.queue = this.queue.filter((item) => item !== id);
    this.queued.delete(id);
    if (this.current && this.current.id === id) {
      try { this.current.controller.abort(); } catch { /* ignore */ }
      if (this.pumpPromise) await this.pumpPromise.catch(() => {});
    }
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
    const metaPath = `${part}.meta.json`;
    const readMeta = () => {
      try {
        const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        return m && m.v === 1 && m.songId === String(song.id) && Number(m.total) === Number(song.size) && m.validator?.kind && m.validator?.value ? m : null;
      } catch { return null; }
    };
    const writeMeta = (validator, total) => {
      try {
        const tmp = `${metaPath}.tmp-${process.pid}-${Date.now()}`;
        fs.mkdirSync(path.dirname(metaPath), { recursive: true });
        const fd = fs.openSync(tmp, 'w');
        try { fs.writeFileSync(fd, JSON.stringify({ v: 1, songId: String(song.id), total: Number(total), validator }), 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        fs.renameSync(tmp, metaPath);
      } catch (err) { this.logger.log(`preload meta save fail ${err.message}`); }
    };
    if (fs.existsSync(dest)) {
      try {
        const stat = fs.statSync(dest);
        if (stat.size > 0 && stat.size === Number(song.size)) return;
        fs.rmSync(dest, { force: true });
      } catch { return; }
    }
    let start = 0;
    let validator = null;
    try {
      if (fs.existsSync(part)) {
        start = fs.statSync(part).size;
        const meta = readMeta();
        if (start > song.size || (start > 0 && !meta)) {
          fs.rmSync(part, { force: true });
          fs.rmSync(metaPath, { force: true });
          start = 0;
        } else {
          validator = meta?.validator || null;
        }
      }
    } catch {
      start = 0;
      validator = null;
    }
    if (start >= song.size) {
      try {
        const fh = await fsp.open(part, 'r+');
        await fh.sync();
        await fh.close();
        if (fs.statSync(part).size !== Number(song.size)) throw new Error('size mismatch');
        await fsp.rename(part, dest);
        try { fs.rmSync(metaPath, { force: true }); } catch { /* ignore */ }
        this.emitFiles();
      } catch {
        try { fs.rmSync(part, { force: true }); fs.rmSync(metaPath, { force: true }); } catch { /* ignore */ }
      }
      return;
    }
    const controller = new AbortController();
    const startedAt = Date.now();
    this.current = { id: song.id, controller, startedAt };
    const status = { songId: song.id, state: 'preloading', bytes: start, total: Number(song.size), startedAt, updatedAt: startedAt, elapsedMs: 0, rateBps: 0, percent: 0 };
    this.statuses.set(song.id, status);
    for (const key of [...this.statuses.keys()]) if (key !== song.id && [...this.statuses.values()].filter((s) => s.state === 'preloading').length > 1) { const old = this.statuses.get(key); if (old?.state === 'preloading') this.statuses.delete(key); }
    this.logger.log(`preload start id=${song.id} bytes=${song.size} resumeFrom=${start} mb=${(song.size / 1048576).toFixed(1)}`);
    let lastLogAt = Date.now();
    let lastPct = -1;
    let fh = null;
    try {
      const url = await this.cloud.resolveSong(song.id, { force: false });
      const cookie = await this.cloud.getCookieHeader();
      if (controller.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      if (validator && !readMeta()) throw Object.assign(new Error('预加载续传标识缺失'), { resetRequired: true });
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
        validatorState: {
          guard: new EntityGuard(song.size, validator),
          onChange: (nextValidator, total) => { validator = nextValidator; writeMeta(nextValidator, total); },
        },
        onChunk: async (chunk) => {
          await fh.write(chunk);
          status.bytes += chunk.length;
          const now = Date.now();
          status.elapsedMs = now - startedAt;
          status.rateBps = status.elapsedMs > 0 ? Math.round((status.bytes * 1000) / status.elapsedMs) : 0;
          status.percent = Math.min(100, Math.round((status.bytes * 1000) / Math.max(1, song.size)) / 10);
          status.updatedAt = now;
          const pct = Math.floor(status.percent / 10);
          if (pct !== lastPct && pct > 0 || now - lastLogAt >= 2000) {
            lastPct = pct; lastLogAt = now;
            this.logger.log(`preload progress id=${song.id} ${status.percent}% ${(status.bytes / 1048576).toFixed(1)}/${(song.size / 1048576).toFixed(1)}MB rate=${(status.rateBps / 1024).toFixed(0)}KB/s elapsed=${status.elapsedMs}ms`);
          }
        },
      });
      await fh.sync();
      await fh.close();
      fh = null;
      if (controller.signal.aborted) throw new Error('aborted');
      const actual = fs.statSync(part).size;
      if (actual <= 0 || actual !== Number(song.size)) throw Object.assign(new Error(`预加载大小不符 ${actual}/${song.size}`), { resetRequired: true });
      await fsp.rename(part, dest);
      try { fs.rmSync(metaPath, { force: true }); } catch { /* ignore */ }
      status.state = 'completed'; status.bytes = actual; status.percent = 100; status.elapsedMs = Date.now() - startedAt; status.updatedAt = Date.now(); status.rateBps = status.elapsedMs > 0 ? Math.round((actual * 1000) / status.elapsedMs) : 0;
      this.logger.log(`preload ok id=${song.id} bytes=${song.size} mb=${(song.size / 1048576).toFixed(1)} took=${status.elapsedMs}ms avg=${Math.round(status.rateBps / 1024)}KB/s`);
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
        status.state = 'cancelled';
        this.logger.log(`preload aborted ${song.name}`);
      } else {
        this.recentFailures.set(song.id, Date.now());
        status.state = 'failed'; status.error = err?.message || 'preload failed';
        if (err && err.resetRequired) {
          try { fs.rmSync(part, { force: true }); fs.rmSync(metaPath, { force: true }); } catch { /* ignore */ }
          this.logger.log(`preload reset partial ${song.id} reason=${err.message}`);
        }
        this.logger.log(`preload fail ${song.name} ${err && err.message}`);
      }
      status.updatedAt = Date.now(); status.elapsedMs = Date.now() - startedAt;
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
    this.queue = this.queue.filter((item) => item !== id);
    this.queued.delete(id);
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
      fs.rmSync(`${this.store.autoPartPath(id)}.meta.json`, { force: true });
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
