/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 内置搜索（酷我公开搜索接口，不需要用户配置任何在线源）。
 * 与 LX Music 的“内置搜索”思路一致，但为独立实现；返回结果复用现有试听/评论/上传流程。
 * 目前内置提供标准 MP3 试听（128k）；无损仍由用户配置的 LX 源提供。
 */
import { filterPromoTracks } from '../shared/onlineFilter.js';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const SEARCH_TIMEOUT_MS = 7000;
const RESOLVE_TIMEOUT_MS = 9000;

function fetchImplOf(fetchImpl) {
  return typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
}

function safe(err) {
  const m = err && err.message ? String(err.message) : String(err || '未知错误');
  return m.length > 140 ? `${m.slice(0, 140)}…` : m;
}

export async function searchBuiltinKw(keyword, { fetchImpl, logger } = {}) {
  const kw = String(keyword || '').trim();
  if (!kw) return { tracks: [], errors: [] };
  const f = fetchImplOf(fetchImpl);
  const url =
    'http://search.kuwo.cn/r.s?client=kt&all=' +
    encodeURIComponent(kw) +
    '&pn=0&rn=20&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1' +
    '&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1&issubtitle=1';
  try {
    const res = await f(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': UA, Referer: 'http://www.kuwo.cn/', Accept: 'application/json,text/plain,*/*' },
      signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
    });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : '?'}`);
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error('返回格式异常');
    }
    const list = Array.isArray(body && body.abslist) ? body.abslist : [];
    const tracks = [];
    for (const item of list) {
      if (!item || !item.MUSICRID || !(item.SONGNAME || item.NAME)) continue;
      const rid = String(item.MUSICRID).replace(/^MUSIC_/i, '').replace(/[^\d]/g, '');
      if (!rid) continue;
      const artist = String(item.ARTIST || item.FARTIST || '').trim();
      const name = String(item.SONGNAME || item.NAME || '').trim();
      tracks.push({
        key: `builtin:kw:${rid}`,
        sourceId: 'builtin',
        sourceKind: 'builtin',
        sourceLabel: '内置 · 小蜗',
        sourceDetail: '内置搜索（无需配置）',
        id: rid,
        name,
        artist,
        album: String(item.ALBUM || '').trim(),
        coverUrl: '',
        durationMs: (Number(item.DURATION) || 0) * 1000,
        qualitySummary: '小蜗音乐 · 128k MP3',
        lxPlatform: 'kw',
        lxMusicInfo: { id: `MUSIC_${rid}`, name, singer: artist },
      });
    }
    const filtered = filterPromoTracks(tracks);
    if (logger && logger.log) {
      logger.log(`online builtin kw search tracks=${filtered.tracks.length} filteredPromo=${filtered.dropped.length}`);
    }
    return { tracks: filtered.tracks, errors: [] };
  } catch (err) {
    try {
      if (logger && logger.log) logger.log(`online builtin kw search fail ${safe(err)}`);
    } catch {
      /* ignore */
    }
    return { tracks: [], errors: [`内置搜索：${safe(err)}`] };
  }
}

export async function resolveBuiltinKw(track, { fetchImpl, logger } = {}) {
  const f = fetchImplOf(fetchImpl);
  const rid = String(track && track.id ? track.id : '').replace(/[^\d]/g, '');
  if (!rid) throw new Error('内置歌曲缺少 id');
  const api = `http://antiserver.kuwo.cn/anti.s?type=convert_url3&rid=MUSIC_${rid}&format=mp3&response=url`;
  const res = await f(api, {
    method: 'GET',
    redirect: 'follow',
    headers: { 'User-Agent': UA, Referer: 'http://www.kuwo.cn/' },
    signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
  });
  if (!res || !res.ok) throw new Error(`内置酷我取链 HTTP ${res ? res.status : '?'}`);
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error('内置酷我取链返回格式异常');
  }
  if (!body || Number(body.code) !== 200 || !body.url) throw new Error('内置酷我暂未提供播放地址');
  const url = String(body.url);
  let sizeBytes = 0;
  try {
    const head = await f(url, {
      method: 'GET',
      headers: { 'User-Agent': UA, Range: 'bytes=0-0', Accept: '*/*' },
      redirect: 'follow',
      signal: AbortSignal.timeout(RESOLVE_TIMEOUT_MS),
    });
    const contentRange = head && head.headers ? head.headers.get('content-range') : '';
    const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange || '');
    if (m) sizeBytes = Number(m[1]) || 0;
    try {
      await head?.body?.cancel?.();
    } catch {
      /* ignore */
    }
  } catch {
    /* 大小未知也能播放 */
  }
  if (logger && logger.log) logger.log(`online builtin kw resolve id=${rid} bytes=${sizeBytes}`);
  return {
    url,
    format: 'mp3',
    bitrate: 128,
    quality: '128k',
    sizeBytes,
    referer: 'http://www.kuwo.cn/',
  };
}
