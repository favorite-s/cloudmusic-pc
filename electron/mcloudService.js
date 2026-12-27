/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 移动云盘账号服务：授权校验、递归扫描（只音频白名单）、取链、无损整理。
 * 所有入口从加密 vault 读取授权；日志只记录数量、耗时与脱敏 id，不记 Authorization/URL。
 */
import path from 'node:path';
import {
  isMcloudAuthError,
  isMcloudMusicName,
  mcloudOwnerKey,
  mcloudPhoneFromAuth,
  maskMcloudPhone,
  MCLOUD_REFERER,
} from './mcloudClient.js';

const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const foldName = (name) => String(name || '').trim().toLowerCase();

function splitExt(name) {
  const at = name.lastIndexOf('.');
  if (at <= 0) return [name, ''];
  return [name.slice(0, at), name.slice(at)];
}

/** 纯函数：为冲突文件名选第一个可用的 “基础名 (n).扩展名”，不改已有文件。 */
export function nextAvailableMcloudName(name, taken) {
  const raw = String(name || '').trim() || 'audio';
  if (!taken || !taken.has(foldName(raw))) return raw;
  const [base, ext] = splitExt(raw);
  for (let n = 2; n <= 9999; n += 1) {
    const candidate = `${base} (${n})${ext}`;
    if (!taken.has(foldName(candidate))) return candidate;
  }
  return `${base} (${Date.now()})${ext}`;
}

export class McloudService {
  constructor({ client, vault, logger, store, onAuthCleared, sleep = sleepReal }) {
    this.client = client;
    this.vault = vault;
    this.logger = logger || { log() {} };
    this.store = store;
    this.onAuthCleared = typeof onAuthCleared === 'function' ? onAuthCleared : () => {};
    this.sleep = sleep;
    this.resolved = new Map();
    this.generation = 0;
    this.runningScan = false;
  }

  getAuth() {
    return this.vault.load();
  }

  hasAuth() {
    return Boolean(this.getAuth());
  }

  owner() {
    return mcloudOwnerKey(this.getAuth());
  }

  accountLabel() {
    return maskMcloudPhone(mcloudPhoneFromAuth(this.getAuth()));
  }

  /** 真正退出/授权失效：清内存链缓存、密文凭据，并通知主进程只清移动网页分区会话。 */
  clearAuth(reason = 'logout') {
    this.generation += 1;
    this.resolved.clear();
    this.vault.clear();
    try {
      this.onAuthCleared(reason);
    } catch {
      /* ignore */
    }
  }

  invalidateIfAuthError(err) {
    if (!isMcloudAuthError(err)) return false;
    this.clearAuth('expired');
    return true;
  }

  async validate(auth = this.getAuth()) {
    const result = await this.client.validateAuth(auth);
    if (!result.ok && result.authRequired) this.clearAuth('invalid');
    return result;
  }

