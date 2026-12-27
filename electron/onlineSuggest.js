/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 在线搜索联想词（借鉴 LX Music 的 tipSearch 功能，独立实现）。
 * 只请求公开的搜索建议接口（酷我 / 酷狗 / QQ 音乐），不依赖自定义源；
 * 任意源失败时保留其它源结果；结果短暂缓存，输入防抖由渲染层负责。
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const TIMEOUT_MS = 3500;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 80;
const MAX_ITEMS = 12;

const cache = new Map();

function normalize(text) {
  return String(text == null ? '' : text)
    .replace(/\s+/g, ' ')
    .trim();
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const text = normalize(raw).slice(0, 80);
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= MAX_ITEMS) break;
  }
  return out;
}

async function fetchJson(fetchImpl, url, headers) {
  const f = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const res = await f(url, {
    method: 'GET',
    headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*', ...headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : '?'}`);
  const text = await res.text();
  return JSON.parse(text);
}

const PROVIDERS = [
  {
    id: 'kw',
    url: (kw) =>
      `https://tips.kuwo.cn/t.s?corp=kuwo&newver=3&p2p=1&notrace=0&c=mbox&w=${encodeURIComponent(kw)}&encoding=utf8&rformat=json`,
    headers: { Referer: 'http://www.kuwo.cn/' },
    parse: (body) =>
      (Array.isArray(body && body.WORDITEMS) ? body.WORDITEMS : [])
        .map((item) => (item && item.RELWORD ? item.RELWORD : ''))
        .filter(Boolean),
  },
  {
    id: 'kg',
    url: (kw) => `https://searchtip.kugou.com/getSearchTip?MusicTipCount=10&keyword=${encodeURIComponent(kw)}`,
    headers: { referer: 'https://www.kugou.com/' },
    parse: (body) =>
      (body && Array.isArray(body.data) && body.data[0] && Array.isArray(body.data[0].RecordDatas)
        ? body.data[0].RecordDatas
        : []
      )
        .map((item) => (item && item.HintInfo ? item.HintInfo : ''))
        .filter(Boolean),
  },
  {
    id: 'tx',
    url: (kw) =>
      `https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?is_xml=0&format=json&key=${encodeURIComponent(kw)}&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&notice=0&platform=yqq&needNewCode=0`,
    headers: { Referer: 'https://y.qq.com/portal/player.html' },
    parse: (body) =>
      (body && body.data && body.data.song && Array.isArray(body.data.song.itemlist)
        ? body.data.song.itemlist
        : []
      )
        .map((item) => {
          if (!item || !item.name) return '';
          return item.singer ? `${item.name} - ${item.singer}` : item.name;
        })
        .filter(Boolean),
  },
];

export async function suggestKeywords(keyword, { fetchImpl, logger, timeoutMs = TIMEOUT_MS } = {}) {
  const kw = normalize(keyword).slice(0, 60);
  if (!kw) return [];
  const cached = cache.get(kw.toLowerCase());
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return [...cached.items];

  const f = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  if (typeof f !== 'function') return [];
  const settled = await Promise.allSettled(
    PROVIDERS.map(async (provider) => {
      const body = await fetchJson(f, provider.url(kw), provider.headers);
      return provider.parse(body);
    }),
  );
  const collected = [];
  let failures = 0;
  for (const item of settled) {
    if (item.status === 'fulfilled') collected.push(...(Array.isArray(item.value) ? item.value : []));
    else failures += 1;
  }
  const items = dedupe(collected);
  if (items.length > 0) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(kw.toLowerCase(), { ts: Date.now(), items });
  }
  try {
    if (logger && typeof logger.log === 'function' && failures > 0) {
      logger.log(`online suggest kw=${kw.slice(0, 24)} items=${items.length} partialFailures=${failures}`);
    }
  } catch {
    /* ignore */
  }
  return items;
}

export function clearSuggestCache() {
  cache.clear();
}
