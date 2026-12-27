/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *
 * 在线音乐搜索：酷我聚合兼容接口（flac）与 GD 兼容接口（gd）。
 * 连接地址由用户自行配置，公开版不预置任何在线源；本模块只在主进程中使用。
 * 网络请求只读取响应内容，不落盘，也不记录令牌。
 */

import { randomBytes } from 'node:crypto';
import { filterPromoTracks } from '../shared/onlineFilter.js';

export const ONLINE_QUALITY = Object.freeze({
  LOSSLESS: 0,
  MP3: 1,
  SMALL: 2,
});

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_COVER_TIMEOUT_MS = 2_500;
const MAX_RESPONSE_BYTES = 6 * 1024 * 1024;
const DEFAULT_NETEASE_API_BASE = 'https://music.163.com';
const GD_REFERER = 'https://music.gdstudio.xyz/';
const GD_ORIGIN = 'https://music.gdstudio.xyz';
const FLAC_MIN_INTERVAL_MS = 750;
const FLAC_RETRY_DELAYS_MS = [1000, 2000];
const GD_WAIT_SAFETY_MS = 20;
const EMPTY_KEYWORD_MESSAGE = '请输入歌名或歌手';
const NO_ENABLED_SOURCE_MESSAGE =
  '还没有启用任何在线连接：请到 设置 → 在线音乐源 添加或启用';
const EMPTY_ADDRESS_MESSAGE = '接口地址为空';
const DEFAULT_GD_LIMITS = Object.freeze({
  shortMax: 5,
  shortWindowMs: 10_000,
  longMax: 10,
  longWindowMs: 60_000,
});
const GD_BR_ORDERS = Object.freeze({
  [ONLINE_QUALITY.LOSSLESS]: Object.freeze([999, 740, 320, 128]),
  [ONLINE_QUALITY.MP3]: Object.freeze([320, 128, 999, 740]),
  [ONLINE_QUALITY.SMALL]: Object.freeze([128, 320, 999, 740]),
});

// 下列模块级状态只存在于主进程内存中。resetGdRateLimit() 会一并清空，供测试隔离。
const flacCookieCache = new Map();
let flacLastAt = 0;
let flacQueueTail = Promise.resolve();
let gdTimestamps = [];
let gdQueueTail = Promise.resolve();
const neteaseCoverCache = new Map();

// ---------------------------------------------------------------------------
// 基础小工具
// ---------------------------------------------------------------------------

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringifyTrim(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value).trim();
  }
  return '';
}

