/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * “我喜欢的”云盘同步。
 *
 * 天翼云盘根目录（folderId=-11）只保留一份最新名单：
 *   云盘音乐收藏名单-<yyyyMMdd-HHmmss-SSS>.json
 * 旧前缀 云音乐收藏名单-* 也会识别并迁移。
 *
 * 同步标准 v2（2026-12-19）：
 * - 每次同步都先下载最新远端名单并逐项合并（不再因为 dirty 跳过下载）；
 * - 取消收藏写 favoriteRemoved 墓碑，与 favorites[].addedAt 比较：较新者胜，时间相同删除优先；
 * - 合并结果有差异（或 legacy / lyrics / deleted 需补传 / dirty）才上传新文件；
 * - 上传前落本机合并结果并把 dirty 置 true，校验新文件存在后才删旧文件，失败保留旧文件+重试；
 * - 用 revision 标记本机改动，避免同步途中用户继续点收藏时把 dirty 清掉；
 * - 换账号/退出登录不把旧账号的收藏写进新账号；
 * - 会话 Cookie 只发给 cloud.189.cn，列表下载绝不把 Cookie 发给 CDN。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { cleanName } from '../shared/naming.js';

export const FAVORITES_PREFIX = '云盘音乐收藏名单';
export const OLD_FAVORITES_PREFIX = '云音乐收藏名单';
export const FAVORITES_FILE_RE = /^(?:云盘音乐收藏名单|云音乐收藏名单)-\d{8}-\d{6}-\d{3}\.json$/;
export const FAVORITES_NOTE =
  '由云盘音乐 App 自动维护的收藏名单，按歌曲文件名/ID 匹配；请勿手动删除此文件。';

const ROOT_FOLDER = '-11';
const UPLOAD_BASE = 'https://upload.cloud.189.cn/person/';
const CLOUD_BASE = 'https://cloud.189.cn';
const SLICE_SIZE = 10 * 1024 * 1024;
const SYNC_FILE = 'favorites-sync.json';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pad(value, width = 2) {
  return String(value).padStart(width, '0');
}

export function isFavoritesFileName(name) {
  return FAVORITES_FILE_RE.test(String(name || ''));
}

export function compareFavoriteFiles(a, b) {
  const ta = String(a && a.lastOpTime != null ? a.lastOpTime : '');
  const tb = String(b && b.lastOpTime != null ? b.lastOpTime : '');
  if (ta !== tb) return ta < tb ? -1 : 1;
  const la = String(a && a.name ? a.name : '').startsWith(OLD_FAVORITES_PREFIX);
  const lb = String(b && b.name ? b.name : '').startsWith(OLD_FAVORITES_PREFIX);
  if (la !== lb) return la ? -1 : 1;
  return String(a && a.name ? a.name : '').localeCompare(String(b && b.name ? b.name : ''));
}

export function pickLatestFavoriteFile(files) {
  let latest = null;
  for (const file of files || []) {
    if (!file || !file.id || !isFavoritesFileName(file.name)) continue;
    if (!latest || compareFavoriteFiles(file, latest) > 0) latest = file;
  }
  return latest;
}

