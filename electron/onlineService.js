/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 在线搜索 / 在线试听 / 在线结果上传 的主进程编排。
 * - 在线源由用户在设置里自行添加；默认没有任何预置连接。
 * - 试听走现有主播放器：临时合成 `local:online:<hash>`，不写云盘曲库、不写本地音乐、
 *   不写共享收藏名单；设备歌词与偏移按设备层保存。
 * - 上传：下载并校验 → 用户自己的 /云盘音乐 → 不覆盖同名 → 增量加入当前账号云盘曲库。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  ONLINE_QUALITY,
  newSourceId,
  normalizeOnlineConfig,
  normalizeSource,
  resolveTrack,
  searchAll,
  testSources,
} from './onlineSearch.js';
import {
  CloudUploader,
  buildUploadFileName,
  extOfResolved,
  uniqueFileName,
  validateAudioHeader,
} from './onlineUploader.js';
import { LxRuntime } from './onlineLx.js';
import { suggestKeywords } from './onlineSuggest.js';
import { fetchOnlineComments } from './onlineComments.js';
import { searchBuiltinKw } from './onlineBuiltin.js';
import { fetchLeaderboardChart, fetchLeaderboardCovers, getLeaderboardCharts } from './onlineLeaderboard.js';
import { filterPromoTracks } from '../shared/onlineFilter.js';
import { isMcloudAuthError } from './mcloudClient.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const MIN_UPLOAD_BYTES = 2 * 1024 * 1024;
const PREVIEW_PREFIX = 'local:online:';
const PREVIEW_LIMIT = 10;