function stringOf(value) {
  if (value == null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return '';
}

function toNumber(value, fallback = 0) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : fallback;
  if (typeof value === 'string') {
    const match = /-?\d+(?:\.\d+)?/.exec(value.trim());
    if (match) {
      const parsed = Number(match[0]);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return fallback;
}

function toInt(value, fallback = 0) {
  const parsed = toNumber(value, fallback);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function toBooleanDefaultTrue(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'false' || text === '0' || text === 'no' || text === 'off') return false;
    if (text === 'true' || text === '1' || text === 'yes' || text === 'on') return true;
  }
  return true;
}

function normalizeQuality(value) {
  if (value === 0 || value === 1 || value === 2) return value;
  if (typeof value === 'string' && /^[012]$/.test(value.trim())) return Number(value.trim());
  return ONLINE_QUALITY.LOSSLESS;
}

function shortMessage(error) {
  let message = '';
  if (error && typeof error.message === 'string') message = error.message.trim();
  if (!message && error != null) message = String(error).trim();
  if (!message) message = '未知错误';
  return message.length > 160 ? message.slice(0, 160) : message;
}

function toError(error) {
  if (error instanceof Error) return error;
  return new Error(shortMessage(error));
}

function stripBom(text) {
  return String(text == null ? '' : text).replace(/^\uFEFF/, '');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function logWarn(logger, message) {
  if (!logger) return;
  try {
    if (typeof logger === 'function') logger(message);
    else if (typeof logger.warn === 'function') logger.warn(message);
    else if (typeof logger.log === 'function') logger.log(message);
  } catch {
    // 日志失败不影响搜索和取链。
  }
}

function encodeQueryValue(value) {
  return encodeURIComponent(stringOf(value)).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function appendQuery(base, params) {
  const pairs = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    pairs.push(`${encodeQueryValue(key)}=${encodeQueryValue(value)}`);
  }
  if (pairs.length === 0) return base;
  let separator = '?';
  if (base.includes('?')) separator = base.endsWith('?') || base.endsWith('&') ? '' : '&';
  return base + separator + pairs.join('&');
}

function hostOf(base) {
  try {
    return new URL(base).hostname;
  } catch {
    return stringOf(base);
  }
}

function normalizedHttpBase(raw) {
  let text = stringifyTrim(raw);
  if (!text) return '';
  if (text.startsWith('//')) text = `https:${text}`;
  else if (!/^https?:\/\//i.test(text)) text = `https://${text}`;
  while (text.endsWith('/')) text = text.slice(0, -1);
  return text;
}

function normalizeFlacBase(raw) {
  return normalizedHttpBase(raw);
}

function normalizeGdBase(raw) {
  let text = normalizedHttpBase(raw);
  if (!text) return '';
  const lower = text.toLowerCase();
  if (!lower.includes('/api.php') && !text.includes('?')) text += '/api.php';
  return text;
}

function normalizeSourceBase(raw, type) {
  if (type === 'lx') return normalizeLxBase(raw);
  return type === 'flac' ? normalizeFlacBase(raw) : normalizeGdBase(raw);
}

function normalizeLxBase(raw) {
  let text = stringifyTrim(raw);
  if (!text) return '';
  if (text.startsWith('//')) text = `https:${text}`;
  if (!/^https?:\/\//i.test(text) && /^[^\s/]+\.[^\s/]+/.test(text)) text = `https://${text}`;
  return text;
}

function normalizeReturnedUrl(raw, base) {
  let text = stringifyTrim(raw);
  if (!text) return '';
  if (text.startsWith('//')) return `https:${text}`;
  if (text.startsWith('/')) {
    try {
      const parsed = new URL(base);
      return `${parsed.protocol}//${parsed.host}${text}`;
    } catch {
      return text;
    }
  }
  return text;
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '')
    .replace(/^\[|\]$/g, '')
    .toLowerCase();
  return host === 'localhost' || host === '::1' || host === '0.0.0.0' || host.startsWith('127.');
}

function upgradeCoverUrl(raw) {
  let text = stringifyTrim(raw);
  if (!text) return '';
  if (text.startsWith('//')) text = `https:${text}`;
  if (/^http:\/\//i.test(text)) {
    try {
      const parsed = new URL(text);
      // 本地测试服务保留 http；公网封面能升级就升级。
      if (!isLoopbackHost(parsed.hostname)) text = `https://${text.slice(7)}`;
    } catch {
      // 非法 URL 原样返回，由调用方决定是否使用。
    }
  }
  return text;
}

function rememberCover(track, url) {
  if (!url) return;
  try {
    track.coverUrl = url;
  } catch {
    // 传入对象被冻结时仍把 URL 返回给调用方。
  }
}

// ---------------------------------------------------------------------------
// 配置归一化
// ---------------------------------------------------------------------------

export function defaultOnlineSources() {
  // 公开版不允许预置任何在线连接地址。
  return [];
}

export function newSourceId() {
  return `src-${randomBytes(6).toString('hex')}`;
}

/**
 * 归一化一条在线连接。非对象输入返回 null；地址为空时仍返回对象，由调用方报错。
 */
export function normalizeSource(input) {
  if (!isRecord(input)) return null;
  const rawType = stringifyTrim(input.type);
  const type = rawType === 'flac' ? 'flac' : rawType === 'lx' ? 'lx' : 'gd';
  let id = stringifyTrim(input.id);
  if (!id) id = newSourceId();
  let gdSource = stringifyTrim(input.gdSource);
  if (type === 'gd' && !gdSource) gdSource = 'netease';
  return {
    id,
    name: stringifyTrim(input.name),
    type,
    baseUrl: normalizeSourceBase(input.baseUrl, type),
    token: type === 'gd' || type === 'flac' ? stringifyTrim(input.token) : '',
    gdSource: type === 'gd' ? gdSource : '',
    enabled: toBooleanDefaultTrue(input.enabled),
  };
}

export function normalizeOnlineConfig(raw) {
  const input = isRecord(raw) ? raw : {};
  const sources = [];
  if (Array.isArray(input.sources)) {
    for (const item of input.sources) {
      const source = normalizeSource(item);
      if (source) sources.push(source);
    }
  }
  return {
    enabled: toBooleanDefaultTrue(input.enabled),
    quality: normalizeQuality(input.quality),
    sources,
  };
}

// ---------------------------------------------------------------------------
// 通用 HTTP 与限时、限额
// ---------------------------------------------------------------------------

function resolveTimeoutMs(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : DEFAULT_TIMEOUT_MS;
}

function resolveCoverTimeoutMs(options) {
  const explicit = Number(options.coverTimeoutMs);
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  return Math.min(resolveTimeoutMs(options.timeoutMs), DEFAULT_COVER_TIMEOUT_MS);
}

function tooLargeError(maxBytes) {
  const megabytes = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
  const error = new Error(`响应内容过大（超过 ${megabytes} MB）`);
  error.code = 'RESPONSE_TOO_LARGE';
  return error;
}

function isTimeoutFailure(error, signal) {
  if (!error) return false;
  if (error.name === 'TimeoutError') return true;
  if (signal && signal.aborted) {
    return error.name === 'AbortError' || error.name === 'TimeoutError' || /timeout|aborted/i.test(error.message || '');
  }
  return false;
}

function mapTransportError(error, signal, timeoutMs) {
  if (error && error.code === 'RESPONSE_TOO_LARGE') return error;
  if (isTimeoutFailure(error, signal)) return new Error(`请求超时（${timeoutMs} ms）`);
  const causeText =
    error && error.cause && (error.cause.code || error.cause.message)
      ? `${error.cause.code ? `${error.cause.code} ` : ''}${error.cause.message || ''}`.trim()
      : '';
  const baseText = error && error.message ? String(error.message) : '未知网络错误';
  const detail = causeText && causeText !== baseText ? `${baseText}（${causeText}）` : baseText;
  return new Error(`网络请求失败：${detail.length > 140 ? detail.slice(0, 140) : detail}`);
}

async function readResponseText(response, maxBytes) {
  const headers = response && response.headers;
  if (headers && typeof headers.get === 'function') {
    const declared = Number(headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        if (response.body && typeof response.body.cancel === 'function') {
          await response.body.cancel();
        }
      } catch {
        // 丢弃超大响应体时的次生错误不影响提示。
      }
      throw tooLargeError(maxBytes);
    }
  }
  const body = response && response.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    let total = 0;
    let text = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const bytes = value && typeof value.byteLength === 'number' ? value.byteLength : 0;
        total += bytes;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // 忽略取消时的次生错误。
          }
          throw tooLargeError(maxBytes);
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      return text;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // 已取消/已释放时忽略。
      }
    }
  }
  const text = typeof response.text === 'function' ? await response.text() : '';
  const result = text == null ? '' : String(text);
  if (Buffer.byteLength(result, 'utf8') > maxBytes) throw tooLargeError(maxBytes);
  return result;
}

