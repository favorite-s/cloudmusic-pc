/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 内置排行榜：公开榜单接口（无需配置在线源）。榜单名称与 LX 展示的一致；
 * 新接口返回每日更新的榜单、封面与各音质文件大小；旧接口仅作为降级兜底。
 * UI 不展示平台名；歌曲复用内置搜索的评论/上传链路，试听走 LX 音源。
 */
import crypto from 'node:crypto';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const TIMEOUT_MS = 9000;
const cache = new Map();
const coverCache = new Map();
const CACHE_TTL = 5 * 60 * 1000;
// 新榜单接口的公开参数（AES-128-ECB + 时间戳签名）。
const WBD_KEY = Buffer.from([112, 87, 39, 61, 199, 250, 41, 191, 57, 68, 45, 114, 221, 94, 140, 228], 'binary');
const WBD_APP_ID = 'y67sprxhhpws';

export const LEADERBOARD_CHARTS = [
  { id: '93', name: '飙升榜' },
  { id: '17', name: '新歌榜' },
  { id: '16', name: '热歌榜' },
  { id: '158', name: '抖音热歌榜' },
  { id: '284', name: '热评榜' },
  { id: '153', name: '网红新歌榜' },
  { id: '104', name: '华语榜' },
  { id: '22', name: '欧美榜' },
  { id: '278', name: '古风音乐榜' },
  { id: '292', name: '铃声榜' },
  { id: '286', name: '台湾KKBOX榜' },
  { id: '282', name: '熬夜修仙榜' },
  { id: '283', name: '枕边轻音乐榜' },
  { id: '255', name: 'KTV点唱榜' },
  { id: '187', name: '流行趋势榜' },
  { id: '242', name: '电音榜' },
  { id: '26', name: '经典怀旧榜' },
  { id: '182', name: '粤语榜' },
  { id: '183', name: '日语榜' },
  { id: '64', name: '影视金曲榜' },
];

function sanitize(text) {
  return String(text || '').replace(/酷我/g, '小蜗');
}

export function getLeaderboardCharts() {
  return LEADERBOARD_CHARTS.map((item) => ({ ...item }));
}

function buildWbdParam(jsonData) {
  const time = Date.now();
  const cipher = crypto.createCipheriv('aes-128-ecb', WBD_KEY, '');
  const encoded = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(jsonData))), cipher.final()]).toString('base64');
  const sign = crypto.createHash('md5').update(`${WBD_APP_ID}${encoded}${time}`).digest('hex').toUpperCase();
  return `data=${encodeURIComponent(encoded)}&time=${time}&appId=${WBD_APP_ID}&sign=${sign}`;
}

