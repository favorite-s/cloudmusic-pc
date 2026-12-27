/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  baseName,
  cleanName,
  displayInfo,
  isAudioName,
  isNonMusic,
  isNumericPlaceholderSong,
  lyricIndexAt,
  norm,
  stripNumericIdSuffix,
  stripUploadTimestamp,
  parseLrc,
  splitParts,
  songKey,
} from '../shared/naming.js';
import { lyricFrame } from '../shared/lyricTiming.js';
import type { FavoriteItem, LyricLine, ParsedLyric, Song } from './types';

export const SORT_LABELS = ['默认（扫描顺序）', '按歌名', '按歌手', '按文件大小', '按添加时间'];

const zhCollator = new Intl.Collator('zh-Hans-CN', { sensitivity: 'base', numeric: true });

export function formatBytes(bytes: number, digits = 1): string {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? digits : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(digits)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 歌词卡片里只显示歌词/歌曲名称，不展示来源厂商（如「QQ音乐 · 抽离」只显示「抽离」）。 */
export function lyricTitleOnly(source: string): string {
  const text = String(source || '').trim();
  if (!text) return '';
  const separator = ' · ';
  const at = text.indexOf(separator);
  if (at > 0) {
    const name = text.slice(at + separator.length).trim();
    if (name) return name;
  }
  const edited = text.match(/^(?:网易云|LRCLIB|QQ\s*音乐|酷狗)\s*[（(]([^）)]+)[）)]$/);
  if (edited) return edited[1].trim();
  return text;
}

/** 界面展示用：隐藏国内主流音乐 App 名称（仅展示层，内部记录不变）。 */
export function neutralLyricLabel(source: string): string {
  return String(source || '')
    .replace(/网易云音乐|网易云/g, '云乐')
    .replace(/QQ\s*音乐|QQ音乐/gi, 'Q乐')
    .replace(/酷我音乐|酷我/g, '小蜗音乐')
    .replace(/酷狗音乐|酷狗/g, '小汪音乐')
    .replace(/咪咕音乐|咪咕/g, '咪乐')
    .replace(/汽水音乐|汽水/g, '气泡音乐');
}

export function sortSongs(songs: Song[], mode: number): Song[] {
  const list = [...songs];
  if (mode === 1) {
    list.sort((a, b) => {
      const x = displayInfo(a, true);
      const y = displayInfo(b, true);
      return (
        zhCollator.compare(x.displayTitle, y.displayTitle) ||
        zhCollator.compare(x.displayArtist, y.displayArtist)
      );
    });
  } else if (mode === 2) {
    list.sort((a, b) => {
      const x = displayInfo(a, true);
      const y = displayInfo(b, true);
      return (
        zhCollator.compare(x.displayArtist, y.displayArtist) ||
        zhCollator.compare(x.displayTitle, y.displayTitle)
      );
    });
  } else if (mode === 3) {
    list.sort((a, b) => a.size - b.size);
  } else if (mode === 4) {
    list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }
  return list;
}

/**
 * 整理曲库：屏蔽非音乐。默认同名只保留体积最大的一首；
 * showDuplicates 为 true 时同名歌曲全部保留，各自单独列出。
 */