/**
 * 只读 HTTP 请求。requestOptions 支持 fetchImpl、timeoutMs、maxBytes、headers、method、body。
 * 这里不读取任何磁盘内容，错误信息也不会拼接请求地址或令牌。
 */
async function httpRequest(url, requestOptions = {}) {
  const fetchImpl = requestOptions.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持网络请求（缺少 fetch）');
  const timeoutMs = resolveTimeoutMs(requestOptions.timeoutMs);
  const maxBytes =
    Number.isFinite(Number(requestOptions.maxBytes)) && Number(requestOptions.maxBytes) > 0
      ? Math.floor(Number(requestOptions.maxBytes))
      : MAX_RESPONSE_BYTES;
  const signal = AbortSignal.timeout(timeoutMs);
  const headers = {
    'User-Agent': USER_AGENT,
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
    ...(requestOptions.headers || {}),
  };
  const init = {
    method: requestOptions.method || 'GET',
    headers,
    signal,
    redirect: 'follow',
  };
  if (requestOptions.body !== undefined) init.body = requestOptions.body;

  let response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    throw mapTransportError(error, signal, timeoutMs);
  }
  if (!response || typeof response !== 'object') {
    throw new Error('网络请求失败：无效响应');
  }

  let text;
  try {
    text = await readResponseText(response, maxBytes);
  } catch (error) {
    throw mapTransportError(error, signal, timeoutMs);
  }
  return {
    status: Number(response.status) || 0,
    headers: response.headers,
    text: text == null ? '' : text,
  };
}

function makeSignalOptions(options) {
  return {
    fetchImpl: options.fetchImpl,
    timeoutMs: options.timeoutMs,
  };
}

// ---------------------------------------------------------------------------
// flac.music.hi.cn 兼容协议（酷我聚合）
// ---------------------------------------------------------------------------