export function buildFavoritesFileName(date = new Date()) {
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}-${pad(date.getMilliseconds(), 3)}`;
  return `${FAVORITES_PREFIX}-${stamp}.json`;
}

/** 收藏事件时间：标准字段 addedAt；兼容 PC 旧内部字段 time；缺省 0（不造新时间）。 */
export function favoriteAddedAt(item) {
  if (!item || typeof item !== 'object') return 0;
  const addedAt = Number(item.addedAt);
  if (Number.isFinite(addedAt) && addedAt > 0) return addedAt;
  const time = Number(item.time);
  if (Number.isFinite(time) && time > 0) return time;
  return 0;
}

export function parseFavoritesText(text) {
  let root;
  try {
    root = JSON.parse(String(text || ''));
  } catch {
    return null;
  }
  if (!root || typeof root !== 'object') return null;
  const arr = Array.isArray(root.favorites)
    ? root.favorites
    : Array.isArray(root.list)
      ? root.list
      : null;
  if (!arr) return null;
  const out = [];
  for (const entry of arr) {
    if (!entry || typeof entry !== 'object') continue;
    const id = entry.id == null ? '' : String(entry.id);
    let name = typeof entry.name === 'string' ? entry.name : '';
    if (!name && typeof entry.fileName === 'string') name = entry.fileName;
    if (!id && !name) continue;
    out.push({
      id,
      name,
      clean: cleanName(name),
      size: Number(entry.size) || 0,
      time: favoriteAddedAt(entry),
    });
  }
  return out;
}

/** 保留同一份共享名单里属于手机端的自定义歌词 / 歌词时间偏移（9.9.6 新增字段）。
 *  PC 目前不消费它们，但上传收藏时绝不能把这部分丢掉；以后电脑端可以直接按 id 读取。 */
export function parseSharedExtras(text) {
  // v2：旧文件缺 favoriteRemoved 一律按空数组处理（始终给出该字段，调用方无需再判空）。
  const out = { favoriteRemoved: [] };
  try {
    const root = JSON.parse(String(text || ''));
    if (root && Array.isArray(root.lyrics)) out.lyrics = root.lyrics;
    if (root && Array.isArray(root.lyricOffsets)) out.lyricOffsets = root.lyricOffsets;
    // 9.9.8：手机端“已从曲库删除/恢复”的墓碑事件也必须原样保留
    if (root && Array.isArray(root.deleted)) out.deleted = root.deleted;
    // v2：取消收藏墓碑
    if (root && Array.isArray(root.favoriteRemoved)) out.favoriteRemoved = root.favoriteRemoved;
    return out;
  } catch {
    return { favoriteRemoved: [] };
  }
}

/**
 * 歌词 / 偏移共享字段（三端统一）：lyrics[] {id,text,updatedAt}、lyricOffsets[] {id,offset,updatedAt}。
 * 逐歌曲 id 按 updatedAt 较新者胜；时间相同保留本机；无记录=无歌词/偏移 0，不代表删除。
 * `local:` / `local:online:` 设备歌曲不写入共享字段。
 */
export const SHARED_LYRIC_OFFSET_LIMIT = 30000;

function clampSharedOffset(value) {
  const n = Math.round(Number(value) || 0);
  return Math.max(-SHARED_LYRIC_OFFSET_LIMIT, Math.min(SHARED_LYRIC_OFFSET_LIMIT, n));
}

function sharedTimestamp(value) {
  const n = Math.trunc(Number(value) || 0);
  return Math.max(0, n);
}

function isSyncedSongId(id) {
  return Boolean(id) && !String(id).startsWith('local:');
}

/** 规整歌词数组：去空、去 local:、同 id 取 updatedAt 较新（相同取后出现）。 */
export function normalizeSharedLyrics(list) {
  const map = new Map();
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id == null ? '' : raw.id);
    const text = typeof raw.text === 'string' ? raw.text : '';
    if (!isSyncedSongId(id) || !text.trim()) continue;
    const row = { id, text, updatedAt: sharedTimestamp(raw.updatedAt) };
    const prev = map.get(id);
    if (!prev || row.updatedAt >= prev.updatedAt) map.set(id, row);
  }
  return [...map.values()];
}

/** 规整偏移数组：去 local:、同 id 取 updatedAt 较新；统一 clamp ±30000ms。 */
export function normalizeSharedLyricOffsets(list) {
  const map = new Map();
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = String(raw.id == null ? '' : raw.id);
    if (!isSyncedSongId(id)) continue;
    const row = {
      id,
      offset: clampSharedOffset(raw.offset),
      updatedAt: sharedTimestamp(raw.updatedAt),
    };
    const prev = map.get(id);
    if (!prev || row.updatedAt >= prev.updatedAt) map.set(id, row);
  }
  return [...map.values()];
}

function sharedRowList(map) {
  return [...map.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * 逐歌曲合并本机与云端歌词 / 偏移（与 Android LyricSync、iOS 2.2.x 同语义）：
 * - updatedAt 较大者胜；相同时间本机优先（内容不同则标记需要补传）；
 * - 返回合并后的完整 lyrics / lyricOffsets（上传时写回同一份共享 JSON）、
 *   appliedLyrics / appliedOffsets（仅云端较新、应写回本机的项）、
 *   lyricsNeedUpload / lyricOffsetsNeedUpload（本机是否有云端没有或比云端新的项）。
 */
export function mergeLyricSync(localLyrics, localOffsets, remoteLyrics, remoteOffsets) {
  const localLyricList = normalizeSharedLyrics(localLyrics);
  const remoteLyricList = normalizeSharedLyrics(remoteLyrics);
  const localOffsetList = normalizeSharedLyricOffsets(localOffsets);
  const remoteOffsetList = normalizeSharedLyricOffsets(remoteOffsets);
  const localLyricsMap = new Map(localLyricList.map((row) => [row.id, row]));
  const remoteLyricsMap = new Map(remoteLyricList.map((row) => [row.id, row]));
  const localOffsetsMap = new Map(localOffsetList.map((row) => [row.id, row]));
  const remoteOffsetsMap = new Map(remoteOffsetList.map((row) => [row.id, row]));
  const lyrics = new Map();
  const offsets = new Map();
  const appliedLyrics = [];
  const appliedOffsets = [];
  let lyricsNeedUpload = false;
  let lyricOffsetsNeedUpload = false;

  for (const local of localLyricList) {
    const remote = remoteLyricsMap.get(local.id);
    if (
      !remote ||
      local.updatedAt > remote.updatedAt ||
      (local.updatedAt === remote.updatedAt && local.text !== remote.text)
    ) {
      lyricsNeedUpload = true;
    }
  }
  for (const remote of remoteLyricList) {
    const local = localLyricsMap.get(remote.id);
    if (!local || remote.updatedAt > local.updatedAt) {
      lyrics.set(remote.id, remote);
      appliedLyrics.push(remote);
    } else {
      lyrics.set(remote.id, local);
    }
  }
  for (const local of localLyricList) {
    if (!lyrics.has(local.id)) lyrics.set(local.id, local);
  }

  for (const local of localOffsetList) {
    const remote = remoteOffsetsMap.get(local.id);
    if (
      !remote ||
      local.updatedAt > remote.updatedAt ||
      (local.updatedAt === remote.updatedAt && local.offset !== remote.offset)
    ) {
      lyricOffsetsNeedUpload = true;
    }
  }
  for (const remote of remoteOffsetList) {
    const local = localOffsetsMap.get(remote.id);
    if (!local || remote.updatedAt > local.updatedAt) {
      offsets.set(remote.id, remote);
      appliedOffsets.push(remote);
    } else {
      offsets.set(remote.id, local);
    }
  }
  for (const local of localOffsetList) {
    if (!offsets.has(local.id)) offsets.set(local.id, local);
  }

  return {
    lyrics: sharedRowList(lyrics),
    lyricOffsets: sharedRowList(offsets),
    appliedLyrics,
    appliedOffsets,
    lyricsNeedUpload,
    lyricOffsetsNeedUpload,
  };
}

export function buildFavoritesText(items, extras = null) {
  const favorites = [];
  for (const item of items || []) {
    // 与 parseFavoritesText / merge 的 key 规则一致：有 id 的条目即使暂时缺歌名也不能丢，
    // 否则本机保留而 build 丢弃，会导致每轮都误判“有差异”无限上传。
    if (!item || (!item.id && !item.name)) continue;
    const entry = {};
    if (item.id) entry.id = String(item.id);
    entry.name = String(item.name || '');
    entry.size = Number(item.size) || 0;
    entry.addedAt = favoriteAddedAt(item);
    favorites.push(entry);
  }
  const root = {
    app: '云盘音乐',
    format: 1,
    updatedAt: Date.now(),
    note: FAVORITES_NOTE,
    favorites,
  };
  // 同一份文件同时是手机/电脑共用的同步文件：电脑只改 favorites，必须原样带回
  // 手机写入的 lyrics / lyricOffsets，否则一次电脑改收藏就会把手机歌词备份抹掉。
  if (extras && Array.isArray(extras.lyrics)) root.lyrics = extras.lyrics;
  if (extras && Array.isArray(extras.lyricOffsets)) root.lyricOffsets = extras.lyricOffsets;
  if (extras && Array.isArray(extras.deleted)) root.deleted = extras.deleted;
  if (extras && Array.isArray(extras.favoriteRemoved)) root.favoriteRemoved = extras.favoriteRemoved;
  return JSON.stringify(root, null, 2);
}

// ---------------------------------------------------------------------------
// 9.9.8：已从曲库删除 / 恢复（deleted[]）的合并工具
//
// 共享 JSON 的 deleted[] 是墓碑事件数组：
//   {"id":"...","name":"...","size":123,"deletedAt":1797...}  // 从曲库删除
//   {"id":"...","name":"...","size":123,"restoredAt":1797...} // 恢复回曲库
// 同一首歌（有 id 按 id，无 id 按 name+size）只认时间较新的事件；时间相同时删除优先。
// ---------------------------------------------------------------------------

export function deletedEventKey(event) {
  if (!event || typeof event !== 'object') return '';
  const id = event.id == null ? '' : String(event.id);
  if (id) return `i:${id}`;
  const name = typeof event.name === 'string' ? event.name : '';
  if (!name) return '';
  return `n:${Number(event.size) || 0}:${name}`;
}

/** 把 deleted[] 原始条目整理成 {id,name,size,deleted,at}；无效条目丢弃。 */
export function normalizeDeletedEvents(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = raw.id == null ? '' : String(raw.id);
    const name = typeof raw.name === 'string' ? raw.name : '';
    const size = Number(raw.size) || 0;
    const hasDeleted = Object.prototype.hasOwnProperty.call(raw, 'deletedAt');
    const hasRestored = Object.prototype.hasOwnProperty.call(raw, 'restoredAt');
    if (!hasDeleted && !hasRestored) continue;
    if (!id && !name) continue;
    const deletedAt = hasDeleted ? Number(raw.deletedAt) || 0 : -Infinity;
    const restoredAt = hasRestored ? Number(raw.restoredAt) || 0 : -Infinity;
    if (hasDeleted && (!hasRestored || deletedAt >= restoredAt)) {
      out.push({ id, name, size, deleted: true, at: deletedAt });
    } else {
      out.push({ id, name, size, deleted: false, at: restoredAt });
    }
  }
  return out;
}

function deletedEventNewer(a, b) {
  if (!a) return false;
  if (!b) return true;
  if (a.at !== b.at) return a.at > b.at;
  if (a.deleted !== b.deleted) return a.deleted;
  return false;
}

function indexDeletedEvents(events) {
  const map = new Map();
  for (const e of normalizeDeletedEvents(events)) {
    const key = deletedEventKey(e);
    if (!key) continue;
    const old = map.get(key);
    if (!old || deletedEventNewer(e, old)) map.set(key, e);
  }
  return map;
}

/**
 * 合并本机与云端的 deleted[]：返回需要在本机应用的事件（远端更新）以及是否需要补传。
 * 与 Android DeletedSync.mergeRemote 的规则保持一致（时间相同删除优先）。
 */
export function mergeDeletedEvents(localEvents, remoteEvents) {
  const localMap = indexDeletedEvents(localEvents);
  const remoteMap = indexDeletedEvents(remoteEvents);
  const applied = [];
  for (const [key, remote] of remoteMap) {
    const local = localMap.get(key);
    if (deletedEventNewer(remote, local)) {
      applied.push(remote);
      localMap.set(key, remote);
    }
  }
  let needsUpload = false;
  for (const [key, local] of localMap) {
    const remote = remoteMap.get(key);
    if (!remote || remote.deleted !== local.deleted || remote.at !== local.at) {
      needsUpload = true;
      break;
    }
  }
  return { applied, needsUpload, merged: [...localMap.values()] };
}

/** 与 Android 的 favorite itemKey 保持一致：有 id 用 id，没有才退回 name。 */
export function favoriteItemKey(item) {
  if (!item) return '';
  if (item.id != null && String(item.id) !== '') return `i:${String(item.id)}`;
  if (item.name) return `n:${item.name}`;
  return '';
}

/**
 * 稳定账号 key（16 位 hex，用于收藏 owner 与账号缓存目录）：
 * 只用 getUserBriefInfo 的 encryptAccount（缺失时才用掩码 userAccount 兜底），
 * 绝不混入 sessionKey —— 它每次登录都会变，会让同一账号缓存目录对不上。
 */
export function favoriteOwnerFromBrief(brief) {
  if (!brief || typeof brief !== 'object') return '';
  const raw = String(brief.encryptAccount || brief.userAccount || '').trim();
  if (!raw) return '';
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

export function mergeFavoriteItems(remote, local) {
  const map = new Map();
  const add = (items) => {
    for (const item of items || []) {
      const key = favoriteItemKey(item);
      if (!key) continue;
      const old = map.get(key);
      if (!old || favoriteAddedAt(item) > favoriteAddedAt(old)) map.set(key, item);
    }
  };
  add(remote);
  add(local);
  return [...map.values()];
}

// ---------------------------------------------------------------------------
// 同步标准 v2：favoriteRemoved 取消收藏墓碑 + 事件时间合并
//
//   favorites[].addedAt  = 收藏事件时间（缺 = 0）
//   favoriteRemoved[].removedAt = 取消事件时间
//   同一个 key（有 id 用 i:<id>，否则 n:<name>）取较新事件；时间相同（removedAt >= addedAt）删除优先。
// ---------------------------------------------------------------------------

/** 把 favoriteRemoved 原始数组整理成 {id,name,size,removedAt}；removedAt 必须 > 0。 */
export function normalizeFavoriteRemoved(list) {
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue;
    const id = raw.id == null ? '' : String(raw.id);
    const name = typeof raw.name === 'string' ? raw.name : '';
    if (!id && !name) continue;
    const removedAt = Number(raw.removedAt);
    if (!Number.isFinite(removedAt) || removedAt <= 0) continue;
    out.push({ id, name, size: Number(raw.size) || 0, removedAt });
  }
  return out;
}

/** 收藏条目的规范形态：同时给出 addedAt（标准字段）与 time（PC 旧内部字段）。 */
export function normalizeFavoriteRecord(item) {
  if (!item || typeof item !== 'object') return null;
  const id = item.id == null ? '' : String(item.id);
  let name = typeof item.name === 'string' ? item.name : '';
  if (!name && typeof item.fileName === 'string') name = item.fileName;
  if (!id && !name) return null;
  const addedAt = favoriteAddedAt(item);
  return {
    id,
    name,
    clean: typeof item.clean === 'string' && item.clean ? item.clean : cleanName(name),
    size: Number(item.size) || 0,
    time: addedAt,
    addedAt,
  };
}

/**
 * 标准 §2.2：收藏/取消事件合并。
 * 入参顺序与 Android mergeFavorites 一致：remote, remoteRemoved, local, localRemoved。
 * 同一 key 多条收藏取最大 addedAt（相同时间本地胜）；多条墓碑取最大 removedAt（相同时间远端胜）；
 * 最后按 removedAt >= addedAt 判删除胜出，输出 merged.favorites / merged.favoriteRemoved。
 */
export function mergeFavoritesV2(remote, remoteRemoved, local, localRemoved) {
  const adds = new Map();
  const rems = new Map();
  const addFavorites = (list) => {
    for (const raw of list || []) {
      const item = normalizeFavoriteRecord(raw);
      if (!item) continue;
      const key = favoriteItemKey(item);
      if (!key) continue;
      const old = adds.get(key);
      // 与 Android 一致：先 remote 后 local，>= 让相同时间的本地收藏覆盖。
      if (!old || item.addedAt >= old.addedAt) adds.set(key, item);
    }
  };
  const addRemoved = (list) => {
    for (const raw of normalizeFavoriteRemoved(list)) {
      const key = favoriteItemKey(raw);
      if (!key) continue;
      const old = rems.get(key);
      // 与 Android 一致：先 remote 后 local，> 让相同时间的远端墓碑保留。
      if (!old || raw.removedAt > old.removedAt) rems.set(key, raw);
    }
  };
  addFavorites(remote);
  addFavorites(local);
  addRemoved(remoteRemoved);
  addRemoved(localRemoved);

  const favorites = [];
  const favoriteRemoved = [];
  const keys = new Set([...adds.keys(), ...rems.keys()]);
  for (const key of keys) {
    const item = adds.get(key);
    const tomb = rems.get(key);
    if (tomb && (!item || tomb.removedAt >= item.addedAt)) {
      favoriteRemoved.push(tomb);
    } else if (item) {
      favorites.push(item);
    }
  }
  return { favorites, favoriteRemoved };
}

/** 与 Android favoriteSig 一致：key → "id|name|size|addedAt"（重复 key 后者覆盖）。 */
export function favoriteListSignature(list) {
  const out = new Map();
  for (const raw of list || []) {
    const item = normalizeFavoriteRecord(raw);
    if (!item) continue;
    const key = favoriteItemKey(item);
    if (!key) continue;
    out.set(key, `${item.id}|${item.name}|${item.size}|${item.addedAt}`);
  }
  return out;
}

/** 与 Android tombstoneSig 一致：key → removedAt（重复 key 后者覆盖）。 */
export function favoriteRemovedSignature(list) {
  const out = new Map();
  for (const raw of normalizeFavoriteRemoved(list)) {
    const key = favoriteItemKey(raw);
    if (!key) continue;
    out.set(key, raw.removedAt);
  }
  return out;
}

function signatureEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) {
    if (!b.has(key) || b.get(key) !== value) return false;
  }
  return true;
}

export function favoriteListsEqual(a, b) {
  return signatureEqual(favoriteListSignature(a), favoriteListSignature(b));
}

export function favoriteRemovedListsEqual(a, b) {
  return signatureEqual(favoriteRemovedSignature(a), favoriteRemovedSignature(b));
}

/**
 * 标准 §2.5：是否上传。
 * - 无 latest：本地有收藏、取消墓碑、歌词/偏移需补传、删除事件任一 → 上传；全空 → 不同步。
 * - 有 latest：legacy / 合并后的收藏或墓碑与 remote 不等 / lyrics/offset 需补传 /
 *   deleted 需补传 / 本机 dirty → 上传。比较的是合并后的内容，不是“dirty 与否”。
 * PC 端 9.9.8 不消费本地歌词/偏移（extras 原样保留），调用处传入 false；纯函数保留标准入参。
 */
export function shouldUploadFavorites({
  latest = null,
  legacy = false,
  mergedFavorites = [],
  remoteFavorites = [],
  mergedRemoved = [],
  remoteRemoved = [],
  lyricsNeedUpload = false,
  lyricOffsetsNeedUpload = false,
  deletedNeedUpload = false,
  dirty = false,
} = {}) {
  if (!latest) {
    return Boolean(
      (Array.isArray(mergedFavorites) && mergedFavorites.length > 0) ||
        (Array.isArray(mergedRemoved) && mergedRemoved.length > 0) ||
        lyricsNeedUpload ||
        lyricOffsetsNeedUpload ||
        deletedNeedUpload,
    );
  }
  const isLegacy = Boolean(legacy || latest.legacy);
  return Boolean(
    isLegacy ||
      dirty ||
      lyricsNeedUpload ||
      lyricOffsetsNeedUpload ||
      deletedNeedUpload ||
      !favoriteListsEqual(mergedFavorites, remoteFavorites) ||
      !favoriteRemovedListsEqual(mergedRemoved, remoteRemoved),
  );
}

function md5Hex(data) {
  return crypto.createHash('md5').update(data).digest('hex').toUpperCase();
}

function percentDecode(text) {
  let out = '';
  const source = String(text || '');
  for (let i = 0; i < source.length; i += 1) {
    if (source[i] === '%' && i + 2 < source.length) {
      const hex = source.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out += source[i];
  }
  return out;
}

function normalizePublicKey(raw) {
  const value = String(raw || '').trim();
  if (!value) throw new Error('上传密钥为空');
  if (value.includes('BEGIN')) return value;
  const lines = value.replace(/\s+/g, '').match(/.{1,64}/g) || [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----\n`;
}

