/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  baseName,
  isAudioName,
  isNonMusic,
} from '../shared/naming.js';
import { CloudError } from './cloud.js';

const PAGE_SIZE = 60;
const MAX_IN_FLIGHT = 6;
const MIN_SONG = 2 * 1024 * 1024;
const MAX_SONG = 150 * 1024 * 1024;
const ROOT_FOLDER = '-11';

function itemId(item) {
  const value = item && (item.id != null ? item.id : item.fileId);
  return value == null ? '' : String(value);
}

function isFolderItem(item) {
  const value = item && item.isFolder;
  return value === true || value === 1 || value === '1' || value === 'true';
}

function addedAtOf(item, fallback) {
  const raw = item && item.createDate;
  if (typeof raw === 'string' && raw) {
    const time = new Date(raw.replace(' ', 'T')).getTime();
    if (Number.isFinite(time)) return time;
  }
  return fallback;
}

/**
 * 全盘扫描。边扫边报，完成后一次性落盘。
 * 与 Android 9.9.6+ 一致：每页 60、并发请求、按文件夹递归、按 id 去重，过滤 <2MB / >150MB。
 * 不再按文件字节大小全局去重（以前会把同大小的不同歌曲误删；手机端 9.9.6 已修，PC 本轮对齐）。
 */
export class Scanner {
  constructor({ store, cloud, logger, onBatch, onProgress, onDone }) {
    this.store = store;
    this.cloud = cloud;
    this.logger = logger;
    this.onBatch = onBatch || (() => {});
    this.onProgress = onProgress || (() => {});
    this.onDone = onDone || (() => {});
    this.running = false;
    this.aborted = false;
    this.runToken = 0;
  }

  cancel() {
    if (!this.running) return;
    this.aborted = true;
    this.logger.log('scan cancel requested');
  }

