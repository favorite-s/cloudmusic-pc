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

const NETEASE_SEARCH = 'https://music.163.com/api/search/get?s=';
const NETEASE_CLOUD = 'https://music.163.com/api/cloudsearch/pc?s=';
const NETEASE_LYRIC = 'https://music.163.com/api/song/lyric?id=';
// 网络失败不能当“确认无结果”缓存 6 小时；失败 miss 只做较短退避，过一会自动再试。
const COVER_TTL_MS = 15 * 60 * 1000;
const LYRIC_MISS_TTL_MS = 2 * 60 * 60 * 1000;
let lyricNetworkFailTick = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchText(url, { referer = '', timeoutMs = 9000, headers = {} } = {}) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': DESKTOP_UA,
      ...(referer ? { Referer: referer } : {}),
      ...headers,
    },
    signal: AbortSignal.timeout(timeoutMs),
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

export class Metadata {
  constructor({ store, logger, onCoverChanged }) {
    this.store = store;
    this.logger = logger;
    this.onCoverChanged = onCoverChanged || (() => {});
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
  }

  resetCoverMemory() {
    this.coverGeneration += 1;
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
  async #searchSongs(query, limit = 5) {
    const url = `${NETEASE_SEARCH}${encodeURIComponent(query)}&type=1&limit=${limit}`;
    const { json } = await fetchJson(url, { referer: 'https://music.163.com/', timeoutMs: 8000 });
    const songs = json && json.result && Array.isArray(json.result.songs) ? json.result.songs : [];
    return songs;
  }

  async #cloudSearch(query, limit = 5) {
    const url = `${NETEASE_CLOUD}${encodeURIComponent(query)}&type=1&limit=${limit}&offset=0`;
    const { json } = await fetchJson(url, { referer: 'https://music.163.com/', timeoutMs: 8000 });
    const songs = json && json.result && Array.isArray(json.result.songs) ? json.result.songs : [];
    return songs;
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

