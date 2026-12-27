/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 在线歌曲评论（借鉴 LX Music 的评论功能，独立实现）。
 * - 酷我原生评论接口（热评 / 最新 / 回复）；
 * - 其它平台（如汽水）无公开评论接口时，用网易云同名歌曲评论兜底（会标注“同名歌曲”，非精确同一音频）。
 * 纯只读，不登录、不写入。
 */
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const PAGE_SIZE = 20;
const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

function fmtTime(ms) {
  const date = new Date(Number(ms) || 0);
  if (Number.isNaN(date.getTime()) || !Number(ms)) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

async function getJson(fetchImpl, url, headers = {}, timeoutMs = 9000) {
  const f = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const res = await f(url, {
    method: 'GET',
    headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*', ...headers },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res || !res.ok) throw new Error(`评论接口 HTTP ${res ? res.status : '?'}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('评论接口返回格式异常');
  }
}

function normalizeKwComment(item) {
  return {
    id: String(item.id != null ? item.id : `${item.u_id || ''}-${item.time || ''}-${item.msg || ''}`),
    text: String(item.msg || ''),
    userName: String(item.u_name || '匿名'),
    avatar: String(item.u_pic || ''),
    time: Number(item.time || 0) * 1000,
    timeStr: fmtTime(Number(item.time || 0) * 1000),
    likedCount: Number(item.like_num || 0),
    replies: Array.isArray(item.child_comments)
      ? item.child_comments.map((reply) => ({
          id: String(reply.id || `${reply.u_id || ''}-${reply.time || ''}`),
          text: String(reply.msg || ''),
          userName: String(reply.u_name || '匿名'),
          avatar: String(reply.u_pic || ''),
          timeStr: fmtTime(Number(reply.time || 0) * 1000),
          likedCount: Number(reply.like_num || 0),
        }))
      : [],
  };
}

function kwSongId(track) {
  const info = track && track.lxMusicInfo ? track.lxMusicInfo : {};
  const raw =
    (info.meta && info.meta.kw && (info.meta.kw.id || info.meta.kw.songmid)) ||
    info.songmid ||
    info.id ||
    '';
  const digits = String(raw).replace(/[^\d]/g, '');
  return digits || '';
}

async function fetchKwComments(track, { tab, page, fetchImpl }) {
  const sid = kwSongId(track);
    if (!sid) throw new Error('缺少歌曲 id');
  const isHot = tab === 'hot';
  const type = isHot ? 'get_rec_comment' : 'get_comment';
  const count = PAGE_SIZE;
  const start = Math.max(0, page - 1) * count;
  const url =
    `http://ncomment.kuwo.cn/com.s?f=web&type=${type}&aapiver=1&prod=kwplayer_ar_10.5.2.0&digest=15` +
    `&sid=${encodeURIComponent(sid)}&start=${start}&msgflag=1&count=${count}&newver=3&uid=0`;
  const body = await getJson(fetchImpl, url, { 'User-Agent': 'Dalvik/2.1.0 (Linux; U; Android 9;)' });
  if (String(body.code) !== '200') throw new Error('获取评论失败');
  const raw = isHot ? body.hot_comments : body.comments;
  const total = Number(isHot ? body.hot_comments_counts : body.comments_counts) || 0;
  const comments = (Array.isArray(raw) ? raw : []).map(normalizeKwComment).filter((item) => item.text);
  return {
    source: 'kw',
    sourceLabel: '小蜗音乐评论',
    matched: null,
    total,
    page,
    pageSize: count,
    maxPage: Math.max(1, Math.ceil(total / count) || 1),
    comments,
  };
}

function normalizeNeComment(item) {
  const user = (item && item.user) || {};
  const replyTo = Array.isArray(item.beReplied) && item.beReplied[0] ? item.beReplied[0] : null;
  return {
    id: String(item.commentId != null ? item.commentId : item.id || ''),
    text: String(item.content || ''),
    userName: String(user.nickname || '匿名'),
    avatar: String(user.avatarUrl || ''),
    time: Number(item.time || 0),
    timeStr: fmtTime(Number(item.time || 0)),
    likedCount: Number(item.likedCount || 0),
    replies: replyTo
      ? [
          {
            id: `ref-${item.commentId || ''}`,
            text: String(replyTo.content || ''),
            userName: String((replyTo.user && replyTo.user.nickname) || '匿名'),
            avatar: String((replyTo.user && replyTo.user.avatarUrl) || ''),
            timeStr: fmtTime(Number(replyTo.time || 0)),
            likedCount: Number(replyTo.likedCount || 0),
          },
        ]
      : [],
  };
}

async function fetchNeteaseFallback(track, { tab, page, fetchImpl }) {
  const keyword = `${track.name || ''} ${track.artist || ''}`.trim();
  if (!keyword) throw new Error('缺少歌曲名');
  const searchUrl = `https://music.163.com/api/cloudsearch/pc?s=${encodeURIComponent(keyword)}&type=1&limit=8&offset=0`;
  const searchJson = await getJson(fetchImpl, searchUrl, { Referer: 'https://music.163.com/' });
  const songs = (searchJson && searchJson.result && searchJson.result.songs) || [];
  if (!songs.length) throw new Error('没有找到可用的同名歌曲');
  const target = songs[0];
  const offset = Math.max(0, page - 1) * PAGE_SIZE;
  const url = `https://music.163.com/api/v1/resource/comments/R_SO_4_${encodeURIComponent(String(target.id))}?limit=${PAGE_SIZE}&offset=${offset}`;
  const body = await getJson(fetchImpl, url, { Referer: 'https://music.163.com/' });
  const isHot = tab === 'hot';
  const raw = isHot ? body.hotComments : body.comments;
  const total = Number(body.total) || 0;
  const comments = (Array.isArray(raw) ? raw : []).map(normalizeNeComment).filter((item) => item.text);
  return {
    source: 'netease',
    sourceLabel: '同名歌曲评论（仅供参考）',
    matched: { id: target.id, name: target.name, artist: (target.ar || target.artists || []).map((a) => a.name).join(' / ') },
    total,
    page,
    pageSize: PAGE_SIZE,
    maxPage: Math.max(1, Math.ceil(total / PAGE_SIZE) || 1),
    comments,
  };
}

export async function fetchOnlineComments(track, { tab = 'hot', page = 1, fetchImpl, logger } = {}) {
  if (!track) throw new Error('歌曲不存在');
  const safeTab = tab === 'latest' ? 'latest' : 'hot';
  const safePage = Math.max(1, Math.min(200, Number(page) || 1));
  const cacheKey = `${track.key || track.id}|${safeTab}|${safePage}`;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.ts < CACHE_TTL) return hit.value;
  let result = null;
  let kwError = '';
  if (track.lxPlatform === 'kw') {
    try {
      if (safeTab === 'hot') {
        // 酷我热评接口经常为空；热评与最新并行取，热评为空时直接用最新，避免再等网易云兜底。
        const [hot, latest] = await Promise.all([
          fetchKwComments(track, { tab: 'hot', page: 1, fetchImpl }),
          fetchKwComments(track, { tab: 'latest', page: 1, fetchImpl }),
        ]);
        result = hot;
        if (hot.comments.length === 0 && latest.comments.length > 0) result = { ...latest, tab: 'latest' };
      } else {
        result = await fetchKwComments(track, { tab: 'latest', page: safePage, fetchImpl });
      }
    } catch (err) {
      kwError = err && err.message ? err.message : String(err);
    }
  }
  if (!result || result.comments.length === 0) {
    // 酷我没有热评 / 其它平台：用网易云同名歌曲兜底。
    try {
      const fallback = await fetchNeteaseFallback(track, { tab: safeTab, page: safePage, fetchImpl });
      if (!result || result.comments.length === 0) result = fallback;
    } catch (err) {
      if (!result) throw new Error(kwError || (err && err.message ? err.message : '获取评论失败'));
    }
  }
  if (!result) throw new Error(kwError || '获取评论失败');
  if (cache.size >= 60) cache.delete(cache.keys().next().value);
  cache.set(cacheKey, { ts: Date.now(), value: result });
  try {
    if (logger && logger.log) logger.log(`online comments key=${String(track.key || '').slice(0, 40)} source=${result.source} total=${result.total} page=${safePage}`);
  } catch {
    /* ignore */
  }
  return result;
}

export function clearCommentsCache() {
  cache.clear();
}
