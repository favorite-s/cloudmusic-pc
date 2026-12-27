/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 移动云盘收藏同步：同一份“云盘音乐收藏名单-*.json”、同一套 v2 合并/墓碑/歌词合并/buildFavoritesText。
 * 网络只在本地临界区之外等待；每次合并、应用、构建上传 JSON 前后都复核账号 generation 与本地 revision。
 * 不修改 FavoritesSync（天翼）既有的 LyricMerge 同毫秒“本机保留、需补传”契约。
 */
import fsp from 'node:fs/promises';
import {
  buildFavoritesFileName,
  buildFavoritesText,
  favoriteAddedAt,
  favoriteListsEqual,
  favoriteRemovedListsEqual,
  isFavoritesFileName,
  mergeDeletedEvents,
  mergeFavoritesV2,
  mergeLyricSync,
  normalizeFavoriteRemoved,
  normalizeSharedLyricOffsets,
  normalizeSharedLyrics,
  parseFavoritesText,
  parseSharedExtras,
  pickLatestFavoriteFile,
  shouldUploadFavorites,
} from './favoritesSync.js';
import { isMcloudAuthError } from './mcloudClient.js';

function freshState() {
  return { owner: '', dirty: false, syncedOnce: false, revision: 0, lastFile: '', lastSyncAt: 0, lastError: '' };
}
function normalizeState(raw) {
  const state = freshState();
  if (!raw || typeof raw !== 'object') return state;
  state.owner = typeof raw.owner === 'string' ? raw.owner : '';
  state.dirty = Boolean(raw.dirty);
  state.syncedOnce = Boolean(raw.syncedOnce);
  state.revision = Math.max(0, Number(raw.revision) || 0);
  state.lastFile = typeof raw.lastFile === 'string' ? raw.lastFile : '';
  state.lastSyncAt = Number(raw.lastSyncAt) || 0;
  state.lastError = typeof raw.lastError === 'string' ? raw.lastError : '';
  return state;
}
class RetryMergeError extends Error {}

export class McloudFavoritesSync {
  constructor({ store, service, logger, emitStatus, emitFavorites, emitLibraryChanged, emitLyricsChanged, isDeviceLocalSong }) {
    this.store = store;
    this.service = service;
    this.client = service.client;
    this.logger = logger || { log() {} };
    this.emitStatus = emitStatus || (() => {});
    this.emitFavorites = emitFavorites || (() => {});
    this.emitLibraryChanged = emitLibraryChanged || (() => {});
    this.emitLyricsChanged = emitLyricsChanged || (() => {});
    this.isDeviceLocalSong = typeof isDeviceLocalSong === 'function' ? isDeviceLocalSong : () => false;
    this.state = normalizeState(store.getFavoritesSyncState());
    this.running = false;
    this.again = false;
    this.againUserAction = false;
    this.generation = 0;
    this.disposed = false;
    this.scheduleTimer = null;
    this.retryTimer = null;
    this.retryCount = 0;
    this.pendingUserAction = false;
    this.sharedExtras = null;
    this.lastOutcome = this.state.lastError ? 'error' : this.state.dirty ? 'pending' : 'idle';
    this.lastMessage = this.state.lastError || '';
  }