async function uploadApiCall(cloud, { endpoint, params, sessionKey, rsa, cookies, publicKey }) {
  const secret = crypto.randomBytes(12).toString('hex');
  const key = Buffer.from(secret.slice(0, 16), 'utf8');
  const plain = Object.keys(params)
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join('&');
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  const cipherHex = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]).toString('hex');
  const date = String(Date.now());
  const pathPart = `/person/${endpoint}`;
  const signText = `SessionKey=${sessionKey}&Operate=GET&RequestURI=${pathPart}&Date=${date}&params=${cipherHex}`;
  const signature = crypto.createHmac('sha1', secret).update(signText).digest('hex');
  let encryptedSecret;
  try {
    encryptedSecret = crypto
      .publicEncrypt(
        { key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(secret, 'utf8'),
      )
      .toString('base64');
  } catch (err) {
    throw new Error(`加密上传密钥失败：${err && err.message ? err.message : err}`);
  }
  const headers = {
    Accept: 'application/json;charset=UTF-8',
    Referer: `${CLOUD_BASE}/`,
    Cookie: cookies,
    SessionKey: sessionKey,
    Signature: signature,
    'X-Request-Date': date,
    'X-Request-ID': crypto.randomUUID(),
    EncryptionText: encryptedSecret,
    PkId: rsa.pkId,
  };
  let res;
  let text;
  try {
    ({ res, text } = await cloud.request(`${UPLOAD_BASE}${endpoint}?params=${cipherHex}`, {
      headers,
      timeoutMs: 30000,
    }));
  } catch (err) {
    throw new Error(`上传接口 ${endpoint} 网络失败：${err && err.message ? err.message : err}`);
  }
  if (!res.ok) throw new Error(`上传接口 ${endpoint} HTTP ${res.status}`);
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* commit 可能返回空 body */
  }
  return { json, text: String(text || '') };
}