  async scan() {
    if (this.running) throw new Error('正在扫描中');
    this.running = true;
    this.aborted = false;
    this.runToken += 1;
    const token = this.runToken;
    const startedAt = Date.now();
    const found = new Map();
    const seenFolders = new Set([ROOT_FOLDER]);
    const queue = [{ folderId: ROOT_FOLDER, page: 1 }];
    const seenFolderPages = new Set();
    let inFlight = 0;
    let pages = 0;
    let errors = 0;
    let firstError = null;
    let authFailure = false;
    let lastProgressAt = 0;
    const fallbackTime = Date.now();

    this.logger.log('scan start');
    this.store.beginScanLive();
    this.onProgress({ running: true, found: 0, folders: 1, pages: 0, phase: 'start' });

    const emitProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastProgressAt < 180) return;
      lastProgressAt = now;
      this.onProgress({
        running: true,
        found: found.size,
        folders: seenFolders.size,
        pages,
        phase: 'scanning',
      });
    };

    await new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        resolve();
      };

      const pump = () => {
        if (this.aborted) {
          if (inFlight === 0) finish();
          return;
        }
        while (inFlight < MAX_IN_FLIGHT && queue.length > 0) {
          const task = queue.shift();
          inFlight += 1;
          processTask(task).finally(() => {
            inFlight -= 1;
            pump();
          });
        }
        if (inFlight === 0 && (queue.length === 0 || this.aborted)) finish();
      };

      const enqueuePage = (folderId, page) => {
        const key = `${folderId}:${page}`;
        if (seenFolderPages.has(key)) return;
        seenFolderPages.add(key);
        queue.push({ folderId, page });
      };

      const addFolder = (folderId) => {
        if (!folderId) return;
        if (seenFolders.has(folderId)) return;
        seenFolders.add(folderId);
        enqueuePage(folderId, 1);
        emitProgress();
      };

      const processTask = async ({ folderId, page }) => {
        if (this.aborted || token !== this.runToken) return;
        const pageStart = Date.now();
        let data = null;
        let lastErr = null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            data = await this.cloud.listFolder(folderId, page);
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (err instanceof CloudError && err.authRequired) break;
            if (attempt === 0) await new Promise((r) => setTimeout(r, 260));
          }
        }
        if (this.aborted || token !== this.runToken) return;
        if (!data) {
          errors += 1;
          if (!firstError) firstError = lastErr || new Error('扫描失败');
          if (lastErr instanceof CloudError && lastErr.authRequired) {
            authFailure = true;
            this.aborted = true;
          }
          this.logger.log(
            `scanPage fail f=${folderId} p=${page} ${lastErr && lastErr.message}`,
          );
          return;
        }

        const files = data.files;
        const folders = data.folders;
        const batch = [];
        for (const folder of folders) {
          if (!folder) continue;
          addFolder(itemId(folder));
        }
        for (const item of files) {
          if (!item) continue;
          const id = itemId(item);
          if (isFolderItem(item)) {
            addFolder(id);
            continue;
          }
          const name = item.name || item.fileName || '';
          if (!id || !name) continue;
          if (!isAudioName(name)) continue;
          const size = Number(item.size) || 0;
          if (size < MIN_SONG || size > MAX_SONG) continue;
          if (this.store.containsDeleted(id, name, size)) continue;
          const song = { id, name, size, addedAt: addedAtOf(item, fallbackTime) };
          this.store.applyNameFix(song);
          found.set(id, song);
          batch.push({ ...song });
        }
        if (batch.length > 0) {
          this.store.addLiveSongs(batch);
          this.onBatch(batch);
        }

        pages += 1;
        const totalItems = files.length + folders.length;
        const count = data.count;
        const pageDone = totalItems < PAGE_SIZE || (count >= 0 && page * PAGE_SIZE >= count);
        if (!pageDone && page < 500) enqueuePage(folderId, page + 1);

        const cost = Date.now() - pageStart;
        this.logger.verbose(
          `scanPage f=${folderId} p=${page} items=${totalItems} files=${files.length} dirs=${folders.length} total=${found.size} q=${queue.length} inflight=${inFlight} cost=${cost}ms${cost > 80 ? ' SLOW' : ''}`,
        );
        emitProgress();
      };

      pump();
    });

    this.running = false;
    const cancelled = this.aborted;
    const took = Date.now() - startedAt;
    this.logger.log(
      `scan done found=${found.size} pages=${pages} dirs=${seenFolders.size} errors=${errors} took=${took}ms${cancelled ? ' cancelled' : ''}`,
    );

    if (authFailure) {
      this.store.clearLiveSongs();
      this.onProgress({ running: false, found: found.size, folders: seenFolders.size, pages, phase: 'error' });
      throw firstError || new CloudError('登录已过期，请重新登录', { authRequired: true });
    }
    if (cancelled) {
      this.store.clearLiveSongs();
      this.onProgress({ running: false, found: found.size, folders: seenFolders.size, pages, phase: 'cancelled' });
      return { cancelled: true, songs: this.store.getLibrary(), count: 0 };
    }
    if (firstError && found.size === 0) {
      this.store.clearLiveSongs();
      this.onProgress({ running: false, found: 0, folders: seenFolders.size, pages, phase: 'error' });
      throw firstError;
    }
    if (found.size === 0 && this.store.library.length > 0) {
      // 扫描异常（比如登录失效/接口改动）时不要把旧曲库清空。
      if (firstError && firstError instanceof CloudError && firstError.authRequired) {
        this.store.clearLiveSongs();
        this.onProgress({ running: false, found: 0, folders: seenFolders.size, pages, phase: 'error' });
        throw firstError;
      }
      this.store.clearLiveSongs();
      this.onProgress({ running: false, found: 0, folders: seenFolders.size, pages, phase: 'done' });
      return {
        cancelled: false,
        empty: true,
        songs: this.store.getLibrary(),
        count: 0,
        errors,
        took,
        message: firstError ? `扫描失败：${firstError.message}` : '未在云盘找到符合条件的音乐文件',
      };
    }

    let songs = [...found.values()];
    if (errors > 0) {
      // 部分页失败：不能拿不完整扫描结果整体替换旧曲库（失败页里的歌会凭空丢失）。
      // 以本次成功扫到的为准，并保留旧曲库中本次没见到的条目；删除墓碑仍过滤。
      const seen = new Set(songs.map((song) => String(song.id)));
      for (const old of this.store.getLibrary()) {
        if (seen.has(String(old.id))) continue;
        if (this.store.containsDeleted(old.id, old.name, old.size)) continue;
        songs.push(old);
        seen.add(String(old.id));
      }
      this.store.setLibrary(songs);
    } else if (songs.length > 0) {
      this.store.setLibrary(songs);
    }
    this.store.clearLiveSongs();
    const result = {
      cancelled: false,
      songs: this.store.getLibrary(),
      count: songs.length,
      errors,
      partial: errors > 0,
      took,
      ...(errors > 0
        ? { message: `扫描有 ${errors} 页失败，已保留旧曲库中未扫到的歌曲；可稍后重试补全` }
        : {}),
    };
    this.onProgress({ running: false, found: songs.length, folders: seenFolders.size, pages, phase: 'done' });
    this.onDone(result);
    return result;
  }
}