  #log(message) {
    try { this.logger.log(`mcloud fav ${message}`); } catch { /* ignore */ }
  }
  #saveState() {
    try { this.store.setFavoritesSyncState(this.state); } catch (err) { this.#log(`save state fail ${err?.message || err}`); }
  }
  #emitFavorites() {
    try { this.emitFavorites(this.store.getFavorites()); } catch { /* ignore */ }
  }
  status() {
    const state = this.running ? 'syncing' : this.state.lastError ? 'error' : this.state.dirty ? 'pending' : this.lastOutcome || 'idle';
    return {
      state,
      message: this.state.lastError || this.lastMessage || (state === 'idle' ? '登录后可同步移动云盘收藏名单' : '正在同步移动云盘收藏…'),
      dirty: this.state.dirty,
      syncedOnce: this.state.syncedOnce,
      lastFile: this.state.lastFile,
      lastSyncAt: this.state.lastSyncAt,
      lastError: this.state.lastError,
      count: this.store.getFavorites().length,
      revision: this.state.revision,
      updatedAt: Date.now(),
    };
  }
  #emitStatus(extra = {}) {
    try { this.emitStatus({ ...this.status(), ...extra }); } catch { /* ignore */ }
  }
  schedule(delay = 700, { userAction = false } = {}) {
    if (this.disposed) return;
    if (!userAction) this.retryCount = 0;
    this.pendingUserAction ||= Boolean(userAction);
    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    this.scheduleTimer = setTimeout(() => {
      this.scheduleTimer = null;
      const user = this.pendingUserAction;
      this.pendingUserAction = false;
      void this.requestSync({ manual: false, userAction: user });
    }, Math.max(0, Number(delay) || 0));
  }
  noteLocalChange({ userAction = true } = {}) {
    this.state.revision += 1;
    this.state.dirty = true;
    this.state.lastError = '';
    this.lastOutcome = 'pending';
    this.lastMessage = '收藏有改动，等待同步…';
    this.retryCount = 0;
    this.#saveState();
    this.#emitStatus({ state: 'pending', message: this.lastMessage });
    this.schedule(700, { userAction });
  }
  noteLyricChange() {
    this.state.revision += 1;
    this.state.dirty = true;
    this.state.lastError = '';
    this.lastOutcome = 'pending';
    this.lastMessage = '歌词 / 偏移有改动，等待同步…';
    this.retryCount = 0;
    this.#saveState();
    this.#emitStatus({ state: 'pending', message: this.lastMessage });
    this.schedule(700, { userAction: false });
  }
  requestManual() {
    this.retryCount = 0;
    return this.requestSync({ manual: true, userAction: false });
  }
  async requestSync({ manual = false, userAction = false, retry = false } = {}) {
    if (this.disposed) return { ok: false, message: '应用正在退出，未执行同步' };
    if (this.running) {
      this.again = true;
      this.againUserAction ||= Boolean(userAction);
      return { ok: false, queued: true, message: '正在同步，请稍候再试' };
    }
    if (this.scheduleTimer) { clearTimeout(this.scheduleTimer); this.scheduleTimer = null; }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.running = true;
    const gen = this.generation;
    this.#emitStatus({ state: 'syncing', message: '正在同步移动云盘收藏…', manual, userAction });
    let result;
    try {
      let attempts = 0;
      for (;;) {
        attempts += 1;
        try {
          result = await this.#syncOnce(gen);
          break;
        } catch (err) {
          if (err instanceof RetryMergeError && attempts < 3 && gen === this.generation) continue;
          throw err;
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isMcloudAuthError(err)) {
        try { this.service.clearAuth('expired'); } catch { /* ignore */ }
      }
      this.#log(`error ${message}`);
      result = { ok: false, message: `收藏同步失败：${message}` };
    }
    this.running = false;
    if (gen !== this.generation) {
      this.#emitStatus({ state: 'idle', message: '登录后可同步移动云盘收藏' });
      this.#replayAgain();
      return { ok: false, cancelled: true, message: '账号已切换，移动云盘收藏同步已取消' };
    }
    if (result.ok) {
      this.retryCount = 0;
      this.state.lastError = '';
      this.lastOutcome = 'ok';
      this.lastMessage = result.message || '收藏已同步';
      this.#log(`ok ${this.lastMessage}`);
      this.#saveState();
      this.#emitStatus({ state: 'ok', message: this.lastMessage, manual, userAction });
    } else if (result.skipped) {
      this.lastOutcome = 'idle';
      this.lastMessage = result.message || '登录后可同步移动云盘收藏';
      this.#emitStatus({ state: 'idle', message: this.lastMessage, manual, userAction });
    } else {
      this.state.lastError = result.message || '收藏同步失败';
      this.lastOutcome = 'error';
      this.lastMessage = this.state.lastError;
      this.#saveState();
      this.#emitStatus({ state: 'error', message: this.lastMessage, manual, userAction });
      this.#scheduleRetry();
    }
    this.#replayAgain();
    return result;
  }
  #replayAgain() {
    const again = this.again;
    const user = this.againUserAction;
    this.again = false;
    this.againUserAction = false;
    if (again) setTimeout(() => void this.requestSync({ manual: false, userAction: user }), 50);
  }
  #scheduleRetry() {
    if (this.disposed || this.retryTimer || this.retryCount >= 3) return;
    const delay = [15000, 45000, 120000][Math.min(this.retryCount, 2)];
    this.retryCount += 1;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.requestSync({ retry: true }); }, delay);
    this.retryTimer.unref?.();
  }
  #assert(gen, revision = null) {
    if (this.disposed || gen !== this.generation) throw new Error('账号已切换，移动云盘同步已取消');
    if (revision !== null && this.state.revision !== revision) throw new Error('本地收藏/歌词在同步期间有改动，正在重新合并');
  }
  async #listFiles(auth, signal) {
    const all = await this.client.listAllItems(auth, '/', { signal });
    const out = [];
    for (const it of all) {
      if (it.folder || !isFavoritesFileName(it.name)) continue;
      out.push({ id: it.id, name: it.name, size: it.size, lastOpTime: '', legacy: it.name.startsWith('云音乐收藏名单') });
    }
    return out;
  }
  async #downloadText(auth, fileId, signal) {
    const url = await this.client.getDownloadUrl(auth, fileId, { signal });
    const buf = await this.client.downloadBuffer(url, { maxBytes: 2 * 1024 * 1024, signal });
    return buf.toString('utf8');
  }
  #localRows() {
    try {
      const rows = typeof this.store.getAccountLyricSyncRows === 'function' ? this.store.getAccountLyricSyncRows() : null;
      return {
        lyrics: normalizeSharedLyrics(rows?.lyrics).filter((r) => !this.isDeviceLocalSong(r.id)),
        offsets: normalizeSharedLyricOffsets(rows?.offsets).filter((r) => !this.isDeviceLocalSong(r.id)),
      };
    } catch {
      return { lyrics: [], offsets: [] };
    }
  }
  #parseRemote(text) {
    const root = JSON.parse(String(text || ''));
    if (!root || typeof root !== 'object' || !Array.isArray(root.favorites)) throw new Error('云盘最新名单缺少 favorites 数组');
    for (const key of ['lyrics', 'lyricOffsets', 'deleted', 'favoriteRemoved']) {
      if (Object.hasOwn(root, key) && !Array.isArray(root[key])) throw new Error(`云盘最新名单的 ${key} 字段损坏`);
    }
    return root;
  }
  #buildExtras(baseExtras, mergedRemoved, localRows, revision, gen) {
    this.#assert(gen, revision);
    const remoteLyrics = Array.isArray(baseExtras?.lyrics) ? baseExtras.lyrics.filter((r) => r && !this.isDeviceLocalSong(r.id)) : [];
    const remoteOffsets = Array.isArray(baseExtras?.lyricOffsets) ? baseExtras.lyricOffsets.filter((r) => r && !this.isDeviceLocalSong(r.id)) : [];
    const lyrics = mergeLyricSync(localRows.lyrics, localRows.offsets, remoteLyrics, remoteOffsets);
    let deleted = Array.isArray(baseExtras?.deleted) ? baseExtras.deleted : [];
    try {
      if (typeof this.store.getDeletedEvents === 'function') {
        const merged = mergeDeletedEvents(this.store.getDeletedEvents(), deleted);
        deleted = merged.merged;
      }
    } catch { /* keep remote */ }
    const extras = { ...(baseExtras || {}), lyrics: lyrics.lyrics, lyricOffsets: lyrics.lyricOffsets, deleted, favoriteRemoved: mergedRemoved };
    if (!Array.isArray(baseExtras?.lyrics)) delete extras.lyrics;
    if (!Array.isArray(baseExtras?.lyricOffsets)) delete extras.lyricOffsets;
    if (!baseExtras?.deleted && deleted.length === 0) delete extras.deleted;
    return extras;
  }
  async #syncOnce(gen) {
    this.#assert(gen);
    const auth = this.service.getAuth();
    if (!auth) return { ok: false, skipped: true, message: '登录后可同步移动云盘收藏' };
    const owner = this.service.owner();
    if (!owner || owner === 'guest') return { ok: false, skipped: true, message: '无法确认移动云盘账号，暂不同步收藏' };
    if (this.state.owner !== owner) {
      if (this.state.owner) {
        this.store.clearFavorites();
        this.store.clearDeletedHistory?.();
      }
      this.state = { ...freshState(), owner };
      this.#saveState();
    }
    const snap = { revision: this.state.revision, dirty: this.state.dirty };
    const localBefore = this.store.getFavorites();
    const localRemoved = normalizeFavoriteRemoved(this.store.getFavoriteRemoved?.() || []);
    const localRows = this.#localRows();
    const cloudFiles0 = await this.#listFiles(auth);
    this.#assert(gen, snap.revision);
    const latest0 = pickLatestFavoriteFile(cloudFiles0);
    this.#log(`list cloudFiles=${cloudFiles0.length} latest=${latest0 ? latest0.name : 'none'}`);
    // 初始只读取远端，不改本机；最新名单解析失败则整轮失败。
    let remote = [];
    let remoteRemoved = [];
    let extras0 = { favoriteRemoved: [] };
    let deletedNeedsUpload = false;
    let lyricsNeedUpload = false;
    let lyricOffsetsNeedUpload = false;
    if (latest0) {
      const text = await this.#downloadText(auth, latest0.id);
      this.#assert(gen, snap.revision);
      remote = parseFavoritesText(text);
      if (remote == null) throw new Error('云盘收藏名单读取失败，暂不改动本机收藏');
      extras0 = parseSharedExtras(text);
      remoteRemoved = normalizeFavoriteRemoved(extras0.favoriteRemoved);
      const lyricMerge = mergeLyricSync(localRows.lyrics, localRows.offsets, extras0.lyrics, extras0.lyricOffsets);
      lyricsNeedUpload = lyricMerge.lyricsNeedUpload;
      lyricOffsetsNeedUpload = lyricMerge.lyricOffsetsNeedUpload;
      const deletedMerge = mergeDeletedEvents(typeof this.store.getDeletedEvents === 'function' ? this.store.getDeletedEvents() : [], extras0.deleted || []);
      deletedNeedsUpload = deletedMerge.needsUpload;
    } else {
      deletedNeedsUpload = (this.store.getDeletedEvents?.() || []).length > 0;
      lyricsNeedUpload = localRows.lyrics.length > 0;
      lyricOffsetsNeedUpload = localRows.offsets.length > 0;
    }
    // —— 同一个同步临界区：复核 generation/revision → 应用远端/歌词/墓碑 → 计算合并 → 落盘 → 冻结上传 JSON ——
    this.#assert(gen, snap.revision);
    if (latest0) {
      const lyricMerge = mergeLyricSync(localRows.lyrics, localRows.offsets, extras0.lyrics, extras0.lyricOffsets);
      let lyricsChanged = false;
      if (lyricMerge.appliedLyrics?.length) lyricsChanged = (this.store.applySyncedLyrics(lyricMerge.appliedLyrics) > 0) || lyricsChanged;
      if (lyricMerge.appliedOffsets?.length) lyricsChanged = (this.store.applySyncedLyricOffsets(lyricMerge.appliedOffsets) > 0) || lyricsChanged;
      if (lyricsChanged) { try { this.emitLyricsChanged(); } catch { /* ignore */ } }
      const deletedMerge = mergeDeletedEvents(this.store.getDeletedEvents?.() || [], extras0.deleted || []);
      if (deletedMerge.applied.length) {
        const changed = this.store.applyDeletedEvents(deletedMerge.applied);
        if (changed) { try { this.emitLibraryChanged(this.store.getLibrary(), this.store.listDeleted()); } catch { /* ignore */ } }
      }
    }
    const merged = mergeFavoritesV2(remote, remoteRemoved, localBefore, localRemoved);
    const needUpload = shouldUploadFavorites({
      latest: latest0, legacy: Boolean(latest0?.legacy),
      mergedFavorites: merged.favorites, remoteFavorites: remote,
      mergedRemoved: merged.favoriteRemoved, remoteRemoved,
      lyricsNeedUpload, lyricOffsetsNeedUpload, deletedNeedUpload: deletedNeedsUpload, dirty: snap.dirty,
    });
    let frozen = null;
    if (needUpload) {
      const refreshRows = this.#localRows();
      const extras = this.#buildExtras(extras0, merged.favoriteRemoved, refreshRows, snap.revision, gen);
      const name = buildFavoritesFileName(new Date());
      const text = buildFavoritesText(merged.favorites, extras);
      frozen = { name, text, extras };
      this.state.dirty = true;
    }
    this.#assert(gen, snap.revision);
    this.store.replaceFavorites(merged.favorites, merged.favoriteRemoved);
    this.#emitFavorites();
    this.#log(`merge local=${localBefore.length} remote=${remote.length} merged=${merged.favorites.length} removed=${merged.favoriteRemoved.length} upload=${needUpload}`);
    if (!needUpload) {
      const old = cloudFiles0.filter((f) => latest0 && f.id !== latest0.id);
      if (old.length) {
        try { await this.client.deleteFiles(auth, old.map((f) => f.id)); } catch (err) { this.#log(`delete old warn ${err?.message || err}`); }
      }
      this.#assert(gen);
      this.#markSynced(latest0?.name || '', snap);
      return { ok: true, message: latest0 ? `已从移动云盘同步 ${merged.favorites.length} 条收藏（${latest0.name}）` : '移动云盘暂无收藏名单，本机也暂无收藏' };
    }
    // 上传前重新列目录：云端基线变化则取消本次上传，外层重新下载合并（最多 3 次）。
    const freshFiles = await this.#listFiles(auth);
    this.#assert(gen);
    const freshLatest = pickLatestFavoriteFile(freshFiles);
    if ((freshLatest?.id || '') !== (latest0?.id || '')) {
      this.#log('baseline changed before upload, retry merge');
      throw new RetryMergeError('云端名单在同步期间已有更新，正在重新合并');
    }
    // 在真正提交前再次确认本机 revision / 登录代次未变，冻结的 JSON 与合并结果一致。
    this.#assert(gen, snap.revision);
    if (!frozen) throw new Error('同步状态异常：缺少冻结的上传内容');
    await this.client.uploadFile(auth, '/', frozen.name, Buffer.from(frozen.text, 'utf8'));
    this.#assert(gen);
    const after = await this.#listFiles(auth);
    if (!after.some((f) => f.name === frozen.name)) throw new Error('移动云盘上传后未确认新名单可见，已保留旧版本');
    // 新名单已重新列出确认可见；本轮上传替换的是全部旧名单（包括上传前的 latest），新文件不在旧快照中。
    const old = cloudFiles0.filter((f) => f.name !== frozen.name && f.id !== String(frozen.id || ''));
    if (old.length) {
      try { await this.client.deleteFiles(auth, old.map((f) => f.id)); } catch (err) { this.#log(`delete old warn ${err?.message || err}`); }
    }
    this.#assert(gen);
    this.#markSynced(frozen.name, snap);
    return { ok: true, message: latest0 ? `已合并并上传 ${merged.favorites.length} 条收藏到移动云盘：${frozen.name}` : `首次上传 ${merged.favorites.length} 条收藏到移动云盘：${frozen.name}` };
  }
  #markSynced(lastFile, snapshot) {
    this.state.syncedOnce = true;
    this.state.lastFile = lastFile || '';
    this.state.lastSyncAt = Date.now();
    this.state.lastError = '';
    this.state.dirty = this.state.revision !== snapshot.revision;
    this.#saveState();
  }
  resetForLogout({ toGuest = true } = {}) {
    this.generation += 1;
    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.scheduleTimer = null;
    this.retryTimer = null;
    this.pendingUserAction = false;
    this.again = false;
    this.againUserAction = false;
    this.retryCount = 0;
    this.sharedExtras = null;
    this.store.clearFavorites();
    try { this.store.clearDeletedHistory?.(); } catch { /* ignore */ }
    this.state = freshState();
    this.lastOutcome = 'idle';
    this.lastMessage = '登录后可同步移动云盘收藏';
    this.#saveState();
    try { this.emitFavorites(this.store.getFavorites()); } catch { /* ignore */ }
    this.#emitStatus({ state: 'idle', message: this.lastMessage, count: 0 });
    if (toGuest) {
      try { this.store.setAccountOwner?.('', { label: '' }); } catch { /* ignore */ }
    }
  }
  resetForSessionChange() {
    this.generation += 1;
    this.sharedExtras = null;
    this.retryCount = 0;
    if (this.scheduleTimer) { clearTimeout(this.scheduleTimer); this.scheduleTimer = null; }
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    if (this.running) { this.again = true; this.againUserAction = false; } else this.schedule(300);
  }
  dispose() {
    this.disposed = true;
    this.generation += 1;
    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.scheduleTimer = null;
    this.retryTimer = null;
  }
}
