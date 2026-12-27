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
import { displayInfo, extOf, safeFileName } from '../shared/naming.js';

function abortError() {
  const err = new Error('已取消');
  err.name = 'AbortError';
  return err;
}

async function moveFileCrossDevice(src, dst) {
  try {
    await fsp.rename(src, dst);
  } catch (err) {
    if (!err || err.code !== 'EXDEV') throw err;
    await fsp.cp(src, dst, { recursive: false, errorOnExist: true, force: false });
    await fsp.rm(src, { force: true });
  }
}

/**
 * 手动下载：.part + Range 续传 + 403 自动刷新直链 + 暂停/继续/取消。
 * 完成后的文件保存在 data/download 下，使用「歌名 - 歌手.ext」这样的可读文件名。
 */
export class DownloadManager {
  constructor({ store, cloud, logger, emit, emitFiles, onDownloaded }) {
    this.store = store;
    this.cloud = cloud;
    this.logger = logger;
    this.emit = emit || (() => {});
    this.emitFiles = emitFiles || (() => {});
    this.onDownloaded = onDownloaded || null;
    this.jobs = new Map();
    this.emitTimer = null;
    this.indexPath = this.store.pathOf('downloads-index.json');
    this.index = this.#loadIndex();
    this.#recoverParts();
  }

  #loadIndex() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.indexPath, 'utf8'));
      if (!raw || typeof raw !== 'object') return {};
      const out = {};
      for (const [id, entry] of Object.entries(raw)) {
        if (!entry || typeof entry.file !== 'string') continue;
        const file = path.join(this.store.dirs.download, path.basename(entry.file));
        if (!fs.existsSync(file)) continue;
        out[id] = { ...entry, file: path.basename(entry.file) };
        try {
          fs.rmSync(this.store.downloadPartPath(id), { force: true });
        } catch {
          /* ignore */
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  #saveIndex() {
    try {
      const tmp = `${this.indexPath}.tmp-${process.pid}-${Date.now()}`;
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeFileSync(fd, JSON.stringify(this.index), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, this.indexPath);
      return true;
    } catch (err) {
      this.logger.log(`download index save fail ${err.message}`);
      return false;
    }
  }

  #metaPath(id) {
    return `${this.store.downloadPartPath(id)}.meta.json`;
  }