function decodeWbd(text) {
  const decipher = crypto.createDecipheriv('aes-128-ecb', WBD_KEY, '');
  const raw = Buffer.concat([decipher.update(Buffer.from(decodeURIComponent(String(text || '').trim()), 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(raw);
}

/** 从 minfo 里挑最高音质（flac 优先，其次 320/192/128 mp3 等）的实际音频大小，避免混入视频。 */
function pickAudioSize(item) {
  const raw = String(item.minfo || item.n_minfo || item.nMinfo || '');
  let best = null;
  for (const segment of raw.split(';')) {
    const m = /level:([^,]+),bitrate:(\d+),format:([^,]+),size:([\d.]+)Mb/i.exec(segment);
    if (!m) continue;
    const format = m[3].toLowerCase();
    if (!['flac', 'mp3', 'ogg', 'aac', 'wav', 'ape'].includes(format)) continue;
    const bitrate = Number(m[2]) || 0;
    let priority = 0;
    if (format === 'flac') priority = 10000 + bitrate;
    else if (format === 'mp3') priority = 1000 + bitrate;
    else priority = bitrate;
    const bytes = Math.round(Number(m[4]) * 1048576);
    if (!best || priority > best.priority) best = { priority, bytes, format, bitrate };
  }
  return best;
}

function mapTrack(chart, item, index) {
  const rid = String(item && item.id != null ? item.id : '').replace(/[^\d]/g, '');
  const name = String((item && (item.name || item.songname)) || '').trim();
  if (!rid || !name) return null;
  const artist = String((item && item.artist) || '').trim();
  const audio = pickAudioSize(item || {});
  const coverUrl = String((item && (item.pic300 || item.pic || item.artistPic)) || '');
  return {
    key: `builtin:kw:${rid}`,
    sourceId: 'builtin',
    sourceKind: 'builtin',
    sourceLabel: '排行榜',
    sourceDetail: `排行榜 · ${chart.name}`,
    id: rid,
    name,
    artist,
    album: String((item && item.album) || '').trim(),
    coverUrl,
    durationMs: (Number(item && (item.duration || item.song_duration)) || 0) * 1000,
    sizeBytes: audio ? audio.bytes : 0,
    qualitySummary: audio ? `${audio.format === 'flac' ? 'flac' : `${audio.bitrate}k`}${audio.bytes ? ` · ${(audio.bytes / 1048576).toFixed(1)} MB` : ''}` : '排行榜',
    lxPlatform: 'kw',
    lxMusicInfo: { id: `MUSIC_${rid}`, name, singer: artist },
    _rank: index,
  };
}

async function fetchWbdChart(id) {
  const body = {
    uid: '',
    devId: '',
    sFrom: 'kuwo_sdk',
    user_type: 'AP',
    carSource: 'kwplayercar_ar_6.0.1.0_apk_keluze.apk',
    id: String(id),
    pn: 0,
    rn: 100,
  };
  const url = `https://wbd.kuwo.cn/api/bd/bang/bang_info?${buildWbdParam(body)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://www.kuwo.cn/', Accept: '*/*' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`新榜单接口 HTTP ${res.status}`);
  const text = await res.text();
  const raw = decodeWbd(text);
  if (!raw || Number(raw.code) !== 200 || !raw.data || !Array.isArray(raw.data.musiclist)) throw new Error('新榜单接口返回异常');
  return raw.data;
}

async function fetchLegacyChart(id) {
  const url =
    'http://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn=100&type=bang&data=content' +
    `&id=${encodeURIComponent(id)}&show_copyright_off=0&pcmp4=1&isbang=1`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'http://www.kuwo.cn/', Accept: 'application/json,text/plain,*/*' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`旧榜单接口 HTTP ${res.status}`);
  const body = JSON.parse(await res.text());
  if (!Array.isArray(body.musiclist)) throw new Error('旧榜单接口返回异常');
  return body;
}

export async function fetchLeaderboardChart(chartId, { logger } = {}) {
  const id = String(chartId || '').trim();
  const chart = LEADERBOARD_CHARTS.find((item) => item.id === id);
  if (!chart) throw new Error('未知榜单');
  const hit = cache.get(id);
  if (hit && Date.now() - hit.ts < CACHE_TTL) return hit.value;
  let tracks = [];
  let info = '';
  let pub = '';
  let fresh = false;
  try {
    const data = await fetchWbdChart(id);
    info = sanitize(data.info || '');
    pub = String(data.releaseDate || '');
    tracks = (data.musiclist || []).map((item, index) => mapTrack(chart, item, index)).filter(Boolean);
    fresh = tracks.length > 0;
  } catch (err) {
    if (logger && logger.log) logger.log(`leaderboard fresh api fail chart=${id} ${err && err.message ? err.message : err}`);
  }
  if (!fresh) {
    const body = await fetchLegacyChart(id);
    info = sanitize(body.info || '');
    pub = String(body.pub || '');
    tracks = (body.musiclist || [])
      .map((item, index) => {
        const track = mapTrack(chart, item, index);
        if (track && !track.coverUrl) track.coverUrl = '';
        return track;
      })
      .filter(Boolean);
  }
  if (tracks.length === 0) throw new Error('榜单暂无歌曲');
  const value = {
    chartId: id,
    name: chart.name,
    info: info || '每日更新的热门榜单；在线试听优先使用你配置的 LX 音源，上传会下载校验后写入 /云盘音乐。',
    pub,
    tracks,
    fresh,
  };
  if (cache.size >= 30) cache.delete(cache.keys().next().value);
  cache.set(id, { ts: Date.now(), value });
  if (logger && logger.log) logger.log(`online leaderboard chart=${id} tracks=${tracks.length} fresh=${fresh}`);
  return value;
}

/** 榜单封面兜底：部分歌曲/旧接口没有封面时，向公开封面服务取真实封面 URL；并发 16，失败静默。 */
export async function fetchLeaderboardCovers(ids, { fetchImpl } = {}) {
  const f = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch;
  const list = [...new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || '').replace(/[^\d]/g, '')).filter(Boolean))].slice(0, 100);
  const out = {};
  let cursor = 0;
  const worker = async () => {
    while (cursor < list.length) {
      const rid = list[cursor++];
      if (coverCache.has(rid)) {
        out[rid] = coverCache.get(rid);
        continue;
      }
      try {
        const res = await f(
          `http://artistpicserver.kuwo.cn/pic.web?corp=kuwo&type=rid_pic&pictype=500&size=500&rid=${encodeURIComponent(rid)}`,
          { method: 'GET', redirect: 'follow', headers: { 'User-Agent': UA, Referer: 'http://www.kuwo.cn/' }, signal: AbortSignal.timeout(6000) },
        );
        if (!res || !res.ok) continue;
        const text = (await res.text()).trim();
        if (/^https?:\/\//i.test(text)) {
          coverCache.set(rid, text);
          out[rid] = text;
        }
      } catch {
        /* ignore single cover */
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(16, Math.max(1, list.length)) }, () => worker()));
  return out;
}
