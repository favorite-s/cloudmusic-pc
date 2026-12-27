/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * LX Music 自定义音源脚本（.js）运行时。
 *
 * - 源由用户在 设置 → 在线音乐源 里自行添加（type='lx', baseUrl=脚本地址），公开版不预置任何源。
 * - 脚本在受限 vm 上下文里执行；只提供 LX 的 lx.request / on / send / utils / EVENT_NAMES 等宿主 API。
 * - 脚本可声明多个平台（wy/kw/mg/qs/tx/kg…）；优先用第一个支持 search 的已启用脚本做搜索，
 *   取链时按启用顺序尝试所有支持该平台的脚本作为回退（最多尝试 8 个）。
 * - 有的 LX 源只声明 musicUrl、不支持 search，需要同时启用一个支持搜索的 LX 源（如飞长道）。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { filterPromoTracks } from '../shared/onlineFilter.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const LX_API_VERSION = '2.0.0';
const SCRIPT_FETCH_TIMEOUT_MS = 25000;
const SCRIPT_INIT_TIMEOUT_MS = 4000;
// 每个搜索源单独限时；并行后等最慢的源约 3-6s（以前串行要 17s）；超时按部分失败处理。
const SEARCH_TIMEOUT_MS = 3800;
const RESOLVE_TIMEOUT_MS = 22000;
const MAX_SCRIPT_BYTES = 4 * 1024 * 1024;
const MAX_RESOLVE_SCRIPTS = 8;
const MAX_SEARCH_RESULTS = 24;

const PLATFORM_NAMES = {
  wy: '网易云音乐',
  tx: 'QQ音乐',
  kw: '酷我音乐',
  kg: '酷狗音乐',
  mg: '咪咕音乐',
  qs: '汽水音乐',
};

const clock = () => new Date().toLocaleTimeString('zh-CN', { hour12: false });

function logLine(logger, message) {
  try {
    if (logger && typeof logger.log === 'function') logger.log(message);
  } catch {
    /* ignore */
  }
}

function safeError(err) {
  const message = err && err.message ? String(err.message) : String(err || '未知错误');
  return message.length > 180 ? `${message.slice(0, 180)}…` : message;
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function parseMeta(scriptText, fallbackName) {
  const head = scriptText.slice(0, 2500);
  const block = head.match(/\/\*\*?([\s\S]*?)\*\//);
  const info = { name: fallbackName || 'LX 音源', description: '', version: '', author: '', homepage: '' };
  if (block) {
    for (const key of ['name', 'description', 'version', 'author', 'homepage']) {
      const m = block[1].match(new RegExp(`@${key}\\s+([^\\r\\n]+)`));
      if (m) info[key] = m[1].trim();
    }
  }
  return info;
}

function looksLikeJson(text) {
  const s = String(text || '').trim();
  return (
    (s.startsWith('{') && s.endsWith('}')) ||
    (s.startsWith('[') && s.endsWith(']')) ||
    /^"[^"]*"$/.test(s)
  );
}

function parseIntervalMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 10000 ? Math.round(raw) : Math.round(raw * 1000);
  }
  const s = String(raw || '').trim();
  if (!s) return 0;
  if (/^\d+$/.test(s)) return Number(s) * 1000;
  const parts = s.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return Math.round((parts[0] * 60 + parts[1]) * 1000);
  if (parts.length === 3) return Math.round((parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000);
  return 0;
}

function artistText(raw) {
  if (Array.isArray(raw)) {
    return raw
      .map((item) => (typeof item === 'string' ? item : item && (item.name || item.singer) ? item.name || item.singer : ''))
      .filter(Boolean)
      .join(' / ');
  }
  if (raw && typeof raw === 'object') return String(raw.name || raw.singer || '');
  return raw == null ? '' : String(raw);
}

function normalizeQualityList(available, qualityMode) {
  const list = Array.isArray(available) ? available.map((q) => String(q)) : [];
  const orders = {
    0: ['flac24bit', 'flac', 'hires', 'master', 'atmos_plus', 'atmos', '320k', '128k'],
    1: ['320k', 'flac', 'flac24bit', 'hires', '128k'],
    2: ['128k', '320k', 'flac', 'flac24bit'],
  };
  const wanted = orders[qualityMode] || orders[0];
  const picked = wanted.filter((q) => list.includes(q));
  for (const q of list) if (!picked.includes(q)) picked.push(q);
  return picked;
}

