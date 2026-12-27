/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/** 定时关闭（睡眠定时）：全局单例，跨页面切换保持；到点暂停播放。 */
const STORAGE_KEY = 'cloudmusic.sleepTimer.deadline';
let deadline: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let expireHandler: (() => void) | null = null;
const listeners = new Set<() => void>();

function readPersisted(): number | null {
  try {
    const value = Number(window.localStorage.getItem(STORAGE_KEY));
    return Number.isFinite(value) && value > Date.now() ? value : null;
  } catch {
    return null;
  }
}

function persist() {
  try {
    if (deadline) window.localStorage.setItem(STORAGE_KEY, String(deadline));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

function notify() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore */
    }
  }
}

function schedule() {
  if (timer) clearTimeout(timer);
  timer = null;
  if (!deadline) return;
  const wait = Math.max(0, deadline - Date.now());
  timer = setTimeout(() => {
    deadline = null;
    timer = null;
    persist();
    notify();
    try {
      expireHandler?.();
    } catch {
      /* ignore */
    }
  }, Math.min(wait, 2_147_000_000));
}

export function getSleepDeadline(): number | null {
  return deadline;
}

export function setSleepMinutes(minutes: number): void {
  const safe = Math.max(1, Math.min(24 * 60, Number(minutes) || 0));
  deadline = Date.now() + safe * 60_000;
  persist();
  schedule();
  notify();
}

export function cancelSleepTimer(): void {
  deadline = null;
  if (timer) clearTimeout(timer);
  timer = null;
  persist();
  notify();
}

export function setSleepExpireHandler(handler: (() => void) | null): void {
  expireHandler = handler;
}

export function subscribeSleepTimer(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

if (typeof window !== 'undefined') {
  deadline = readPersisted();
  if (deadline) schedule();
}

export function formatSleepRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}
