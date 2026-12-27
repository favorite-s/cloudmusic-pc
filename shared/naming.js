/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 曲库命名 / 歌词解析的公共逻辑。
 * 主进程（扫描、取链、下载）与渲染进程（列表、播放页）共用，保证行为一致。
 * 规则从 Android 9.9.0 的 SongName / NonMusic / PlayerActivity 移植。
 */

const NON_MUSIC_KEYWORDS = [
  '教你', '炒股', '股票', '课程', '教程', '网课', '公开课', '讲座', '培训',
  '有声书', '有声小说', '评书', '相声', '朗读', '播讲', '讲书', '听书',
  '直播回放', '录音', '白噪音', '助眠', '催眠', '睡前故事', '单词', '英语听力',
];

/** 去掉 [mqms2]、结尾 (1) 这类下载器后缀，保留扩展名，顺手压掉多余空格。 */
export function cleanName(raw) {
  if (raw == null) return '';
  let name = String(raw).replace(/\s*\[mqms\d*\]\s*/gi, ' ');
  name = name.replace(/\s*\(\d+\)\s*(\.[A-Za-z0-9]{2,5})?$/u, '$1');
  name = name.replace(/\s+/g, ' ').trim();
  name = name.replace(/\s+(\.[A-Za-z0-9]{2,5})$/u, '$1');
  return name.trim();
}

export function baseName(raw) {
  const name = cleanName(raw);
  // 只去掉真正的音频扩展名；否则 "g.e.m.邓紫棋" 这类带点的歌手名会被截断。
  return name.replace(/\.(mp3|flac|wav|m4a|aac|ogg|wma|ape|opus)$/i, '');
}

/** 按分隔符切出左右两段，不做顺序判断。 */
export function splitParts(raw) {
  const name = baseName(raw);
  let at = name.indexOf(' - ');
  if (at > 0) {
    return [name.slice(0, at).trim(), name.slice(at + 3).trim()];
  }
  at = name.indexOf('-');
  if (at > 0) {
    return [name.slice(0, at).trim(), name.slice(at + 1).trim()];
  }
  return ['', name.trim()];
}

/** 不清理后缀、不做顺序纠正的原始拆分。 */
export function splitRaw(raw) {
  let name = raw == null ? '' : String(raw);
  const dot = name.lastIndexOf('.');
  if (dot > 0) name = name.slice(0, dot);
  let at = name.indexOf(' - ');
  if (at > 0) {
    return [name.slice(0, at).trim(), name.slice(at + 3).trim()];
  }
  at = name.indexOf('-');
  if (at > 0) {
    return [name.slice(0, at).trim(), name.slice(at + 1).trim()];
  }
  return ['', name.trim()];
}

/** 返回前导曲目序号（01、02、3. 之类），没有返回 0。 */
export function trackNo(value) {
  if (value == null) return 0;
  const m = /^(\d{1,2})(?=\D)/.exec(String(value));
  if (!m) return 0;
  const digits = m[1];
  const rest = String(value).slice(m[0].length);
  const leadingZero = digits.length === 2 && digits[0] === '0';
  const separated = rest.length > 0 && ['.', ' ', '、', '-', '_', ')', ']'].includes(rest[0]);
  if (leadingZero || separated) return Number.parseInt(digits, 10);
  return 0;
}

function stripTrackNo(value) {
  if (value == null) return '';
  const text = String(value);
  // 只去掉明确的曲目序号：01 / 02 这种带前导零的，或 1. / 1、 / 1 - 这种带分隔符的。
  // 避免把 "1984"、"24K Magic"、"2 Become 1" 这类歌名开头误当成序号。
  let rest = text.replace(/^0\d(?!\d)\s*[.、\-_)]?\s*/u, '');
  if (rest !== text && rest) return rest.trim();
  rest = text.replace(/^\d{1,2}\s*[.、\-_)]\s*/u, '');
  if (rest !== text && rest) return rest.trim();
  return text.trim();
}

/** 返回 {歌手, 歌名}；顺序明显放反（左侧带 01/02 这类序号）时自动换回来。 */
export function splitName(raw) {
  const pair = splitParts(raw);
  if (!pair[0]) return ['', stripTrackNo(pair[1])];
  if (trackNo(pair[0]) > 0 && trackNo(pair[1]) === 0) {
    return [pair[1], stripTrackNo(pair[0])];
  }
  return pair;
}

export function songKey(raw) {
  return baseName(raw).replace(/\s+/g, '').trim().toLowerCase();
}