function splitCombinedCookies(raw) {
  return String(raw || '').split(/,(?=\s*[!#$%&'*+\-.^_`|~0-9A-Za-z]+=)/);
}

function cookieHeaderFromResponses(headers) {
  let cookies = [];
  if (headers) {
    if (typeof headers.getSetCookie === 'function') {
      try {
        const list = headers.getSetCookie();
        if (Array.isArray(list)) cookies = list;
      } catch {
        cookies = [];
      }
    }
    if (cookies.length === 0 && typeof headers.get === 'function') {
      const combined = headers.get('set-cookie');
      if (combined) cookies = splitCombinedCookies(combined);
    }
  }
  const pairs = [];
  for (const raw of cookies) {
    const pair = stringOf(raw).split(';', 1)[0].trim();
    const eq = pair.indexOf('=');
    if (eq > 0) pairs.push(pair);
  }
  return pairs.join('; ');
}

async function flacCookieHeader(base, options) {
  if (flacCookieCache.has(base)) return flacCookieCache.get(base);
  const response = await httpRequest(`${base}/`, {
    headers: {
      Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
    },
    ...makeSignalOptions(options),
  });
  if (response.status < 200 || response.status >= 400) {
    throw new Error(`首页 HTTP ${response.status}`);
  }
  const cookie = cookieHeaderFromResponses(response.headers);
  flacCookieCache.set(base, cookie);
  return cookie;
}

function withFlacLock(task) {
  const result = flacQueueTail.then(task, task);
  flacQueueTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function waitForFlacSlot() {
  if (flacLastAt > 0) {
    const wait = flacLastAt + FLAC_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await sleep(wait);
  }
  flacLastAt = Date.now();
}

function tryParseJson(text) {
  try {
    return { ok: true, value: JSON.parse(stripBom(text)) };
  } catch {
    return { ok: false, value: null };
  }
}

async function flacCall(base, act, params, options) {
  return withFlacLock(async () => {
    let last = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await waitForFlacSlot();
      let shouldRetry = true;
      try {
        const cookie = await flacCookieHeader(base, options);
        const form = new URLSearchParams();
        for (const [key, value] of Object.entries(params || {})) {
          form.append(key, value == null ? '' : String(value));
        }
        const headers = {
          Accept: 'application/json, text/plain, */*',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Referer: `${base}/`,
          Origin: base,
          'X-Requested-With': 'XMLHttpRequest',
        };
        if (cookie) headers.Cookie = cookie;
        const response = await httpRequest(`${base}/ajax.php?act=${encodeURIComponent(act)}`, {
          method: 'POST',
          headers,
          body: form.toString(),
          ...makeSignalOptions(options),
        });
        if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
        const parsed = tryParseJson(response.text);
        if (!parsed.ok) throw new Error('接口返回不是有效 JSON');
        const payload = parsed.value;
        if (!isRecord(payload)) throw new Error('接口返回格式异常');
        const code = toInt(payload.code, -1);
        if (code === 0) return payload;
        const message = stringifyTrim(payload.msg) || stringifyTrim(payload.message);
        last = new Error(message || `接口返回 ${code}`);
        if (code !== -1 && code !== 500) shouldRetry = false;
      } catch (error) {
        last = toError(error);
      }
      if (!shouldRetry) break;
      if (attempt < 2) await sleep(FLAC_RETRY_DELAYS_MS[attempt]);
    }
    throw last || new Error('搜索失败');
  });
}

function parseSizeText(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  }
  let text = stringifyTrim(value).toLowerCase().replace(/\s+/g, '');
  if (!text) return 0;
  let multiplier = 1;
  if (text.endsWith('kb')) {
    multiplier = 1024;
    text = text.slice(0, -2);
  } else if (text.endsWith('mb')) {
    multiplier = 1024 * 1024;
    text = text.slice(0, -2);
  } else if (text.endsWith('gb')) {
    multiplier = 1024 * 1024 * 1024;
    text = text.slice(0, -2);
  } else if (text.endsWith('b')) {
    text = text.slice(0, -1);
  }
  const number = Number.parseFloat(text);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.trunc(number * multiplier);
}

function parseFlacDurationMs(value) {
  if (typeof value === 'string') {
    const match = /^(\d+):([0-5]?\d)$/.exec(value.trim());
    if (match) return (Number(match[1]) * 60 + Number(match[2])) * 1000;
  }
  const seconds = toNumber(value, 0);
  return seconds > 0 ? Math.round(seconds * 1000) : 0;
}

function parseGdDurationMs(item) {
  if (item.durationMs !== undefined) {
    const direct = toNumber(item.durationMs, 0);
    return direct > 0 ? Math.round(direct) : 0;
  }
  let raw = item.duration;
  if (raw === undefined || raw === null || raw === '') raw = item.interval;
  if (raw === undefined || raw === null || raw === '') return 0;
  if (typeof raw === 'string') {
    const match = /^(\d+):([0-5]?\d)$/.exec(raw.trim());
    if (match) return (Number(match[1]) * 60 + Number(match[2])) * 1000;
  }
  const number = toNumber(raw, 0);
  if (number <= 0) return 0;
  // 多数兼容接口返回秒；若明显是毫秒值则直接采用。
  return Math.round(number > 10_000 ? number : number * 1000);
}

function joinArtists(value) {
  if (Array.isArray(value)) {
    const names = [];
    for (const item of value) {
      if (item == null) continue;
      const text = stringOf(item);
      if (text) names.push(text);
    }
    return names.join(' / ');
  }
  return stringOf(value);
}

function javaStringHash(value) {
  let hash = 0;
  const text = String(value || '');
  for (let index = 0; index < text.length; index += 1) {
    hash = (Math.imul(31, hash) + text.charCodeAt(index)) | 0;
  }
  return hash;
}

function parseFlacOption(raw) {
  if (!isRecord(raw)) return null;
  const sizeText = stringifyTrim(raw.size);
  return {
    format: stringifyTrim(raw.format).toLowerCase(),
    bitrate: Math.max(0, toInt(raw.bitrate, 0)),
    size: parseSizeText(sizeText),
    sizeText,
    level: stringifyTrim(raw.level),
  };
}

async function searchFlacRaw(base, keyword, options) {
  const payload = await flacCall(
    base,
    'search',
    { platform: 'kuwo', keyword, page: '1', size: '20' },
    options,
  );
  const data = isRecord(payload.data) ? payload.data : {};
  const list = Array.isArray(data.list) ? data.list : [];
  const baseHash = javaStringHash(base);
  const tracks = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const id = stringifyTrim(item.id);
    if (!id) continue;
    const optionsList = [];
    if (Array.isArray(item.minfo)) {
      for (const entry of item.minfo) {
        const option = parseFlacOption(entry);
        if (option) optionsList.push(option);
      }
    }
    tracks.push({
      key: `flac:${id}:${baseHash}`,
      sourceId: '',
      sourceKind: 'flac',
      sourceLabel: '酷我聚合兼容',
      sourceDetail: hostOf(base),
      id,
      name: stringOf(item.name),
      artist: joinArtists(item.artist),
      album: stringOf(item.album_name) || stringOf(item.album),
      picUrl: stringOf(item.pic_url),
      picId: stringOf(item.pic_id),
      coverUrl: '',
      durationMs: parseFlacDurationMs(item.duration),
      keyword,
      time: toInt(item.time, 0),
      sign: stringOf(item.sign),
      apiBase: base,
      apiToken: '',
      gdSource: '',
      options: optionsList,
      qualitySummary: '',
    });
  }
  return tracks;
}

// ---------------------------------------------------------------------------
// GD 兼容协议（music.gdstudio.xyz / 自定义兼容 API）
// ---------------------------------------------------------------------------

function normalizeGdLimits(raw) {
  const limits = { ...DEFAULT_GD_LIMITS };
  if (!isRecord(raw)) return limits;
  const normalizeMaximum = (value, fallback) => {
    if (value === Infinity) return Infinity;
    const number = Number(value);
    if (Number.isFinite(number) && number > 0) return Math.max(1, Math.floor(number));
    return fallback;
  };
  const normalizeWindow = (value, fallback) => {
    const number = Number(value);
    if (Number.isFinite(number) && number > 0) return Math.max(1, Math.floor(number));
    return fallback;
  };
  limits.shortMax = normalizeMaximum(raw.shortMax, limits.shortMax);
  limits.shortWindowMs = normalizeWindow(raw.shortWindowMs, limits.shortWindowMs);
  limits.longMax = normalizeMaximum(raw.longMax, limits.longMax);
  limits.longWindowMs = normalizeWindow(raw.longWindowMs, limits.longWindowMs);
  return limits;
}

/**
 * 进程内 GD 滑动窗口限速。所有 GD 搜索、取链、封面回退共用这一队列。
 * 记的是请求放行时间；窗口内达到上限时等待最早一条过期。
 */
async function gdAcquire(limits) {
  const previous = gdQueueTail;
  const gate = previous.then(async () => {
    while (true) {
      const now = Date.now();
      const retention = Math.max(limits.shortWindowMs, limits.longWindowMs);
      while (gdTimestamps.length > 0 && now - gdTimestamps[0] >= retention) {
        gdTimestamps.shift();
      }
      let waitMs = 0;
      if (
        Number.isFinite(limits.shortMax) &&
        gdTimestamps.length >= limits.shortMax
      ) {
        const boundary = gdTimestamps[gdTimestamps.length - limits.shortMax];
        waitMs = Math.max(waitMs, boundary + limits.shortWindowMs - now);
      }
      if (
        Number.isFinite(limits.longMax) &&
        gdTimestamps.length >= limits.longMax
      ) {
        const boundary = gdTimestamps[gdTimestamps.length - limits.longMax];
        waitMs = Math.max(waitMs, boundary + limits.longWindowMs - now);
      }
      if (waitMs <= 0) {
        gdTimestamps.push(now);
        return;
      }
      await sleep(waitMs + GD_WAIT_SAFETY_MS);
    }
  });
  gdQueueTail = gate.then(
    () => undefined,
    () => undefined,
  );
  return gate;
}

async function gdGet(url, token, options) {
  await gdAcquire(normalizeGdLimits(options.gdLimits));
  const headers = {
    Accept: 'application/json, text/plain, */*',
    Referer: GD_REFERER,
    Origin: GD_ORIGIN,
  };
  const bearer = stringifyTrim(token);
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const response = await httpRequest(url, {
    headers,
    ...makeSignalOptions(options),
  });
  if (response.status === 429) {
    throw new Error('GD 兼容接口限速（HTTP 429），请稍后再试');
  }
  if (response.status === 503) {
    throw new Error('GD 兼容接口繁忙（HTTP 503），请稍后再试');
  }
  if (response.status !== 200) {
    let detail = '';
    const parsed = tryParseJson(response.text);
    if (parsed.ok && isRecord(parsed.value)) {
      detail = stringifyTrim(parsed.value.detail) || stringifyTrim(parsed.value.message);
    }
    throw new Error(`HTTP ${response.status}${detail ? `：${detail}` : ''}`);
  }
  return response;
}

async function searchGdRaw(base, token, source, keyword, count, options) {
  const url = appendQuery(base, {
    types: 'search',
    source,
    name: keyword,
    count: String(count),
    pages: '1',
  });
  const response = await gdGet(url, token, options);
  const parsed = tryParseJson(response.text);
  if (!parsed.ok) throw new Error('接口返回不是有效 JSON');
  const payload = parsed.value;
  if (!Array.isArray(payload)) {
    let detail = '';
    if (isRecord(payload)) {
      detail = stringifyTrim(payload.detail) || stringifyTrim(payload.message);
    }
    throw new Error(detail || '接口返回不是列表');
  }
  const baseHash = javaStringHash(base);
  const tracks = [];
  for (const item of payload) {
    if (!isRecord(item)) continue;
    const id = stringifyTrim(item.id);
    if (!id) continue;
    tracks.push({
      key: `gd:${source}:${id}:${baseHash}`,
      sourceId: '',
      sourceKind: 'gd',
      sourceLabel: 'GD 兼容接口',
      sourceDetail: `${source} · ${hostOf(base)}`,
      id,
      name: stringOf(item.name),
      artist: joinArtists(item.artist),
      album: stringOf(item.album),
      picUrl: stringOf(item.pic_url),
      picId: stringOf(item.pic_id),
      coverUrl: '',
      durationMs: parseGdDurationMs(item),
      keyword,
      time: 0,
      sign: '',
      apiBase: base,
      apiToken: stringifyTrim(token),
      gdSource: source,
      options: [],
      qualitySummary: '',
    });
  }
  return tracks;
}

// ---------------------------------------------------------------------------
// 音质排序、摘要与结果装配
// ---------------------------------------------------------------------------

function optionIsLossless(option) {
  const format = stringifyTrim(option && option.format).toLowerCase();
  return (
    format.includes('flac') ||
    format.includes('wav') ||
    format.includes('ape') ||
    format.includes('alac') ||
    format.includes('aiff')
  );
}

function rankFor(option, qualityMode) {
  const lossless = optionIsLossless(option);
  const bitrate = toInt(option && option.bitrate, 0);
  if (qualityMode === ONLINE_QUALITY.MP3) {
    if (!lossless && bitrate >= 320) return 0;
    if (lossless) return 1;
    return 2;
  }
  if (qualityMode === ONLINE_QUALITY.SMALL) {
    if (bitrate <= 128 && !lossless) return 0;
    if (bitrate <= 192) return 1;
    return lossless ? 3 : 2;
  }
  if (lossless) return 0;
  if (bitrate >= 320) return 1;
  return 2;
}

function sortedOptions(options, qualityMode) {
  if (!Array.isArray(options)) return [];
  return options
    .filter((option) => isRecord(option))
    .slice()
    .sort((left, right) => {
      const rankDiff = rankFor(left, qualityMode) - rankFor(right, qualityMode);
      if (rankDiff !== 0) return rankDiff;
      return toInt(right.bitrate, 0) - toInt(left.bitrate, 0);
    });
}

function prettyBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '大小未知';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

function qualitySummaryFor(options, qualityMode) {
  const sorted = sortedOptions(options, qualityMode);
  if (sorted.length === 0) return '无损优先 · 取链确认';
  const best = sorted[0];
  const format = stringifyTrim(best.format).toUpperCase();
  const bitrate = toInt(best.bitrate, 0);
  const size = toInt(best.size, 0);
  let summary = format;
  if (bitrate > 0) summary += `${summary ? ' ' : ''}${bitrate}k`;
  if (size > 0) summary += `${summary ? ' · ' : ''}${prettyBytes(size)}`;
  return summary;
}

function decorateTrack(track, source, qualityMode) {
  const isFlac = source.type === 'flac';
  track.sourceId = source.id;
  track.sourceLabel =
    source.name || (isFlac ? '酷我聚合兼容' : 'GD 兼容接口');
  track.sourceDetail = isFlac
    ? hostOf(source.baseUrl)
    : `${source.gdSource} · ${hostOf(source.baseUrl)}`;
  track.key = `${source.id}|${track.key}`;
  track.apiBase = source.baseUrl;
  track.apiToken = isFlac ? '' : source.token;
  track.gdSource = isFlac ? '' : source.gdSource;
  if (!track.coverUrl) {
    track.coverUrl = upgradeCoverUrl(track.picUrl);
    if (
      !track.coverUrl &&
      !isFlac &&
      track.gdSource === 'joox' &&
      /^[0-9A-Za-z]+$/.test(stringifyTrim(track.picId))
    ) {
      track.coverUrl = `https://image.joox.com/JOOXcover/0/${stringifyTrim(track.picId)}/300`;
    }
  }
  track.qualitySummary = qualitySummaryFor(track.options, qualityMode);
  return track;
}

// ---------------------------------------------------------------------------
// 封面查询（网易云批量映射、JOOX 直拼、GD types=pic 回退）
// ---------------------------------------------------------------------------

function normalizeNeteaseApiBase(raw) {
  let base = normalizeFlacBase(raw);
  if (!base) base = DEFAULT_NETEASE_API_BASE;
  return base;
}

async function getNeteaseCoverMap(keyword, options) {
  const kw = stringifyTrim(keyword);
  const empty = new Map();
  if (!kw) return empty;
  const apiBase = normalizeNeteaseApiBase(options.neteaseApiBase);
  const cacheKey = `${apiBase}\n${kw}`;
  if (neteaseCoverCache.has(cacheKey)) return neteaseCoverCache.get(cacheKey);

  const pending = (async () => {
    const map = new Map();
    try {
      const url = appendQuery(`${apiBase}/api/cloudsearch/pc`, {
        s: kw,
        type: '1',
        limit: '30',
        offset: '0',
      });
      const response = await httpRequest(url, {
        headers: {
          Referer: 'https://music.163.com/',
          Accept: 'application/json, text/plain, */*',
        },
        fetchImpl: options.fetchImpl,
        timeoutMs: resolveCoverTimeoutMs(options),
      });
      if (response.status !== 200) return map;
      const parsed = tryParseJson(response.text);
      if (!parsed.ok || !isRecord(parsed.value)) return map;
      const result = parsed.value.result;
      const songs = isRecord(result) && Array.isArray(result.songs) ? result.songs : [];
      for (const song of songs) {
        if (!isRecord(song)) continue;
        const id = stringifyTrim(song.id);
        if (!id) continue;
        const album = isRecord(song.al) ? song.al : isRecord(song.album) ? song.album : null;
        const rawPic = album ? stringOf(album.picUrl) : '';
        let cover = upgradeCoverUrl(rawPic);
        if (!cover) continue;
        cover += cover.includes('?') ? '&param=300y300' : '?param=300y300';
        map.set(id, cover);
      }
    } catch (error) {
      logWarn(options.logger, `在线封面查询失败：${shortMessage(error)}`);
    }
    return map;
  })();

  neteaseCoverCache.set(cacheKey, pending);
  return pending;
}

async function enrichNeteaseTracks(tracks, keyword, options) {
  try {
    const candidates = tracks.filter(
      (track) =>
        track.sourceKind === 'gd' &&
        track.gdSource === 'netease' &&
        track.id &&
        !track.coverUrl &&
        !track.picUrl,
    );
    if (candidates.length === 0) return;
    const map = await getNeteaseCoverMap(keyword, options);
    for (const track of candidates) {
      const cover = map.get(track.id);
      if (cover) rememberCover(track, cover);
    }
  } catch (error) {
    logWarn(options.logger, `在线封面补全失败：${shortMessage(error)}`);
  }
}

// ---------------------------------------------------------------------------
// 公开入口：搜索与连接测试
// ---------------------------------------------------------------------------

export async function searchAll(sources, keyword, options = {}) {
  const opts = isRecord(options) ? options : {};
  const result = { tracks: [], errors: [] };
  const kw = stringifyTrim(keyword);
  if (!kw) {
    result.errors.push(EMPTY_KEYWORD_MESSAGE);
    return result;
  }

  const normalized = [];
  if (Array.isArray(sources)) {
    for (const item of sources) {
      const source = normalizeSource(item);
      if (source) normalized.push(source);
    }
  }
  const enabled = normalized.filter((source) => source.enabled);
  const usable = enabled.filter((source) => source.baseUrl);
  if (enabled.length === 0 || usable.length === 0) {
    result.errors.push(NO_ENABLED_SOURCE_MESSAGE);
    return result;
  }

  const quality = normalizeQuality(opts.quality);
  const settled = await Promise.all(
    enabled.map(async (source) => {
      if (!source.baseUrl) {
        return { source, tracks: [], error: EMPTY_ADDRESS_MESSAGE };
      }
      try {
        const rawTracks =
          source.type === 'flac'
            ? await searchFlacRaw(source.baseUrl, kw, opts)
            : await searchGdRaw(
                source.baseUrl,
                source.token,
                source.gdSource,
                kw,
                20,
                opts,
              );
        const tracks = rawTracks.map((track) => decorateTrack(track, source, quality));
        return { source, tracks };
      } catch (error) {
        return { source, tracks: [], error: shortMessage(error) };
      }
    }),
  );

  const seenKeys = new Set();
  for (const item of settled) {
    if (item.error) {
      const label = item.source.name || '未命名连接';
      result.errors.push(`${label}：${item.error}`);
      continue;
    }
    for (const track of item.tracks) {
      if (seenKeys.has(track.key)) continue;
      seenKeys.add(track.key);
      result.tracks.push(track);
    }
  }

  // 所有连接的结果汇总后、缓存/入库前统一剔除 App 下载推广音频。
  result.tracks = filterPromoTracks(result.tracks).tracks;
  await enrichNeteaseTracks(result.tracks, kw, opts);
  return result;
}

export async function testSources(sources, options = {}) {
  const opts = isRecord(options) ? options : {};
  const list = [];
  if (Array.isArray(sources)) {
    for (const item of sources) {
      const source = normalizeSource(item);
      if (source) list.push(source);
    }
  }
  const enabled = list.filter((source) => source.enabled);
  return Promise.all(
    enabled.map(async (source) => {
      const name = source.name || '未命名连接';
      if (!source.baseUrl) {
        return { id: source.id, name, ok: false, message: `失败（${EMPTY_ADDRESS_MESSAGE}）` };
      }
      try {
        const tracks =
          source.type === 'flac'
            ? await searchFlacRaw(source.baseUrl, '晴天', opts)
            : await searchGdRaw(
                source.baseUrl,
                source.token,
                source.gdSource,
                '晴天',
                1,
                opts,
              );
        return {
          id: source.id,
          name,
          ok: true,
          message: `可用（返回 ${tracks.length} 条）`,
        };
      } catch (error) {
        return {
          id: source.id,
          name,
          ok: false,
          message: `失败（${shortMessage(error)}）`,
        };
      }
    }),
  );
}

// ---------------------------------------------------------------------------
// 公开入口：取链
// ---------------------------------------------------------------------------

async function resolveFlacTrack(track, qualityMode, options, allowRefresh) {
  const base = normalizeFlacBase(track.apiBase);
  if (!base) throw new Error(EMPTY_ADDRESS_MESSAGE);
  const candidates = sortedOptions(track.options, qualityMode);
  let lastError = null;

  for (const option of candidates) {
    try {
      const payload = await flacCall(
        base,
        'getUrl',
        {
          platform: 'kuwo',
          songid: stringOf(track.id),
          format: stringOf(option.format),
          bitrate: String(toInt(option.bitrate, 0)),
          time: String(toInt(track.time, 0)),
          sign: stringOf(track.sign),
        },
        options,
      );
      const data = isRecord(payload.data) ? payload.data : {};
      const rawUrl = stringifyTrim(data.url);
      if (!rawUrl) throw new Error('没有取到播放地址');
      const url = normalizeReturnedUrl(rawUrl, base);
      const format = stringifyTrim(data.format) || stringifyTrim(option.format);
      const bitrate = toInt(data.bitrate, toInt(option.bitrate, 0));
      const qualityLabel =
        (format ? format.toUpperCase() : '音频') + (bitrate > 0 ? ` ${bitrate}kbps` : '');
      return {
        url,
        format,
        bitrate,
        sizeBytes: Math.max(0, toInt(option.size, 0)),
        qualityLabel,
        referer: `${base}/`,
      };
    } catch (error) {
      lastError = toError(error);
    }
  }

  const keyword = stringifyTrim(track.keyword);
  if (allowRefresh && keyword) {
    try {
      const fresh = await searchFlacRaw(base, keyword, options);
      const id = stringOf(track.id);
      const match = fresh.find((item) => item.id === id);
      if (match) {
        try {
          return await resolveFlacTrack(match, qualityMode, options, false);
        } catch (refreshError) {
          if (!lastError) lastError = toError(refreshError);
        }
      }
    } catch (error) {
      logWarn(options.logger, `在线源刷新失败：${shortMessage(error)}`);
    }
  }
  throw lastError || new Error('没有可用音质');
}

async function resolveGdTrack(track, qualityMode, options) {
  const base = normalizeGdBase(track.apiBase);
  if (!base) throw new Error(EMPTY_ADDRESS_MESSAGE);
  const source = stringifyTrim(track.gdSource) || 'netease';
  const bitrates = GD_BR_ORDERS[qualityMode] || GD_BR_ORDERS[ONLINE_QUALITY.LOSSLESS];
  let lastError = null;

  for (const br of bitrates) {
    try {
      const url = appendQuery(base, {
        types: 'url',
        source,
        id: stringOf(track.id),
        br: String(br),
      });
      const response = await gdGet(url, stringOf(track.apiToken), options);
      const parsed = tryParseJson(response.text);
      if (!parsed.ok) throw new Error('接口返回不是有效 JSON');
      if (!isRecord(parsed.value)) throw new Error('接口返回格式异常');
      const rawUrl = stringifyTrim(parsed.value.url);
      if (!rawUrl) throw new Error('没有可用音质');
      const finalUrl = normalizeReturnedUrl(rawUrl, base);
      const bitrate = toInt(parsed.value.br, br);
      const sizeBytes = Math.max(0, toInt(parsed.value.size, 0));
      const lowerUrl = finalUrl.toLowerCase();
      let format = 'mp3';
      if (lowerUrl.includes('.flac') || bitrate > 320) format = 'flac';
      else if (lowerUrl.includes('.m4a') || lowerUrl.includes('.aac')) format = 'm4a';
      const qualityLabel =
        format.toUpperCase() + (bitrate > 0 ? ` ${bitrate}kbps` : '');
      return {
        url: finalUrl,
        format,
        bitrate,
        sizeBytes,
        qualityLabel,
        referer: '',
      };
    } catch (error) {
      lastError = toError(error);
    }
  }
  throw lastError || new Error('没有可用音质');
}

export async function resolveTrack(track, options = {}) {
  if (!isRecord(track)) throw new Error('没有歌曲');
  const opts = isRecord(options) ? options : {};
  const quality = normalizeQuality(opts.quality);
  if (track.sourceKind === 'flac') {
    return resolveFlacTrack(track, quality, opts, true);
  }
  return resolveGdTrack(track, quality, opts);
}

// ---------------------------------------------------------------------------
// 公开入口：封面
// ---------------------------------------------------------------------------

export async function resolveCover(track, options = {}) {
  if (!isRecord(track)) return '';
  const opts = isRecord(options) ? options : {};
  try {
    const existing = upgradeCoverUrl(track.coverUrl);
    if (existing) {
      rememberCover(track, existing);
      return existing;
    }
    const picUrl = upgradeCoverUrl(track.picUrl);
    if (picUrl) {
      rememberCover(track, picUrl);
      return picUrl;
    }
    if (track.sourceKind === 'flac') return '';

    const gdSource = stringifyTrim(track.gdSource);
    const picId = stringifyTrim(track.picId);
    if (gdSource === 'joox' && /^[0-9A-Za-z]+$/.test(picId)) {
      const cover = `https://image.joox.com/JOOXcover/0/${picId}/300`;
      rememberCover(track, cover);
      return cover;
    }

    const keyword = stringifyTrim(track.keyword);
    if (gdSource === 'netease' && keyword) {
      const map = await getNeteaseCoverMap(keyword, opts);
      const cover = map.get(stringifyTrim(track.id));
      if (cover) {
        rememberCover(track, cover);
        return cover;
      }
    }

    const base = normalizeGdBase(track.apiBase || '');
    if (base && picId && gdSource) {
      try {
        const url = appendQuery(base, {
          types: 'pic',
          source: gdSource,
          id: picId,
          size: '300',
        });
        const response = await gdGet(url, stringOf(track.apiToken), opts);
        const parsed = tryParseJson(response.text);
        if (parsed.ok && isRecord(parsed.value)) {
          let cover = normalizeReturnedUrl(parsed.value.url, base);
          cover = upgradeCoverUrl(cover);
          if (cover) {
            rememberCover(track, cover);
            return cover;
          }
        }
      } catch (error) {
        logWarn(opts.logger, `在线封面回退失败：${shortMessage(error)}`);
      }
    }
  } catch (error) {
    logWarn(opts.logger, `在线封面获取失败：${shortMessage(error)}`);
  }
  return '';
}

/**
 * 仅供测试：清空 GD 限速时间戳/队列，以及本模块的 Cookie、封面缓存。
 * 也重置 flac 的 750ms 间隔状态，保证每个测试从干净状态开始。
 */
export function resetGdRateLimit() {
  gdTimestamps = [];
  gdQueueTail = Promise.resolve();
  neteaseCoverCache.clear();
  flacCookieCache.clear();
  flacLastAt = 0;
  flacQueueTail = Promise.resolve();
}