  async #netEaseLyricForSongId(id) {
    if (!id) return '';
    const url = `${NETEASE_LYRIC}${encodeURIComponent(String(id))}&lv=1&kv=1&tv=-1`;
    const { json } = await fetchJson(url, { referer: 'https://music.163.com/', timeoutMs: 8000 });
    const lyric = json && json.lrc && typeof json.lrc.lyric === 'string' ? json.lrc.lyric : '';
    return isUsableLyric(lyric) ? decodeHtml(lyric) : '';
  }

  async #neteaseCandidates(artist, title, limit = 5) {
    const queries = [];
    const q1 = `${artist || ''} ${title || ''}`.trim();
    if (q1) queries.push(q1);
    if (title && q1 !== title) queries.push(title);
    let songs = [];
    for (const query of queries) {
      songs = await this.#searchSongs(query, limit);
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
        const lyric = await this.#netEaseLyricForSongId(song.id);
        return lyric ? { source: '网易云', label: `网易云 · ${song.name || title}`, lyric } : null;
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
    let hit = this.#pickHit(await this.#cloudSearch(query, 5), info.artist, info.title, { strict: false });
    if (!hit) {
      const plain = plainQuery(query);
      if (plain && plain !== query) {
        hit = this.#pickHit(await this.#cloudSearch(plain, 5), info.artist, info.title, { strict: false });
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
    if (inflight) return inflight;

    const generation = this.coverGeneration;
    const task = (async () => {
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
          signal: AbortSignal.timeout(12000),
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
        const tmp = `${file}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, bytes);
        try {
          fs.renameSync(tmp, file);
        } catch {
          fs.writeFileSync(file, bytes);
          fs.rmSync(tmp, { force: true });
        }
        this.coverMiss.delete(song.id);
        this.logger.verbose(`cover ok ${song.name} ${bytes.length}b`);
        this.#emitCoverChanged(song.id);
        return file;
      } catch (err) {
        this.coverMiss.set(song.id, Date.now());
        this.logger.verbose(`cover fail ${song.name} ${err && err.message}`);
        return null;
      } finally {
        this.coverInFlight.delete(song.id);
      }
    })();
    this.coverInFlight.set(song.id, task);
    return task;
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

  async #lrclibCandidates(title, artist) {
    try {
      const url =
        'https://lrclib.net/api/search?track_name=' +
        encodeURIComponent(title) +
        '&artist_name=' +
        encodeURIComponent(artist || '');
      const { json } = await fetchJson(url, { referer: 'https://lrclib.net/', timeoutMs: 9000 });
      if (!Array.isArray(json)) return [];
      return json
        .slice(0, 8)
        .map((item) => ({
          source: 'LRCLIB',
          label: `LRCLIB · ${item.trackName || title}${item.artistName ? ` - ${item.artistName}` : ''}`,
          lyric: item.syncedLyrics || '',
        }))
        .filter((item) => isUsableLyric(item.lyric));
    } catch {
      return [];
    }
  }

  async #qqCandidates(query, title) {
    const out = [];
    try {
      const searchUrl =
        'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?format=json&p=1&n=3&w=' +
        encodeURIComponent(query) +
        '&cr=1';
      const { json } = await fetchJson(searchUrl, { referer: 'https://y.qq.com/', timeoutMs: 8000 });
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
          const { json: lyricJson, text } = await fetchJson(url, { referer: 'https://y.qq.com/', timeoutMs: 8000 });
          let lyric = lyricJson && typeof lyricJson.lyric === 'string' ? lyricJson.lyric : '';
          if (lyric && !lyric.includes('[')) lyric = decodeMaybe(text, 'lyric');
          lyric = decodeHtml(lyric || '');
          if (!isUsableLyric(lyric)) return null;
          return { source: 'QQ音乐', label: `QQ音乐 · ${item.songname || title}`, lyric };
        }),
      );
      for (const r of results) if (r.status === 'fulfilled' && r.value) out.push(r.value);
    } catch {
      /* ignore */
    }
    return out;
  }

  async #kugouCandidates(query, title) {
    const out = [];
    try {
      const url =
        'https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=' + encodeURIComponent(query);
      const { json } = await fetchJson(url, { referer: 'https://www.kugou.com/', timeoutMs: 8000 });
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
          const { text } = await fetchJson(dl, { referer: 'https://www.kugou.com/', timeoutMs: 8000 });
          let lyric = decodeMaybe(text, 'content');
          lyric = decodeHtml(lyric || '');
          if (!isUsableLyric(lyric)) return null;
          return { source: '酷狗', label: `酷狗 · ${item.song || title}`, lyric };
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
    let candidates = [];
    const [netease, lrclib] = await Promise.all([
      this.#neteaseCandidates(artist, title, 5),
      this.#lrclibCandidates(title, artist),
    ]);
    candidates = [...netease, ...lrclib];

    const decorated = candidates.map((item) => {
      const parsed = parseLrc(item.lyric);
      const endMs = lyricLastTimeMs(item.lyric, parsed);
      return { ...item, endMs, titleMatch: this.#lyricTitleMatch(item.source, item.label, title) };
    });
    let best = this.#pickBestLyric(decorated, durationMs);
    if (candidates.length === 0 || (best && best.diffMs > 6000)) {
      const [qq, kugou] = await Promise.all([
        this.#qqCandidates(query, title),
        this.#kugouCandidates(query, title),
      ]);
      const extra = [...qq, ...kugou].map((item) => {
        const parsed = parseLrc(item.lyric);
        const endMs = lyricLastTimeMs(item.lyric, parsed);
        return { ...item, endMs, titleMatch: this.#lyricTitleMatch(item.source, item.label, title) };
      });
      decorated.push(...extra);
      best = this.#pickBestLyric(decorated, durationMs);
    }
    if (!best) return null;
    if (durationMs > 0 && best.diffMs > 30000) return null;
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

  #pickBestLyric(candidates, durationMs) {
    if (!candidates.length) return null;
    const dur = Number(durationMs) || 0;
    const scored = candidates.map((item, index) => {
      const diff = dur > 0 ? Math.abs((item.endMs || 0) - dur) : 0;
      const penalty = item.titleMatch < 0 ? 1 : 0;
      return { ...item, diffMs: diff, _score: penalty * 60000 + diff, _index: index };
    });
    scored.sort((a, b) => a._score - b._score || a._index - b._index);
    return scored[0];
  }

  async searchLyrics(title, artist, durationMs) {
    const cleanTitle = String(title || '').trim();
    const cleanArtist = String(artist || '').trim();
    if (!cleanTitle) return [];
    const query = cleanArtist ? `${cleanArtist} ${cleanTitle}` : cleanTitle;
    const [netease, lrclib, qq, kugou] = await Promise.all([
      this.#neteaseCandidates(cleanArtist, cleanTitle, 5),
      this.#lrclibCandidates(cleanTitle, cleanArtist),
      this.#qqCandidates(query, cleanTitle),
      this.#kugouCandidates(query, cleanTitle),
    ]);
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
        endMs,
        diffMs: durationMs > 0 ? Math.abs(endMs - durationMs) : 0,
      });
    }
    out.sort((a, b) => a.diffMs - b.diffMs);
    return out.slice(0, 24);
  }
}