/** 用归一化字符串比较歌手/歌名（忽略空格和常见标点）。 */
export function norm(value) {
  if (value == null) return '';
  return String(value).replace(/[\s.。，,·、'"·]/g, '').toLowerCase();
}

export function isAudioName(name) {
  if (!name) return false;
  const lower = String(name).toLowerCase();
  return ['.mp3', '.flac', '.wav', '.m4a', '.aac', '.ogg', '.wma', '.ape', '.opus'].some((ext) =>
    lower.endsWith(ext),
  );
}

/** 课程/有声书/评书这类不是音乐的文件，整理开启时从列表里屏蔽（数据不删）。 */
export function isNonMusic(name) {
  if (!name) return false;
  const text = cleanName(name).toLowerCase();
  if (NON_MUSIC_KEYWORDS.some((keyword) => text.includes(keyword))) return true;
  return /第[0-9一二三四五六七八九十百千]+[集课讲回章节]/u.test(text);
}

/** 下载器遗留的数字占位音频（dd-211988085_2.mp3 等）：只隐藏显示，不删数据/不改 raw 名。 */
export function isNumericPlaceholderSong(song) {
  if (!song || typeof song !== 'object') return false;
  const raw = baseName(song.name || '').trim();
  if (/^dd[-_]\d{5,}(?:_\d{1,3})?$/i.test(raw)) return true;
  // 元数据补全后可能只剩 artist=dd、title=一串数字，同样视为占位，而不是真实歌曲。
  if (song.artist && song.title && String(song.artist).trim().toLowerCase() === 'dd' && /^\d{5,}$/.test(String(song.title).trim())) {
    return true;
  }
  return false;
}

/**
 * 展示信息。
 * organize=true 时使用曲库纠正过的 artist/title 或拆分后的 {歌手, 歌名}；
 * organize=false 时完全按原始文件名拆分。
 */
export function displayInfo(song, organize = true) {
  let artist = '';
  let title = '';
  if (organize) {
    if (song && song.artist && song.title) {
      artist = song.artist;
      title = song.title;
    } else {
      [artist, title] = splitName(song && song.name);
    }
  } else {
    [artist, title] = splitRaw(song && song.name);
  }
  if (!title) title = song && song.name ? song.name : '';
  // 自动整理开启时，与 Android 9.19.11 / iOS 2.3.6 一致：
  // 末尾云盘上传时间戳（_YYYYMMDD[_HHMMSS]）与纯数字歌名的 _N 重复后缀只影响显示/分组，不改 raw 文件名与 fileId。
  if (organize) title = organizeTitle(title);
  return {
    artist,
    title,
    displayTitle: title,
    displayArtist: artist || '未知歌手',
  };
}

const UPLOAD_TIMESTAMP_SUFFIX =
  /(?:[_\s]+)((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:[_\s]?([01]\d|2[0-3])([0-5]\d)([0-5]\d))?\s*$/;
const NUMERIC_DUP_SUFFIX = /^(\d+)_(\d{1,3})$/;

/** 去掉云盘给同名文件自动加的末尾上传时间戳 `_YYYYMMDD_HHMMSS` / `_YYYYMMDD`（要求合法日期时间）。 */
export function stripUploadTimestamp(value) {
  const text = String(value == null ? '' : value).trim();
  if (!text || !/\d$/.test(text)) return text;
  const m = UPLOAD_TIMESTAMP_SUFFIX.exec(text);
  if (!m) return text;
  const result = text.slice(0, m.index).trim();
  return result || text;
}

/** 纯数字歌名 + `_N`（N 为 1–3 位数字）→ 去掉 `_N`；不改 9277、`9277☆…_3`、`Track_2` 等。 */
export function stripNumericIdSuffix(value) {
  const text = String(value == null ? '' : value).trim();
  const m = NUMERIC_DUP_SUFFIX.exec(text);
  return m ? m[1] : text;
}

/** 自动整理 ON 时显示标题的清洗（仅这两条新规则；不剥 Live/括号版本词）。 */
export function organizeTitle(value) {
  let text = String(value == null ? '' : value).trim();
  const original = text;
  let prev = '';
  let guard = 0;
  while (text && text !== prev && guard < 8) {
    prev = text;
    text = stripUploadTimestamp(text).trim();
    text = stripNumericIdSuffix(text).trim();
    guard += 1;
  }
  return text || original;
}

export function formatSize(size) {
  const n = Number(size) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.floor(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n < 1024 ** 4) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  return `${(n / 1024 ** 4).toFixed(2)} TB`;
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 文件名 → 封面/歌词搜索词：去扩展名、去 [mqms2]、(2)、【…】这类噪声。 */
export function coverQuery(name) {
  let raw = name == null ? '' : String(name);
  const dot = raw.lastIndexOf('.');
  if (dot > 0) raw = raw.slice(0, dot);
  raw = raw.replace(/\[[^\]]*\]/g, ' ');
  raw = raw.replace(/\(\d+\)/g, ' ');
  raw = raw.replace(/【[^】]*】/g, ' ');
  return raw.replace(/\s+/g, ' ').trim();
}

export function plainQuery(query) {
  return query
    .replace(/，/g, ' ')
    .replace(/、/g, ' ')
    .replace(/　/g, ' ')
    .replace(/－/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

export function decodeHtml(text) {
  if (text == null) return '';
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function fracToMs(frac) {
  if (!frac) return 0;
  let f = frac;
  if (f.length > 3) f = f.slice(0, 3);
  let n = Number.parseInt(f, 10);
  if (!Number.isFinite(n)) return 0;
  if (f.length === 1) n *= 100;
  else if (f.length === 2) n *= 10;
  return n;
}

/**
 * 解析 LRC。支持一行多个时间标签、[mm:ss.xx]、[mm:ss:xx]、增强时间标签。
 * 返回 {synced, lines:[{ms,text}]}；无时间轴的自定义歌词返回 synced=false。
 */
export function parseLrc(raw) {
  if (!raw) return { synced: false, lines: [] };
  const text = String(raw).replace(/^\uFEFF/, '');
  const buckets = new Map();
  const plain = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine;
    const times = [];
    const timeTag = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    line = line.replace(timeTag, (_, min, sec, frac) => {
      times.push((Number.parseInt(min, 10) * 60 + Number.parseInt(sec, 10)) * 1000 + fracToMs(frac));
      return '';
    });
    // 去掉 [ti:...] 之类的元数据标签；保留正文中的方括号。
    const metaStripped = line.replace(/\[(ti|ar|al|by|offset|length|re|ve|au|tool|encoder):[^\]]*\]/gi, '');
    let body = metaStripped
      .replace(/<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g, '')
      .trim();
    body = decodeHtml(body);
    if (times.length > 0) {
      if (!body) continue;
      for (const ms of times) {
        if (!buckets.has(ms)) buckets.set(ms, []);
        const arr = buckets.get(ms);
        if (!arr.includes(body)) arr.push(body);
      }
    } else if (body) {
      const cleaned = body.replace(/^\[[^\]]*\]$/, '').trim();
      if (cleaned) plain.push(cleaned);
    }
  }
  if (buckets.size > 0) {
    const lines = [...buckets.entries()]
      .map(([ms, texts]) => ({ ms, text: texts.join('\n') }))
      .sort((a, b) => a.ms - b.ms);
    return { synced: true, lines };
  }
  return { synced: false, lines: plain.map((line) => ({ ms: -1, text: line })) };
}

/** 歌词最后一句时间（毫秒），只统计可用的时间标签。 */
export function lyricLastTimeMs(raw, parsed) {
  if (parsed) {
    const timed = parsed.lines.filter((line) => line.ms >= 0);
    return timed.length ? timed[timed.length - 1].ms : 0;
  }
  if (!raw) return 0;
  let last = 0;
  const re = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  let m;
  while ((m = re.exec(String(raw)))) {
    const ms = (Number.parseInt(m[1], 10) * 60 + Number.parseInt(m[2], 10)) * 1000 + fracToMs(m[3]);
    if (Number.isFinite(ms)) last = Math.max(last, ms);
  }
  return last;
}

export function isUsableLyric(raw) {
  return typeof raw === 'string' && raw.includes('[') && /\[\d{1,3}:\d{2}/.test(raw);
}

/** 当前时间对应的歌词行下标；未到第一句返回 -1。 */
export function lyricIndexAt(lines, ms) {
  if (!lines || !lines.length) return -1;
  if (lines[0].ms < 0) return -1;
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].ms <= ms) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 非法的 Windows 文件名替换；用于手动下载文件名。 */
export function safeFileName(name, fallback = 'audio') {
  let s = String(name || '')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!s) s = fallback;
  return s.slice(0, 120);
}

export function extOf(name) {
  const m = /\.([A-Za-z0-9]{2,5})$/u.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}
