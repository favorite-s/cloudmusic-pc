/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */

/** 播放队列只保存歌曲 id；最多保留 5000 首，避免异常数据无限增长。 */
export const MAX_QUEUE_IDS = 5000;

/** 去空、去重并保留原顺序，得到可持久化的队列 id 列表。 */
export function normalizeQueueIds(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of value) {
    if (typeof raw !== 'string' && typeof raw !== 'number') continue;
    const id = String(raw).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_QUEUE_IDS) break;
  }
  return out;
}

/** 当前歌曲必须留在队列里；旧数据缺少队列或换设备升级时，把当前歌补在队首。 */
export function ensureQueueCurrent(ids, currentId) {
  const out = normalizeQueueIds(ids);
  const current = currentId == null ? '' : String(currentId).trim();
  if (current && !out.includes(current)) out.unshift(current);
  return out;
}

/**
 * “下一首播放”：把歌曲插到当前歌曲后面；如果已经在队列中，先移走旧位置。
 * 正在播放的歌曲本身不做移动；当前歌不在队列时，歌曲放到队首。
 */
export function addQueueNext(ids, currentId, songId) {
  const out = normalizeQueueIds(ids);
  const current = currentId == null ? '' : String(currentId).trim();
  const next = songId == null ? '' : String(songId).trim();
  if (!next || next === current) return out;
  const without = out.filter((id) => id !== next);
  const currentIndex = current ? without.indexOf(current) : -1;
  if (currentIndex >= 0) without.splice(currentIndex + 1, 0, next);
  else without.unshift(next);
  return without;
}

/** 从队列移除歌曲（当前歌曲由调用方保护，不允许从这里移除）。 */
export function removeQueueId(ids, songId) {
  const target = songId == null ? '' : String(songId).trim();
  if (!target) return normalizeQueueIds(ids);
  return normalizeQueueIds(ids).filter((id) => id !== target);
}

/** 拖动排序：把 fromIndex 的歌曲移动到 toIndex（两端均按移动后的位置计算）。 */
export function moveQueueId(ids, fromIndex, toIndex) {
  const out = normalizeQueueIds(ids);
  const from = Number(fromIndex);
  const to = Number(toIndex);
  if (
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    from >= out.length ||
    to < 0 ||
    to >= out.length ||
    from === to
  ) {
    return out;
  }
  const [moved] = out.splice(from, 1);
  out.splice(to, 0, moved);
  return out;
}

/** “清空后续”：保留当前歌曲及它前面的已播歌曲；当前不在队列时不做改变。 */
export function clearQueueAfter(ids, currentId) {
  const out = normalizeQueueIds(ids);
  const current = currentId == null ? '' : String(currentId).trim();
  const index = current ? out.indexOf(current) : -1;
  if (index < 0) return out;
  return out.slice(0, index + 1);
}

/** 当前歌曲后面还有多少首（用于播放条角标和队列面板提示）。 */
export function countQueueUpcoming(ids, currentId) {
  const out = normalizeQueueIds(ids);
  const current = currentId == null ? '' : String(currentId).trim();
  const index = current ? out.indexOf(current) : -1;
  if (index >= 0) return Math.max(0, out.length - index - 1);
  return out.length;
}

/**
 * 计算“向前切歌”的下一首，用于自动下一首 / 手动下一首 / 下一首预加载共用同一目标。
 * - 显式“下一首播放”（pinnedId）优先，且只在它仍在队列里时生效；
 * - 随机模式（mode=1）：优先复用已预选的 plannedId，避免预加载/缓存与真正切歌不是同一首；
 *   没有预选时按 random 选一个非当前歌曲，并把结果作为 plannedId 返回；
 * - 顺序播放（mode=0）与单曲循环手动下一首（mode=2）：保持队列下一首；
 * - 不修改传入队列，也不消费 pinned/planned；由调用方在切歌时清理。
 */
export function pickForwardQueueId(ids, currentId, mode, options = {}) {
  const queue = normalizeQueueIds(ids);
  if (!queue.length) return { nextId: '', plannedId: '', source: 'none' };
  const current = currentId == null ? '' : String(currentId).trim();
  const idx = current ? queue.indexOf(current) : -1;
  const pinned = options.pinnedId == null ? '' : String(options.pinnedId).trim();
  if (pinned && pinned !== current && queue.includes(pinned)) {
    return { nextId: pinned, plannedId: '', source: 'pinned' };
  }
  if (mode === 1) {
    if (queue.length <= 1) return { nextId: queue[0], plannedId: '', source: 'single' };
    const planned = options.plannedId == null ? '' : String(options.plannedId).trim();
    if (planned && planned !== current && queue.includes(planned)) {
      return { nextId: planned, plannedId: planned, source: 'planned' };
    }
    const randomValue = Number(options.random);
    let randomIndex = Number.isFinite(randomValue)
      ? Math.floor(randomValue * queue.length)
      : Math.floor(Math.random() * queue.length);
    randomIndex = Math.max(0, Math.min(queue.length - 1, randomIndex));
    if (randomIndex === idx) randomIndex = (randomIndex + 1) % queue.length;
    const nextId = queue[randomIndex];
    return { nextId, plannedId: nextId, source: 'random' };
  }
  const nextId = idx >= 0 ? queue[(idx + 1) % queue.length] : queue[0];
  return { nextId, plannedId: '', source: 'order' };
}