function formatOfQuality(quality) {
  if (/flac/i.test(quality)) return 'flac';
  if (/master|hires|atmos/i.test(quality)) return 'flac';
  return 'mp3';
}

function bitrateOfQuality(quality) {
  const s = String(quality || '');
  const m = s.match(/(\d{2,3})k/i);
  if (m) return Number(m[1]);
  if (/flac|hires|master|atmos/i.test(s)) return 999;
  return 128;
}

async function scriptFetchText(fetchImpl, url) {
  if (/^file:\/\//i.test(String(url || ''))) {
    // 本地 .js 音源：直接读本机文件（设置 → 在线音乐源 → 从本地 .js 导入）。
    try {
      const filePath = fileURLToPath(url);
      const stat = fs.statSync(filePath);
      if (!stat.isFile()) throw new Error('不是文件');
      if (stat.size > MAX_SCRIPT_BYTES) throw new Error('LX 脚本过大（上限 4MB）');
      const text = fs.readFileSync(filePath, 'utf8');
      if (!text || !text.trim()) throw new Error('LX 脚本为空');
      return text;
    } catch (err) {
      throw new Error(`读取本地 LX 脚本失败：${safeError(err)}`);
    }
  }
  const f = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof f !== 'function') throw new Error('当前环境没有 HTTP 请求能力');
  let res;
  try {
    res = await f(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': UA, Accept: 'application/javascript,text/javascript,*/*' },
      signal: AbortSignal.timeout(SCRIPT_FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(err && err.name === 'TimeoutError' ? '下载 LX 脚本超时' : `下载 LX 脚本失败：${safeError(err)}`);
  }
  if (!res || !res.ok) throw new Error(`下载 LX 脚本 HTTP ${res ? res.status : '?'}`);
  let text;
  try {
    text = await res.text();
  } catch {
    throw new Error('读取 LX 脚本失败');
  }
  if (!text || !text.trim()) throw new Error('LX 脚本为空');
  if (text.length > MAX_SCRIPT_BYTES) throw new Error('LX 脚本过大（上限 4MB）');
  return text;
}

/**
 * 在受控 vm 上下文启动一个 LX Music 自定义源脚本。
 * @param {string} scriptText
 * @param {{ request: (url:string, options:object, callback:Function)=>void, metadata?:object }} host
 */
async function bootLxScript(scriptText, host) {
  const meta = host.metadata || {};
  let resolveInit;
  let rejectInit;
  const initPromise = new Promise((resolve, reject) => {
    resolveInit = resolve;
    rejectInit = reject;
  });
  // 防止未 await 的初始化失败变成未处理拒绝。
  initPromise.catch(() => {});

  const handlers = new Map();
  let initedPayload = null;
  let settled = false;
  const lx = {
    version: LX_API_VERSION,
    env: 'desktop',
    currentScriptInfo: meta,
    EVENT_NAMES: {
      request: 'request',
      inited: 'inited',
      updateAlert: 'updateAlert',
      error: 'error',
      onlineChanged: 'onlineChanged',
      showConfigView: 'showConfigView',
      showUpdateAlert: 'showUpdateAlert',
      configView: 'configView',
    },
    on(event, handler) {
      if (typeof handler === 'function') handlers.set(event, handler);
    },
    send(event, data) {
      if (event === 'inited') {
        if (settled) return;
        settled = true;
        initedPayload = data;
        resolveInit(data);
      } else if (event === 'error') {
        if (!settled) {
          settled = true;
          rejectInit(new Error(safeError(data && (data.message || data))));
        }
      }
      // updateAlert / showConfigView 等调试/更新提示在后台静默忽略。
    },
    request: host.request,
    utils: host.utils,
  };
  const consoleShim = {
    log: (...args) => host.onLog && host.onLog('log', args),
    warn: (...args) => host.onLog && host.onLog('warn', args),
    error: (...args) => host.onLog && host.onLog('error', args),
    info: (...args) => host.onLog && host.onLog('info', args),
    debug: () => {},
  };
  const sandbox = {
    lx,
    console: consoleShim,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    setImmediate,
    clearImmediate,
    queueMicrotask,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    AbortSignal,
    atob,
    btoa,
    structuredClone,
    Buffer,
    Uint8Array,
    fetch: (...args) => host.fetchForScript(...args),
  };
  sandbox.globalThis = sandbox;
  sandbox.window = undefined;
  sandbox.self = undefined;
  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  try {
    vm.runInContext(scriptText, context, { timeout: 4000, filename: 'lx-source.js' });
  } catch (err) {
    rejectInit(err);
    throw new Error(`LX 脚本初始化出错：${safeError(err)}`);
  }
  let payload;
  try {
    payload = await withTimeout(initPromise, SCRIPT_INIT_TIMEOUT_MS, 'LX 脚本初始化');
  } catch (err) {
    throw new Error(`LX 脚本初始化失败：${safeError(err)}`);
  }
  if (!payload || typeof payload !== 'object' || !payload.sources || typeof payload.sources !== 'object') {
    throw new Error('LX 脚本初始化失败：没有返回 sources');
  }
  const requestHandler = handlers.get('request');
  if (typeof requestHandler !== 'function') throw new Error('LX 脚本初始化失败：没有注册 request 处理函数');
  return {
    meta,
    sources: payload.sources,
    inited: payload,
    handler: requestHandler,
    context,
    call(action, source, info) {
      return requestHandler({ action, source, info });
    },
    dispose() {
      try {
        clearInterval(0);
      } catch {
        /* ignore */
      }
    },
  };
}

function makeUtils(request) {
  const inflate = promisify(zlib.inflate);
  const deflate = promisify(zlib.deflate);
  return {
    buffer: {
      from(input, encoding) {
        return Buffer.isBuffer(input) ? input : Buffer.from(input == null ? '' : String(input), encoding || 'utf8');
      },
      bufToString(buf, encoding = 'utf8') {
        return Buffer.from(buf || '').toString(encoding === 'base64' ? 'base64' : encoding || 'utf8');
      },
    },
    crypto: {
      md5(str) {
        return crypto.createHash('md5').update(String(str)).digest('hex');
      },
      randomBytes(size) {
        return crypto.randomBytes(Math.max(0, Number(size) || 0));
      },
      aesEncrypt(data, mode, key, iv) {
        const algorithm = String(mode || 'aes-128-cbc');
        const keyBuf = Buffer.isBuffer(key) ? key : Buffer.from(String(key || ''), 'utf8');
        const ivBuf = iv == null || iv === '' ? null : Buffer.isBuffer(iv) ? iv : Buffer.from(String(iv), 'utf8');
        const cipher = crypto.createCipheriv(algorithm, keyBuf, ivBuf);
        return Buffer.concat([
          cipher.update(Buffer.isBuffer(data) ? data : Buffer.from(String(data == null ? '' : data), 'utf8')),
          cipher.final(),
        ]);
      },
      rsaEncrypt(data, key, padding) {
        const input = Buffer.isBuffer(data) ? data : Buffer.from(String(data == null ? '' : data), 'utf8');
        const keyText = Buffer.isBuffer(key) ? key.toString('utf8') : String(key || '');
        const opts = { key: keyText };
        if (padding === 'pkcs1' || padding === 'RSA_PKCS1_PADDING') opts.padding = crypto.constants.RSA_PKCS1_PADDING;
        else opts.padding = crypto.constants.RSA_PKCS1_OAEP_PADDING;
        return crypto.publicEncrypt(opts, input);
      },
    },
    zlib: {
      inflate,
      deflate,
    },
    request,
  };
}

/** 构建 LX 宿主 request 实现：用 fetch 适配器执行，返回自动解析 JSON 的 body。 */
function makeLxRequest(fetchImpl, logger) {
  return function lxRequest(url, options = {}, callback) {
    const cb = typeof callback === 'function' ? callback : () => {};
    Promise.resolve()
      .then(async () => {
        const f = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
        if (typeof f !== 'function') throw new Error('没有 HTTP 请求能力');
        const method = String(options.method || 'GET').toUpperCase();
        const timeout = Math.max(500, Math.min(Number(options.timeout) || 15000, 25000));
        const headers = { ...(options.headers || {}) };
        let body;
        if (options.form != null) {
          if (typeof options.form === 'string') body = options.form;
          else {
            const params = new URLSearchParams();
            for (const [key, value] of Object.entries(options.form || {})) {
              if (Array.isArray(value)) for (const v of value) params.append(key, String(v));
              else if (value != null) params.append(key, String(value));
            }
            body = params.toString();
          }
          if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
          }
        } else if (options.body != null) {
          if (typeof options.body === 'string' || Buffer.isBuffer(options.body)) body = options.body;
          else if (options.body instanceof URLSearchParams) body = options.body.toString();
          else {
            body = JSON.stringify(options.body);
            if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
              headers['Content-Type'] = 'application/json';
            }
          }
        }
        const res = await f(url, {
          method,
          headers: { 'User-Agent': UA, ...headers },
          ...(body == null ? {} : { body }),
          redirect: 'follow',
          signal: AbortSignal.timeout(timeout),
        });
        const text = await res.text();
        let parsed = text;
        if (text && looksLikeJson(text)) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text;
          }
        }
        const respHeaders = {};
        try {
          res.headers.forEach((value, key) => {
            respHeaders[key.toLowerCase()] = value;
          });
        } catch {
          /* ignore */
        }
        return { statusCode: res.status, headers: respHeaders, body: parsed };
      })
      .then(
        (resp) => {
          try {
            cb(null, resp, resp.body);
          } catch (err) {
            logLine(logger, `lx request callback error ${safeError(err)}`);
          }
        },
        (err) => {
          try {
            cb(err instanceof Error ? err : new Error(String(err)));
          } catch {
            /* ignore */
          }
        },
      );
  };
}