export function organizeSongs(songs: Song[], organize: boolean, showDuplicates = false): Song[] {
  if (!organize) return songs;
  // 用最终展示的「歌手|歌名」作为归并键：这样联网/本地补全歌手后，
  // 原来缺少歌手的 MP3 可以和带歌手的 FLAC 归到同一组，不会同时出现两个版本。
  const groupKey = (song: Song) => {
    const info = displayInfo(song, true);
    const title = norm(info.title || '');
    if (!title) return '';
    return `${norm(info.artist || '')}|${title}`;
  };
  if (showDuplicates) {
    const out: Song[] = [];
    for (const song of songs) {
      if (!song || !song.name) continue;
      if (isNonMusic(song.name) || isNumericPlaceholderSong(song)) continue;
      if (!groupKey(song)) continue;
      out.push(song);
    }
    return out;
  }
  const maxSize = new Map<string, number>();
  for (const song of songs) {
    if (!song.name) continue;
    const key = groupKey(song);
    if (!key) continue;
    const prev = maxSize.get(key);
    if (prev == null || song.size > prev) maxSize.set(key, song.size);
  }
  const seen = new Set<string>();
  const out: Song[] = [];
  for (const song of songs) {
    if (!song || !song.name) continue;
    if (isNonMusic(song.name) || isNumericPlaceholderSong(song)) continue;
    const key = groupKey(song);
    if (!key) continue;
    if (song.size < (maxSize.get(key) ?? 0)) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(song);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 与手机 9.9.7 对齐的整理/合并计划
//
// - 自动整理 ON：去非音乐；同名按「基础歌名」（忽略歌手写法、Live/旧版等版本词）分组；
//   - 同名合并 ON：同组不论大小只保留一首（收藏优先，否则体积最大）；
//   - 同名合并 OFF：同组内按体积差 <0.5MB 自动合并，保留最大；不同大小版本各保留一首；
// - 自动整理 OFF 时仍可单独开启同名合并；两者都关时全部原样显示；
// - 组内有收藏版本时代表行优先取收藏版本（多个收藏取最大收藏），否则取最大。
// ---------------------------------------------------------------------------

const SAME_NAME_SIZE_TOLERANCE = 512 * 1024;

/**
 * 对齐 Android SongName.of / titleKey：歌名（不含歌手）优先；
 * 有 artist/title 补全时用补全值；无歌手且无“ - ”分隔的文件保留原始前导序号
 * （例如 `01 Intro.m4a` 的手机歌名是 `01 Intro`，PC 展示可清理序号，但分组键要与手机一致）。
 */
export function groupingTitleKey(song: Song): string {
  if (!song) return '';
  let title = '';
  if (song.artist && song.title) {
    title = song.title;
  } else {
    const parts = splitParts(song.name);
    if (!parts[0]) title = parts[1];
    else title = displayInfo(song, true).title || parts[1];
  }
  if (!title || !title.trim()) title = baseName(song.name || '');
  const key = norm(versionBaseTitle(title));
  return key || norm(baseName(song.name || ''));
}

export interface LibraryGroup {
  token: string;
  titleKey: string;
  members: Song[];
  rep: Song;
  favRep: Song | null;
  favTime: number;
}

/** UTF-16 code unit 降序：与 Android String.compareTo / iOS UTF-16 比较一致，不用 locale。 */
function compareUtf16Desc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? 1 : -1;
}

/**
 * 同 size 收藏版本选代表：统一取 song id 字符串较小者（id 缺失时才有 name 兜底）。
 * 三端排序 tie 用代表行 id，因此代表选择也必须稳定，不能依赖曲库扫描顺序。
 */
function favoriteRepIsBetter(candidate: Song, current: Song): boolean {
  const candidateSize = Number(candidate.size) || 0;
  const currentSize = Number(current.size) || 0;
  if (candidateSize !== currentSize) return candidateSize > currentSize;
  const candidateId = String(candidate.id || '');
  const currentId = String(current.id || '');
  if (candidateId !== currentId) {
    if (!candidateId) return false;
    if (!currentId) return true;
    return candidateId < currentId;
  }
  return String(candidate.name || '') < String(current.name || '');
}

function selectGroupReps(members: Song[], favoriteLookup?: FavoriteLookup) {
  let rep: Song | null = null;
  let favRep: Song | null = null;
  let favTime = 0;
  for (const song of members) {
    const isFav = Boolean(favoriteLookup && favoriteLookup.has(song));
    if (!rep) {
      rep = song;
    } else {
      const repFav = Boolean(favoriteLookup && favoriteLookup.has(rep));
      const betterFav = isFav !== repFav ? isFav : Number(song.size) > Number(rep.size);
      if (betterFav) rep = song;
    }
    if (isFav) {
      const time = favoriteLookup && favoriteLookup.timeOf ? favoriteLookup.timeOf(song) : 0;
      if (time > favTime) favTime = time;
      if (!favRep || favoriteRepIsBetter(song, favRep)) favRep = song;
    }
  }
  return { rep: rep as Song, favRep, favTime };
}

export interface LibraryGroupOptions {
  organize: boolean;
  mergeSameName: boolean;
  favoriteLookup?: FavoriteLookup;
}

export function buildLibraryGroups(songs: Song[], options: LibraryGroupOptions): LibraryGroup[] {
  const all = Array.isArray(songs) ? songs.filter(Boolean) : [];
  const organize = Boolean(options.organize);
  const merge = Boolean(options.mergeSameName);
  const fav = options.favoriteLookup;
  if (!organize && !merge) {
    return all.map((song, index) => {
      const picked = selectGroupReps([song], fav);
      return {
        token: `I:${song.id || index}`,
        titleKey: groupingTitleKey(song),
        members: [song],
        rep: song,
        favRep: picked.favRep,
        favTime: picked.favTime,
      };
    });
  }
  const titleGroups = new Map<string, Array<{ song: Song; index: number }>>();
  for (let index = 0; index < all.length; index += 1) {
    const song = all[index];
    if (!song || !song.name) continue;
    if (organize && (isNonMusic(song.name) || isNumericPlaceholderSong(song))) continue;
    const key = groupingTitleKey(song);
    if (!key) continue;
    const entries = titleGroups.get(key);
    if (entries) entries.push({ song, index });
    else titleGroups.set(key, [{ song, index }]);
  }
  const groups: LibraryGroup[] = [];
  for (const [titleKey, entries] of titleGroups) {
    if (merge) {
      const members = entries.map((entry) => entry.song);
      const picked = selectGroupReps(members, fav);
      groups.push({
        token: `T:${titleKey}`,
        titleKey,
        members,
        rep: picked.rep,
        favRep: picked.favRep,
        favTime: picked.favTime,
      });
      continue;
    }
    // 同名合并关闭：同名且体积差 <0.5MB 自动并为一组，其余不同大小版本分别保留。
    const sorted = [...entries].sort(
      (a, b) => Number(b.song.size) - Number(a.song.size) || a.index - b.index,
    );
    const clusters: Array<Array<{ song: Song; index: number }>> = [];
    let current: Array<{ song: Song; index: number }> = [];
    let clusterMax = -1;
    for (const entry of sorted) {
      const size = Number(entry.song.size) || 0;
      if (!current.length || clusterMax - size >= SAME_NAME_SIZE_TOLERANCE) {
        if (current.length) clusters.push(current);
        current = [];
        clusterMax = size;
      }
      current.push(entry);
    }
    if (current.length) clusters.push(current);
    const clustered = clusters.map((cluster, clusterIndex) => {
      const members = cluster.map((entry) => entry.song);
      const picked = selectGroupReps(members, fav);
      return {
        token: `S:${titleKey}#${clusterIndex}`,
        titleKey,
        members,
        rep: picked.rep,
        favRep: picked.favRep,
        favTime: picked.favTime,
        firstIndex: cluster[0].index,
      };
    });
    clustered.sort(
      (a, b) => Number(b.rep.size) - Number(a.rep.size) || a.firstIndex - b.firstIndex,
    );
    for (const group of clustered) {
      groups.push({
        token: group.token,
        titleKey: group.titleKey,
        members: group.members,
        rep: group.rep,
        favRep: group.favRep,
        favTime: group.favTime,
      });
    }
  }
  return groups;
}

function songMatchesQuery(song: Song, organize: boolean, query: string): boolean {
  if (!query) return true;
  const info = displayInfo(song, organize);
  const haystack = organize
    ? `${cleanName(song.name)} ${info.displayTitle} ${info.displayArtist}`.toLowerCase()
    : String(song.name || '').toLowerCase();
  return haystack.includes(query);
}

/** 本地音乐页与手机同规则的展示列表（搜索按组内任意成员命中）。 */
export function localDisplaySongs(
  songs: Song[],
  options: LibraryGroupOptions & { sortMode?: number; search?: string } = {
    organize: true,
    mergeSameName: false,
  },
): Song[] {
  const query = String(options.search || '').trim().toLowerCase();
  let groups = buildLibraryGroups(songs, options);
  if (query) groups = groups.filter((group) => group.members.some((song) => songMatchesQuery(song, options.organize, query)));
  let reps = groups.map((group) => group.rep);
  if (options.sortMode) reps = sortSongs(reps, options.sortMode);
  return reps;
}

export interface FavoriteOrderKey {
  /** 组内所有匹配收藏记录的最大 addedAt（缺/非正按 0）。 */
  addedAt: number;
  id?: string | number | null;
  name?: string | null;
  size?: number | null;
  titleKey?: string | null;
}

/**
 * “我喜欢的”跨设备统一排序（Windows / Android / iOS 同规则，不改共享 JSON）：
 * - 组内最大 addedAt 降序，0 / 缺失垫底；
 * - 同时间按 UTF-16 code unit 降序：代表行 song id 字符串 → rawName → size → titleKey；
 * - 不用 locale、不用本地曲库 index。
 */
export function compareFavoriteOrder(a: FavoriteOrderKey, b: FavoriteOrderKey): number {
  const timeA = Math.max(0, Number(a.addedAt) || 0);
  const timeB = Math.max(0, Number(b.addedAt) || 0);
  if (timeA !== timeB) return timeB - timeA;
  return (
    compareUtf16Desc(String(a.id == null ? '' : a.id), String(b.id == null ? '' : b.id)) ||
    compareUtf16Desc(String(a.name || ''), String(b.name || '')) ||
    (Number(b.size) || 0) - (Number(a.size) || 0) ||
    compareUtf16Desc(String(a.titleKey || ''), String(b.titleKey || ''))
  );
}

/** 我喜欢的页与手机同规则：每个显示组只取收藏版本（多个收藏取最大收藏），按跨设备统一顺序排列。 */
export function favoriteDisplaySongs(
  songs: Song[],
  favorites: FavoriteItem[],
  options: Omit<LibraryGroupOptions, 'favoriteLookup'> & { search?: string } = {
    organize: true,
    mergeSameName: false,
  },
): Song[] {
  if (!favorites.length || !songs.length) return [];
  const favoriteLookup = buildFavoriteLookup(favorites);
  const groups = buildLibraryGroups(songs, { ...options, favoriteLookup });
  const query = String(options.search || '').trim().toLowerCase();
  const matched = groups
    .filter((group) => Boolean(group.favRep))
    .map((group, index) => ({ group, index }))
    .filter(({ group }) =>
      query
        ? group.members.some((song) => songMatchesQuery(song, options.organize, query))
        : true,
    );
  matched.sort((a, b) => {
    const repA = a.group.favRep;
    const repB = b.group.favRep;
    return (
      compareFavoriteOrder(
        {
          addedAt: a.group.favTime,
          id: repA && repA.id,
          name: repA && repA.name,
          size: repA && repA.size,
          titleKey: a.group.titleKey,
        },
        {
          addedAt: b.group.favTime,
          id: repB && repB.id,
          name: repB && repB.name,
          size: repB && repB.size,
          titleKey: b.group.titleKey,
        },
      ) || a.index - b.index
    );
  });
  return matched.map(({ group }) => group.favRep as Song);
}

/**
 * 已下载页：先从本机手动下载的 id 中取候选，再按当前整理 / 同名规则选代表。
 * 这样同名组里下载的是较小版本时不会被全库代表（更大但未下载的版本）挤掉，
 * 列表数量和侧栏计数都用这份实际展示结果，避免“显示 2 首 / 写着 3 首”。
 */
export function downloadedDisplaySongs(
  songs: Song[],
  downloadedIds: Set<string>,
  options: LibraryGroupOptions & { sortMode?: number; search?: string } = {
    organize: true,
    mergeSameName: false,
  },
): Song[] {
  if (!downloadedIds || downloadedIds.size === 0 || !songs.length) return [];
  const candidates = songs.filter((song) => Boolean(song && downloadedIds.has(song.id)));
  if (!candidates.length) return [];
  return localDisplaySongs(candidates, options);
}

export interface FavoriteLookup {
  ids: Set<string>;
  names: Set<string>;
  cleans: Set<string>;
  times: Map<string, number>;
  has(song: Song): boolean;
  timeOf(song: Song): number;
}

export function buildFavoriteLookup(items: FavoriteItem[]): FavoriteLookup {
  const ids = new Set<string>();
  const names = new Set<string>();
  const cleans = new Set<string>();
  const times = new Map<string, number>();
  for (const item of items) {
    if (item.id) {
      // 有 id 的收藏严格按 id 匹配（与 Android/iOS 一致）；
      // 同名/同大小副本不能被误判为已收藏，否则代表行、分组时间和排序都会被污染。
      ids.add(item.id);
      if (item.time) times.set(`i:${item.id}`, item.time);
    } else {
      // 只有缺失 id 的旧收藏才按文件名回退。
      if (item.name) {
        names.add(item.name);
        if (item.time) times.set(`n:${item.name}`, item.time);
      }
      const clean = item.clean || cleanName(item.name);
      if (clean) {
        cleans.add(clean);
        if (item.time) times.set(`c:${clean}`, item.time);
      }
    }
  }
  return {
    ids,
    names,
    cleans,
    times,
    has(song: Song) {
      if (!song) return false;
      if (song.id && ids.has(song.id)) return true;
      if (song.name && names.has(song.name)) return true;
      const clean = cleanName(song.name);
      return Boolean(clean && cleans.has(clean));
    },
    timeOf(song: Song) {
      if (!song) return 0;
      return (
        (song.id && times.get(`i:${song.id}`)) ||
        (song.name && times.get(`n:${song.name}`)) ||
        times.get(`c:${cleanName(song.name)}`) ||
        0
      );
    },
  };
}

/**
 * 「我喜欢的」专用的同名归并：
 * - 远端名单按 id 匹配；id 不在曲库（重传/换 id）时退回 name、clean，再用 size 选同版本的曲库条目；
 * - 归并键使用「基础歌名」（忽略括号/Live/旧版等版本说明，也不区分歌手写法），
 *   所以云端 22 条原始收藏里的 起风了×3、那时雨×2、预谋×2、哥只是个传说×2 会各显示一组；
 * - 组内有多个收藏版本时保留体积最大的收藏版本（与手机端 9.9.5 的收藏优先合并规则一致）。
 * 只在自动整理开、同名合并关时由收藏页调用；其他开关组合仍走通用 filterSongs。
 */
export function versionBaseTitle(title: string): string {
  let text = String(title || '').trim();
  const original = text;
  let prev = '';
  while (text && text !== prev) {
    prev = text;
    text = stripUploadTimestamp(text).trim();
    text = stripNumericIdSuffix(text).trim();
    text = text.replace(/\s*[（(\[【][^（()）\[\]【】]*[）)\]】]\s*$/u, '').trim();
    text = text
      .replace(
        /(?:\s+|\s*[-－—]\s*)(?:live|现场版?|演唱会版?|伴奏|纯音乐|dj版?|remix|混音|铃声版?|完整版|正式版|电视版|电影版|acoustic|instrumental|karaoke|翻唱|女声版|男声版|粤语版|国语版)\s*$/iu,
        '',
      )
      .trim();
  }
  return text || original;
}

export function favoriteGroupedSongs(
  songs: Song[],
  favorites: FavoriteItem[],
  search = '',
  options: { merge?: boolean } = {},
): Song[] {
  const merge = options.merge !== false;
  if (!favorites.length || !songs.length) return [];
  const byId = new Map<string, Song[]>();
  const byName = new Map<string, Song[]>();
  const byClean = new Map<string, Song[]>();
  const push = (map: Map<string, Song[]>, key: string, song: Song) => {
    if (!key) return;
    const list = map.get(key);
    if (list) list.push(song);
    else map.set(key, [song]);
  };
  for (const song of songs) {
    if (!song || !song.name) continue;
    if (isNonMusic(song.name) || isNumericPlaceholderSong(song)) continue;
    if (song.id) push(byId, String(song.id), song);
    push(byName, song.name, song);
    push(byClean, cleanName(song.name), song);
  }
  const titleKey = (song: Song) => {
    const info = displayInfo(song, true);
    const base = norm(versionBaseTitle(info.displayTitle || info.title || ''));
    return base || norm(cleanName(song.name));
  };
  interface Match {
    song: Song;
    favoriteTime: number;
    order: number;
    titleKey: string;
  }
  const matches: Match[] = [];
  let order = 0;
  for (const item of favorites) {
    const id = item.id ? String(item.id) : '';
    const name = item.name || '';
    const clean = item.clean || cleanName(name);
    const size = Number(item.size) || 0;
    let candidates = id ? byId.get(id) : undefined;
    if (!candidates || !candidates.length) {
      candidates = name ? byName.get(name) : undefined;
    }
    if (!candidates || !candidates.length) {
      candidates = clean ? byClean.get(clean) : undefined;
    }
    if (!candidates || !candidates.length) continue;
    let matched = candidates.find((song) => Number(song.size) === size);
    if (!matched) matched = [...candidates].sort((a, b) => (b.size || 0) - (a.size || 0))[0];
    if (!matched) continue;
    const key = titleKey(matched);
    if (!key) continue;
    matches.push({
      song: matched,
      favoriteTime: Number(item.time) || 0,
      order: order++,
      titleKey: key,
    });
  }
  const query = search.trim().toLowerCase();
  const displayGroups: Array<{ song: Song; favoriteTime: number; order: number }> = [];
  if (merge) {
    const groups = new Map<string, { songs: Song[]; favoriteTime: number; order: number }>();
    for (const match of matches) {
      let group = groups.get(match.titleKey);
      if (!group) {
        group = { songs: [], favoriteTime: 0, order: match.order };
        groups.set(match.titleKey, group);
      }
      if (!group.songs.some((song) => song.id === match.song.id)) group.songs.push(match.song);
      group.favoriteTime = Math.max(group.favoriteTime, match.favoriteTime);
    }
    for (const group of groups.values()) {
      // 多个收藏版本取体积最大的收藏版本；取消一个收藏时另一收藏版本仍保留在组里。
      const song = [...group.songs].sort((a, b) => (b.size || 0) - (a.size || 0))[0];
      if (!song) continue;
      if (query) {
        const info = displayInfo(song, true);
        const haystack = `${cleanName(song.name)} ${info.displayTitle} ${info.displayArtist}`.toLowerCase();
        if (!haystack.includes(query)) continue;
      }
      displayGroups.push({ song, favoriteTime: group.favoriteTime, order: group.order });
    }
  } else {
    // 关闭“同名歌曲合并”：每条原始收藏按其 id/name/size 对应一个曲库版本，
    // 不再按歌名合并，也不把同名的其他未收藏版本一并显示。
    const bySong = new Map<string, { song: Song; favoriteTime: number; order: number }>();
    for (const match of matches) {
      const existing = bySong.get(match.song.id);
      if (existing) {
        existing.favoriteTime = Math.max(existing.favoriteTime, match.favoriteTime);
      } else {
        bySong.set(match.song.id, {
          song: match.song,
          favoriteTime: match.favoriteTime,
          order: match.order,
        });
      }
    }
    for (const entry of bySong.values()) {
      if (query) {
        const info = displayInfo(entry.song, true);
        const haystack = `${cleanName(entry.song.name)} ${info.displayTitle} ${info.displayArtist}`.toLowerCase();
        if (!haystack.includes(query)) continue;
      }
      displayGroups.push(entry);
    }
  }
  displayGroups.sort((a, b) => {
    if (a.favoriteTime !== b.favoriteTime) return b.favoriteTime - a.favoriteTime;
    return a.order - b.order;
  });
  return displayGroups.map((entry) => entry.song);
}

export interface FilterOptions {
  tab: 'local' | 'favorites' | 'recent' | 'downloaded';
  search: string;
  organize: boolean;
  showDuplicates: boolean;
  recentLookup: Map<string, number>;
  favLookup: FavoriteLookup;
  downloadedIds: Set<string>;
}

/**
 * 列表过滤：
 * 1. 先按当前排序方式排全库；
 * 2. 整理开启时去重/筛非音乐；
 * 3. 搜索 + 收藏/已下载 tab；
 * 4. 收藏 tab 按收藏时间倒序（旧的无时间戳按原顺序倒序垫底）。
 */
export function filterSongs(songs: Song[], sortMode: number, options: FilterOptions): Song[] {
  const sorted = sortSongs(songs, sortMode);
  const organized = organizeSongs(sorted, options.organize, options.showDuplicates);
  const query = options.search.trim().toLowerCase();
  const filtered = organized.filter((song) => {
    if (options.tab === 'favorites' && !options.favLookup.has(song)) return false;
    if (options.tab === 'recent' && !options.recentLookup.has(song.id)) return false;
    if (options.tab === 'downloaded' && !options.downloadedIds.has(song.id)) return false;
    if (!query) return true;
    const info = displayInfo(song, options.organize);
    const haystack = options.organize
      ? `${cleanName(song.name)} ${info.displayTitle} ${info.displayArtist}`.toLowerCase()
      : String(song.name || '').toLowerCase();
    return haystack.includes(query);
  });
  if (options.tab === 'favorites') {
    const indexed = filtered.map((song, index) => ({ song, index }));
    indexed.sort((a, b) => {
      const ta = options.favLookup.timeOf(a.song);
      const tb = options.favLookup.timeOf(b.song);
      const aHas = ta > 0;
      const bHas = tb > 0;
      if (aHas !== bHas) return aHas ? -1 : 1;
      if (aHas && tb !== ta) return tb - ta;
      return b.index - a.index;
    });
    return indexed.map((item) => item.song);
  }
  if (options.tab === 'recent') {
    const indexed = filtered.map((song, index) => ({ song, index }));
    indexed.sort((a, b) => {
      const ta = options.recentLookup.get(a.song.id) || 0;
      const tb = options.recentLookup.get(b.song.id) || 0;
      if (tb !== ta) return tb - ta;
      return a.index - b.index;
    });
    return indexed.map((item) => item.song);
  }
  return filtered;
}

export function mergeSongs(a: Song[], b: Song[]): Song[] {
  if (!a.length) return [...b];
  const seen = new Set(a.map((song) => song.id));
  const out = [...a];
  for (const song of b) {
    if (!song || seen.has(song.id)) continue;
    seen.add(song.id);
    out.push(song);
  }
  return out;
}

export function parseLyric(raw: string | null, offsetMs = 0): ParsedLyric {
  const parsed = parseLrc(raw || '');
  if (!parsed.synced || offsetMs === 0) return parsed;
  return {
    synced: true,
    lines: parsed.lines.map((line) => ({ ...line, ms: line.ms - offsetMs })),
  };
}

export interface ActiveLyric {
  index: number;
  nextIndex: number;
  progress: number;
  currentText: string;
  nextText: string;
  active: boolean;
}

/** 给定播放位置，返回当前行/下一行/逐字进度。offsetMs 为播放位置偏移（同 Android：pos + offset）。 */
export function activeLyric(
  parsed: ParsedLyric,
  positionMs: number,
  offsetMs: number,
  durationMs: number,
): ActiveLyric {
  return lyricFrame(parsed, positionMs, offsetMs, durationMs) as ActiveLyric;
}

export function lyricLineAt(parsed: ParsedLyric, index: number): LyricLine | null {
  if (index < 0 || index >= parsed.lines.length) return null;
  return parsed.lines[index];
}

export function songStats(
  songs: Song[],
  organize: boolean,
  showDuplicates = false,
): { count: number; bytes: number } {
  const list = organizeSongs(songs, organize, showDuplicates);
  return { count: list.length, bytes: list.reduce((n, song) => n + (song.size || 0), 0) };
}

export function isLocalFile(songId: string, fileState: { cachedIds: string[]; downloadedIds: string[] }): boolean {
  return fileState.cachedIds.includes(songId) || fileState.downloadedIds.includes(songId);
}

export function isAudioFile(name: string): boolean {
  return isAudioName(name);
}
