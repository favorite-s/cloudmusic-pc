/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  coverQuery,
  decodeHtml,
  displayInfo,
  isUsableLyric,
  lyricLastTimeMs,
  norm,
  parseLrc,
  plainQuery,
  splitName,
} from '../shared/naming.js';
import { DESKTOP_UA } from './cloud.js';
import { LyricSearchCache, lyricSearchCacheKey } from './lyricSearchCache.js';

const NETEASE_SEARCH = 'https://music.163.com/api/search/get?s=';
const NETEASE_CLOUD = 'https://music.163.com/api/cloudsearch/pc?s=';
const NETEASE_LYRIC = 'https://music.163.com/api/song/lyric?id=';
// 网络失败不能当“确认无结果”缓存 6 小时；失败 miss 只做较短退避，过一会自动再试。
const COVER_TTL_MS = 15 * 60 * 1000;
const LYRIC_MISS_TTL_MS = 2 * 60 * 60 * 1000;
let lyricNetworkFailTick = 0;
/** 歌词搜索整批等待预算；到点中止本次搜索的 HTTP，不取消正式播放的自动匹配。 */
export const LYRIC_SEARCH_BUDGET_MS = 12000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchText(url, { referer = '', timeoutMs = 9000, headers = {}, signal = null } = {}) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, {
    headers: {
      'User-Agent': DESKTOP_UA,
      ...(referer ? { Referer: referer } : {}),
      ...headers,
    },
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
  });
  const text = await res.text();
  return { status: res.status, text };
}

async function fetchJson(url, opts) {
  try {
    const { status, text } = await fetchText(url, opts);
    if (status === 0 || status >= 500 || status === 429) lyricNetworkFailTick += 1;
    if (!text) return { status, json: null, text: '' };
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    if (!json && text.trim()) lyricNetworkFailTick += 1; // HTML 风控/截断响应也按网络类失败处理
    return { status, json, text };
  } catch {
    lyricNetworkFailTick += 1;
    return { status: 0, json: null, text: '' };
  }
}

function decodeMaybe(body, field) {
  try {
    const json = JSON.parse(body);
    let text = json && json[field] != null ? String(json[field]) : '';
    if (!text) return '';
    if (text.includes('[')) return decodeHtml(text);
    // QQ / 酷狗经常返回 base64。
    const buf = Buffer.from(text, 'base64');
    const decoded = buf.toString('utf8');
    return decoded.includes('[') ? decodeHtml(decoded) : '';
  } catch {
    return '';
  }
}

function unwrap(text) {
  let t = String(text || '').trim();
  if (t.startsWith('callback(') && t.endsWith(')')) t = t.slice('callback('.length, -1);
  return t;
}

function artistsOfSong(song) {
  const list = song && (song.ar || song.artists);
  if (!Array.isArray(list)) return [];
  return list.map((a) => (a && a.name) || '').filter(Boolean);
}

function titleOfHit(hit) {
  if (!hit || typeof hit !== 'object') return '';
  return String(hit.name || hit.songname || hit.title || hit.trackName || '');
}

function normalizeUrl(url) {
  if (!url) return '';
  if (url.startsWith('//')) return `https:${url}`;
  return url.replace(/^http:\/\//i, 'https://');
}

// ---------------------------------------------------------------- 歌词匹配（准确度优化）
// 旧逻辑只看“歌词最后一句时间 vs 歌曲时长 + 标题包含关系”，同名的 Live / 伴奏 / 翻唱 / 变速版
// 以及不同歌手的同名歌容易被选中。这里同时用：标题/版本描述、歌手、搜索源给出的真实曲目时长。
const VERSION_PATTERNS = [
  { key: 'live', re: /(?:live|现场|演唱会|音乐会|巡演)/i },
  { key: 'instrumental', re: /(?:伴奏|纯音乐|instrumental|卡拉ok|消音)/i },
  { key: 'cover', re: /(?:翻唱|cover)/i },
  { key: 'remix', re: /(?:remix|dj|混音|串烧)/i },
  { key: 'speed', re: /(?:加速|降速|变速|sped\s*up|slowed|nightcore|\d+(?:\.\d+)?x\b)/i },
  { key: 'voice', re: /(?:女声|男声|烟嗓|童声|戏腔)/i },
  { key: 'acoustic', re: /(?:acoustic|unplugged|不插电)/i },
];

function lyricDescriptors(text) {
  const s = String(text || '');
  const set = new Set();
  for (const { key, re } of VERSION_PATTERNS) if (re.test(s)) set.add(key);
  return set;
}

/** 去掉括号里的版本描述与 “- 影视插曲” 这类后缀，保留主标题用于候选比较。 */
function lyricBaseTitle(value) {
  let text = String(value || '');
  text = text.replace(/[（(\[【][^）)\]】]*[）)\]】]/g, ' ');
  const dash = text.split(/\s+[-—–]\s+/);
  if (dash.length > 1 && dash[0].trim()) text = dash[0];
  return norm(text);
}