  /** 只解析 mc:<fileId>；local:*、URL、天翼 id 明确拒绝，绝不交给移动 API。 */
  async resolveSong(songId, { force = false, signal } = {}) {
    const id = String(songId || '');
    if (!id.startsWith('mc:')) throw new Error('不是移动云盘文件');
    const fileId = id.slice(3);
    if (!fileId || /^local:|:\/\//i.test(fileId)) throw new Error('无效的移动云盘文件 id');
    const cached = this.resolved.get(fileId);
    if (!force && cached && cached.expiresAt > Date.now()) return cached.url;
    const auth = this.getAuth();
    if (!auth) {
      const err = new Error('移动云盘登录已失效，请重新登录');
      err.authRequired = true;
      throw err;
    }
    const gen = this.generation;
    try {
      const url = await this.client.getDownloadUrl(auth, fileId, { signal });
      if (!/^https?:\/\//i.test(url)) throw new Error('移动云盘没有返回有效下载地址');
      if (gen === this.generation) this.resolved.set(fileId, { url, expiresAt: Date.now() + 3 * 60 * 1000 });
      return url;
    } catch (err) {
      if (isMcloudAuthError(err)) this.clearAuth('expired');
      throw err;
    }
  }

  /** 全盘 BFS 扫描：最多 600 目录 / 5000 首 / 500 页；只收音频白名单，.mp4 明确排除。 */
  async scan({ onBatch, onProgress, onDone } = {}) {
    if (this.runningScan) throw new Error('正在扫描中');
    const auth = this.getAuth();
    if (!auth) throw new Error('请先登录移动云盘');
    this.runningScan = true;
    this.generation += 1;
    const gen = this.generation;
    const startedAt = Date.now();
    const found = new Map();
    const seenFolders = new Set(['/']);
    const seenCursors = new Set();
    const queue = [{ parentId: '/', cursor: '' }];
    let pages = 0;
    let errors = 0;
    let firstError = null;
    let authFailed = false;
    const emit = (payload) => {
      try { onProgress?.(payload); } catch { /* ignore */ }
    };
    this.logger.log('mcloud main scan start');
    this.store.beginScanLive();
    emit({ running: true, found: 0, folders: 1, pages: 0, phase: 'start' });
    try {
      while (queue.length > 0 && pages < 500 && seenFolders.size <= 600 && found.size < 5000) {
        if (gen !== this.generation) break;
        const task = queue.shift();
        let page;
        try {
          page = await this.client.listFiles(auth, task.parentId, task.cursor);
        } catch (err) {
          errors += 1;
          firstError ||= err;
          if (isMcloudAuthError(err)) {
            authFailed = true;
            this.clearAuth('expired');
            break;
          }
          this.logger.log(`mcloud scan page fail parent=${task.parentId} ${err instanceof Error ? err.message : 'error'}`);
          continue;
        }
        pages += 1;
        const batch = [];
        for (const item of page.items) {
          if (!item || !item.id) continue;
          if (item.folder) {
            if (seenFolders.size < 600 && !seenFolders.has(item.id)) {
              seenFolders.add(item.id);
              queue.push({ parentId: item.id, cursor: '' });
            }
            continue;
          }
          if (!isMcloudMusicName(item.name)) continue;
          const id = `mc:${item.id}`;
          if (this.store.containsDeleted(id, item.name, item.size)) continue;
          const song = { id, name: item.name, size: item.size };
          this.store.applyNameFix(song);
          if (!found.has(id) && found.size < 5000) {
            found.set(id, song);
            batch.push({ ...song });
          }
        }
        if (batch.length > 0) {
          this.store.addLiveSongs(batch);
          try { onBatch?.(batch); } catch { /* ignore */ }
        }
        emit({ running: true, found: found.size, folders: seenFolders.size, pages, phase: 'scanning' });
        if (page.nextCursor) {
          const cursorKey = `${task.parentId}\u0000${page.nextCursor}`;
          if (!seenCursors.has(cursorKey) && pages < 500) {
            seenCursors.add(cursorKey);
            queue.unshift({ parentId: task.parentId, cursor: page.nextCursor });
          }
        }
      }
      if (authFailed) throw firstError || new Error('移动云盘登录已失效，请重新登录');
      const songs = [...found.values()];
      if (errors === 0) this.store.setLibrary(songs);
      else if (songs.length > 0) {
        // 部分页失败：保留旧库中本次没看到的条目，不因瞬时失败清掉用户曲库。
        const seen = new Set(songs.map((song) => song.id));
        for (const old of this.store.getLibrary()) {
          if (String(old.id).startsWith('mc:') && !seen.has(old.id)) {
            songs.push(old);
            seen.add(old.id);
          }
        }
        this.store.setLibrary(songs);
      }
      this.store.clearLiveSongs();
      const took = Date.now() - startedAt;
      const result = { cancelled: false, songs: this.store.getLibrary(), count: this.store.getLibrary().length, errors, partial: errors > 0, took };
      this.logger.log(`mcloud main scan done audio=${found.size} folders=${seenFolders.size} pages=${pages} errors=${errors} took=${took}ms`);
      emit({ running: false, found: result.count, folders: seenFolders.size, pages, phase: 'done' });
      try { onDone?.(result); } catch { /* ignore */ }
      return result;
    } catch (err) {
      this.store.clearLiveSongs();
      emit({ running: false, found: found.size, folders: seenFolders.size, pages, phase: 'error' });
      throw err;
    } finally {
      this.runningScan = false;
    }
  }

  /**
   * 移动整理：仅同盘把本账号曲库中 mc: 歌曲无损移动到根 /云盘音乐。
   * 不删除、不覆盖；冲突先改 (2)/(3)…；fileId 稳定；改名后立即写回本机库。
   * 完成后重列目标目录，索引延迟最多 8 轮退避核验。
   */
  async organize({ signal, maxVerifyAttempts = 8 } = {}) {
    const auth = this.getAuth();
    if (!auth) throw new Error('请先登录移动云盘');
    const songs = this.store.getLibrary().filter((song) => String(song.id || '').startsWith('mc:'));
    if (songs.length === 0) return { ok: true, total: 0, already: 0, moved: 0, renamed: 0, took: 0 };
    const startedAt = Date.now();
    const folderId = await this.client.ensureMusicFolder(auth, { signal });
    const initial = await this.client.listAllItems(auth, folderId, { signal });
    const targetIds = new Set(initial.filter((it) => !it.folder).map((it) => it.id));
    const taken = new Set(initial.filter((it) => !it.folder).map((it) => foldName(it.name)));
    let already = 0;
    let moved = 0;
    let renamed = 0;
    const pending = [];
    for (const song of songs) {
      const fid = String(song.id).slice(3);
      if (targetIds.has(fid)) {
        already += 1;
        continue;
      }
      let targetName = String(song.name || '').trim() || `${fid}.audio`;
      if (taken.has(foldName(targetName))) {
        const next = nextAvailableMcloudName(targetName, taken);
        this.logger.log(`mcloud organize rename id=${fid.slice(0, 10)} oldLen=${targetName.length} newLen=${next.length}`);
        await this.client.renameFile(auth, fid, next, { signal });
        targetName = next;
        renamed += 1;
        song.name = next;
        song.title = undefined;
        song.artist = undefined;
        // 改名已在云端生效，立即原子写回本机库，后续移动/核验失败重试也不会丢失新名字。
        try { this.store.addUploadedSong(song); } catch { /* 下次扫描/重试仍可恢复 */ }
      }
      await this.client.moveFiles(auth, [fid], folderId, { signal });
      taken.add(foldName(targetName));
      targetIds.add(fid);
      moved += 1;
      pending.push({ fid, name: targetName });
      this.logger.log(`mcloud organize moved id=${fid.slice(0, 10)} bytes=${Number(song.size) || 0}`);
    }
    if (pending.length > 0) {
      let missing = pending;
      for (let attempt = 0; attempt < Math.max(1, maxVerifyAttempts); attempt += 1) {
        const now = await this.client.listAllItems(auth, folderId, { signal });
        const visible = new Set(now.filter((it) => !it.folder).map((it) => it.id));
        missing = pending.filter((p) => !visible.has(p.fid));
        if (missing.length === 0) break;
        this.logger.log(`mcloud organize verify pending=${missing.length} attempt=${attempt + 1}`);
        if (attempt < maxVerifyAttempts - 1) await this.sleep(500 + 300 * attempt);
      }
      if (missing.length > 0) {
        const names = missing.slice(0, 3).map((m) => m.name).join('、');
        throw new Error(`移动云盘整理后核验未通过：${missing.length} 首暂未在 /云盘音乐 可见（${names}）；文件未删除，可稍后重试`);
      }
    }
    const took = Date.now() - startedAt;
    this.logger.log(`mcloud organize done total=${songs.length} already=${already} moved=${moved} renamed=${renamed} took=${took}ms`);
    return { ok: true, total: songs.length, already, moved, renamed, took };
  }
}

export const MCLOUD_DOWNLOAD_REFERER = MCLOUD_REFERER;
export const mcloudBaseName = (p) => path.basename(String(p || ''));