function sha1(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readHead(filePath, length = 12) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(length);
    const n = fs.readSync(fd, buf, 0, length, 0);
    return buf.subarray(0, n);
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

function safeError(err) {
  const message = err && err.message ? String(err.message) : String(err || '未知错误');
  return message.length > 200 ? message.slice(0, 200) : message;
}

function formatSizeShort(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

function dedupeName(text) {
  return String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function qualityScore(text) {
  const s = String(text || '').toLowerCase();
  if (/flac24bit|hires|master|atmos|24bit/.test(s)) return 110;
  if (/flac/.test(s)) return 100;
  if (/320k/.test(s)) return 60;
  if (/192k/.test(s)) return 50;
  if (/128k/.test(s)) return 40;
  return 30;
}

// 界面展示层统一去掉国内主流音乐 App 名称，避免不必要的麻烦（内部逻辑与日志仍保留原平台标识）。
const NEUTRAL_WORD_RULES = [
  [/网易云音乐|网易云/g, '云乐'],
  [/QQ\s*音乐|QQ音乐/gi, 'Q乐'],
  [/酷我音乐|酷我/g, '小蜗音乐'],
  [/酷狗音乐|酷狗/g, '小汪音乐'],
  [/咪咕音乐|咪咕/g, '咪乐'],
  [/汽水音乐|汽水/g, '气泡音乐'],
];
function neutralizePlatformWords(text) {
  let value = String(text == null ? '' : text);
  for (const [pattern, replacement] of NEUTRAL_WORD_RULES) value = value.replace(pattern, replacement);
  return value;
}

export class OnlineService {
  constructor({ store, cloud, logger, dataDir, emitProgress, onUploaded, lxFetch, onSearchUpdated, onUploadsSynced, onLeaderboardUpdated, builtinSearch = false }) {
    this.store = store;
    this.cloud = cloud;
    this.logger = logger || { log: () => {}, verbose: () => {} };
    this.dataDir = dataDir || store.dataDir;
    this.emitProgress = typeof emitProgress === 'function' ? emitProgress : () => {};
    this.onUploaded = typeof onUploaded === 'function' ? onUploaded : () => {};
    this.onSearchUpdated = typeof onSearchUpdated === 'function' ? onSearchUpdated : () => {};
    this.onUploadsSynced = typeof onUploadsSynced === 'function' ? onUploadsSynced : () => {};
    this.onLeaderboardUpdated = typeof onLeaderboardUpdated === 'function' ? onLeaderboardUpdated : () => {};
    this.suggestFetch = typeof lxFetch === 'function' ? lxFetch : null;
    // 公开版默认不内置任何在线搜索/榜单源；仅内部开发环境显式设置环境变量才启用。
    this.builtinSearch = builtinSearch === true;
    this.uploader = new CloudUploader({ cloud, logger: this.logger });
    this.lx = new LxRuntime({ logger: this.logger, fetchImpl: lxFetch });
    this.tracks = new Map();
    this.previewSongs = new Map();
    this.previewByKey = new Map();
    this.uploading = new Set();
    this.searchSeq = 0;
    this.searchBase = null;
    this.resolvedCache = new Map();
    this.resolvePending = new Map();
    this.songCommentsCache = new Map();
    this.songCommentsPending = new Map();
    this.leaderboardSizes = new Map();
    this.leaderboardSeq = 0;
    this.leaderboardWarmPromise = null;
    this.leaderboardUsed = false;
    this.uploadsRefreshRunning = false;
    this.previewDir = path.join(this.dataDir, 'online-preview');
    this.tmpDir = path.join(this.dataDir, 'online-tmp');
    try {
      fs.mkdirSync(this.previewDir, { recursive: true });
      fs.mkdirSync(this.tmpDir, { recursive: true });
    } catch {
      /* ignore */
    }
  }

  getConfig() {
    return this.store.getOnlineConfig();
  }

  saveConfig(raw) {
    const normalized = normalizeOnlineConfig(raw);
    const seen = new Set();
    normalized.sources = normalized.sources
      .filter((source) => source && source.baseUrl)
      .map((source) => {
        let id = source.id || '';
        if (!id || seen.has(id)) id = newSourceId();
        seen.add(id);
        return { ...source, id };
      });
    const saved = this.store.setOnlineConfig(normalized);
    try {
      this.lx.clearCache();
    } catch {
      /* ignore */
    }
    this.resolvedCache.clear();
    this.resolvePending.clear();
    this.logger.log(`online config saved sources=${saved.sources.length} enabled=${saved.enabled}`);
    return saved;
  }

  async test(draft) {
    const config = this.store.getOnlineConfig();
    let sources = config.sources || [];
    if (draft && typeof draft === 'object' && !Array.isArray(draft)) {
      const one = normalizeSource({ ...draft, enabled: true });
      sources = [one];
    }
    if (!sources.some((source) => source.enabled)) return [];
    const protoSources = sources.filter((source) => source.enabled && source.type !== 'lx');
    const lxSources = sources.filter((source) => source.enabled && source.type === 'lx');
    const results = [];
    if (protoSources.length > 0) {
      results.push(...(await testSources(protoSources, { quality: config.quality, logger: this.logger })));
    }
    for (const source of lxSources) {
      results.push(await this.lx.testSource(source));
    }
    return results;
  }

  publicTrack(track) {
    return {
      key: track.key,
      sourceId: track.sourceId,
      sourceKind: track.sourceKind,
      sourceLabel: neutralizePlatformWords(track.sourceLabel),
      sourceDetail: neutralizePlatformWords(track.sourceDetail),
      id: track.id,
      name: track.name,
      artist: track.artist,
      album: track.album,
      coverUrl: track.coverUrl || track.picUrl || '',
      durationMs: Number(track.durationMs) || 0,
      qualitySummary: neutralizePlatformWords(track.qualitySummary || ''),
      sizeBytes: Number(track.sizeBytes) || 0,
    };
  }

  async search(keyword) {
    const kw = String(keyword == null ? '' : keyword).trim();
    const config = this.store.getOnlineConfig();
    this.tracks.clear();
    this.resolvedCache.clear();
    this.resolvePending.clear();
    const searchId = ++this.searchSeq;
    this.searchBase = null;
    let result;
    try {
      if (!config.enabled) {
        result = { tracks: [], errors: ['在线搜索未开启：到 设置 → 在线音乐源 打开'] };
      } else {
        const protoSources = (config.sources || []).filter((source) => source.type !== 'lx');
        const lxSources = (config.sources || []).filter((source) => source.type === 'lx');
        // 内置/协议源/LX 源同时开始，任何一类先返回都能先展示，不再串行互相等待。
        const builtinPromise = this.builtinSearch
          ? searchBuiltinKw(kw, { fetchImpl: this.suggestFetch, logger: this.logger })
          : Promise.resolve({ tracks: [], errors: [] });
        const protoPromise = protoSources.some((source) => source.enabled)
          ? searchAll(protoSources, kw, { quality: config.quality, logger: this.logger })
          : Promise.resolve({ tracks: [], errors: [] });
        const emitPartial = (rawTracks) => {
          if (this.searchSeq !== searchId) return;
          const filtered = filterPromoTracks(rawTracks || []).tracks;
          if (!filtered.length) return;
          for (const track of filtered) {
            if (track && track.key) this.tracks.set(track.key, track);
          }
          const published = filtered.map((track) => this.publicTrack(track));
          this.searchBase = { searchId, tracks: filtered };
          try {
            this.onSearchUpdated({ searchId, tracks: published, complete: false, partial: true });
          } catch {
            /* 事件推送失败不影响最终结果 */
          }
        };
        const lxPromise = (config.enabled && lxSources.length > 0
          ? this.lx.searchAll(lxSources, kw, { quality: config.quality, onPartial: emitPartial })
          : Promise.resolve({ tracks: [], errors: [] })
        ).catch((err) => ({ tracks: [], errors: [`LX 音源搜索失败：${safeError(err)}`] }));
        const [builtinResult, protoResult, lxResult] = await Promise.all([builtinPromise, protoPromise, lxPromise]);
        result = {
          tracks: [...builtinResult.tracks, ...lxResult.tracks, ...protoResult.tracks],
          errors: [...(builtinResult.errors || []), ...(lxResult.errors || []), ...(protoResult.errors || [])],
        };
      }
    } catch (err) {
      result = { tracks: [], errors: [`搜索失败：${safeError(err)}`] };
    }
    // 二次闸门：任何新增音源接入聚合后都在这里统一过滤，确保不会进入 tracks/searchBase 缓存。
    const filteredResult = filterPromoTracks(result.tracks || []);
    result.tracks = filteredResult.tracks;
    if (filteredResult.dropped.length > 0) {
      this.logger.log(`online search filtered promo=${filteredResult.dropped.length}`);
    }
    for (const track of result.tracks || []) {
      if (track && track.key) this.tracks.set(track.key, track);
    }
    const tracks = (result.tracks || []).map((track) => this.publicTrack(track));
    this.logger.log(`online search kw=${kw.slice(0, 40)} tracks=${tracks.length} errors=${(result.errors || []).length} filteredPromo=${filteredResult.dropped.length}`);
    // 有结果时只在诊断日志记录各源具体错误；界面不把长错误列表当成报错打扰用户。
    for (const detail of result.errors || []) {
      this.logger.log(`online search error detail ${String(detail).slice(0, 300)}`);
    }
    this.searchBase = { searchId, tracks: result.tracks || [] };
    const lxTracks = (result.tracks || []).filter((track) => track.sourceKind === 'lx');
    if (lxTracks.length > 0 && this.searchSeq === searchId) {
      // 先把结果交给界面（秒开），大小 / 去重 / 无损优先排序在后台分批回传。
      void this.#enrichSearch(searchId, lxTracks, config.quality).catch((err) => {
        this.logger.log(`online search enrich failed ${safeError(err)}`);
      });
    }
    return { tracks, errors: result.errors || [], searchId, lxPending: lxTracks.length };
  }

  async suggest(keyword) {
    const config = this.store.getOnlineConfig();
    if (!config.enabled || !this.builtinSearch) return [];
    try {
      return await suggestKeywords(keyword, { fetchImpl: this.suggestFetch, logger: this.logger });
    } catch (err) {
      this.logger.log(`online suggest failed ${safeError(err)}`);
      return [];
    }
  }

  async leaderboardCharts() {
    if (!this.builtinSearch) return [];
    return getLeaderboardCharts();
  }

  /** 启动后空闲预热榜单缓存（只拉榜单数据，不触发后台大小解析/封面请求），打开排行榜页时直接命中。 */
  async warmLeaderboard() {
    if (!this.builtinSearch || this.leaderboardUsed || this.leaderboardWarmPromise) return;
    this.leaderboardWarmPromise = fetchLeaderboardChart('93', { fetchImpl: this.suggestFetch, logger: this.logger });
    try {
      await this.leaderboardWarmPromise;
    } catch {
      /* ignore */
    }
  }

  async leaderboardCovers(ids) {
    if (!this.builtinSearch) return {};
    return fetchLeaderboardCovers(ids, { fetchImpl: this.suggestFetch });
  }

  async leaderboard(chartId) {
    if (!this.builtinSearch) throw new Error('公开版不内置在线榜单与音乐源，请先在设置中添加自己的在线连接');
    this.leaderboardUsed = true;
    // 如果预热已在进行，直接等同一个 Promise（在线榜单模块有缓存），避免重复请求相互抢带宽。
    if (String(chartId) === '93' && this.leaderboardWarmPromise) {
      await this.leaderboardWarmPromise.catch(() => {});
    }
    const result = await fetchLeaderboardChart(chartId, { fetchImpl: this.suggestFetch, logger: this.logger });
    for (const track of result.tracks) this.tracks.set(track.key, track);
    const sizes = this.leaderboardSizes.get(result.chartId) || new Map();
    this.leaderboardSizes.set(result.chartId, sizes);
    const quality = this.store.getOnlineConfig().quality;
    // 大小在后台用 LX 源解析（仅前 30 首，14 路并发）；榜单先秒出，大小逐步回填。
    void this.#enrichLeaderboard(result.chartId, result.tracks.slice(0, 24), quality).catch(() => {});
    const tracks = result.tracks.map((track) => {
      const pub = this.publicTrack(track);
      const known = sizes.get(track.key);
      if (known && known.sizeBytes) {
        pub.sizeBytes = known.sizeBytes;
        if (known.resolvedQuality) pub.resolvedQuality = known.resolvedQuality;
      }
      return pub;
    });
    return {
      chartId: result.chartId,
      name: result.name,
      info: result.info,
      pub: result.pub,
      tracks,
    };
  }

  async #enrichLeaderboard(chartId, rawTracks, quality) {
    if (!rawTracks.length) return;
    const seq = ++this.leaderboardSeq;
    let sizes = this.leaderboardSizes.get(chartId);
    if (!sizes) {
      sizes = new Map();
      this.leaderboardSizes.set(chartId, sizes);
    }
    let cursor = 0;
    let dirty = false;
    let last = 0;
    const flush = () => {
      if (!dirty || seq !== this.leaderboardSeq) return;
      dirty = false;
      const payload = {};
      for (const [key, value] of sizes) {
        if (value && value.sizeBytes) payload[key] = value;
      }
      try {
        this.onLeaderboardUpdated({ chartId, sizes: payload });
      } catch {
        /* ignore */
      }
    };
    const worker = async () => {
      while (cursor < rawTracks.length) {
        if (seq !== this.leaderboardSeq) return;
        const track = rawTracks[cursor++];
        if (sizes.has(track.key)) continue;
        try {
          const resolved = await this.#resolveBuiltinDirect(track, quality);
          sizes.set(track.key, { sizeBytes: Number(resolved.sizeBytes) || 0, resolvedQuality: resolved.quality || '' });
        } catch {
          sizes.set(track.key, { sizeBytes: 0, failed: true });
        }
        dirty = true;
        if (Date.now() - last > 300) {
          last = Date.now();
          flush();
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(14, rawTracks.length) }, () => worker()));
    flush();
  }

  async #resolveBuiltinDirect(track, quality, { force = false } = {}) {
    const cached = this.resolvedCache.get(track.key);
    if (!force && cached && cached.expiresAt > Date.now()) return cached.resolved;
    const sources = (this.store.getOnlineConfig().sources || []).filter(
      (source) => source.type === 'lx' && source.enabled !== false && source.baseUrl,
    );
    if (!sources.length) throw new Error('未配置 LX 音源');
    const resolved = await this.lx.resolveTrack({ ...track, sourceKind: 'lx' }, sources, { quality });
    if (!resolved || !resolved.url) throw new Error('没有取到播放地址');
    this.resolvedCache.set(track.key, { resolved, expiresAt: Date.now() + 5 * 60 * 1000 });
    return resolved;
  }

  async comments(key, options = {}) {
    const { track } = await this.#getTrack(key);
    return fetchOnlineComments(track, {
      tab: options && options.tab === 'latest' ? 'latest' : 'hot',
      page: Number(options && options.page) || 1,
      fetchImpl: this.suggestFetch,
      logger: this.logger,
    });
  }

  /**
   * 云盘/本地歌曲的评论：若它是当前在线试听曲目（有 onlineKey）用原曲目；
   * 否则按“歌名 + 歌手”用网易云同名歌曲评论兜底（界面会明确标注）。
   */
  async commentsForSong(song, options = {}) {
    const safe = song && typeof song === 'object' ? song : {};
    const key = String(safe.key || '');
    const tab = options && options.tab === 'latest' ? 'latest' : 'hot';
    const page = Number(options && options.page) || 1;
    const cacheKey = `${key}|${safe.name || ''}|${safe.artist || ''}|${tab}|${page}`;
    const hit = this.songCommentsCache.get(cacheKey);
    if (hit && Date.now() - hit.ts < 5 * 60 * 1000) return hit.value;
    if (this.songCommentsPending.has(cacheKey)) return this.songCommentsPending.get(cacheKey);
    const task = this.#commentsForSongUncached(safe, tab, page);
    this.songCommentsPending.set(cacheKey, task);
    try {
      const value = await task;
      if (this.songCommentsCache.size >= 80) this.songCommentsCache.delete(this.songCommentsCache.keys().next().value);
      this.songCommentsCache.set(cacheKey, { ts: Date.now(), value });
      return value;
    } finally {
      this.songCommentsPending.delete(cacheKey);
    }
  }

  async #commentsForSongUncached(safe, tab, page) {
    const key = String(safe.key || '');
    let track = key ? this.tracks.get(key) : null;
    let kwMatched = null;
    if (!track) {
      const name = String(safe.name || '').trim();
      const artist = String(safe.artist || '').trim();
      if (!name) throw new Error('缺少歌名，无法查找评论');
      // 网易云同名兜底提前并行发起；如果酷我匹配成功且带评论，就直接返回酷我结果（不等网易云）。
      const neTrack = { key: `song:${name}|${artist}`, name, artist, lxPlatform: '', lxMusicInfo: null };
      const nePromise = fetchOnlineComments(neTrack, {
        tab,
        page,
        fetchImpl: this.suggestFetch,
        logger: this.logger,
      });
      nePromise.catch(() => {});
      // 云盘/本地歌曲：先按“歌名 + 歌手”搜酷我，匹配到就取酷我原生评论；匹配不到再用网易云同名兜底。
      try {
        const found = await searchBuiltinKw(`${artist} ${name}`.trim(), {
          fetchImpl: this.suggestFetch,
          logger: this.logger,
        });
        const clean = (s) => String(s || '').replace(/[\s（）()【】\[\]·、,，''""]/g, '').toLowerCase();
        const targetName = clean(name);
        const candidates = found.tracks || [];
        const pick =
          candidates.find((item) => clean(item.name) === targetName) ||
          candidates.find((item) => {
            const n = clean(item.name);
            return targetName && n && (n.includes(targetName) || targetName.includes(n));
          }) ||
          null;
        if (pick) {
          kwMatched = { name: pick.name, artist: pick.artist || '' };
          track = { ...pick, sourceKind: 'builtin' };
          const out = await fetchOnlineComments(track, {
            tab,
            page,
            fetchImpl: this.suggestFetch,
            logger: this.logger,
          });
          if (out && (out.comments.length > 0 || out.total > 0)) {
            return { ...out, sourceLabel: '小蜗音乐评论（按歌名匹配）', matched: kwMatched };
          }
          track = null;
        }
      } catch (err) {
        this.logger.log(`cloud comments kw match fail ${safeError(err)}`);
      }
      return nePromise;
    }
    if (!track) {
      track = {
        key: `song:${name}|${artist}`,
        name,
        artist,
        lxPlatform: '',
        lxMusicInfo: null,
      };
    }
    return fetchOnlineComments(track, {
      tab,
      page,
      fetchImpl: this.suggestFetch,
      logger: this.logger,
    });
  }

  #emitSearchUpdate(searchId, state, complete) {
    if (this.searchSeq !== searchId || !this.searchBase || this.searchBase.searchId !== searchId) return;
    const out = [];
    for (const raw of this.searchBase.tracks) {
      if (raw.sourceKind !== 'lx') {
        out.push(this.publicTrack(raw));
        continue;
      }
      const st = state.get(raw.key);
      const pub = this.publicTrack(raw);
      if (st && st.resolved) {
        const resolved = st.resolved;
        const platformLabel = String(raw.qualitySummary || '').split(' · ')[0] || '';
        pub.sizeBytes = Number(resolved.sizeBytes) || 0;
        pub.resolvedQuality = resolved.quality || '';
        const sizeText = formatSizeShort(resolved.sizeBytes);
        pub.qualitySummary = [
          platformLabel,
          resolved.quality || '',
          sizeText,
        ]
          .filter(Boolean)
          .join(' · ');
      } else if (st && st.failed) {
        pub.qualitySummary = `${pub.qualitySummary} · 大小未知`;
      }
      out.push(pub);
    }
    // 同名 + 同大小只留一个；重复时优先无损（再按原始顺序）。
    const kept = [];
    const byNameSize = new Map();
    for (const track of out) {
      if (track.sourceKind === 'lx' && track.sizeBytes > 0) {
        const key = `${dedupeName(track.name)}|${track.sizeBytes}`;
        const prevIndex = byNameSize.get(key);
        if (prevIndex !== undefined) {
          const prev = kept[prevIndex];
          if (qualityScore(track.resolvedQuality || track.qualitySummary) > qualityScore(prev.resolvedQuality || prev.qualitySummary)) {
            kept[prevIndex] = track;
          }
          continue;
        }
        byNameSize.set(key, kept.length);
      }
      kept.push(track);
    }
    // 优先无损：无损结果排前面；同分保持原始顺序。
    const sorted = kept
      .map((track, index) => ({ track, index, score: qualityScore(track.resolvedQuality || track.qualitySummary) }))
      .sort((a, b) => b.score - a.score || a.index - b.index)
      .map((item) => item.track);
    this.onSearchUpdated({ searchId, tracks: sorted, complete: Boolean(complete) });
  }

  async #resolveLxTrack(track, quality, { force = false } = {}) {
    const cached = this.resolvedCache.get(track.key);
    if (!force && cached && cached.expiresAt > Date.now()) return cached.resolved;
    if (this.resolvePending.has(track.key)) return this.resolvePending.get(track.key);
    const pending = (async () => {
      const sources = this.store.getOnlineConfig().sources || [];
      const resolved = await this.lx.resolveTrack(track, sources, { quality });
      this.resolvedCache.set(track.key, { resolved, expiresAt: Date.now() + 5 * 60 * 1000 });
      return resolved;
    })();
    this.resolvePending.set(track.key, pending);
    try {
      return await pending;
    } finally {
      this.resolvePending.delete(track.key);
    }
  }

  async #enrichSearch(searchId, lxTracks, quality) {
    const state = new Map();
    for (const track of lxTracks) state.set(track.key, { track, resolved: null, failed: false });
    let cursor = 0;
    let emittedFinal = false;
    const worker = async () => {
      while (cursor < lxTracks.length) {
        if (this.searchSeq !== searchId) return;
        const index = cursor;
        cursor += 1;
        const track = lxTracks[index];
        const item = state.get(track.key);
        try {
          const resolved = await this.#resolveLxTrack(track, quality);
          item.resolved = resolved;
          this.logger.log(
            `online enrich ok key=${track.key.slice(0, 50)} q=${resolved.quality} size=${resolved.sizeBytes}`,
          );
        } catch (err) {
          item.failed = true;
          this.logger.log(`online enrich fail key=${track.key.slice(0, 50)} ${safeError(err)}`);
        }
        this.#emitSearchUpdate(searchId, state, false);
      }
    };
    // 14 路并发：边解析边回传大小；带宽只是 Range 0-1KB。
    await Promise.all(Array.from({ length: Math.min(14, lxTracks.length) }, () => worker()));
    if (this.searchSeq === searchId && !emittedFinal) {
      emittedFinal = true;
      this.#emitSearchUpdate(searchId, state, true);
    }
  }

  async #download(url, { dest, referer = '', timeoutMs = 180000, onProgress } = {}) {
    let res;
    try {
      res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': UA,
          Accept: '*/*',
          ...(referer ? { Referer: referer } : {}),
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(err && err.name === 'TimeoutError' ? '下载超时' : `下载失败：${safeError(err)}`);
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = (await res.text()).slice(0, 120).replace(/\s+/g, ' ');
      } catch {
        /* ignore */
      }
      throw new Error(`下载 HTTP ${res.status}${detail ? `：${detail}` : ''}`);
    }
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) throw new Error('下载地址返回的是网页，可能已失效');
    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body) throw new Error('下载结果为空');
    const part = `${dest}.part`;
    let got = 0;
    let lastNotify = 0;
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        got += chunk.length;
        const now = Date.now();
        if (onProgress && (now - lastNotify >= 400 || (total > 0 && got >= total))) {
          lastNotify = now;
          try {
            onProgress(got, total);
          } catch {
            /* ignore */
          }
        }
        callback(null, chunk);
      },
    });
    try {
      await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(part));
    } catch (err) {
      try {
        fs.rmSync(part, { force: true });
      } catch {
        /* ignore */
      }
      throw new Error(`下载中断：${safeError(err)}`);
    }
    if (total > 0 && got !== total) {
      try {
        fs.rmSync(part, { force: true });
      } catch {
        /* ignore */
      }
      throw new Error(`下载不完整（${got}/${total} 字节）`);
    }
    if (got === 0) {
      try {
        fs.rmSync(part, { force: true });
      } catch {
        /* ignore */
      }
      throw new Error('下载结果为空');
    }
    try {
      fs.rmSync(dest, { force: true });
    } catch {
      /* ignore */
    }
    fs.renameSync(part, dest);
    return got;
  }

  async #getTrack(key) {
    const track = this.tracks.get(String(key || ''));
    if (!track) throw new Error('搜索结果已失效，请重新搜索');
    const config = this.store.getOnlineConfig();
    return { track, quality: config.quality };
  }

  #previewId(key) {
    return `${PREVIEW_PREFIX}${sha1(key).slice(0, 20)}`;
  }

  /**
   * 上传后跨端互见（三端定稿 B）：只轻量列 `/云盘音乐`，按 fileId 合并新文件 / 更新名称大小。
   * 不改共享收藏名单；不主动删除（PC 曲库是全盘库，无扫描根；删除以用户扫描/云端文件树为准）。
   */
  async refreshMusicFolderUploads({ isCurrent } = {}) {
    if (this.uploadsRefreshRunning) return { added: 0, updated: 0, skipped: true };
    const stillCurrent = () => {
      try { return typeof isCurrent === 'function' ? Boolean(isCurrent()) : true; } catch { return false; }
    };
    if (!stillCurrent()) return { added: 0, updated: 0, skipped: true, aborted: true };
    this.uploadsRefreshRunning = true;
    try {
      const folderId = await this.uploader.ensureMusicFolder();
      if (!stillCurrent()) return { added: 0, updated: 0, aborted: true };
      const entries = await this.uploader.listFolderAll(folderId);
      // 目录请求在途时可能已经切换 provider：旧天翼账号的目录结果绝不能写进新移动账号曲库。
      if (!stillCurrent()) return { added: 0, updated: 0, aborted: true };
      const audioRe = /\.(mp3|flac|m4a|mp4|aac|wav|ogg|opus|ape|aif|aiff|wma)$/i;
      const byId = new Map(this.store.getLibrary().map((song) => [song.id, song]));
      let added = 0;
      let updated = 0;
      const addedNames = [];
      for (const entry of entries) {
        if (!entry || entry.folder || !entry.id || !entry.name || !audioRe.test(entry.name)) continue;
        if (!stillCurrent()) return { added, updated, aborted: true };
        const old = byId.get(String(entry.id));
        if (!old) {
          this.store.addUploadedSong({ id: entry.id, name: entry.name, size: Number(entry.size) || 0, addedAt: Date.now() });
          added += 1;
          if (addedNames.length < 5) addedNames.push(entry.name);
        } else if (old.name !== entry.name || Number(old.size) !== (Number(entry.size) || 0)) {
          this.store.addUploadedSong({ ...old, name: entry.name, size: Number(entry.size) || 0 });
          updated += 1;
        }
      }
      if (!stillCurrent()) return { added: 0, updated: 0, aborted: true };
      this.logger.log(`online uploads-folder sync added=${added} updated=${updated}`);
      if (added > 0 || updated > 0) {
        try {
          this.onUploadsSynced({ added, updated, addedNames });
        } catch {
          /* ignore */
        }
      }
      return { added, updated };
    } finally {
      this.uploadsRefreshRunning = false;
    }
  }

  async resolveTrackForUi(track, quality, { force = false } = {}) {
    if (track && track.sourceKind === 'builtin') {
      if (!this.builtinSearch) throw new Error('公开版不内置在线音乐源，请使用自己添加的在线连接');
      // 1) 先用 LX 源直接取链（无损/完整音频）；命中会记入 resolvedCache，榜单大小回填与试听共用。
      try {
        return await this.#resolveBuiltinDirect(track, quality, { force });
      } catch (err) {
        this.logger.log(`builtin direct resolve fail key=${String(track.key || '').slice(0, 40)} ${safeError(err)}`);
      }
      // 2) 直链不可用（版权/会员等）时，用“歌名 + 歌手”自动走在线搜索，找同类可播版本（优先 qs）。
      try {
        const sources = (this.store.getOnlineConfig().sources || []).filter(
          (source) => source.type === 'lx' && source.enabled !== false && source.baseUrl,
        );
        if (sources.length > 0) {
          const keyword = `${track.artist || ''} ${track.name || ''}`.trim();
          const found = await this.lx.searchAll(sources, keyword, { quality });
          const base = (value) =>
            String(value || '')
              .replace(/[（(\[【].*$/, '')
              .replace(/\s+[-—–]\s+.*$/, '')
              .replace(/\s+/g, '')
              .toLowerCase();
          const targetBase = base(track.name);
          const candidates = (found.tracks || [])
            .filter((item) => item && item.key !== track.key && item.lxPlatform)
            .filter((item) => {
              const n = base(item.name);
              return n && targetBase && (n === targetBase || n.includes(targetBase) || targetBase.includes(n));
            })
            .sort((a, b) => (b.lxPlatform === 'qs' ? 1 : 0) - (a.lxPlatform === 'qs' ? 1 : 0))
            .slice(0, 3);
          for (const candidate of candidates) {
            try {
              const resolved = await this.lx.resolveTrack(candidate, sources, { quality });
              if (resolved && resolved.url) {
                this.resolvedCache.set(track.key, { resolved, expiresAt: Date.now() + 5 * 60 * 1000 });
                this.logger.log(`builtin alternative resolved key=${String(track.key || '').slice(0, 40)} alt=${candidate.lxPlatform}`);
                return resolved;
              }
            } catch {
              /* try next candidate */
            }
          }
        }
      } catch (err) {
        this.logger.log(`builtin alternative search fail ${safeError(err)}`);
      }
      // 不再使用公开接口的短试听片段（会引导下载/只播几十秒）；明确提示去在线搜索换版本。
      throw new Error('该榜单歌曲暂无可用音源，已为你打开在线搜索；请换一个音源版本播放。');
    }
    if (track && track.sourceKind === 'lx') {
      return this.#resolveLxTrack(track, quality, { force });
    }
    return resolveTrack(track, { quality, logger: this.logger });
  }

  #prunePreviewCache() {
    try {
      const entries = fs
        .readdirSync(this.previewDir)
        .filter((name) => /\.(flac|mp3|m4a|mp4|wav|ape|ogg|opus|aif|aiff)$/i.test(name))
        .map((name) => {
          const file = path.join(this.previewDir, name);
          return { file, mtime: fs.statSync(file).mtimeMs };
        })
        .sort((a, b) => b.mtime - a.mtime);
      for (const entry of entries.slice(PREVIEW_LIMIT)) {
        try {
          fs.rmSync(entry.file, { force: true });
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  /**
   * 解析在线音质并把试听音频准备到本机临时目录；返回合成 Song 供现有主播放器使用。
   * 歌曲 id 固定 `local:online:<hash>`；不写入云盘曲库 / 本地音乐 / 最近播放。
   */
  async preparePreview(key) {
    const { track, quality } = await this.#getTrack(key);
    const id = this.#previewId(key);
    const existing = this.previewSongs.get(id);
    if (existing && existing.song) {
      if (existing.ready || existing.file && fs.existsSync(existing.file)) return { song: { ...existing.song } };
      if (!existing.error) return { song: { ...existing.song } };
      this.previewSongs.delete(id);
      this.previewByKey.delete(key);
    }
  const resolved = await this.resolveTrackForUi(track, quality);
    if (!resolved || !resolved.url) throw new Error('没有取到播放地址');
    const ext = extOfResolved(resolved);
    const file = path.join(this.previewDir, `${sha1(key).slice(0, 20)}.${ext}`);
    const existingFile = fs.existsSync(file) && fs.statSync(file).size > 0 ? fs.statSync(file).size : 0;
    const streamingSize = Number(resolved.sizeBytes) || 0;
    if (existingFile > 0) {
      const song = {
        id,
        name: buildUploadFileName(track, ext),
        size: existingFile,
        artist: track.artist || '',
        title: track.name || '',
        online: true,
        onlineKey: key,
        onlineCoverUrl: track.coverUrl || '',
      };
      this.previewSongs.set(id, { song, file, key, ready: true, error: '', resolved, track, quality });
      this.previewByKey.set(key, id);
      return { song: { ...song } };
    }
    if (streamingSize > 0) {
      // 先返回合成歌曲，让播放器立刻请求媒体流；媒体服务按 Range 代理远端音频（LX 式流式播放），
      // 同时后台完整落盘缓存，下载完成后后续 seek / 重播直接走本地文件。
      const song = {
        id,
        name: buildUploadFileName(track, ext),
        size: streamingSize,
        artist: track.artist || '',
        title: track.name || '',
        online: true,
        onlineKey: key,
        onlineCoverUrl: track.coverUrl || '',
      };
      // 记住原始 Track（不依赖可能被下一次搜索清空的 this.tracks），断流时按同一在线源重新取链。
      const entry = { song, file, key, ready: false, error: '', resolved, ext, track, quality, refreshPromise: null };
      this.previewSongs.set(id, entry);
      this.previewByKey.set(key, id);
      this.logger.log(`online preview stream id=${id} fmt=${ext} bytes=${streamingSize}`);
      entry.downloadPromise = this.#cachePreviewFile(entry, resolved, ext, id, key);
      return { song: { ...song } };
    }
    // 兜底：链接未给出大小，仍按旧方式完整下载后播放。
    try {
      this.logger.log(`online preview download id=${track.sourceKind}:${track.id}`);
      await this.#download(resolved.url, {
        dest: file,
        referer: resolved.referer || '',
        timeoutMs: 240000,
        onProgress: (got, total) => {
          const percent = total > 0 ? Math.min(99, Math.round((got * 100) / total)) : 0;
          this.emitProgress({ kind: 'preview', key, percent, stage: total > 0 ? `正在准备试听 ${percent}%` : '正在准备试听…' });
        },
      });
    } catch (err) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        /* ignore */
      }
      throw err;
    }
    if (!validateAudioHeader(readHead(file), ext)) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        /* ignore */
      }
      throw new Error(`下载内容不像有效 ${ext.toUpperCase()} 音频`);
    }
    const size = fs.statSync(file).size;
    const song = {
      id,
      name: buildUploadFileName(track, ext),
      size,
      artist: track.artist || '',
      title: track.name || '',
      online: true,
      onlineKey: key,
      onlineCoverUrl: track.coverUrl || '',
    };
    this.previewSongs.set(id, { song, file, key, ready: true, error: '', resolved, track, quality });
    this.previewByKey.set(key, id);
    this.#prunePreviewCache();
    this.logger.log(`online preview ready id=${id} fmt=${ext} bytes=${size}`);
    return { song: { ...song } };
  }

  async #cachePreviewFile(entry, resolved, ext, id, key) {
    try {
      this.logger.log(`online preview cache start id=${id} fmt=${ext}`);
      await this.#download(resolved.url, {
        dest: entry.file,
        referer: resolved.referer || '',
        timeoutMs: 240000,
        onProgress: (got, total) => {
          const percent = total > 0 ? Math.min(99, Math.round((got * 100) / total)) : 0;
          this.emitProgress({ kind: 'preview', key, percent, stage: total > 0 ? `后台缓存 ${percent}%` : '正在缓存试听音频…' });
        },
      });
      if (!validateAudioHeader(readHead(entry.file), ext)) throw new Error(`下载内容不像有效 ${ext.toUpperCase()} 音频`);
      entry.song.size = fs.statSync(entry.file).size;
      entry.ready = true;
      this.#prunePreviewCache();
      this.logger.log(`online preview ready id=${id} fmt=${ext} bytes=${entry.song.size}`);
    } catch (err) {
      entry.error = safeError(err);
      try {
        fs.rmSync(entry.file, { force: true });
      } catch {
        /* ignore */
      }
      this.logger.log(`online preview cache fail id=${id} ${entry.error}`);
    }
  }

  /** 给媒体服务用：在线试听尚未落盘时，返回远端直链做 Range 流式播放。 */
  getPreviewStreamInfo(id) {
    const entry = this.previewSongs.get(String(id || ''));
    if (!entry || !entry.resolved || !entry.resolved.url) return null;
    if (entry.ready) return null;
    return {
      url: entry.resolved.url,
      referer: entry.resolved.referer || '',
      format: extOfResolved(entry.resolved),
      sizeBytes: Number(entry.song.size) || 0,
    };
  }

  /**
   * 在线试听断流续链：只使用试听时记录的原始 Track 重新走在线源 resolve。
   * 绝不把 local:online:… 当成天翼/移动云盘 fileId；重复错误共享同一个刷新请求。
   * 不修改 wantPlay（由渲染进程保留暂停意图），只替换 entry.resolved 供下一次 Range 请求使用。
   */
  async refreshPreview(songId, { reason = '' } = {}) {
    const id = String(songId || '');
    if (!id.startsWith(PREVIEW_PREFIX)) throw new Error('不是在线试听歌曲');
    const entry = this.previewSongs.get(id);
    if (!entry) throw new Error('试听记录已失效，请重新搜索并试听');
    if (entry.ready && entry.file && fs.existsSync(entry.file)) return { ok: true, song: { ...entry.song }, local: true };
    if (entry.refreshPromise) return entry.refreshPromise;
    const track = entry.track || this.tracks.get(entry.key);
    if (!track) throw new Error('缺少原始在线曲目信息，请重新搜索并试听');
    const quality = entry.quality != null ? entry.quality : this.store.getOnlineConfig().quality;
    entry.refreshPromise = (async () => {
      const startedAt = Date.now();
      const resolved = await this.resolveTrackForUi(track, quality, { force: true });
      if (!resolved || typeof resolved.url !== 'string' || !/^https?:\/\//i.test(resolved.url)) {
        throw new Error('重新取链未返回有效的 http/https 音频地址');
      }
      if (this.previewSongs.get(id) !== entry) throw new Error('试听任务已被替换，忽略旧取链结果');
      entry.resolved = resolved;
      entry.error = '';
      entry.track = track;
      if (Number(resolved.sizeBytes) > 0 && !entry.ready) entry.song.size = Number(resolved.sizeBytes);
      let host = '';
      try {
        host = new URL(resolved.url).host;
      } catch {
        /* ignore */
      }
      this.logger.log(
        `online preview relink ok id=${id} source=${track.sourceKind || ''} host=${host} ms=${Date.now() - startedAt} reason=${String(reason || 'audio-error').slice(0, 40)}`,
      );
      return { ok: true, song: { ...entry.song } };
    })();
    try {
      return await entry.refreshPromise;
    } catch (err) {
      this.logger.log(`online preview relink fail id=${id} ${safeError(err)}`);
      throw err;
    } finally {
      entry.refreshPromise = null;
    }
  }

  hasPreview(id) {
    return Boolean(this.previewSongs.has(String(id || '')));
  }

  getSong(id) {
    const entry = this.previewSongs.get(String(id || ''));
    return entry ? { ...entry.song } : null;
  }

  getPreviewFile(id) {
    const entry = this.previewSongs.get(String(id || ''));
    if (!entry || !entry.file) return null;
    try {
      return fs.existsSync(entry.file) && fs.statSync(entry.file).size > 0 ? entry.file : null;
    } catch {
      return null;
    }
  }

  isDeviceLocal(id) {
    return String(id || '').startsWith(PREVIEW_PREFIX);
  }

  async fetchCover(url) {
    const value = String(url || '').trim();
    if (!/^https?:\/\//i.test(value)) return null;
    const coverDir = path.join(this.previewDir, 'covers');
    try {
      fs.mkdirSync(coverDir, { recursive: true });
    } catch {
      /* ignore */
    }
    const file = path.join(coverDir, `${sha1(value).slice(0, 24)}.img`);
    try {
      if (fs.existsSync(file)) {
        const data = fs.readFileSync(file);
        if (data.length > 0) return data;
      }
    } catch {
      /* ignore */
    }
    try {
      const res = await fetch(value, {
        headers: { 'User-Agent': UA, Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' },
        redirect: 'follow',
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) return null;
      const type = String(res.headers.get('content-type') || '').toLowerCase();
      if (type.includes('text/html')) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 16 || buf.length > 12 * 1024 * 1024) return null;
      try {
        fs.writeFileSync(file, buf);
      } catch {
        /* ignore */
      }
      return buf;
    } catch {
      return null;
    }
  }

  /**
   * 上传一条在线搜索结果：下载校验 → /云盘音乐 唯一文件名 → PC 签名上传 → 增量入库。
   * 不覆盖同名（自动 (2)/(3)…）；不修改共享收藏名单；返回新增的云盘曲目。
   */
  async upload(key) {
    const keyText = String(key || '');
    if (this.uploading.has(keyText)) throw new Error('这首歌正在上传中，请稍候');
    this.uploading.add(keyText);
    const tmp = path.join(this.tmpDir, `dl-${Date.now()}-${sha1(keyText).slice(0, 8)}.part`);
    let downloaded = false;
    let failed = false;
    const emit = (percent, stage) => {
      try {
        this.emitProgress({ kind: 'upload', key: keyText, percent: Math.max(0, Math.min(100, Math.round(percent))), stage });
      } catch {
        /* ignore */
      }
    };
    try {
      const { track, quality } = await this.#getTrack(keyText);
      emit(1, '正在解析音质…');
  const resolved = await this.resolveTrackForUi(track, quality);
      if (!resolved || !resolved.url) throw new Error('没有取到下载地址');
      const ext = extOfResolved(resolved);
      emit(2, '正在下载音频…');
      await this.#download(resolved.url, {
        dest: tmp,
        referer: resolved.referer || '',
        timeoutMs: 240000,
        onProgress: (got, total) => {
          const pct = total > 0 ? 2 + Math.min(31, Math.round((got * 30) / total)) : 15;
          emit(pct, `正在下载 ${Math.round(got / 1024 / 1024)} MB${total > 0 ? ` / ${Math.round(total / 1024 / 1024)} MB` : ''}`);
        },
      });
      downloaded = true;
      const len = fs.statSync(tmp).size;
      if (len < MIN_UPLOAD_BYTES) {
        throw new Error(`文件只有 ${(len / 1024 / 1024).toFixed(1)} MB，小于曲库 2MB 的最小限制`);
      }
      if (!validateAudioHeader(readHead(tmp), ext)) throw new Error(`下载内容不像有效 ${ext.toUpperCase()} 音频`);
      emit(33, '下载完成，准备上传…');
      if (this.cloud.isMcloudActive?.()) {
        return await this.#uploadToMcloud({ tmp, track, ext, len, emit });
      }
      const folderId = await this.uploader.ensureMusicFolder();
      const entries = await this.uploader.listFolderAll(folderId);
      const taken = new Set(entries.filter((entry) => !entry.folder && entry.name).map((entry) => entry.name.toLowerCase()));
      const wanted = buildUploadFileName(track, ext);
      // 三端定稿 B：创建前查同 fold(name)+size（大小刚下载完才知道）；命中直接复用已有云端文件，不再上传。
      const duplicate = entries.find(
        (entry) => !entry.folder && entry.name && entry.name.toLowerCase() === wanted.toLowerCase() && Number(entry.size) === len,
      );
      if (duplicate) {
        emit(99, '云盘已有同名同大小歌曲，复用已有文件…');
        const song = this.store.addUploadedSong({
          id: String(duplicate.id),
          name: duplicate.name,
          size: Number(duplicate.size) || len,
          addedAt: Date.now(),
        });
        if (!song) throw new Error('已在云盘音乐找到同文件，但加入云盘曲库失败');
        const payload = { song, songs: this.store.getLibrary(), name: duplicate.name, folderId, existing: true };
        emit(100, '已在云盘音乐中');
        this.logger.log(`online upload reuse existing id=${duplicate.id} name=${duplicate.name}`);
        try {
          this.onUploaded(payload);
        } catch {
          /* ignore */
        }
        return payload;
      }
      const finalName = uniqueFileName(wanted, taken);
      emit(36, `上传到 /云盘音乐：${finalName}`);
      // 云端 commit 偶发 HTTP 500 SaveFileError（网关刚收完分片认不到任务）；自动换新任务重试，最多 3 次。
      let fileId = '';
      let uploadError = null;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          fileId = await this.uploader.uploadFile(tmp, finalName, folderId, (percent, stage) => {
            emit(36 + Math.min(60, Math.round((60 * Math.max(0, Math.min(100, percent))) / 100)), stage || '正在上传…');
          });
          uploadError = null;
          break;
        } catch (err) {
          uploadError = err;
          const message = String(err && err.message ? err.message : err);
          const transient =
            /HTTP\s*5\d\d|SaveFileError|超时|timeout|ECONN|ETIMEDOUT|socket|fetch failed|network/i.test(message) &&
            !/HTTP\s*4\d\d/.test(message);
          if (attempt >= 3 || !transient) throw err;
          this.logger.log(`online upload retry attempt=${attempt} reason=${safeError(err)}`);
          emit(36, `云端提交失败，正在自动重试（${attempt + 1}/3）…`);
          await sleep(1200 * attempt);
        }
      }
      if (!fileId && uploadError) throw uploadError;
      if (!fileId) {
        for (let attempt = 0; attempt < 5 && !fileId; attempt += 1) {
          await sleep(500);
          const after = await this.uploader.listFolderAll(folderId);
          const hit = after.find((entry) => !entry.folder && entry.name.toLowerCase() === finalName.toLowerCase());
          if (hit) fileId = hit.id;
        }
      }
      if (!fileId) throw new Error('上传已提交但未在目标目录里确认到文件，请稍后重新扫描');
      emit(99, '已上传，加入云盘曲库…');
      const song = this.store.addUploadedSong({ id: fileId, name: finalName, size: len, addedAt: Date.now() });
      if (!song) throw new Error('上传成功但加入云盘曲库失败');
      const payload = { song, songs: this.store.getLibrary(), name: finalName, folderId };
      emit(100, '上传完成');
      this.logger.log(`online upload ok ${finalName} id=${fileId} bytes=${len} source=${track.sourceKind}`);
      try {
        this.onUploaded(payload);
      } catch {
        /* ignore */
      }
      return payload;
    } catch (err) {
      failed = true;
      this.logger.log(`online upload fail ${safeError(err)}`);
      throw err;
    } finally {
      this.uploading.delete(keyText);
      if (downloaded || failed) {
        try {
          fs.rmSync(tmp, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  /** 移动云盘上传：官方流式 create→PUT→complete 到 /云盘音乐；同文件复用，重名 (2)/(3)…，不覆盖。 */
  async #uploadToMcloud({ tmp, track, ext, len, emit }) {
    const service = this.cloud.mcloud;
    const auth = service.getAuth();
    if (!auth) throw new Error('移动云盘登录已失效，请重新登录');
    try {
      const folderId = await service.client.ensureMusicFolder(auth);
      const entries = await service.client.listAllItems(auth, folderId);
      const taken = new Set(entries.filter((entry) => !entry.folder && entry.name).map((entry) => entry.name.toLowerCase()));
      const wanted = buildUploadFileName(track, ext);
      const duplicate = entries.find((entry) => !entry.folder && entry.name && entry.name.toLowerCase() === wanted.toLowerCase() && Number(entry.size) === len);
      if (duplicate) {
        const song = this.store.addUploadedSong({ id: `mc:${duplicate.id}`, name: duplicate.name, size: Number(duplicate.size) || len, addedAt: Date.now() });
        if (!song) throw new Error('已在移动云盘音乐找到同文件，但加入曲库失败');
        const payload = { song, songs: this.store.getLibrary(), name: duplicate.name, folderId, existing: true };
        emit(100, '已在云盘音乐中');
        this.onUploaded(payload);
        return payload;
      }
      const finalName = uniqueFileName(wanted, taken);
      emit(36, `上传到移动云盘 /云盘音乐：${finalName}`);
      let fileId = '';
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          fileId = await service.client.uploadLargeFile(auth, folderId, finalName, tmp, {
            onProgress: (done, total) => emit(36 + Math.min(60, Math.round((60 * Math.max(0, Math.min(100, (done * 100) / Math.max(1, total)))) / 100)), '正在上传到移动云盘…'),
          });
          if (fileId) break;
        } catch (err) {
          if (isMcloudAuthError(err)) { service.clearAuth('expired'); throw Object.assign(new Error(err.message), { authRequired: true }); }
          const transient = /HTTP\s*5\d\d|超时|timeout|ECONN|ETIMEDOUT|socket|fetch failed|network/i.test(String(err?.message || err)) && !/HTTP\s*4\d\d/.test(String(err?.message || err));
          if (attempt >= 3 || !transient) throw err;
          this.logger.log(`mcloud online upload retry attempt=${attempt} reason=${safeError(err)}`);
          await sleep(1200 * attempt);
        }
      }
      for (let attempt = 0; attempt < 5 && !fileId; attempt += 1) {
        await sleep(500);
        const after = await service.client.listAllItems(auth, folderId);
        const hit = after.find((entry) => !entry.folder && entry.name === finalName);
        if (hit) fileId = hit.id;
      }
      if (!fileId) throw new Error('移动云盘上传后未在目标目录确认到文件，请稍后重新扫描');
      emit(99, '已上传，加入云盘曲库…');
      const id = `mc:${fileId}`;
      const song = this.store.addUploadedSong({ id, name: finalName, size: len, addedAt: Date.now() });
      if (!song) throw new Error('上传成功但加入云盘曲库失败');
      const payload = { song, songs: this.store.getLibrary(), name: finalName, folderId };
      emit(100, '上传完成');
      this.logger.log(`mcloud online upload ok nameLen=${finalName.length} id=${fileId.slice(0, 12)} bytes=${len}`);
      try { this.onUploaded(payload); } catch { /* ignore */ }
      return payload;
    } catch (err) {
      if (isMcloudAuthError(err)) service.clearAuth('expired');
      throw err;
    }
  }
}

export { ONLINE_QUALITY, PREVIEW_PREFIX };