function lyricArtists(value) {
  const raw = Array.isArray(value) ? value.join(' / ') : String(value || '');
  const parts = raw
    .replace(/\b(feat\.?|ft\.?|featuring)\b/gi, '/')
    .split(/[\/、,&，;；×+]/)
    .map((part) => norm(part.replace(/\([^)]*\)/g, '')))
    .filter(Boolean);
  return [...new Set(parts)];
}

function lyricScore(item, { title, artist, durationMs }) {
  const ctRaw = item.candTitle || '';
  const ct = norm(ctRaw);
  const nt = norm(title);
  const ctBase = lyricBaseTitle(ctRaw);
  const ntBase = lyricBaseTitle(title);
  if (!ct || !nt) return { score: -1000, diffMs: 0 };
  let score = 0;
  let titleScore = 0;
  if (ct === nt) {
    score += 60;
    titleScore = 60;
  } else if (ctBase && ntBase && ctBase === ntBase) {
    score += 46;
    titleScore = 46;
  } else if (ct.includes(nt) || nt.includes(ct)) {
    score += 28;
    titleScore = 28;
  } else if (ctBase && ntBase && (ctBase.includes(ntBase) || ntBase.includes(ctBase))) {
    score += 22;
    titleScore = 22;
  } else {
    return { score: -1000, diffMs: 0 };
  }
  // 歌手：完全命中 / 包含 / 不匹配
  const targetArtists = lyricArtists(artist);
  const candArtists = lyricArtists(item.candArtist || '');
  if (targetArtists.length && candArtists.length) {
    if (candArtists.some((c) => targetArtists.includes(c))) score += 42;
    else if (candArtists.some((c) => targetArtists.some((t) => (c.length >= 2 && t.includes(c)) || (t.length >= 2 && c.includes(t))))) score += 22;
    else score -= 50;
  }
  // 版本描述：Live / 伴奏 / 翻唱 / Remix / 变速 / 男女声
  const targetVersions = lyricDescriptors(title);
  const candVersions = lyricDescriptors(ctRaw);
  for (const key of ['instrumental', 'cover', 'live', 'remix', 'speed', 'voice', 'acoustic']) {
    const inTarget = targetVersions.has(key);
    const inCand = candVersions.has(key);
    if (inTarget && inCand) score += 12;
    else if (inTarget !== inCand) score -= key === 'instrumental' ? 85 : key === 'cover' ? 45 : 24;
  }
  // 真实曲目时长（搜索源通常给出）比歌词最后一句时间可靠得多。
  const actual = Number(durationMs) || 0;
  let diffMs = 0;
  const candDur = Number(item.candDurationMs) || 0;
  if (actual > 0 && candDur > 0) {
    diffMs = Math.abs(candDur - actual);
    if (diffMs <= 1500) score += 70;
    else if (diffMs <= 3000) score += 52;
    else if (diffMs <= 6000) score += 24;
    else if (diffMs <= 12000) score -= 8;
    else if (diffMs <= 25000) score -= 38;
    else score -= 80;
  } else if (actual > 0 && item.endMs) {
    // 兜底：最后一句歌词时间通常早于歌曲结束，只给很弱的权重。
    diffMs = Math.abs((Number(item.endMs) || 0) - actual);
    if (diffMs <= 8000) score += 6;
    else if (diffMs <= 18000) score += 0;
    else if (diffMs <= 30000) score -= 14;
    else score -= 35;
  }
  return { score, diffMs, titleScore };
}

export class Metadata {
  constructor({ store, logger, onCoverChanged, onLocalLyricChanged }) {
    this.store = store;
    this.logger = logger;
    this.onCoverChanged = onCoverChanged || (() => {});
    this.onLocalLyricChanged = onLocalLyricChanged || (() => {});
    /** 主进程注入：已下载或已扫描的本地音乐（设备级歌词层只服务这些歌曲）。 */
    this.isDeviceLocal = () => false;
    this.coverInFlight = new Map();
    this.coverMiss = new Map();
    this.coverQueue = [];
    this.coverQueued = new Set();
    this.coverWorkerRunning = false;
    this.coverPaused = false;
    this.coverChangedBuffer = new Set();
    this.coverChangedTimer = null;
    this.coverGeneration = 0;
    this.lyricInFlight = new Map();
    this.lyricGeneration = 0;
    this.lyricSearchCache = new LyricSearchCache();
    this.lyricSearchPending = new Map();
  }

