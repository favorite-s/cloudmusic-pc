/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/** 歌词色卡：正在播放页、设置页桌面歌词色卡与桌面歌词浮窗共用同一套颜色。 */
export const LYRIC_COLORS = [
  { value: '#1DB954', name: '绿色' },
  { value: '#FF375F', name: '粉红' },
  { value: '#0A84FF', name: '蓝色' },
  { value: '#FFD60A', name: '黄色' },
  { value: '#BF5AF2', name: '紫色' },
  { value: '#FFFFFF', name: '白色' },
];

export const DEFAULT_LYRIC_COLOR = LYRIC_COLORS[0].value;

/** 允许历史上保存的任意 #RRGGBB（不强制只能是色卡里的 6 个），非法值回退默认绿色。 */
export function normalizeLyricColor(value, fallback = DEFAULT_LYRIC_COLOR) {
  const text = String(value == null ? '' : value).trim();
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toUpperCase() : fallback;
}

/**
 * 浅色模式下白色/黄色扫光几乎看不见：保留用户选择的原色设置，
 * 仅在浅色主题渲染时换成可读的深色（白色→深墨色，黄色→深琥珀色）；
 * 深色主题与桌面歌词（深色玻璃底）仍用原色。
 */
export const LIGHT_LYRIC_COLOR_OVERRIDES = {
  '#FFFFFF': '#242428',
  '#FFD60A': '#8A5A00',
};
export function effectiveLyricColor(value, theme = 'dark') {
  const norm = normalizeLyricColor(value);
  if (theme === 'light' && LIGHT_LYRIC_COLOR_OVERRIDES[norm]) {
    return LIGHT_LYRIC_COLOR_OVERRIDES[norm];
  }
  return norm;
}

/** 桌面歌词字号倍率（默认 1.0；浮窗面板 A↑ / A↓ 每次 ±0.1，范围 0.7–1.6）。 */
export const FLOAT_FONT_SCALE_DEFAULT = 1;
export const FLOAT_FONT_SCALE_MIN = 0.7;
export const FLOAT_FONT_SCALE_MAX = 1.6;
export function normalizeFloatFontScale(value, fallback = FLOAT_FONT_SCALE_DEFAULT) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.min(FLOAT_FONT_SCALE_MAX, Math.max(FLOAT_FONT_SCALE_MIN, n)) * 10) / 10;
}
