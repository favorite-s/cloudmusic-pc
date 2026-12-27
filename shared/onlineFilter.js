/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 在线搜索推广音频过滤（主进程与单测共用，无网络/无 I/O）。
 *
 * 只根据曲目元数据判断，不看搜索关键词或音源名称，因此在聚合完成后、
 * 写入内存 tracks 缓存前调用，不会因为用户恰好搜索“酷我”而误伤正常歌曲。
 */

// App / 音乐盒品牌。这里只用于和“推广词”组合判断，或判断歌名是否纯品牌占位。
const BRAND_RE =
  /酷我音乐盒|酷我音乐|酷我|酷狗音乐|酷狗|网易云音乐|网易云|qq\s*音乐|咪咕音乐|咪咕|汽水音乐|kw\s*music|kuwo|kugou|qqmusic|netease\s*music|migu\s*music/i;

// 单独的“下载”不是过滤条件：必须与品牌同时出现。
const PROMO_RE =
  /下载|安装包|安装|客户端|音乐盒|扫码|扫一扫|官网|官方网站|正版|听歌神器|app|立即体验|点击安装|手机版|电脑版/i;

// 歌名整体就是品牌/客户端占位，而不是一首含品牌名的正常歌曲。
const PLACEHOLDER_TITLES = new Set([
  '酷我',
  '酷我音乐',
  '酷我音乐盒',
  '酷我客户端',
  'kuwo',
  'kuwomusic',
  'kwmusic',
  '酷狗',
  '酷狗音乐',
  'kugou',
  'qq音乐',
  'qqmusic',
  '网易云',
  '网易云音乐',
  'netease',
  'neteasmusic',
  '咪咕',
  '咪咕音乐',
  'migu',
  'migumusic',
  '汽水音乐',
  'sodamusic',
  '音乐盒',
  '听歌神器',
]);

const KUWO_RE = /酷我|kuwo|kw\s*music/i;
const OBVIOUS_PROMO_RES =
  /^(?:请下载|請下載)|下载客户端|下载\s*app|扫码下载|点击下载安装|立即下载客户端/i;
export const PROMO_AD_MAX_DURATION_MS = 45_000;

function normalize(value) {
  return String(value == null ? '' : value)
    .normalize('NFKC')
    .trim()
    .toLowerCase();
}

function compactTitle(value) {
  return normalize(value).replace(/[\s\-_·.|/\\（）()【】\[\]《》<>「」『』:：]+/g, '');
}

/**
 * @param {{name?:string,title?:string,artist?:string,album?:string,durationMs?:number,duration?:number}} track
 * @returns {null|'placeholder'|'kuwo-short-ad'|'brand-promotion'}
 */
export function classifyPromoAudio(track) {
  if (!track || typeof track !== 'object') return null;
  const name = normalize(track.name != null ? track.name : track.title);
  if (!name) return null;
  const artist = normalize(track.artist);
  const album = normalize(track.album);
  const titleCompact = compactTitle(name);
  if (PLACEHOLDER_TITLES.has(titleCompact) || OBVIOUS_PROMO_RES.test(name)) return 'placeholder';

  const brand = BRAND_RE.test(name) || BRAND_RE.test(artist) || BRAND_RE.test(album);
  if (!brand) return null;
  const durationMs = Number(track.durationMs != null ? track.durationMs : track.duration) || 0;
  const kuwoBrand = KUWO_RE.test(name) || KUWO_RE.test(artist);
  // 只对歌名/歌手里有酷我品牌、且明确给出 <45 秒的片段启用；未知时长、恰好 45 秒、
  // 仅专辑名带品牌都不触发这条。
  if (kuwoBrand && durationMs > 0 && durationMs < PROMO_AD_MAX_DURATION_MS) return 'kuwo-short-ad';
  if (PROMO_RE.test(name) || PROMO_RE.test(album) || PROMO_RE.test(artist)) return 'brand-promotion';
  return null;
}

export function isPromoAudio(track) {
  return classifyPromoAudio(track) !== null;
}

/**
 * 汇总后、缓存前过滤。返回新数组，不修改调用方数据。
 * @template T
 * @param {T[]} tracks
 * @returns {{tracks:T[], dropped:Array<{track:T,reason:string}>}}
 */
export function filterPromoTracks(tracks) {
  const kept = [];
  const dropped = [];
  for (const track of Array.isArray(tracks) ? tracks : []) {
    const reason = classifyPromoAudio(track);
    if (reason) dropped.push({ track, reason });
    else kept.push(track);
  }
  return { tracks: kept, dropped };
}
