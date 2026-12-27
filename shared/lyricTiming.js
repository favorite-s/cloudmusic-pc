/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 歌词时间轴唯一引擎：正式播放页与歌词候选预览都调用这里，保证行号、行内进度、
 * 用户 lyricOffset 的符号方向完全一致。渲染进程只负责把 progress 画出来。
 */
import { lyricIndexAt } from './naming.js';

/** 歌词候选预览刷新间隔（毫秒）。 */
export const PREVIEW_REFRESH_MS = 80;

/**
 * 正式播放与候选预览共用的帧计算。
 * offsetMs 是用户对当前歌曲设置的歌词偏移：effective = position + offset（正数让歌词更早高亮）。
 * 与 shared/naming.js 的 parseLrc 配合使用；LRC 内嵌 [offset:] 由 parseLrc 处理，二者不混用。
 */
export function lyricFrame(parsed, positionMs, offsetMs, durationMs) {
  const lines = parsed && Array.isArray(parsed.lines) ? parsed.lines : [];
  if (lines.length === 0) {
    return { index: -1, nextIndex: -1, progress: 0, currentText: '', nextText: '', active: false };
  }
  if (!parsed.synced) {
    return {
      index: -1,
      nextIndex: -1,
      progress: 0,
      currentText: lines[0].text,
      nextText: lines[1]?.text || '',
      active: false,
    };
  }
  const position = Number(positionMs) || 0;
  const offset = Number(offsetMs) || 0;
  const duration = Number(durationMs) || 0;
  const effective = position + offset;
  const index = lyricIndexAt(lines, effective);
  if (index < 0) {
    return {
      index: -1,
      nextIndex: 0,
      progress: 0,
      currentText: lines[0].text,
      nextText: lines[1]?.text || '',
      active: false,
    };
  }
  const nextIndex = index + 1;
  const start = lines[index].ms;
  const end = nextIndex < lines.length ? lines[nextIndex].ms : Math.max(duration, start + 1);
  const span = Math.max(1, end - start);
  const progress = Math.min(1, Math.max(0, (effective - start) / span));
  return {
    index,
    nextIndex: nextIndex < lines.length ? nextIndex : -1,
    progress,
    currentText: lines[index].text,
    nextText: nextIndex < lines.length ? lines[nextIndex].text : '',
    active: true,
  };
}

/**
 * 预览在两帧真实播放进度之间按单调时钟外推，至多外推 200ms，避免宿主状态更新稍慢时
 * 扫光停在原地；暂停/缓冲时 advancing=false，不推进。父组件每次给出新 position 都会重置基准。
 */
export function projectPreviewPosition(positionMs, sampledAtMs, nowMs, advancing) {
  const base = Math.max(0, Number(positionMs) || 0);
  if (!advancing) return base;
  const elapsed = Math.max(0, Math.min(200, (Number(nowMs) || 0) - (Number(sampledAtMs) || 0)));
  return base + elapsed;
}