/**
 * 上传一份收藏名单。函数本身只负责 init → 分片 PUT → commit，不删除任何旧文件；
 * 调用方会重新列云盘确认新文件存在后再做严格前缀清理。
 */
export async function uploadFavoritesFile({ cloud, logger, name, text, sessionKey }) {
  if (!isFavoritesFileName(name)) throw new Error('上传文件名不符合收藏名单规则');
  const data = Buffer.from(String(text), 'utf8');
  if (data.length > SLICE_SIZE) throw new Error('收藏名单超过单分片大小');
  const cookies = await cloud.getCookieHeader();
  if (!cookies) throw new Error('未登录云盘，无法上传收藏名单');
  let key = String(sessionKey || '');
  if (!key) {
    const brief = await cloud.getUserBriefInfo();
    key = String(brief.sessionKey || '');
  }
  if (!key) throw new Error('云盘会话缺少 sessionKey');
  const rsa = await cloud.getRsaKey();
  const publicKey = normalizePublicKey(rsa.pubKey);

  const md5UpperCase = md5Hex(data);
  const md5Base64 = crypto.createHash('md5').update(data).digest('base64');
  const init = await uploadApiCall(cloud, {
    endpoint: 'initMultiUpload',
    params: {
      parentFolderId: ROOT_FOLDER,
      fileName: encodeURIComponent(name),
      fileSize: String(data.length),
      sliceSize: String(SLICE_SIZE),
      lazyCheck: '1',
    },
    sessionKey: key,
    rsa,
    cookies,
    publicKey,
  });
  if (!init.json || init.json.code !== 'SUCCESS') {
    throw new Error(`上传初始化失败（${(init.json && init.json.code) || '无响应'}）`);
  }
  const uploadId = init.json.data && init.json.data.uploadFileId;
  if (!uploadId) throw new Error('上传初始化未返回 uploadFileId');

  const urls = await uploadApiCall(cloud, {
    endpoint: 'getMultiUploadUrls',
    params: { uploadFileId: String(uploadId), partInfo: `1-${md5Base64}` },
    sessionKey: key,
    rsa,
    cookies,
    publicKey,
  });
  if (!urls.json || urls.json.code !== 'SUCCESS') {
    throw new Error(`获取上传地址失败（${(urls.json && urls.json.code) || '无响应'}）`);
  }
  const part =
    urls.json.uploadUrls && urls.json.uploadUrls.partNumber_1
      ? urls.json.uploadUrls.partNumber_1
      : null;
  if (!part || !part.requestURL) throw new Error('上传接口未返回分片地址');
  const putHeaders = {};
  for (const pair of percentDecode(part.requestHeader || '').split('&')) {
    const eq = pair.indexOf('=');
    if (eq > 0) putHeaders[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  let putRes;
  try {
    putRes = await fetch(part.requestURL, {
      method: 'PUT',
      headers: putHeaders,
      body: data,
      redirect: 'manual',
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    throw new Error(`上传分片网络失败：${err && err.message ? err.message : err}`);
  }
  const putBody = await putRes.text().catch(() => '');
  if (!putRes.ok) {
    throw new Error(`上传分片失败（HTTP ${putRes.status}${putBody ? ` ${putBody.slice(0, 120)}` : ''}）`);
  }
  const etag = (putRes.headers.get('etag') || '').replace(/"/g, '').trim().toUpperCase();
  if (etag !== md5UpperCase) throw new Error('上传分片校验失败（ETag 不一致）');

  const commit = await uploadApiCall(cloud, {
    endpoint: 'commitMultiUploadFile',
    params: {
      uploadFileId: String(uploadId),
      fileMd5: md5UpperCase,
      sliceMd5: md5UpperCase,
      lazyCheck: '1',
      isLog: '0',
      opertype: '1',
    },
    sessionKey: key,
    rsa,
    cookies,
    publicKey,
  });
  if (commit.json && commit.json.code && commit.json.code !== 'SUCCESS') {
    throw new Error(`提交上传失败（${commit.json.code}）`);
  }
  if (logger) logger.log(`fav upload ok name=${name} bytes=${data.length}`);
  return true;
}

function freshState() {
  return {
    owner: '',
    dirty: false,
    syncedOnce: false,
    revision: 0,
    lastFile: '',
    lastSyncAt: 0,
    lastError: '',
  };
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

export class FavoritesSync {
  constructor({
    store,
    cloud,
    logger,
    emitStatus,
    emitFavorites,
    emitLibraryChanged,
    emitLyricsChanged,
    onAccountChanged,
    uploadFile,
    isDeviceLocalSong,
  }) {
    this.store = store;
    this.cloud = cloud;
    this.logger = logger;
    // 默认真实上传；单元测试可注入只写入假云盘的实现（不改变生产行为）。
    this.uploadFile = typeof uploadFile === 'function' ? uploadFile : uploadFavoritesFile;
    this.emitStatus = emitStatus || (() => {});
    this.emitFavorites = emitFavorites || (() => {});
    this.emitLibraryChanged = emitLibraryChanged || (() => {});
    this.emitLyricsChanged = typeof emitLyricsChanged === 'function' ? emitLyricsChanged : () => {};
    this.onAccountChanged = typeof onAccountChanged === 'function' ? onAccountChanged : () => {};
    // 用户口径：同步跟着账号走，本地下载/本机导入的歌曲除外——设备歌不参与共享歌词/偏移读写。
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
    try {
      this.logger.log(message);
    } catch {
      /* ignore */
    }
  }

  #saveState() {
    try {
      this.store.setFavoritesSyncState(this.state);
    } catch (err) {
      this.#log(`fav sync save state fail ${err && err.message ? err.message : err}`);
    }
  }

  #emitFavorites() {
    try {
      const items = this.store.getFavorites();
      this.emitFavorites(items);
    } catch {
      /* ignore */
    }
  }

  status() {
    const count = this.store.getFavorites().length;
    const state = this.running
      ? 'syncing'
      : this.state.lastError
        ? 'error'
        : this.state.dirty
          ? 'pending'
          : this.lastOutcome || 'idle';
    return {
      state,
      message:
        this.state.lastError ||
        this.lastMessage ||
        (state === 'idle' ? '登录后可同步云盘收藏名单' : '正在同步云盘收藏…'),
      dirty: this.state.dirty,
      syncedOnce: this.state.syncedOnce,
      lastFile: this.state.lastFile,
      lastSyncAt: this.state.lastSyncAt,
      lastError: this.state.lastError,
      count,
      revision: this.state.revision,
      updatedAt: Date.now(),
    };
  }

  #emitStatus(extra = {}) {
    try {
      this.emitStatus({ ...this.status(), ...extra });
    } catch {
      /* ignore */
    }
  }

  /** 启动/登录后的后台同步；多次触发会被 debounce 合并。 */
  schedule(delay = 700, { userAction = false } = {}) {
    if (this.disposed) return;
    // 启动/登录/扫描触发的主动核对：重新给足自动重试次数。
    if (!userAction) this.retryCount = 0;
    this.pendingUserAction = this.pendingUserAction || Boolean(userAction);
    if (this.scheduleTimer) clearTimeout(this.scheduleTimer);
    this.scheduleTimer = setTimeout(() => {
      this.scheduleTimer = null;
      const user = this.pendingUserAction;
      this.pendingUserAction = false;
      void this.requestSync({ manual: false, userAction: user });
    }, Math.max(0, Number(delay) || 0));
  }

  /** 用户点收藏/取消收藏后立即调用：本机优先，700ms 合并上传。 */
  noteLocalChange({ userAction = true } = {}) {
    this.state.revision = Math.max(0, Number(this.state.revision) || 0) + 1;
    this.state.dirty = true;
    this.state.lastError = '';
    this.lastOutcome = 'pending';
    this.lastMessage = '收藏有改动，等待同步…';
    this.retryCount = 0;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.#saveState();
    this.#emitStatus({ state: 'pending', message: this.lastMessage });
    this.schedule(700, { userAction });
  }

  /** 用户改歌词 / 调当前歌曲偏移后调用：只影响当前账号歌词，复用收藏名单文件同步。 */
  noteLyricChange() {
    this.state.revision = Math.max(0, Number(this.state.revision) || 0) + 1;
    this.state.dirty = true;
    this.state.lastError = '';
    this.lastOutcome = 'pending';
    this.lastMessage = '歌词 / 偏移有改动，等待同步…';
    this.retryCount = 0;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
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
      this.againUserAction = this.againUserAction || Boolean(userAction);
      return { ok: false, queued: true, message: '正在同步，请稍候再试' };
    }
    if (this.scheduleTimer) {
      clearTimeout(this.scheduleTimer);
      this.scheduleTimer = null;
      this.pendingUserAction = false;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.running = true;
    const gen = this.generation;
    this.#emitStatus({ state: 'syncing', message: '正在同步云盘收藏…', manual, userAction });
    let result;
    try {
      result = await this.#syncInternal({ gen, manual, userAction });
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      this.#log(`fav sync error ${message}`);
      result = { ok: false, message: `收藏同步失败：${message}` };
    }
    if (gen !== this.generation) {
      this.running = false;
      this.#emitStatus({ state: 'idle', message: '登录后可同步云盘收藏' });
      const againUserAction = this.againUserAction;
      const again = this.again;
      this.again = false;
      this.againUserAction = false;
      if (again) {
        setTimeout(() => {
          void this.requestSync({ manual: false, userAction: againUserAction });
        }, 50);
      }
      return { ok: false, cancelled: true, message: '已退出登录，收藏同步已取消' };
    }
    this.running = false;
    if (result.ok) {
      this.retryCount = 0;
      this.state.lastError = '';
      this.lastOutcome = 'ok';
      this.lastMessage = result.message || '收藏已同步';
      this.#saveState();
      this.#emitStatus({ state: 'ok', message: this.lastMessage, manual, userAction });
    } else if (result.skipped) {
      this.lastOutcome = 'idle';
      this.lastMessage = result.message || '登录后可同步云盘收藏';
      this.#emitStatus({ state: 'idle', message: this.lastMessage, manual, userAction });
    } else {
      this.state.lastError = result.message || '收藏同步失败';
      this.lastOutcome = 'error';
      this.lastMessage = this.state.lastError;
      this.#saveState();
      this.#emitStatus({ state: 'error', message: this.lastMessage, manual, userAction });
      this.#scheduleRetry();
    }
    const againUserAction = this.againUserAction;
    const again = this.again;
    this.again = false;
    this.againUserAction = false;
    if (again) {
      setTimeout(() => {
        void this.requestSync({ manual: false, userAction: againUserAction });
      }, 50);
    }
    return result;
  }

  #scheduleRetry() {
    if (this.disposed || this.retryTimer || this.retryCount >= 3) return;
    const delays = [15000, 45000, 120000];
    const delay = delays[Math.min(this.retryCount, delays.length - 1)];
    this.retryCount += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.requestSync({ manual: false, userAction: false, retry: true });
    }, delay);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  async #listCloudFiles() {
    const out = [];
    let totalCount = null;
    let lastCount = 0;
    for (let page = 1; page <= 200; page += 1) {
      const data = await this.cloud.listFolder(ROOT_FOLDER, page);
      const files = Array.isArray(data.files) ? data.files : [];
      const folders = Array.isArray(data.folders) ? data.folders : [];
      lastCount = files.length + folders.length;
      if (data.count != null && Number.isFinite(Number(data.count))) totalCount = Number(data.count);
      for (const file of files) {
        const name = String(file.name || file.fileName || '');
        if (!isFavoritesFileName(name)) continue;
        const id = file.id == null ? '' : String(file.id);
        if (!id) continue;
        out.push({
          id,
          name,
          size: Number(file.size) || 0,
          lastOpTime: String(file.lastOpTime || ''),
          legacy: name.startsWith(OLD_FAVORITES_PREFIX),
        });
      }
      if (lastCount === 0) break;
      if (totalCount != null && totalCount > 0 && page * 60 >= totalCount) break;
      if (lastCount < 60) break;
      if (page === 200) {
        // 文件多到 200 页仍没翻完：不能拿残缺列表去删除/覆盖旧名单。
        throw new Error('云盘根目录文件超过 12000 项，无法确认完整收藏名单，暂不同步');
      }
    }
    return out;
  }

  async #deleteCloudFiles(files, { keepId = '', keepName = '' } = {}) {
    let deleted = 0;
    let failed = 0;
    for (const file of files || []) {
      if (!file || !file.id) continue;
      if (keepId && file.id === keepId) continue;
      if (keepName && file.name === keepName) continue;
      if (!isFavoritesFileName(file.name)) continue;
      try {
        await this.cloud.deleteCloudFile(file.id);
        deleted += 1;
        this.#log(`fav sync delete old ${file.name}`);
      } catch (err) {
        failed += 1;
        this.#log(`fav sync delete old fail ${file.name} ${err && err.message ? err.message : err}`);
      }
    }
    return { deleted, failed };
  }

  async #nextFileName(cloudFiles) {
    const taken = new Set((cloudFiles || []).map((file) => file.name));
    for (let i = 0; i < 10; i += 1) {
      const name = buildFavoritesFileName(new Date());
      if (!taken.has(name)) return name;
      await wait(2);
    }
    throw new Error('无法生成唯一的收藏名单文件名');
  }

  /**
   * 上传并校验新名单；返回新文件名。只有确认新文件出现在云盘后才返回，
   * 调用方之后才会删除旧文件。
   */
  async #uploadItems({ items, removed, cloudFiles, sessionKey }) {
    // 上传前重新列一次云盘：如果其它设备刚上传了更新的名单，本轮旧合并结果不能再上传，
    // 否则后写者会把先写者的收藏改动覆盖掉。抛出后由现有重试流程重新下载合并。
    try {
      const freshFiles = await this.#listCloudFiles();
      const freshLatest = pickLatestFavoriteFile(freshFiles);
      const priorLatest = pickLatestFavoriteFile(cloudFiles);
      if ((freshLatest && freshLatest.id) !== (priorLatest && priorLatest.id)) {
        this.#log(
          `fav sync baseline changed before upload ${priorLatest ? priorLatest.name : 'none'} → ${freshLatest ? freshLatest.name : 'none'}`,
        );
        throw new Error('云端名单在同步期间已有更新，正在重新合并');
      }
      cloudFiles = freshFiles;
    } catch (err) {
      if (err && String(err.message || '').includes('正在重新合并')) throw err;
      this.#log(`fav sync pre-upload list fail ${err && err.message ? err.message : err}`);
      throw new Error('上传前无法确认云端最新名单，暂不上传以免覆盖其它设备，稍后重试');
    }
    const name = await this.#nextFileName(cloudFiles);
    // 上传前总是先读云盘最新那份，取它里面的共享歌词/偏移字段原样带回；
    // 不用旧的缓存副本，避免把手机端刚改过的歌词用旧版本覆盖。
    let extras = null;
    const latest = pickLatestFavoriteFile(cloudFiles);
    if (latest) {
      // 上传前必须成功读到“最新一份”共享字段；解析失败/缺关键数组就终止上传，
      // 不能回退第一次的旧 extras 或空 extras，否则会把手机刚写的歌词/偏移清掉。
      let oldText;
      try {
        oldText = await this.cloud.downloadFileText(latest.id);
      } catch (err) {
        this.#log(
          `fav sync read shared extras fail ${err && err.message ? err.message : err}`,
        );
        throw new Error('未能读取云端共享歌词/偏移，暂不上传以免丢失，稍后重试');
      }
      let root;
      try {
        root = JSON.parse(String(oldText || ''));
      } catch {
        throw new Error('云盘最新名单不是有效 JSON，暂不上传以免丢失共享歌词/偏移');
      }
      if (!root || typeof root !== 'object' || !Array.isArray(root.favorites)) {
        throw new Error('云盘最新名单缺少 favorites 数组，暂不上传以免丢失共享歌词/偏移');
      }
      for (const key of ['lyrics', 'lyricOffsets', 'deleted', 'favoriteRemoved']) {
        if (Object.prototype.hasOwnProperty.call(root, key) && !Array.isArray(root[key])) {
          throw new Error(`云盘最新名单的 ${key} 字段损坏，暂不上传以免丢失共享数据`);
        }
      }
      extras = parseSharedExtras(oldText);
      this.sharedExtras = extras;
    }
    if (!extras) extras = this.sharedExtras || { favoriteRemoved: [] };
    // 歌词 / 偏移按 id + updatedAt 较新者胜合并后写回同一份共享名单；
    // 远端其它歌曲的旧条目也保留，不能因本机没有而丢掉。
    extras = this.#mergeLocalLyricsIntoExtras(extras);
    // 9.9.8：deleted[] 用本机合并后的墓碑状态（手机端歌词/偏移仍从云端原样带回）。
    let localDeleted = null;
    try {
      localDeleted =
        typeof this.store.getDeletedEvents === 'function' ? this.store.getDeletedEvents() : null;
    } catch {
      localDeleted = null;
    }
    if (localDeleted) {
      extras = { ...(extras || {}), deleted: localDeleted };
    }
    // v2：favoriteRemoved 以本轮合并结果为准（取消墓碑不能丢，也不能被旧副本覆盖）。
    if (Array.isArray(removed)) {
      extras = { ...(extras || {}), favoriteRemoved: removed };
    }
    this.#log(
      `fav sync shared extras lyrics=${extras && Array.isArray(extras.lyrics) ? extras.lyrics.length : 0} lyricOffsets=${extras && Array.isArray(extras.lyricOffsets) ? extras.lyricOffsets.length : 0} deleted=${extras && Array.isArray(extras.deleted) ? extras.deleted.length : 0} favoriteRemoved=${extras && Array.isArray(extras.favoriteRemoved) ? extras.favoriteRemoved.length : 0}`,
    );
    const text = buildFavoritesText(items, extras);
    await this.uploadFile({
      cloud: this.cloud,
      logger: this.logger,
      name,
      text,
      sessionKey,
    });
    const after = await this.#listCloudFiles();
    if (!after.some((file) => file.name === name)) {
      throw new Error('上传后在云盘里没有找到新名单');
    }
    return { name, cloudFilesAfter: after };
  }

  #checkRevision(snapshot) {
    if (this.state.revision !== snapshot.revision) {
      return false;
    }
    return true;
  }

  /**
   * 9.9.8：把共享名单 deleted[] 里的远端删除/恢复事件合并进本机 store（必要时改 library.json）。
   * 返回 {changed, applied, needsUpload}；没有旧 store 方法（单元测试里的精简 fake）时安全跳过。
   */
  #mergeRemoteDeleted(extras) {
    const out = { changed: false, applied: 0, needsUpload: false };
    try {
      if (typeof this.store.getDeletedEvents !== 'function') return out;
      if (typeof this.store.applyDeletedEvents !== 'function') return out;
      const local = this.store.getDeletedEvents();
      const remote = extras && Array.isArray(extras.deleted) ? extras.deleted : [];
      const merged = mergeDeletedEvents(local, remote);
      out.needsUpload = merged.needsUpload;
      if (merged.applied.length > 0) {
        out.changed = Boolean(this.store.applyDeletedEvents(merged.applied));
        out.applied = merged.applied.length;
        if (out.changed) {
          try {
            this.emitLibraryChanged(this.store.getLibrary(), this.store.listDeleted());
          } catch {
            /* ignore */
          }
        }
      }
    } catch (err) {
      this.#log(`fav sync deleted merge fail ${err && err.message ? err.message : err}`);
    }
    return out;
  }

  #hasDeletedEvents() {
    try {
      return (
        typeof this.store.getDeletedEvents === 'function' &&
        this.store.getDeletedEvents().length > 0
      );
    } catch {
      return false;
    }
  }

  #markSynced({ lastFile, snapshot }) {
    this.state.syncedOnce = true;
    this.state.lastFile = lastFile || '';
    this.state.lastSyncAt = Date.now();
    this.state.lastError = '';
    // 同步途中用户又点了收藏：必须保持 dirty，让下一轮把最新本机状态传上去。
    this.state.dirty = this.state.revision !== snapshot.revision;
    this.#saveState();
  }

  #getFavoriteRemoved() {
    try {
      if (typeof this.store.getFavoriteRemoved === 'function') {
        return normalizeFavoriteRemoved(this.store.getFavoriteRemoved());
      }
    } catch (err) {
      this.#log(`fav sync read tombstones fail ${err && err.message ? err.message : err}`);
    }
    return [];
  }

  /**
   * 落本机合并结果：收藏 + favoriteRemoved 一起替换。
   * Store.replaceFavorites(items, removed) 会一次写入 favorites.json；
   * 对只实现 replaceFavoriteRemoved 的旧/精简 store 再做一次兼容调用。
   */
  #applyFavoriteState(favorites, removed) {
    const hasReplaceFavorites = typeof this.store.replaceFavorites === 'function';
    if (hasReplaceFavorites) {
      this.store.replaceFavorites(favorites, removed);
    }
    const replacesRemovedSeparately =
      typeof this.store.replaceFavoriteRemoved === 'function' &&
      (!hasReplaceFavorites || this.store.replaceFavorites.length < 2);
    if (replacesRemovedSeparately) {
      this.store.replaceFavoriteRemoved(removed);
    }
  }

  #backupLocalFavorites(reason) {
    try {
      const items = this.store.getFavorites();
      const removed = this.#getFavoriteRemoved();
      if (!items.length && !removed.length) return '';
      const name = `favorites-backup-${reason}-${Date.now()}.json`;
      fs.writeFileSync(
        path.join(this.store.dataDir, name),
        JSON.stringify({ items, removed, backedUpAt: Date.now(), reason }, null, 2),
      );
      return name;
    } catch {
      return '';
    }
  }

  /** 切换当前账号的封面/歌词缓存目录并通知主进程重置内存缓存；旧账号目录保留。 */
  #switchAccountCache(owner, brief) {
    if (!owner) return false;
    let result = null;
    try {
      result = this.store.setAccountOwner?.(owner, {
        label: String((brief && brief.userAccount) || ''),
      });
    } catch (err) {
      this.#log(`account cache switch fail ${err && err.message ? err.message : err}`);
    }
    if (result && result.changed) {
      this.#log(`account cache → ${owner}${result.migrated ? ` migrated=${result.migrated}` : ''}`);
      try {
        this.onAccountChanged({ owner, previous: result.previous, migrated: result.migrated });
      } catch {
        /* ignore */
      }
      return true;
    }
    return false;
  }

  #getLocalLyricSyncRows() {
    try {
      const rows =
        typeof this.store.getAccountLyricSyncRows === 'function'
          ? this.store.getAccountLyricSyncRows()
          : null;
      const lyrics = normalizeSharedLyrics(rows && rows.lyrics).filter((row) => !this.isDeviceLocalSong(row.id));
      const offsets = normalizeSharedLyricOffsets(rows && rows.offsets).filter((row) => !this.isDeviceLocalSong(row.id));
      return { lyrics, offsets };
    } catch (err) {
      this.#log(`fav sync read local lyrics fail ${err && err.message ? err.message : err}`);
      return { lyrics: [], offsets: [] };
    }
  }

  /** 上传前把本机较新的歌词/偏移按 id 合并进共享 extras（保留其它设备的条目）。 */
  #mergeLocalLyricsIntoExtras(extras) {
    const local = this.#getLocalLyricSyncRows();
    // 收敛旧设备镜像：远端 extras 里属于本机“本地下载/导入/试听”的歌词/偏移行不保留进下一版共享，
    // 与 Android 9.19.12 / iOS 2.3.7 的 uploadState 过滤口径一致；其它云盘歌的远端行照常保留合并。
    const remoteLyrics = Array.isArray(extras && extras.lyrics)
      ? extras.lyrics.filter((row) => row && !this.isDeviceLocalSong(row.id))
      : [];
    const remoteOffsets = Array.isArray(extras && extras.lyricOffsets)
      ? extras.lyricOffsets.filter((row) => row && !this.isDeviceLocalSong(row.id))
      : [];
    const merged = mergeLyricSync(local.lyrics, local.offsets, remoteLyrics, remoteOffsets);
    return {
      ...(extras || {}),
      lyrics: merged.lyrics,
      lyricOffsets: merged.lyricOffsets,
    };
  }

  /** 应用云端较新的歌词/偏移到账号层；设备层与收藏名单不动。 */
  #applyRemoteLyricMerge(merge) {
    if (!merge) return false;
    let changed = false;
    try {
      // 远端较新的歌词/偏移也不写进当前设备的“本地下载/导入”歌曲账号镜像（设备层 canonical）。
      const appliedLyrics = (merge.appliedLyrics || []).filter((row) => !this.isDeviceLocalSong(row.id));
      const appliedOffsets = (merge.appliedOffsets || []).filter((row) => !this.isDeviceLocalSong(row.id));
      if (appliedLyrics.length && typeof this.store.applySyncedLyrics === 'function') {
        changed = this.store.applySyncedLyrics(appliedLyrics) > 0 || changed;
      }
      if (
        appliedOffsets.length &&
        typeof this.store.applySyncedLyricOffsets === 'function'
      ) {
        changed = this.store.applySyncedLyricOffsets(appliedOffsets) > 0 || changed;
      }
    } catch (err) {
      this.#log(`fav sync apply lyrics fail ${err && err.message ? err.message : err}`);
    }
    if (changed) {
      try {
        this.emitLyricsChanged();
      } catch {
        /* ignore */
      }
    }
    return changed;
  }

  async #syncInternal({ gen }) {
    const snap = {
      revision: this.state.revision,
      dirty: this.state.dirty,
      syncedOnce: this.state.syncedOnce,
    };
    const cookies = await this.cloud.getCookieHeader();
    if (!cookies) {
      this.#log('fav sync skip no-cookie');
      return { ok: false, skipped: true, message: '登录后可同步云盘收藏' };
    }
    const brief = await this.cloud.getUserBriefInfo();
    if (gen !== this.generation) throw new Error('已退出登录，收藏同步已取消');
    const owner = favoriteOwnerFromBrief(brief);
    if (!owner) {
      // 无法确认稳定账号身份（缺 encryptAccount/userAccount）时绝不把本机收藏与远端合并/上传，
      // 否则旧账号的本地收藏会并进新账号。等待带账号标识的登录态再同步。
      this.#log('fav sync skip owner unknown');
      return { ok: false, skipped: true, message: '无法确认登录账号，暂不同步收藏' };
    }
    if (owner && this.state.owner && this.state.owner !== owner) {
      const backup = this.#backupLocalFavorites('account-switch');
      this.store.clearFavorites();
      try {
        this.store.clearDeletedHistory?.();
      } catch {
        /* ignore */
      }
      try {
        this.store.clearRecent?.();
      } catch {
        /* ignore */
      }
      this.#emitFavorites();
      this.sharedExtras = null;
      this.state = { ...freshState(), owner };
      this.lastOutcome = 'idle';
      this.lastMessage = '';
      this.#saveState();
      this.#log(`fav sync account changed; local favorites cleared${backup ? ` backup=${backup}` : ''}`);
      // 账号缓存分目录：切换封面/歌词/chosen 目录，旧账号缓存保留（换回不重下）。
      this.#switchAccountCache(owner, brief);
      snap.revision = 0;
      snap.dirty = false;
      snap.syncedOnce = false;
    } else if (owner && this.state.owner !== owner) {
      this.state.owner = owner;
      this.#saveState();
      this.#switchAccountCache(owner, brief);
    } else if (owner) {
      // 状态里的 owner 没变，但本机账号目录指针可能还在 guest（例如刚从旧版升级/退出后重登）。
      this.#switchAccountCache(owner, brief);
    }
    const sessionKey = String(brief.sessionKey || '');

    const localBefore = this.store.getFavorites();
    const localRemoved = this.#getFavoriteRemoved();
    const localLyricsBefore = this.#getLocalLyricSyncRows();
    this.#log(
      `fav sync start local=${localBefore.length} removed=${localRemoved.length} dirty=${this.state.dirty} synced=${this.state.syncedOnce}`,
    );
    const cloudFiles = await this.#listCloudFiles();
    if (gen !== this.generation) throw new Error('已退出登录，收藏同步已取消');
    const latest = pickLatestFavoriteFile(cloudFiles);
    this.#log(`fav sync cloud files=${cloudFiles.length} latest=${latest ? latest.name : 'none'}`);

    // 标准 v2：不论 dirty 与否，只要云端有最新名单，就必须先下载并合并。
    let remote = [];
    let remoteRemoved = [];
    let deletedNeedsUpload = false;
    let lyricsNeedUpload = false;
    let lyricOffsetsNeedUpload = false;
    let lyricMerge = null;
    if (latest) {
      const text = await this.cloud.downloadFileText(latest.id);
      if (gen !== this.generation) throw new Error('已退出登录，收藏同步已取消');
      remote = parseFavoritesText(text);
      if (remote == null) {
        throw new Error('云盘收藏名单读取失败，暂不改动本机收藏');
      }
      this.sharedExtras = parseSharedExtras(text);
      remoteRemoved = normalizeFavoriteRemoved(this.sharedExtras.favoriteRemoved);
      lyricMerge = mergeLyricSync(
        localLyricsBefore.lyrics,
        localLyricsBefore.offsets,
        this.sharedExtras.lyrics,
        this.sharedExtras.lyricOffsets,
      );
      lyricsNeedUpload = lyricMerge.lyricsNeedUpload;
      lyricOffsetsNeedUpload = lyricMerge.lyricOffsetsNeedUpload;
      // 下载完、应用本机之前：同步途中本机有改动（revision 变了）就重试，不应用旧合并结果。
      if (!this.#checkRevision(snap)) {
        throw new Error('收藏在同步期间有改动，正在重试');
      }
      this.#applyRemoteLyricMerge(lyricMerge);
      const deletedMerge = this.#mergeRemoteDeleted(this.sharedExtras);
      deletedNeedsUpload = deletedMerge.needsUpload;
      this.#log(
        `fav sync deleted applied=${deletedMerge.applied} changed=${deletedMerge.changed} needsUpload=${deletedMerge.needsUpload}`,
      );
      this.#log(`fav sync remote=${remote.length} remoteRemoved=${remoteRemoved.length}`);
    } else {
      this.sharedExtras = null;
      // 无 latest：本地删除事件/歌词偏移都算“本机独有、需要建立名单”。
      deletedNeedsUpload = this.#hasDeletedEvents();
      lyricsNeedUpload = localLyricsBefore.lyrics.length > 0;
      lyricOffsetsNeedUpload = localLyricsBefore.offsets.length > 0;
      if (!this.#checkRevision(snap)) {
        throw new Error('收藏在同步期间有改动，正在重试');
      }
    }

    // 标准 §2.2：收藏与取消墓碑按事件时间合并（时间相同删除优先）。
    const merged = mergeFavoritesV2(remote, remoteRemoved, localBefore, localRemoved);
    const needUpload = shouldUploadFavorites({
      latest,
      legacy: Boolean(latest && latest.legacy),
      mergedFavorites: merged.favorites,
      remoteFavorites: remote,
      mergedRemoved: merged.favoriteRemoved,
      remoteRemoved,
      lyricsNeedUpload,
      lyricOffsetsNeedUpload,
      deletedNeedUpload: deletedNeedsUpload,
      dirty: snap.dirty,
    });
    this.#log(
      `fav sync merge local=${localBefore.length} remote=${remote.length} merged=${merged.favorites.length} removed=${merged.favoriteRemoved.length} lyricsLocal=${localLyricsBefore.lyrics.length} offsetsLocal=${localLyricsBefore.offsets.length} lyricsUpload=${lyricsNeedUpload} offsetsUpload=${lyricOffsetsNeedUpload} upload=${needUpload}`,
    );

    // 标准 §2.6：上传前先置 dirty（若将上传）并落本机合并结果；失败保留 dirty 等重试。
    if (needUpload) {
      this.state.dirty = true;
      this.#saveState();
    }
    this.#applyFavoriteState(merged.favorites, merged.favoriteRemoved);
    this.#emitFavorites();

    let message;
    if (needUpload) {
      if (gen !== this.generation) throw new Error('已退出登录，收藏同步已取消');
      const uploaded = await this.#uploadItems({
        items: merged.favorites,
        removed: merged.favoriteRemoved,
        cloudFiles,
        sessionKey,
      });
      if (gen !== this.generation) throw new Error('已退出登录，收藏同步已取消');
      // 新文件已校验存在 → 才删旧名单（不含新文件本身），失败绝不删旧。
      await this.#deleteCloudFiles(cloudFiles);
      if (gen !== this.generation) throw new Error('已退出登录，收藏同步已取消');
      this.#markSynced({ lastFile: uploaded.name, snapshot: snap });
      message = latest
        ? `已合并并上传 ${merged.favorites.length} 条收藏：${uploaded.name}`
        : `首次上传 ${merged.favorites.length} 条收藏：${uploaded.name}`;
    } else {
      // 标准 §2.8：不上传时只清理比 latest 旧的其他名单，保留 latest。
      await this.#deleteCloudFiles(cloudFiles, { keepId: latest ? latest.id : '' });
      if (gen !== this.generation) throw new Error('已退出登录，收藏同步已取消');
      this.#markSynced({ lastFile: latest ? latest.name : '', snapshot: snap });
      message = latest
        ? `已从云盘同步 ${merged.favorites.length} 条收藏（${latest.name}）`
        : '云盘暂无收藏名单，本机也暂无收藏';
    }
    this.#log(`fav sync ok ${message}`);
    return { ok: true, message };
  }

  /** 退出登录/换号：取消排队与重试，清空本机收藏及同步状态，避免串号。 */
  resetForLogout() {
    this.generation += 1;
    if (this.scheduleTimer) {
      clearTimeout(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.pendingUserAction = false;
    this.again = false;
    this.againUserAction = false;
    this.retryCount = 0;
    this.sharedExtras = null;
    const backup = this.#backupLocalFavorites('logout');
    this.store.clearFavorites();
    // 账号隔离：旧账号的删除/恢复墓碑不能带进新账号下一轮合并；云盘名单保留。
    try {
      this.store.clearDeletedHistory?.();
    } catch {
      /* ignore */
    }
    try {
      this.store.clearRecent?.();
    } catch {
      /* ignore */
    }
    this.state = freshState();
    this.lastOutcome = 'idle';
    this.lastMessage = '登录后可同步云盘收藏';
    this.#saveState();
    this.#emitFavorites();
    this.#emitStatus({ state: 'idle', message: '登录后可同步云盘收藏', count: 0 });
    // 账号分目录缓存：退出登录只切换到 guest 指针，保留旧账号的封面/歌词/chosen 目录
    // （同账号再登录不重下、换号互不干扰）；收藏/墓碑/同步状态已按 v2 清空。
    let accountSwitch = null;
    try {
      accountSwitch = this.store.setAccountOwner?.('', { label: '' });
    } catch {
      /* ignore */
    }
    if (accountSwitch && accountSwitch.changed) {
      try {
        this.onAccountChanged({ owner: '', previous: accountSwitch.previous, migrated: 0 });
      } catch {
        /* ignore */
      }
    } else {
      try {
        this.store.updateSettings?.({ lyricOffsetMs: 0 });
      } catch {
        /* ignore */
      }
    }
    this.#log(`fav sync reset for logout; local favorites cleared${backup ? ` backup=${backup}` : ''}`);
  }

  /**
   * 登录窗口成功 / 导入 Cookie / 重新登录时调用：取消当前在途同步（generation++），
   * 但先不清理本机收藏——下一轮同步先读新 Cookie 的 encryptAccount：
   * owner 相同则保留本机未同步改动继续合并；owner 变了才走账号切换清理。
   */
  resetForSessionChange() {
    this.generation += 1;
    this.sharedExtras = null;
    this.retryCount = 0;
    this.pendingUserAction = false;
    if (this.scheduleTimer) {
      clearTimeout(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.running) {
      // 旧一轮返回时因 generation 不匹配会取消并自动重跑 here 标记的 again。
      this.again = true;
      this.againUserAction = false;
    } else {
      this.schedule(300);
    }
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
