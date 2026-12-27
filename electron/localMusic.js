/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { isAudioName } from '../shared/naming.js';

export const LOCAL_MUSIC_MAX_FILES = 5000;

/** 本机扫描歌曲使用独立 id，避免和云盘 fileId 冲突；同一路径重复扫描保持同一个 id。 */
export function localMusicId(filePath) {
  const normalized = path.resolve(String(filePath || '')).toLowerCase();
  const hash = crypto.createHash('sha1').update(normalized).digest('hex').slice(0, 16);
  return `local:${hash}`;
}

function shouldSkipDir(name) {
  return (
    !name ||
    name.startsWith('.') ||
    name === '$RECYCLE.BIN' ||
    name === 'System Volume Information' ||
    name === 'node_modules'
  );
}

/**
 * 递归扫描用户选择的本地音乐文件夹（只读文件列表，不移动/不复制音频）。
 * 与云盘 Scanner 完全独立：不改云盘曲库，也不共用扫描状态。
 */
export async function scanLocalMusicFolder(
  folder,
  { logger = null, maxFiles = LOCAL_MUSIC_MAX_FILES } = {},
) {
  const root = path.resolve(String(folder || ''));
  if (!folder) throw new Error('请选择本地音乐文件夹');
  const rootStat = await fsp.stat(root);
  if (!rootStat.isDirectory()) throw new Error('选择的不是文件夹');
  const entries = [];
  const errors = [];
  const seenIds = new Set();
  let skipped = 0;
  async function walk(dir, depth) {
    if (depth > 16) return;
    let items;
    try {
      items = await fsp.readdir(dir, { withFileTypes: true });
    } catch (err) {
      errors.push(`${dir}: ${err && err.message ? err.message : String(err)}`);
      return;
    }
    items.sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (item.isSymbolicLink()) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        if (shouldSkipDir(item.name)) continue;
        await walk(full, depth + 1);
        continue;
      }
      if (!item.isFile() || !isAudioName(item.name)) continue;
      if (entries.length >= maxFiles) {
        skipped += 1;
        continue;
      }
      try {
        const stat = await fsp.stat(full);
        if (!stat.isFile() || stat.size <= 0) continue;
        const id = localMusicId(full);
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        entries.push({
          id,
          name: item.name,
          size: stat.size,
          path: full,
          mtimeMs: stat.mtimeMs,
        });
      } catch (err) {
        errors.push(`${full}: ${err && err.message ? err.message : String(err)}`);
      }
    }
  }
  await walk(root, 0);
  entries.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  try {
    logger?.log?.(
      `local music scan root=${root} found=${entries.length} skipped=${skipped} errors=${errors.length}`,
    );
  } catch {
    /* ignore */
  }
  return { folder: root, entries, skipped, errors };
}

/** 读同目录同名 .lrc（无则返回 ''）。用于本地音乐首次扫描时的歌词来源。 */
export function readSidecarLyric(filePath) {
  try {
    const base = String(filePath || '').replace(/\.[^./\\]+$/, '');
    if (!base) return '';
    const lrcPath = `${base}.lrc`;
    if (!fs.existsSync(lrcPath)) return '';
    const text = fs.readFileSync(lrcPath, 'utf8').replace(/^\uFEFF/, '').trim();
    return text || '';
  } catch {
    return '';
  }
}