  resetCoverMemory() {
    this.coverGeneration += 1;
    for (const entry of this.coverInFlight.values()) {
      try { entry.controller?.abort(); } catch { /* ignore */ }
    }
    this.coverMiss.clear();
    this.coverQueued.clear();
    this.coverQueue = [];
    this.coverInFlight.clear();
  }

  resetLyricMemory() {
    this.lyricGeneration += 1;
    this.lyricInFlight.clear();
  }

  // ---------------------------------------------------------------- NetEase
  async #searchSongs(query, limit = 5, signal = null) {
    const url = `${NETEASE_SEARCH}${encodeURIComponent(query)}&type=1&limit=${limit}`;
    const { json } = await fetchJson(url, { referer: 'https://music.163.com/', timeoutMs: 8000, signal });
    const songs = json && json.result && Array.isArray(json.result.songs) ? json.result.songs : [];
    return songs;
  }

  async #cloudSearchResult(query, limit = 5) {
    const url = `${NETEASE_CLOUD}${encodeURIComponent(query)}&type=1&limit=${limit}&offset=0`;
    const { json, status } = await fetchJson(url, {
      referer: 'https://music.163.com/',
      timeoutMs: 8000,
    });
    const apiCode = json && typeof json === 'object' && json.code != null ? Number(json.code) : 200;
    const hasResult = Boolean(
      json && typeof json === 'object' && json.result && typeof json.result === 'object',
    );
    const songs = hasResult && Array.isArray(json.result.songs) ? json.result.songs : [];
    // 只有 2xx + 业务 code=200 + 带 result 对象才算“确认无匹配”；
    // 非 2xx 的 JSON（如 403 风控）、200 空 body、{code:-460} 等都必须按临时失败重试。
    const failed =
      status < 200 ||
      status >= 300 ||
      !json ||
      (Number.isFinite(apiCode) && apiCode !== 200) ||
      !hasResult;
    return { songs, failed };
  }

  async #cloudSearch(query, limit = 5) {
    return (await this.#cloudSearchResult(query, limit)).songs;
  }

  #pickHit(songs, artist, title, { strict = false } = {}) {
    if (!songs || songs.length === 0) return null;
    const nt = norm(title);
    const na = norm(artist);
    let best = null;
    let bestScore = -Infinity;
    for (const song of songs) {
      const name = norm(titleOfHit(song));
      let score = 0;
      if (nt && name === nt) score += 5;
      else if (nt && name && (name.includes(nt) || nt.includes(name))) score += 2;
      const artistNames = artistsOfSong(song).map(norm);
      if (na && artistNames.some((a) => a === na)) score += 4;
      else if (na && artistNames.some((a) => a && (a.includes(na) || na.includes(a)))) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = song;
      }
    }
    if (strict && bestScore <= 0) return null;
    return best;
  }

  async #netEaseLyricForSongId(id, signal = null) {
    if (!id) return '';
    const url = `${NETEASE_LYRIC}${encodeURIComponent(String(id))}&lv=1&kv=1&tv=-1`;
    const { json } = await fetchJson(url, { referer: 'https://music.163.com/', timeoutMs: 8000, signal });
    const lyric = json && json.lrc && typeof json.lrc.lyric === 'string' ? json.lrc.lyric : '';
    return isUsableLyric(lyric) ? decodeHtml(lyric) : '';
  }

  async #neteaseCandidates(artist, title, limit = 5, signal = null) {
    const queries = [];
    const q1 = `${artist || ''} ${title || ''}`.trim();
    if (q1) queries.push(q1);
    if (title && q1 !== title) queries.push(title);
    let songs = [];
    for (const query of queries) {
      songs = await this.#searchSongs(query, limit, signal);
      if (signal && signal.aborted) break;
      if (songs.length > 0) break;
    }
    if (!songs.length) return [];
    // 同名/歌手匹配优先，同时保留搜索结果顺序。最多取 5 首拿歌词。
    const ranked = [...songs].sort((a, b) => {
      const sa = this.#hitScore(a, artist, title);
      const sb = this.#hitScore(b, artist, title);
      return sb - sa;
    });
    const results = await Promise.allSettled(
      ranked.slice(0, limit).map(async (song) => {
        const lyric = await this.#netEaseLyricForSongId(song.id, signal);
        if (!lyric) return null;
        const candArtist = artistsOfSong(song).join(' / ');
        return {
          source: '网易云',
          label: `网易云 · ${song.name || title}${candArtist ? ` - ${candArtist}` : ''}`,
          lyric,
          candTitle: song.name || title,
          candArtist,
          candDurationMs: Number(song.duration) || Number(song.dt) || 0,
        };
      }),
    );
    return results
      .map((r) => (r.status === 'fulfilled' ? r.value : null))
      .filter(Boolean);
  }

  #hitScore(song, artist, title) {
    const name = norm(titleOfHit(song));
    const nt = norm(title);
    const na = norm(artist);
    let score = 0;
    if (nt && name === nt) score += 5;
    else if (nt && name && (name.includes(nt) || nt.includes(name))) score += 2;
    if (na && artistsOfSong(song).some((a) => norm(a) === na)) score += 4;
    else if (na && artistsOfSong(song).some((a) => {
      const n = norm(a);
      return n && (n.includes(na) || na.includes(n));
    })) score += 1;
    return score;
  }

  // ---------------------------------------------------------------- covers
  async #coverSearchOnce(query, artist, title) {
    let songs = await this.#cloudSearch(query, 5);
    if (!songs.length) {
      const plain = plainQuery(query);
      if (plain && plain !== query) songs = await this.#cloudSearch(plain, 5);
    }
    return this.#pickHit(songs, artist, title);
  }

  async #findCoverHit(song) {
    const info = displayInfo(song, true);
    const query = coverQuery(song.name);
    const tries = [];
    if (query) tries.push(query);
    if (query) {
      const plain = plainQuery(query);
      if (plain && plain !== query) tries.push(plain);
    }
    if (info.title && info.title !== query) tries.push(info.title);
    if (info.artist && info.artist !== '未知歌手') tries.push(info.artist);
    for (const q of tries) {
      if (!q) continue;
      const hit = await this.#coverSearchOnce(q, info.artist, info.title);
      if (hit && this.#picOf(hit)) return hit;
      await sleep(120);
    }
    return null;
  }

  #picOf(hit) {
    if (!hit) return '';
    const album = hit.al || hit.album || null;
    let pic = album && (album.picUrl || album.picurl) ? album.picUrl || album.picurl : '';
    if (!pic) {
      const list = hit.ar || hit.artists;
      if (Array.isArray(list) && list[0]) pic = list[0].img1v1Url || list[0].img1v1url || '';
    }
    return normalizeUrl(pic || '');
  }

  async lookupName(rawName) {
    if (!rawName) return null;
    const info = { ...displayInfo({ name: rawName }, true) };
    const query = coverQuery(rawName);
    if (!query) return null;
    // 名字整理需要区分“确认没有匹配”和“网络/风控失败”：后者必须抛出，由 NameFixer 稍后重试，
    // 否则一次断网就会把歌曲永久标记成已检查，之后再也补不全歌手。
    const first = await this.#cloudSearchResult(query, 5);
    if (first.failed) {
      const err = new Error('name lookup network failed');
      err.network = true;
      throw err;
    }
    let hit = this.#pickHit(first.songs, info.artist, info.title, { strict: false });
    if (!hit) {
      const plain = plainQuery(query);
      if (plain && plain !== query) {
        const second = await this.#cloudSearchResult(plain, 5);
        if (second.failed) {
          const err = new Error('name lookup network failed');
          err.network = true;
          throw err;
        }
        hit = this.#pickHit(second.songs, info.artist, info.title, { strict: false });
      }
    }
    if (!hit) return null;
    const title = titleOfHit(hit);
    const artists = artistsOfSong(hit);
    if (!title || !artists.length) return null;
    return [artists[0], title];
  }

  getCoverFile(song) {
    if (!song) return null;
    const file = this.store.coverPath(song);
    try {
      return fs.existsSync(file) && fs.statSync(file).size > 1024 ? file : null;
    } catch {
      return null;
    }
  }

  async ensureCover(song, { force = false } = {}) {
    if (!song || !song.id) return null;
    const file = this.store.coverPath(song);
    try {
      if (!force && fs.existsSync(file) && fs.statSync(file).size > 1024) return file;
    } catch {
      /* ignore */
    }
    const missAt = this.coverMiss.get(song.id);
    if (!force && missAt && Date.now() - missAt < COVER_TTL_MS) return null;
    const inflight = this.coverInFlight.get(song.id);
    if (inflight) return inflight.task;

    const generation = this.coverGeneration;
    const controller = new AbortController();
    const entry = { generation, controller, task: null };
    entry.task = (async () => {
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const hit = await this.#findCoverHit(song);
        if (!hit) {
          this.coverMiss.set(song.id, Date.now());
          return null;
        }
        const pic = this.#picOf(hit);
        if (!pic) {
          this.coverMiss.set(song.id, Date.now());
          return null;
        }
        const sized = pic.includes('?') ? `${pic}&param=600y600` : `${pic}?param=600y600`;
        const res = await fetch(sized, {
          headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://music.163.com/' },
          signal: controller.signal,
        });
        if (!res.ok) {
          this.coverMiss.set(song.id, Date.now());
          return null;
        }
        const bytes = Buffer.from(await res.arrayBuffer());
        if (bytes.length < 1024) {
          this.coverMiss.set(song.id, Date.now());
          return null;
        }
        const type = res.headers.get('content-type') || '';
        const isImage = type.startsWith('image/') || (bytes[0] === 0xff && bytes[1] === 0xd8) || bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
        if (!isImage) {
          this.coverMiss.set(song.id, Date.now());
          return null;
        }
        if (generation !== this.coverGeneration) return null;
        const tmp = `${file}.tmp-${process.pid}-${generation}-${Date.now()}`;
        const fd = fs.openSync(tmp, 'w');
        try {
          fs.writeFileSync(fd, bytes);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        if (generation !== this.coverGeneration || controller.signal.aborted) {
          try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
          return null;
        }
        fs.renameSync(tmp, file);
        this.coverMiss.delete(song.id);
        this.logger.verbose(`cover ok ${song.name} ${bytes.length}b`);
        this.#emitCoverChanged(song.id);
        return file;
      } catch (err) {
        if (generation === this.coverGeneration) this.coverMiss.set(song.id, Date.now());
        this.logger.verbose(`cover fail ${song.name} ${err && err.name === 'AbortError' ? 'aborted' : err && err.message}`);
        return null;
      } finally {
        clearTimeout(timer);
        // 只移除自己这一代：旧任务晚到的 finally 不得误删 reset 后新发起的同 id 任务。
        if (this.coverInFlight.get(song.id) === entry) this.coverInFlight.delete(song.id);
      }
    })();
    this.coverInFlight.set(song.id, entry);
    return entry.task;
  }

  #emitCoverChanged(id) {
    this.coverChangedBuffer.add(id);
    if (this.coverChangedTimer) return;
    this.coverChangedTimer = setTimeout(() => {
      this.coverChangedTimer = null;
      const ids = [...this.coverChangedBuffer];
      this.coverChangedBuffer.clear();
      if (ids.length) this.onCoverChanged(ids);
    }, 220);
  }

  enqueueCoverPrefetch(songs, { front = false } = {}) {
    if (!Array.isArray(songs)) return;
    const added = [];
    for (const song of songs) {
      if (!song || !song.id) continue;
      if (this.coverQueued.has(song.id)) continue;
      if (this.getCoverFile(song)) continue;
      const missAt = this.coverMiss.get(song.id);
      if (missAt && Date.now() - missAt < COVER_TTL_MS) continue;
      const existing = this.store.getSong(song.id) || song;
      this.coverQueued.add(song.id);
      added.push({ id: song.id, song: existing });
    }
    if (front) this.coverQueue.unshift(...added);
    else this.coverQueue.push(...added);
    this.#pumpCoverQueue();
  }

  async #pumpCoverQueue() {
    if (this.coverWorkerRunning) return;
    this.coverWorkerRunning = true;
    try {
      while (this.coverQueue.length > 0) {
        if (this.coverPaused) break;
        const item = this.coverQueue.shift();
        this.coverQueued.delete(item.id);
        const fresh = this.store.getSong(item.id) || item.song;
        if (!fresh) continue;
        if (this.getCoverFile(fresh)) continue;
        await this.ensureCover(fresh);
        await sleep(260);
      }
    } finally {
      this.coverWorkerRunning = false;
    }
  }

  /** 更改缓存目录前调用：暂停队列，等当前封面下载器退出。 */
  async pauseCoverQueueForMove() {
    this.coverPaused = true;
    while (this.coverWorkerRunning) {
      await sleep(50);
    }
  }

  resumeCoverQueue() {
    this.coverPaused = false;
    this.#pumpCoverQueue().catch(() => {});
  }

  // ---------------------------------------------------------------- lyrics
  #missFile(songId) {
    return path.join(this.store.dirs.meta, `${this.store.safeId(songId)}.miss`);
  }

  #lyricHasRecentMiss(song) {
    try {
      const file = this.#missFile(song.id);
      if (!fs.existsSync(file)) return false;
      return Date.now() - fs.statSync(file).mtimeMs < LYRIC_MISS_TTL_MS;
    } catch {
      return false;
    }
  }

  #markLyricMiss(song) {
    try {
      fs.writeFileSync(this.#missFile(song.id), new Date().toISOString(), 'utf8');
    } catch {
      /* ignore */
    }
  }

  #clearLyricMiss(song) {
    try {
      fs.rmSync(this.#missFile(song.id), { force: true });
    } catch {
      /* ignore */
    }
  }

  /** 只读本地缓存：用户选过/改过的歌词优先，其次已自动缓存的歌词；绝不联网。 */
  getCachedLyric(song) {
    if (!song) return null;
    try {
      if (this.isDeviceLocal(song.id)) {
        const local = this.store.getLocalLyric?.(song.id);
        if (local?.lrc) {
          return {
            lrc: local.lrc,
            source: local.source || '本机歌词',
            chosen: Boolean(local.chosen),
          };
        }
      }
      const chosen = this.store.getChosenLyric(song);
      if (chosen) return { lrc: chosen.lrc, source: chosen.source || '自定义', chosen: true };
      const cached = this.store.readMetaLyric(song.id);
      if (cached) return { lrc: cached.lrc, source: cached.source || '', chosen: Boolean(cached.chosen) };
    } catch {
      /* 本地文件读失败就当没有缓存，交给后续联网兜底 */
    }
    return null;
  }

  async getLyric(song, durationMs, { force = false } = {}) {
    if (!song) return { lrc: null, source: '', chosen: false };
    if (!force) {
      const local = this.getCachedLyric(song);
      if (local) return local;
      if (this.#lyricHasRecentMiss(song)) return { lrc: null, source: '', chosen: false, notFound: true };
    }
    const key = `${song.id}:${Math.round((Number(durationMs) || 0) / 1000)}:${force ? 'f' : 'n'}`;
    const inflight = this.lyricInFlight.get(key);
    if (inflight) return inflight;
    const generation = this.lyricGeneration;
    const netFailBefore = lyricNetworkFailTick;
    const task = (async () => {
      try {
        const result = await this.fetchBestLyric(song, durationMs);
        if (generation !== this.lyricGeneration) return { lrc: null, source: '', chosen: false };
        if (!result) {
          const transient = lyricNetworkFailTick > netFailBefore;
          if (!transient) this.#markLyricMiss(song);
          this.logger.log(`lyric fetch fail ${song.name}${transient ? ' (network)' : ''}`);
          return { lrc: null, source: '', chosen: false, notFound: !transient, transient };
        }
        this.store.writeMetaLyric(song.id, result.lyric, result.label || '', false);
        if (this.isDeviceLocal(song.id)) {
          try {
            this.store.saveLocalLyric?.(song.id, {
              lrc: result.lyric,
              source: result.label || '自动匹配',
              chosen: false,
            });
            this.onLocalLyricChanged(song.id);
          } catch {
            /* 设备歌词层写失败不影响当前播放 */
          }
        }
        this.#clearLyricMiss(song);
        this.logger.log(`lyric fetch ok ${song.name} src=${result.label || ''}`);
        return {
          lrc: result.lyric,
          source: result.label || '自动匹配',
          chosen: false,
          fetched: true,
        };
      } catch (err) {
        // 抛异常按短暂网络失败处理：不写持久 miss，下次还可以立即重试。
        this.logger.log(`lyric fetch fail ${song.name} ${err && err.message}`);
        return { lrc: null, source: '', chosen: false, notFound: false, transient: true };
      } finally {
        this.lyricInFlight.delete(key);
      }
    })();
    this.lyricInFlight.set(key, task);
    return task;
  }

  async #lrclibCandidates(title, artist, signal = null) {
    try {
      const url =
        'https://lrclib.net/api/search?track_name=' +
        encodeURIComponent(title) +
        '&artist_name=' +
        encodeURIComponent(artist || '');
      const { json } = await fetchJson(url, { referer: 'https://lrclib.net/', timeoutMs: 9000, signal });
      if (!Array.isArray(json)) return [];
      return json
        .slice(0, 8)
        .map((item) => ({
          source: 'LRCLIB',
          label: `LRCLIB · ${item.trackName || title}${item.artistName ? ` - ${item.artistName}` : ''}`,
          lyric: item.syncedLyrics || '',
          candTitle: item.trackName || title,
          candArtist: item.artistName || '',
          candDurationMs: (Number(item.duration) || 0) * 1000,
        }))
        .filter((item) => isUsableLyric(item.lyric));
    } catch {
      return [];
    }
  }

  async #qqCandidates(query, title, signal = null) {
    const out = [];
    try {
      const searchUrl =
        'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?format=json&p=1&n=3&w=' +
        encodeURIComponent(query) +
        '&cr=1';
      const { json } = await fetchJson(searchUrl, { referer: 'https://y.qq.com/', timeoutMs: 8000, signal });
      const list = json && json.data && json.data.song && Array.isArray(json.data.song.list)
        ? json.data.song.list
        : [];
      const slices = list.slice(0, 3);
      const results = await Promise.allSettled(
        slices.map(async (item) => {
          const mid = item && item.songmid;
          if (!mid) return null;
          const url =
            'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' +
            encodeURIComponent(mid) +
            '&format=json&nobase64=1&g_tk=5381';
          const { json: lyricJson, text } = await fetchJson(url, { referer: 'https://y.qq.com/', timeoutMs: 8000, signal });
          let lyric = lyricJson && typeof lyricJson.lyric === 'string' ? lyricJson.lyric : '';
          if (lyric && !lyric.includes('[')) lyric = decodeMaybe(text, 'lyric');
          lyric = decodeHtml(lyric || '');
          if (!isUsableLyric(lyric)) return null;
          const singers = Array.isArray(item.singer)
            ? item.singer.map((s) => (s && s.name) || '').filter(Boolean).join(' / ')
            : '';
          return {
            source: 'QQ音乐',
            label: `QQ音乐 · ${item.songname || title}${singers ? ` - ${singers}` : ''}`,
            lyric,
            candTitle: item.songname || title,
            candArtist: singers,
            candDurationMs: (Number(item.interval) || 0) * 1000,
          };
        }),
      );
      for (const r of results) if (r.status === 'fulfilled' && r.value) out.push(r.value);
    } catch {
      /* ignore */
    }
    return out;
  }

  async #kugouCandidates(query, title, signal = null) {
    const out = [];
    try {
      const url =
        'https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=' + encodeURIComponent(query);
      const { json } = await fetchJson(url, { referer: 'https://www.kugou.com/', timeoutMs: 8000, signal });
      const candidates = json && Array.isArray(json.candidates) ? json.candidates : [];
      const results = await Promise.allSettled(
        candidates.slice(0, 3).map(async (item) => {
          if (!item || !item.id || !item.accesskey) return null;
          const dl =
            'https://lyrics.kugou.com/download?ver=1&client=pc&id=' +
            encodeURIComponent(item.id) +
            '&accesskey=' +
            encodeURIComponent(item.accesskey) +
            '&fmt=lrc&charset=utf8';
          const { text } = await fetchJson(dl, { referer: 'https://www.kugou.com/', timeoutMs: 8000, signal });
          let lyric = decodeMaybe(text, 'content');
          lyric = decodeHtml(lyric || '');
          if (!isUsableLyric(lyric)) return null;
          return {
            source: '酷狗',
            label: `酷狗 · ${item.song || title}${item.singername ? ` - ${item.singername}` : ''}`,
            lyric,
            candTitle: item.song || title,
            candArtist: item.singername || '',
            candDurationMs: (Number(item.duration) || 0) * 1000,
          };
        }),
      );
      for (const r of results) if (r.status === 'fulfilled' && r.value) out.push(r.value);
    } catch {
      /* ignore */
    }
    return out;
  }

  async fetchBestLyric(song, durationMs) {
    const info = displayInfo(song, true);
    const artist = info.artist === '未知歌手' ? '' : info.artist;
    const title = info.title || coverQuery(song.name);
    const query = artist ? `${artist} ${title}` : title;
    // 四个源一起并行，避免先取到“标题相近但版本不对”的 NetEase/LRCLIB 后就不再查询 QQ/酷狗。
    const [netease, lrclib, qq, kugou] = await Promise.all([
      this.#neteaseCandidates(artist, title, 8),
      this.#lrclibCandidates(title, artist),
      this.#qqCandidates(query, title),
      this.#kugouCandidates(query, title),
    ]);
    const candidates = [...netease, ...lrclib, ...qq, ...kugou];
    if (candidates.length === 0) return null;
    const decorated = candidates.map((item) => {
      const parsed = parseLrc(item.lyric);
      const endMs = lyricLastTimeMs(item.lyric, parsed);
      return { ...item, endMs };
    });
    const best = this.#pickBestLyric(decorated, durationMs, { title, artist });
    if (!best) return null;
    const actual = Number(durationMs) || 0;
    if (actual > 0) {
      const diff = best.candDurationMs ? Math.abs(best.candDurationMs - actual) : best.diffMs;
      if (diff > 30000) return null;
    }
    return { lyric: best.lyric, label: best.label, endMs: best.endMs, diffMs: best.diffMs };
  }

  #lyricTitleMatch(source, label, title) {
    // label 形如 「网易云 · 在人间」 / 「LRCLIB · 在人间 - 王建房」
    const part = String(label || '').split('·').slice(1).join('·');
    const name = part.split(' - ')[0] || part;
    const nt = norm(title);
    const nn = norm(name);
    if (!nt || !nn) return 0;
    if (nt === nn) return 1;
    if (nn.includes(nt) || nt.includes(nn)) return 0;
    return -1;
  }

  #pickBestLyric(candidates, durationMs, meta = {}) {
    if (!candidates.length) return null;
    const scored = candidates.map((item, index) => {
      const result = lyricScore(item, {
        title: meta.title || '',
        artist: meta.artist || '',
        durationMs: Number(durationMs) || 0,
      });
      return { ...item, diffMs: result.diffMs, _score: result.score, _index: index };
    });
    scored.sort((a, b) => b._score - a._score || a.diffMs - b.diffMs || a._index - b._index);
    if (!scored[0] || scored[0]._score < 10) return null;
    return scored[0];
  }

  async searchLyrics(title, artist, durationMs) {
    const cleanTitle = String(title || '').trim();
    const cleanArtist = String(artist || '').trim();
    if (!cleanTitle) return [];
    const cacheKey = lyricSearchCacheKey(cleanTitle, cleanArtist, durationMs);
    const cached = this.lyricSearchCache.get(cacheKey);
    if (cached) return cached;
    const pending = this.lyricSearchPending.get(cacheKey);
    if (pending) return structuredClone(await pending);
    const task = this.#searchLyricsNetwork(cleanTitle, cleanArtist, durationMs);
    this.lyricSearchPending.set(cacheKey, task);
    try {
      const result = await task;
      // 空结果/全源超时可能只是临时网络失败，不写 10 分钟长缓存；只缓存非空有效结果。
      if (result.length > 0) this.lyricSearchCache.set(cacheKey, result);
      return structuredClone(result);
    } finally {
      if (this.lyricSearchPending.get(cacheKey) === task) this.lyricSearchPending.delete(cacheKey);
    }
  }

  async #searchLyricsNetwork(cleanTitle, cleanArtist, durationMs) {
    const query = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
    const startedAt = Date.now();
    const controller = new AbortController();
    let abortTimer = null;
    let fallbackTimer = null;
    let timedOut = false;
    const budget = new Promise((resolve) => {
      abortTimer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, LYRIC_SEARCH_BUDGET_MS);
      abortTimer.unref?.();
      // 极端情况下底层未响应 abort：稍后直接结束等待，返回已完成源的结果；
      // 被放弃的任务即使晚到也只写各自局部数组，不会回写本次结果或缓存。
      fallbackTimer = setTimeout(() => resolve(null), LYRIC_SEARCH_BUDGET_MS + 250);
      fallbackTimer.unref?.();
    });
    let groups = null;
    try {
      groups = await Promise.race([
        Promise.all([
          // 四源并行；共用本次搜索的取消令牌，到点真正中止未完成 HTTP 请求。
          this.#neteaseCandidates(cleanArtist, cleanTitle, 5, controller.signal),
          this.#lrclibCandidates(cleanTitle, cleanArtist, controller.signal),
          this.#qqCandidates(query, cleanTitle, controller.signal),
          this.#kugouCandidates(query, cleanTitle, controller.signal),
        ]),
        budget,
      ]);
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
      if (fallbackTimer) clearTimeout(fallbackTimer);
    }
    const [netease, lrclib, qq, kugou] = Array.isArray(groups)
      ? groups
      : [[], [], [], []];
    const all = [...netease, ...lrclib, ...qq, ...kugou];
    const seen = new Set();
    const out = [];
    for (const item of all) {
      if (!isUsableLyric(item.lyric)) continue;
      const parsed = parseLrc(item.lyric);
      const endMs = lyricLastTimeMs(item.lyric, parsed);
      const firstLine = parsed.lines[0] ? parsed.lines[0].text : '';
      const key = `${parsed.lines.length}:${firstLine}:${endMs}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        id: `${out.length}-${key.length}`,
        source: item.source,
        label: item.label,
        lyric: item.lyric,
        candTitle: item.candTitle,
        candArtist: item.candArtist,
        candDurationMs: item.candDurationMs,
        endMs,
        diffMs: durationMs > 0 ? Math.abs(endMs - durationMs) : 0,
      });
    }
    const sorted = out
      .map((item) => {
        const scored = lyricScore(item, { title: cleanTitle, artist: cleanArtist, durationMs: Number(durationMs) || 0 });
        return { ...item, diffMs: scored.diffMs, _score: scored.score };
      })
      .sort((a, b) => b._score - a._score || a.diffMs - b.diffMs);
    const result = sorted.slice(0, 24);
    try {
      this.logger?.log?.(
        `lyric search sources=${all.length} result=${result.length} ms=${Date.now() - startedAt}${timedOut || controller.signal.aborted ? ' budget-aborted' : ''}`,
      );
    } catch {
      /* ignore */
    }
    return result;
  }
}