export class LxRuntime {
  constructor({ logger, fetchImpl, maxResolveScripts = MAX_RESOLVE_SCRIPTS } = {}) {
    this.logger = logger || { log: () => {} };
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : null;
    this.maxResolveScripts = maxResolveScripts;
    this.cache = new Map();
    this.utils = makeUtils(makeLxRequest(this.fetchImpl, this.logger));
  }

  clearCache() {
    for (const rec of this.cache.values()) {
      try {
        rec.loaded?.dispose?.();
      } catch {
        /* ignore */
      }
    }
    this.cache.clear();
  }

  #cacheKey(source) {
    return `${source.id || ''}|${source.baseUrl || ''}`;
  }

  async loadSource(source) {
    if (!source || !source.baseUrl) throw new Error('LX 源缺少脚本地址');
    const key = this.#cacheKey(source);
    const existing = this.cache.get(key);
    if (existing) {
      try {
        return await existing.promise;
      } catch (err) {
        // 失败缓存：下一次重新尝试。
        if (this.cache.get(key) === existing) this.cache.delete(key);
        throw err;
      }
    }
    const entry = { source, loaded: null, promise: null };
    entry.promise = (async () => {
      const text = await scriptFetchText(this.fetchImpl, source.baseUrl);
      const meta = { ...parseMeta(text, source.name), rawScript: text };
      const loaded = await bootLxScript(text, {
        metadata: meta,
        fetchForScript: this.fetchImpl || globalThis.fetch,
        request: makeLxRequest(this.fetchImpl, this.logger),
        utils: this.utils,
        onLog: (level, args) => {
          if (level === 'error' || level === 'warn') {
            logLine(this.logger, `lx script ${source.name || meta.name || ''} ${level}: ${safeError(args && args.join(' '))}`);
          }
        },
      });
      entry.loaded = loaded;
      logLine(
        this.logger,
        `lx script loaded source=${source.name || meta.name || source.id} platforms=${Object.keys(loaded.sources).join(',')}`,
      );
      return loaded;
    })();
    this.cache.set(key, entry);
    return entry.promise;
  }

  async testSource(source) {
    const name = source.name || 'LX 音源';
    try {
    const loaded = await this.loadSource(source);
      const parts = Object.entries(loaded.sources).map(([platform, info]) => {
        const actions = Array.isArray(info.actions) ? info.actions : [];
        const qualitys = Array.isArray(info.qualitys) ? info.qualitys : [];
        return `${platform}(${actions.includes('search') ? '搜索+取链' : '取链'}，${qualitys.length ? qualitys.join('/') : '无音质'})`;
      });
    return {
      id: source.id,
      name,
      ok: true,
      message: `LX 脚本可用：${parts.join('；') || '未声明平台'}${
        loaded.meta && (loaded.meta.version || loaded.meta.author)
          ? ` · ${[loaded.meta.version ? `v${loaded.meta.version}` : '', loaded.meta.author || ''].filter(Boolean).join(' / ')}`
          : ''
      }`,
    };
    } catch (err) {
      return { id: source.id, name, ok: false, message: safeError(err) };
    }
  }

  async #loadEnabled(sources) {
    const errors = [];
    const loadedList = [];
    const seenUrls = new Set();
    const enabled = (sources || []).filter((s) => {
      if (!s || s.type !== 'lx' || s.enabled === false || !s.baseUrl || seenUrls.has(s.baseUrl)) return false;
      seenUrls.add(s.baseUrl);
      return true;
    });
    // 同一脚本地址只加载/搜索一次；适度并发，避免几十个源排队而慢源拖住整次搜索。
    const results = new Array(enabled.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < enabled.length) {
        const index = cursor;
        cursor += 1;
        try {
          results[index] = { status: 'fulfilled', value: await this.loadSource(enabled[index]) };
        } catch (reason) {
          results[index] = { status: 'rejected', reason };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, enabled.length) }, () => worker()));
    results.forEach((settled, index) => {
      const source = enabled[index];
      if (settled && settled.status === 'fulfilled') loadedList.push({ source, loaded: settled.value });
      else errors.push(`${source.name || 'LX 源'}：${safeError(settled && settled.reason)}`);
    });
    return { loadedList, errors };
  }

  #normalizeSearchItem(raw, platform, searchSource, loaded) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || raw.songname || raw.title || '').trim();
    if (!name) return null;
    const rawId =
      raw.id != null
        ? raw.id
        : raw.songmid != null
          ? raw.songmid
          : raw.songId != null
            ? raw.songId
            : raw.mid != null
              ? raw.mid
              : raw.hash != null
                ? raw.hash
                : '';
    if (rawId === '' || rawId == null) return null;
    const id = String(rawId);
    const singer = artistText(raw.singer != null ? raw.singer : raw.artist != null ? raw.artist : raw.artists);
    const album = String(raw.albumName || raw.album || (raw.album && raw.album.name) || '').trim();
    const platformInfo = loaded.sources[platform] || {};
    const qualitys = Array.isArray(platformInfo.qualitys) ? platformInfo.qualitys : [];
    const maxQuality = normalizeQualityList(qualitys, 0)[0] || '128k';
    const cover =
      raw.img ||
      raw.pic ||
      raw.picture ||
      (raw.meta && (raw.meta.picture || raw.meta.pic || raw.meta.cover)) ||
      raw.cover ||
      '';
    const durationMs = parseIntervalMs(raw.interval != null ? raw.interval : raw.duration);
    const musicInfo = {
      ...raw,
      name,
      singer,
      albumName: album || raw.albumName || '',
      source: platform,
      id: raw.id != null ? raw.id : id,
    };
    const scriptName = searchSource.name || loaded.meta.name || 'LX 音源';
    const platformName = PLATFORM_NAMES[platform] || platform;
    return {
      key: `lx:${searchSource.id}:${platform}:${id}`,
      sourceId: searchSource.id,
      sourceKind: 'lx',
      sourceLabel: scriptName,
      sourceDetail: `LX 脚本 · ${platformName} · ${loaded.meta.name || scriptName}`.slice(0, 80),
      id: `${platform}:${id}`,
      name,
      artist: singer,
      album,
      picUrl: String(cover || ''),
      coverUrl: String(cover || ''),
      durationMs,
      qualitySummary: `${platformName} · 最高 ${maxQuality}`,
      lxPlatform: platform,
      lxMusicInfo: musicInfo,
      lxSearchSourceId: searchSource.id,
    };
  }

  async searchAll(sources, keyword, { quality = 0, onPartial } = {}) {
    const kw = String(keyword || '').trim();
    if (!kw) return { tracks: [], errors: ['请输入歌名或歌手'] };
    const enabled = (sources || []).filter((s) => s && s.type === 'lx' && s.enabled !== false && s.baseUrl);
    if (enabled.length === 0) return { tracks: [], errors: [] };
    const searchStartedAt = Date.now();
    const { loadedList, errors } = await this.#loadEnabled(enabled);
    logLine(this.logger, `lx search load ms=${Date.now() - searchStartedAt} loaded=${loadedList.length} failed=${errors.length}`);
    const providers = [];
    for (const entry of loadedList) {
      for (const [platform, info] of Object.entries(entry.loaded.sources)) {
        if (info && Array.isArray(info.actions) && info.actions.includes('search')) {
          providers.push({ ...entry, platform });
        }
      }
    }
    if (providers.length === 0) {
      return {
        tracks: [],
        errors: [
          ...errors,
          '当前启用的 LX 音源都不支持搜索（多数 LX 脚本只提供取链 musicUrl）；请同时启用一个支持搜索的 LX 源（如飞长道），或搭配 flac / GD 兼容接口搜索。',
        ],
      };
    }
    // 各搜索源并行；每有一个源返回就先推送当前可用的合并结果，慢源不再拖住首屏。
    // 最终仍等待全部源（或各自超时）后返回完整结果并保持原 provider 顺序。
    const partialSlots = [];
    const notifyPartial = (index, result) => {
      partialSlots[index] = result;
      if (typeof onPartial !== 'function' || result.error) return;
      try {
        const preview = [];
        const seen = new Set();
        for (const slot of partialSlots) {
          if (!slot || slot.error) continue;
          for (const track of slot.tracks || []) {
            if (seen.has(track.key)) continue;
            if (filterPromoTracks([track]).dropped.length > 0) continue;
            const signature = `${track.lxPlatform}|${track.name}|${track.artist}|${track.album}`.toLowerCase();
            if (seen.has(signature)) continue;
            seen.add(track.key);
            seen.add(signature);
            preview.push(track);
            if (preview.length >= 80) break;
          }
          if (preview.length >= 80) break;
        }
        if (preview.length > 0) onPartial(preview);
      } catch {
        /* 界面提前展示失败不影响最终搜索 */
      }
    };
    const providerResults = await Promise.all(
      providers.map(async (provider, providerIndex) => {
        const { source: searchSource, loaded, platform } = provider;
        const providerStartedAt = Date.now();
        try {
          const raw = await withTimeout(
            Promise.resolve(loaded.call('search', platform, { keyword: kw, page: 1, limit: MAX_SEARCH_RESULTS })),
            SEARCH_TIMEOUT_MS,
            'LX 搜索',
          );
          const list = Array.isArray(raw)
            ? raw
            : raw && Array.isArray(raw.list)
              ? raw.list
              : raw && Array.isArray(raw.data)
                ? raw.data
                : raw && Array.isArray(raw.songs)
                  ? raw.songs
                  : raw && typeof raw === 'object'
                    ? [raw]
                    : [];
          const found = [];
          for (const item of list) {
            const track = this.#normalizeSearchItem(item, platform, searchSource, loaded);
            if (!track) continue;
            found.push(track);
            if (found.length >= MAX_SEARCH_RESULTS) break;
          }
          logLine(
            this.logger,
            `lx search platform=${platform} provider=${searchSource.name || ''} tracks=${found.length} ms=${Date.now() - providerStartedAt}`,
          );
          const success = { platform, tracks: found, error: '' };
          notifyPartial(providerIndex, success);
          return success;
        } catch (err) {
          logLine(
            this.logger,
            `lx search platform=${platform} provider=${searchSource.name || ''} FAIL ms=${Date.now() - providerStartedAt} ${safeError(err)}`,
          );
          const failure = {
            platform,
            tracks: [],
            error: `${searchSource.name || loaded.meta.name || 'LX 源'} · ${PLATFORM_NAMES[platform] || platform}：${safeError(err)}`,
          };
          notifyPartial(providerIndex, failure);
          return failure;
        }
      }),
    );
    const tracks = [];
    let filteredPromo = 0;
    const failedByPlatform = new Map();
    const succeededPlatforms = new Set();
    const seenKeys = new Set();
    const seenSignatures = new Set();
    for (const providerResult of providerResults) {
      const { platform } = providerResult;
      if (providerResult.error) {
        if (!failedByPlatform.has(platform)) failedByPlatform.set(platform, []);
        failedByPlatform.get(platform).push(providerResult.error);
        continue;
      }
      for (const track of providerResult.tracks) {
        if (seenKeys.has(track.key)) continue;
        if (filterPromoTracks([track]).dropped.length > 0) {
          filteredPromo += 1;
          continue;
        }
        // 搜索阶段只去同平台同条目；跨平台可能同曲不同码率/大小，留给大小解析后按“同名+同大小”去重。
        const signature = `${track.lxPlatform}|${track.name}|${track.artist}|${track.album}`.toLowerCase();
        if (seenSignatures.has(signature)) continue;
        seenKeys.add(track.key);
        seenSignatures.add(signature);
        tracks.push(track);
      }
      if (providerResult.tracks.length > 0) succeededPlatforms.add(platform);
    }
    const failed = [];
    for (const [platform, messages] of failedByPlatform) {
      // 同一平台有其它 LX 源搜索成功时，不再把单个源的失败作为错误展示。
      if (!succeededPlatforms.has(platform)) failed.push(...messages);
    }
    // 搜索结果不跨源去重（不同平台可能同曲不同 id），但限制总量避免弹窗过大。
    if (filteredPromo > 0) logLine(this.logger, `lx search filtered promo=${filteredPromo}`);
    return { tracks: tracks.slice(0, 80), errors: [...errors, ...failed] };
  }

  #extractUrl(raw) {
    if (typeof raw === 'string') return raw;
    if (raw && typeof raw === 'object') {
      for (const key of ['url', 'musicUrl', 'playUrl', 'src']) {
        if (typeof raw[key] === 'string') return raw[key];
      }
      if (raw.data) return this.#extractUrl(raw.data);
    }
    return '';
  }

  async resolveTrack(track, sources, { quality = 0 } = {}) {
    if (!track || track.sourceKind !== 'lx' || !track.lxPlatform) throw new Error('不是 LX 音源歌曲');
    const platform = track.lxPlatform;
    const enabled = (sources || []).filter((s) => s && s.type === 'lx' && s.enabled !== false && s.baseUrl);
    // 搜索来源优先，其后按用户配置顺序回退。
    const ordered = [
      ...enabled.filter((s) => s.id === track.lxSearchSourceId),
      ...enabled.filter((s) => s.id !== track.lxSearchSourceId),
    ];
    const failures = [];
    const fetchFn = typeof this.fetchImpl === 'function' ? this.fetchImpl : globalThis.fetch;
    const probePlayable = async (url) => {
      if (typeof fetchFn !== 'function') return { ok: true, contentType: '', sizeBytes: 0 };
      try {
        const res = await fetchFn(url, {
          method: 'GET',
          headers: { 'User-Agent': UA, Range: 'bytes=0-1023' },
          signal: AbortSignal.timeout(12000),
        });
        try {
          await res.body?.cancel?.();
        } catch {
          /* ignore */
        }
        let sizeBytes = 0;
        const range = String(res.headers.get('content-range') || '');
        const rangeTotal = range.match(/\/(\d+)\s*$/);
        if (rangeTotal) sizeBytes = Number(rangeTotal[1]) || 0;
        if (!sizeBytes && res.status === 200) sizeBytes = Number(res.headers.get('content-length') || 0) || 0;
        return {
          ok: res.status >= 200 && res.status < 300,
          contentType: String(res.headers.get('content-type') || '').toLowerCase(),
          sizeBytes,
        };
      } catch {
        return { ok: false, contentType: '', sizeBytes: 0 };
      }
    };
    const formatFromContentType = (contentType, url, fallback) => {
      const ct = String(contentType || '');
      if (ct.includes('flac')) return 'flac';
      if (ct.includes('mpeg') || ct.includes('mp3')) return 'mp3';
      if (ct.includes('mp4') || ct.includes('m4a') || ct.includes('aac')) return 'm4a';
      if (ct.includes('ogg')) return 'ogg';
      if (ct.includes('wav')) return 'wav';
      try {
        const pathname = new URL(url).pathname.toLowerCase();
        const m = pathname.match(/\.(flac|mp3|m4a|mp4|aac|ogg|opus|wav)$/);
        if (m) return m[1] === 'mp4' || m[1] === 'aac' ? 'm4a' : m[1];
      } catch {
        /* ignore */
      }
      return fallback;
    };
    const entries = [];
    for (const source of ordered) {
      let loaded;
      try {
        loaded = await this.loadSource(source);
      } catch (err) {
        failures.push(`${source.name || 'LX 源'}：${safeError(err)}`);
        continue;
      }
      const info = loaded.sources[platform];
      if (!info || !Array.isArray(info.actions) || !info.actions.includes('musicUrl')) continue;
      entries.push({ source, loaded, info });
    }
    if (entries.length === 0) {
      throw new Error(
        failures.length
          ? `所有 LX 音源取链失败：${failures.slice(-3).join('；')}`
          : `没有已启用的 LX 音源支持 ${PLATFORM_NAMES[platform] || platform} 取链`,
      );
    }
    // 音质优先（默认“无损优先”）：先在所有脚本里找 flac/hires，再 320k、128k；
    // 同一音质内按“搜索源优先 + 配置顺序”尝试脚本（修掉“搜索源只有 128k 就永远拿不到 HYW 的 flac”）。
    const qualityMode = quality === 1 || quality === 2 ? quality : 0;
    const allQualities = new Set();
    for (const entry of entries) {
      for (const q of Array.isArray(entry.info.qualitys) ? entry.info.qualitys : []) allQualities.add(String(q));
    }
    const scoreQuality = (q) => {
      const s = String(q || '').toLowerCase();
      const lossless = /flac|hires|master|atmos|24bit/.test(s);
      if (qualityMode === 2) {
        if (s === '128k') return 100;
        if (s === '192k') return 90;
        if (s === '320k') return 80;
        return lossless ? 50 : 40;
      }
      if (qualityMode === 1) {
        if (s === '320k') return 100;
        if (lossless) return 80;
        if (s === '128k') return 40;
        return 50;
      }
      if (s === 'flac24bit') return 110;
      if (lossless) return 100;
      if (s === '320k') return 60;
      if (s === '192k') return 50;
      if (s === '128k') return 40;
      return 30;
    };
    const qualityCandidates = [...allQualities].sort((a, b) => scoreQuality(b) - scoreQuality(a));
    const isLossless = (q) => /flac|hires|master|atmos|24bit/i.test(q);
    const losslessQualities = qualityCandidates.filter(isLossless);
    const midQualities = qualityCandidates.filter((q) => !isLossless(q) && /320k|192k/.test(q));
    const lowQualities = qualityCandidates.filter((q) => !isLossless(q) && /128k/.test(q));
    const restQualities = qualityCandidates.filter(
      (q) => !isLossless(q) && !midQualities.includes(q) && !lowQualities.includes(q),
    );
    // 音质分档：默认无损档先并行尝试；一档全部失败才降级。
    let tiers;
    if (qualityMode === 2) tiers = [['128k'], ['192k'], ['320k'], losslessQualities, restQualities];
    else if (qualityMode === 1) tiers = [['320k'], losslessQualities, ['128k'], restQualities];
    else tiers = [losslessQualities, ['320k', '192k'], ['128k'], restQualities];
    tiers = tiers.map((tier) => tier.filter(Boolean)).filter((tier) => tier.length > 0);
    for (const tier of tiers) {
      const tierSet = new Set(tier);
      // 同一档内并行：首个成功且 Range 探测可用的 URL 立即返回（不再串行等慢脚本）。
      const candidates = [];
      // 按“搜索源优先 + 配置顺序”为每个脚本取它在本档里的最高音质；避免几个冷门脚本占满候选。
      for (const entry of entries) {
        const qualitys = Array.isArray(entry.info.qualitys) ? entry.info.qualitys.map(String) : [];
        const q = tier.find((item) => qualitys.includes(item));
        if (!q) continue;
        candidates.push({ ...entry, q });
        if (candidates.length >= 5) break;
      }
      if (candidates.length === 0) continue;
      const tierTimeout = tier.some((q) => isLossless(q)) ? 2000 : 3000;
      const winner = await new Promise((resolve) => {
        let pending = candidates.length;
        let settled = false;
        const settle = (value) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        const timer = setTimeout(() => settle(null), tierTimeout);
        timer.unref?.();
        for (const { source, loaded, q } of candidates) {
          (async () => {
            try {
              const raw = await withTimeout(
                Promise.resolve(loaded.call('musicUrl', platform, { type: q, musicInfo: track.lxMusicInfo || track })),
                RESOLVE_TIMEOUT_MS,
                'LX 取链',
              );
              const url = this.#extractUrl(raw);
              if (!/^https?:\/\//i.test(url)) throw new Error('返回的不是 http(s) 播放地址');
              const probe = await probePlayable(url);
              if (!probe.ok) throw new Error('试听地址返回不可用状态');
              const format = formatFromContentType(probe.contentType, url, formatOfQuality(q));
              settle({
                url,
                format,
                bitrate: bitrateOfQuality(q),
                sizeBytes: probe.sizeBytes || 0,
                quality: q,
                qualityLabel: `${q} · ${source.name || loaded.meta.name || 'LX'}`,
                referer: raw && typeof raw === 'object' && typeof raw.referer === 'string' ? raw.referer : '',
                sourceKind: 'lx',
              });
            } catch (err) {
              failures.push(`${source.name || 'LX 源'}(${q})：${safeError(err)}`);
            } finally {
              pending -= 1;
              if (pending === 0) settle(null);
            }
          })();
        }
      });
      if (winner) return winner;
      void tierSet;
    }
    throw new Error(
      failures.length
        ? `所有 LX 音源取链失败：${failures.slice(-3).join('；')}`
        : `没有已启用的 LX 音源支持 ${PLATFORM_NAMES[platform] || platform} 取链`,
    );
  }
}

export { PLATFORM_NAMES, parseMeta, normalizeQualityList };
