/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */

/**
 * 全局快捷键动作表（设置字段、显示名、默认组合键共用一份）。
 * 默认组合均为 Ctrl+Alt 系列；用户可在设置里自由修改或清除。
 * 2026-12-20：实测 Ctrl+Alt+Left/Right/M/L 被系统或其它程序占用，默认改为带 Shift 的组合。
 */
export const SHORTCUT_ACTIONS = Object.freeze([
  Object.freeze({
    id: 'playPause',
    settingKey: 'shortcutPlayPause',
    label: '播放 / 暂停',
    defaultAccelerator: 'Ctrl+Alt+Space',
  }),
  Object.freeze({
    id: 'previous',
    settingKey: 'shortcutPrevious',
    label: '上一首',
    defaultAccelerator: 'Ctrl+Alt+Shift+Left',
  }),
  Object.freeze({
    id: 'next',
    settingKey: 'shortcutNext',
    label: '下一首',
    defaultAccelerator: 'Ctrl+Alt+Shift+Right',
  }),
  Object.freeze({
    id: 'showWindow',
    settingKey: 'shortcutShowWindow',
    label: '显示主窗口',
    defaultAccelerator: 'Ctrl+Alt+Shift+M',
  }),
  Object.freeze({
    id: 'toggleDesktopLyrics',
    settingKey: 'shortcutToggleDesktopLyrics',
    label: '显示 / 隐藏桌面歌词',
    defaultAccelerator: 'Ctrl+Alt+Shift+L',
  }),
]);

export const DEFAULT_SHORTCUT_SETTINGS = Object.freeze(
  Object.fromEntries(SHORTCUT_ACTIONS.map((item) => [item.settingKey, item.defaultAccelerator])),
);

export const SHORTCUT_SETTING_KEYS = Object.freeze(
  SHORTCUT_ACTIONS.map((item) => item.settingKey),
);

/** v2：替换本机实测注册失败的旧默认值；只迁移仍为旧默认值的设置，不动用户自定义。 */
export const SHORTCUT_DEFAULTS_VERSION = 2;
export const LEGACY_SHORTCUT_DEFAULTS = Object.freeze({
  shortcutPrevious: 'Ctrl+Alt+Left',
  shortcutNext: 'Ctrl+Alt+Right',
  shortcutShowWindow: 'Ctrl+Alt+M',
  shortcutToggleDesktopLyrics: 'Ctrl+Alt+L',
});

const MODIFIER_ALIASES = new Map([
  ['ctrl', 'Ctrl'],
  ['control', 'Ctrl'],
  ['cmdorctrl', 'Ctrl'],
  ['commandorcontrol', 'Ctrl'],
  ['cmd', 'Ctrl'],
  ['command', 'Ctrl'],
  ['alt', 'Alt'],
  ['option', 'Alt'],
  ['altgr', 'Alt'],
  ['shift', 'Shift'],
  ['super', 'Super'],
  ['meta', 'Super'],
  ['win', 'Super'],
  ['windows', 'Super'],
]);

const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Super'];
const MODIFIER_SET = new Set(MODIFIER_ORDER.map((item) => item.toLowerCase()));

const KEY_ALIASES = new Map([
  ['space', 'Space'],
  ['spacebar', 'Space'],
  ['left', 'Left'],
  ['arrowleft', 'Left'],
  ['right', 'Right'],
  ['arrowright', 'Right'],
  ['up', 'Up'],
  ['arrowup', 'Up'],
  ['down', 'Down'],
  ['arrowdown', 'Down'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pageup', 'PageUp'],
  ['pagedown', 'PageDown'],
  ['insert', 'Insert'],
  ['ins', 'Insert'],
  ['delete', 'Delete'],
  ['del', 'Delete'],
  ['return', 'Enter'],
  ['enter', 'Enter'],
  ['esc', 'Esc'],
  ['escape', 'Esc'],
]);

const DIRECT_KEYS = new Map([
  ['Space', 'Space'],
  ['Left', 'Left'],
  ['Right', 'Right'],
  ['Up', 'Up'],
  ['Down', 'Down'],
  ['Home', 'Home'],
  ['End', 'End'],
  ['PageUp', 'PageUp'],
  ['PageDown', 'PageDown'],
  ['Insert', 'Insert'],
  ['Delete', 'Delete'],
  ['Enter', 'Enter'],
  ['Esc', 'Esc'],
]);

function normalizeKeyToken(token) {
  const raw = String(token || '').trim();
  if (!raw) return '';
  if (DIRECT_KEYS.has(raw)) return DIRECT_KEYS.get(raw);
  const lower = raw.toLowerCase();
  if (KEY_ALIASES.has(lower)) return KEY_ALIASES.get(lower);
  if (/^[a-z]$/i.test(raw)) return raw.toUpperCase();
  if (/^[0-9]$/.test(raw)) return raw;
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(raw)) return raw.toUpperCase();
  return '';
}

/** 解析并规范化一个 Electron accelerator；非法或缺少 Ctrl/Alt/Super 时返回 null。 */
export function parseShortcut(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  const tokens = text.split('+').map((item) => item.trim()).filter(Boolean);
  if (tokens.length < 2) return null;
  const modifiers = new Set();
  for (const token of tokens.slice(0, -1)) {
    const normalized = MODIFIER_ALIASES.get(token.toLowerCase());
    if (!normalized) return null;
    modifiers.add(normalized);
  }
  if (!modifiers.has('Ctrl') && !modifiers.has('Alt') && !modifiers.has('Super')) return null;
  const key = normalizeKeyToken(tokens[tokens.length - 1]);
  if (!key || MODIFIER_SET.has(key.toLowerCase())) return null;
  const ordered = MODIFIER_ORDER.filter((item) => modifiers.has(item));
  return [...ordered, key].join('+');
}

/** 规范化保存值；空字符串表示“未设置”，非法值回退到 fallback。 */
export function normalizeShortcut(value, fallback = '') {
  if (value == null) return '';
  const text = String(value).trim();
  if (!text) return '';
  return parseShortcut(text) || parseShortcut(fallback) || '';
}

/** 把键盘事件转成 Electron accelerator；用于设置页“按下组合键”录制。 */
export function shortcutFromKeyboardEvent(event) {
  if (!event || event.isComposing) return null;
  const code = String(event.code || '');
  let key = '';
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
  else {
    const map = {
      Space: 'Space',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      Insert: 'Insert',
      Delete: 'Delete',
    };
    key = map[code] || '';
  }
  if (!key) return null;
  if (!event.ctrlKey && !event.altKey && !event.metaKey) return null;
  const parts = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Super');
  parts.push(key);
  return parseShortcut(parts.join('+'));
}

/** 返回重复快捷键的冲突说明：{ [actionId]: otherActionLabel }。空值不参与冲突。 */
export function findShortcutConflicts(settings, actions = SHORTCUT_ACTIONS) {
  const byAccelerator = new Map();
  for (const action of actions) {
    const accelerator = normalizeShortcut(settings && settings[action.settingKey]);
    if (!accelerator) continue;
    const list = byAccelerator.get(accelerator) || [];
    list.push(action);
    byAccelerator.set(accelerator, list);
  }
  const conflicts = {};
  for (const list of byAccelerator.values()) {
    if (list.length < 2) continue;
    for (const action of list) {
      conflicts[action.id] = list
        .filter((other) => other.id !== action.id)
        .map((other) => other.label)
        .join('、');
    }
  }
  return conflicts;
}