  #readMeta(id) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.#metaPath(id), 'utf8'));
      if (!raw || raw.v !== 1 || raw.songId !== String(id) || !Number.isFinite(Number(raw.total)) || !raw.validator?.kind || !raw.validator?.value) return null;
      return raw;
    } catch {
      return null;
    }
  }

  #writeMeta(id, { total, validator }) {
    const file = this.#metaPath(id);
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const fd = fs.openSync(tmp, 'w');
      try {
        fs.writeFileSync(fd, JSON.stringify({ v: 1, songId: String(id), total: Number(total), validator }), 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      this.logger.log(`download meta save fail ${err.message}`);
    }
  }

  #discardPart(id) {
    try { fs.rmSync(this.store.downloadPartPath(id), { force: true }); } catch { /* ignore */ }
    try { fs.rmSync(this.#metaPath(id), { force: true }); } catch { /* ignore */ }
  }

  #recoverParts() {
    let names = [];
    try {
      names = fs.readdirSync(this.store.dirs.download);
    } catch {
      return;
    }
    for (const name of names) {
      if (!name.endsWith('.part')) continue;
      const id = name.slice(0, -'.part'.length);
      if (this.index[id]) continue;
      const song = this.store.getSong(id);
      if (!song) continue;
      let bytes = 0;
      try {
        bytes = fs.statSync(path.join(this.store.dirs.download, name)).size;
      } catch {
        continue;
      }
      if (bytes <= 0 || bytes > song.size) continue;
      this.jobs.set(id, {
        songId: id,
        song,
        title: displayInfo(song, true).displayTitle,
        state: 'paused',
        bytes,
        total: song.size,
        error: null,
        controller: null,
        pauseRequested: false,
        cancelRequested: false,
        promise: null,
        lastEmitAt: 0,
      });
    }
  }

  downloadedIds() {
    return Object.keys(this.index).filter((id) => this.getDownloadedFileById(id));
  }

  /** 下载歌曲元数据（设备级、独立于当前账号云盘曲库），供「本地音乐 / 已下载」在换号/退出后展示。 */
  localSongs() {
    const out = [];
    for (const id of this.downloadedIds()) {
      const entry = this.index[id];
      if (!entry) continue;
      out.push({
        id: String(id),
        name: String(entry.name || ''),
        size: Number(entry.size) || 0,
        completedAt: Number(entry.completedAt) || 0,
        ...(entry.artist ? { artist: String(entry.artist) } : {}),
        ...(entry.title ? { title: String(entry.title) } : {}),
      });
    }
    return out;
  }

  getDownloadedSong(id) {
    const sid = String(id || '');
    const entry = this.index[sid];
    if (!entry || !this.getDownloadedFileById(sid)) return null;
    return {
      id: sid,
      name: String(entry.name || ''),
      size: Number(entry.size) || 0,
      ...(entry.artist ? { artist: String(entry.artist) } : {}),
      ...(entry.title ? { title: String(entry.title) } : {}),
    };
  }

  getDownloadedFileById(id) {
    const entry = this.index[String(id)];
    if (!entry) return null;
    const file = path.join(this.store.dirs.download, entry.file);
    try {
      if (!fs.existsSync(file)) return null;
      const size = fs.statSync(file).size;
      // 完成品必须与索引登记大小一致；半截/被截断文件绝不当成已下载。
      if (size <= 0 || (Number(entry.size) > 0 && size !== Number(entry.size))) return null;
      return file;
    } catch {
      return null;
    }
  }

  getDownloadedFile(song) {
    if (!song) return null;
    return this.getDownloadedFileById(song.id);
  }

  #sanitize(job) {
    return {
      songId: job.songId,
      title: job.title,
      state: job.state,
      bytes: job.bytes,
      total: job.total,
      error: job.error || null,
    };
  }

  listJobs() {
    const out = {};
    for (const [id, job] of this.jobs) out[id] = this.#sanitize(job);
    return out;
  }

  getJob(id) {
    const job = this.jobs.get(String(id));
    return job ? this.#sanitize(job) : null;
  }

  #emitNow() {
    if (this.emitTimer) {
      clearTimeout(this.emitTimer);
      this.emitTimer = null;
    }
    this.emit(this.listJobs());
  }

  #emitSoon(force = false) {
    if (force) {
      this.#emitNow();
      return;
    }
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emit(this.listJobs());
    }, 180);
  }

  #newJob(song) {
    let bytes = 0;
    let validator = null;
    const part = this.store.downloadPartPath(song);
    try {
      if (fs.existsSync(part)) {
        bytes = fs.statSync(part).size;
        const meta = this.#readMeta(song.id);
        // 旧残片必须有同一首歌/总长/ETag(或 Last-Modified) 的绑定元数据才能续传。
        if (!meta || Number(meta.total) !== Number(song.size) || bytes > song.size) {
          this.#discardPart(song.id);
          bytes = 0;
        } else {
          validator = meta.validator;
        }
      }
    } catch {
      this.#discardPart(song.id);
      bytes = 0;
      validator = null;
    }
    return {
      songId: song.id,
      song,
      title: displayInfo(song, true).displayTitle,
      state: 'downloading',
      bytes,
      total: song.size,
      error: null,
      controller: null,
      pauseRequested: false,
      cancelRequested: false,
      promise: null,
      lastEmitAt: 0,
      validator,
      restartCount: 0,
    };
  }

  #begin(job) {
    if (job.promise) return;
    job.state = 'downloading';
    job.error = null;
    job.pauseRequested = false;
    job.cancelRequested = false;
    job.controller = new AbortController();
    const promise = this.#run(job);
    job.promise = promise;
    promise.finally(() => {
      if (job.promise === promise) job.promise = null;
    });
  }

  start(songId) {
    const id = String(songId);
    const song = this.store.getSong(id);
    if (!song) throw new Error('歌曲不在曲库中');
    if (this.getDownloadedFile(song)) {
      this.#emitNow();
      return null;
    }
    let job = this.jobs.get(id);
    let created = false;
    if (!job) {
      job = this.#newJob(song);
      this.jobs.set(id, job);
      created = true;
      this.#emitSoon(true);
    }
    if (created) {
      this.logger.log(`download start ${song.name}`);
      this.#begin(job);
      return this.#sanitize(job);
    }
    if (job.state === 'downloading') return this.#sanitize(job);
    if (job.state === 'paused' || job.state === 'failed') {
      // 暂停/失败后重新开始，从 .part 现有长度续传。
      try {
        const part = this.store.downloadPartPath(song);
        job.bytes = fs.existsSync(part) ? fs.statSync(part).size : 0;
        const meta = job.bytes > 0 ? this.#readMeta(id) : null;
        if (job.bytes > job.total || (job.bytes > 0 && (!meta || Number(meta.total) !== Number(job.total) || !meta.validator))) {
          this.#discardPart(id);
          job.bytes = 0;
          job.validator = null;
        } else {
          job.validator = meta?.validator || null;
        }
      } catch {
        this.#discardPart(id);
        job.bytes = 0;
        job.validator = null;
      }
      job.song = song;
      job.total = song.size;
      job.title = displayInfo(song, true).displayTitle;
      this.logger.log(`download ${job.state === 'paused' ? 'resume' : 'retry'} ${song.name}`);
      this.#begin(job);
      this.#emitSoon(true);
    }
    return this.#sanitize(job);
  }

  resume(songId) {
    return this.start(songId);
  }

  pause(songId) {
    const job = this.jobs.get(String(songId));
    if (!job || job.state !== 'downloading') return this.getJob(songId);
    job.pauseRequested = true;
    try {
      job.controller?.abort();
    } catch {
      /* ignore */
    }
    this.logger.log(`download pause ${job.song && job.song.name}`);
    return this.#sanitize(job);
  }

  async cancel(songId) {
    const id = String(songId);
    const job = this.jobs.get(id);
    if (!job) return;
    job.cancelRequested = true;
    try {
      job.controller?.abort();
    } catch {
      /* ignore */
    }
    if (job.promise) {
      try {
        await job.promise;
      } catch {
        /* ignore */
      }
    }
    // promise 的 catch 分支会清理；这里兜底。
    if (this.jobs.get(id) === job) {
      this.jobs.delete(id);
      this.#discardPart(id);
      this.#emitNow();
    }
  }

  async #prepare(job) {
    const url = await this.cloud.resolveSong(job.songId, { force: false });
    const cookie = await this.cloud.getCookieHeader();
    return { url, cookie };
  }

  async #run(job) {
    const song = job.song;
    const part = this.store.downloadPartPath(song);
    let fh = null;
    try {
      const { url, cookie } = await this.#prepare(job);
      if (job.cancelRequested || job.pauseRequested) throw abortError();
      fh = await fsp.open(part, 'a');
      if (job.bytes >= job.total) {
        await fh.close();
        fh = null;
        await this.#finalize(job);
        return;
      }
      await pumpRange({
        cloud: this.cloud,
        songId: job.songId,
        url,
        cookie,
        totalSize: job.total,
        start: job.bytes,
        end: job.total - 1,
        purpose: 'download',
        concurrency: 3,
        logger: this.logger,
        signal: job.controller.signal,
        validatorState: {
          guard: new EntityGuard(job.total, job.validator),
          onChange: (validator, total) => {
            job.validator = validator;
            this.#writeMeta(job.songId, { total, validator });
          },
        },
        onChunk: async (chunk) => {
          if (job.cancelRequested || job.pauseRequested) throw abortError();
          await fh.write(chunk);
          job.bytes += chunk.length;
          const now = Date.now();
          if (now - job.lastEmitAt > 200 || job.bytes >= job.total) {
            job.lastEmitAt = now;
            this.#emitSoon();
          }
        },
      });
      if (fh) {
        // 完整落盘先 fsync，再关句柄；随后校验真实大小，未达元数据总长绝不进入完成态。
        await fh.sync();
        await fh.close();
        fh = null;
      }
      if (job.cancelRequested || job.pauseRequested) throw abortError();
      const partSize = fs.existsSync(part) ? fs.statSync(part).size : 0;
      if (partSize !== Number(job.total) || partSize <= 0) throw Object.assign(new Error(`下载长度不完整（${partSize}/${job.total}）`), { resetRequired: true });
      await this.#finalize(job);
    } catch (err) {
      if (fh) {
        try {
          await fh.close();
        } catch {
          /* ignore */
        }
      }
      try {
        if (fs.existsSync(part)) job.bytes = fs.statSync(part).size;
      } catch {
        /* ignore */
      }
      job.controller = null;
      if (job.cancelRequested) {
        this.jobs.delete(job.songId);
        this.#discardPart(job.songId);
        this.logger.log(`download cancel ${song.name}`);
        this.#emitNow();
        return;
      }
      if (job.pauseRequested || (err && err.name === 'AbortError')) {
        job.pauseRequested = false;
        job.state = 'paused';
        job.error = null;
        job.lastEmitAt = 0;
        this.#emitNow();
        return;
      }
      if (err && err.resetRequired && job.restartCount < 1 && !job.cancelRequested) {
        // 远端实体变化/范围错位：丢弃旧残片与 validator，整代从 0 重新下载一次。
        this.#discardPart(song.id);
        job.bytes = 0;
        job.validator = null;
        job.restartCount += 1;
        job.lastEmitAt = 0;
        this.logger.log(`download restart from zero ${song.name} reason=${err.message}`);
        const jobRef = job;
        setTimeout(() => {
          if (this.jobs.get(song.id) !== jobRef || jobRef.cancelRequested || jobRef.pauseRequested) return;
          try { this.#begin(jobRef); } catch { /* next retry */ }
        }, 60);
        return;
      }
      job.state = 'failed';
      job.error = err && err.authRequired ? '登录已过期，请重新登录' : (err && err.message) || '下载失败';
      job.lastEmitAt = 0;
      this.logger.log(`download fail ${song.name} ${job.error}`);
      this.#emitNow();
    }
  }

  async #finalize(job) {
    const song = job.song;
    if (job.cancelRequested) throw abortError();
    const part = this.store.downloadPartPath(song);
    let partSize = 0;
    try { partSize = fs.statSync(part).size; } catch { /* ignore */ }
    if (partSize <= 0 || partSize !== Number(job.total)) throw new Error(`下载完成校验失败（${partSize}/${job.total}），未记为已下载`);
    const info = displayInfo(song, true);
    const ext = extOf(song.name) || 'audio';
    const artist = info.artist === '未知歌手' ? '' : info.artist;
    const base = safeFileName(artist ? `${info.title} - ${artist}` : info.title, `song-${song.id}`);
    let dest = path.join(this.store.dirs.download, `${base}.${ext}`);
    if (fs.existsSync(dest)) {
      dest = path.join(this.store.dirs.download, `${base} (${String(song.id).slice(-6)}).${ext}`);
    }
    if (fs.existsSync(dest)) {
      dest = path.join(this.store.dirs.download, `${base} (${Date.now()}).${ext}`);
    }
    await fsp.rename(part, dest);
    if (job.cancelRequested) {
      // rename 期间收到取消：撤销已完成的改名，不留下“取消后复活”的成品。
      try { await fsp.rm(dest, { force: true }); } catch { /* ignore */ }
      throw abortError();
    }
    this.index[song.id] = {
      file: path.basename(dest),
      name: song.name,
      size: job.total,
      completedAt: Date.now(),
      artist: info.artist === '未知歌手' ? '' : info.artist,
      title: info.title || '',
    };
    if (!this.#saveIndex()) {
      try { await fsp.rm(dest, { force: true }); } catch { /* ignore */ }
      throw new Error('下载索引保存失败，未记为已下载');
    }
    try { fs.rmSync(this.#metaPath(song.id), { force: true }); } catch { /* ignore */ }
    this.jobs.delete(song.id);
    this.logger.log(`download ok ${song.name} ${job.bytes}/${job.total}`);
    this.#emitNow();
    this.emitFiles();
    if (this.onDownloaded) {
      try {
        void Promise.resolve(this.onDownloaded(song)).catch((err) => {
          this.logger.log(`download after-hook fail ${err && err.message ? err.message : err}`);
        });
      } catch {
        /* ignore */
      }
    }
  }

  async clearAll() {
    const active = [];
    for (const job of this.jobs.values()) {
      job.cancelRequested = true;
      try {
        job.controller?.abort();
      } catch {
        /* ignore */
      }
      if (job.promise) active.push(job.promise.catch(() => {}));
    }
    await Promise.allSettled(active);
    // 只删除本管理器登记的下载文件与已知任务的 .part，绝不递归清空用户自选目录里的其它文件。
    const targets = new Set();
    for (const entry of Object.values(this.index)) {
      if (entry && entry.file) targets.add(path.join(this.store.dirs.download, path.basename(entry.file)));
    }
    for (const id of this.jobs.keys()) {
      targets.add(this.store.downloadPartPath(id));
    }
    const errors = [];
    for (const file of targets) {
      try {
        if (fs.existsSync(file)) fs.rmSync(file, { force: true });
      } catch (err) {
        errors.push(`${path.basename(file)}: ${err && err.message ? err.message : err}`);
      }
    }
    this.jobs.clear();
    this.index = {};
    this.#saveIndex();
    this.#emitNow();
    this.emitFiles();
    if (errors.length) throw new Error(`部分下载文件删除失败：${errors.slice(0, 3).join('；')}`);
  }

  /** 更改下载目录前调用：暂停所有进行中的任务并等它们释放 .part 文件。 */
  async pauseAll() {
    const pending = [];
    for (const job of this.jobs.values()) {
      if (job.state !== 'downloading') continue;
      job.pauseRequested = true;
      try {
        job.controller?.abort();
      } catch {
        /* ignore */
      }
      if (job.promise) pending.push(job.promise.catch(() => {}));
    }
    await Promise.allSettled(pending);
    this.#emitNow();
  }

  /**
   * 更改下载目录时只迁移本管理器登记的文件与已知任务 .part；
   * 不搬用户放在该目录里的其它文件，也不递归清空目录。
   */
  async moveManagedFiles(destination) {
    const resumeIds = [];
    for (const job of this.jobs.values()) {
      if (job.state === 'downloading') resumeIds.push(job.songId);
    }
    await this.pauseAll();
    const srcDir = this.store.dirs.download;
    const names = new Set();
    for (const entry of Object.values(this.index)) {
      if (entry && entry.file) names.add(path.basename(entry.file));
    }
    for (const id of this.jobs.keys()) names.add(`${this.store.safeId(id)}.part`);
    const plan = [];
    for (const name of names) {
      const src = path.join(srcDir, name);
      if (!fs.existsSync(src)) continue;
      plan.push({ name, src, dst: path.join(destination, name) });
    }
    for (const item of plan) {
      if (fs.existsSync(item.dst)) {
        throw new Error(`目标文件夹已有同名文件：${item.name}，请换一个空文件夹`);
      }
    }
    const moved = [];
    try {
      for (const item of plan) {
        await moveFileCrossDevice(item.src, item.dst);
        moved.push(item);
      }
    } catch (err) {
      for (const item of moved.reverse()) {
        await moveFileCrossDevice(item.dst, item.src).catch(() => {});
      }
      throw err;
    }
    return { moved, resumeIds };
  }

  async rollbackManagedFiles(moved) {
    for (const item of [...(moved || [])].reverse()) {
      try {
        if (fs.existsSync(item.dst)) await moveFileCrossDevice(item.dst, item.src);
      } catch {
        /* 回滚尽力而为 */
      }
    }
  }

  async deleteDownloaded(songId) {
    const id = String(songId);
    const entry = this.index[id];
    if (entry) {
      try {
        fs.rmSync(path.join(this.store.dirs.download, entry.file), { force: true });
      } catch {
        /* ignore */
      }
      delete this.index[id];
      this.#saveIndex();
      try { fs.rmSync(this.#metaPath(id), { force: true }); } catch { /* ignore */ }
      this.emitFiles();
    }
    await this.cancel(id);
  }

  summary() {
    let bytes = 0;
    for (const entry of Object.values(this.index)) {
      const file = path.join(this.store.dirs.download, entry.file);
      try {
        if (fs.existsSync(file)) bytes += fs.statSync(file).size;
      } catch {
        /* ignore */
      }
    }
    return { count: Object.keys(this.index).length, bytes };
  }
}
