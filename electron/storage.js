/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export function samePath(a, b) {
  if (!a || !b) return false;
  if (process.platform === 'win32') {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  }
  return path.resolve(a) === path.resolve(b);
}

export function sameOrInside(parent, child) {
  if (!parent || !child) return false;
  let p = path.resolve(parent);
  let c = path.resolve(child);
  if (process.platform === 'win32') {
    p = p.toLowerCase();
    c = c.toLowerCase();
  }
  return c === p || c.startsWith(p.endsWith(path.sep) ? p : p + path.sep);
}

export function ensureWritableDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const probe = path.join(dir, `.cloudmusic-write-${process.pid}-${Date.now()}.tmp`);
  fs.writeFileSync(probe, 'ok');
  fs.rmSync(probe, { force: true });
}

async function moveOne(src, dst) {
  try {
    await fsp.rename(src, dst);
  } catch (err) {
    if (!err || err.code !== 'EXDEV') throw err;
    // 跨盘：先复制到同目录临时名，成功后原子 rename 到目标；避免留下半成品目标。
    const tmp = `${dst}.cloudmusic-move-${process.pid}-${Date.now()}`;
    try {
      await fsp.cp(src, tmp, { recursive: true, errorOnExist: true, force: false });
      await fsp.rename(tmp, dst);
    } catch (copyErr) {
      await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
      throw copyErr;
    }
    try {
      await fsp.rm(src, { recursive: true, force: true });
    } catch (rmErr) {
      // 源删失败时撤回目标，保证调用方重试不会遇到“目标已存在”的残留。
      await fsp.rm(dst, { recursive: true, force: true }).catch(() => {});
      throw rmErr;
    }
  }
}

/**
 * 把一个目录的内容迁移到另一个目录。
 * - 目标已存在同名项时拒绝执行（避免覆盖用户数据）；
 * - 移动中途出错会把已移动的项移回去；
 * - 跨盘符时自动退化为复制再删除。
 */
export async function moveDirectoryContents(fromDir, toDir, label = '文件') {
  if (samePath(fromDir, toDir)) return;
  if (sameOrInside(fromDir, toDir) || sameOrInside(toDir, fromDir)) {
    throw new Error('目标文件夹不能与当前文件夹相同或互相包含');
  }
  fs.mkdirSync(toDir, { recursive: true });
  const names = fs.existsSync(fromDir) ? fs.readdirSync(fromDir) : [];
  if (names.length === 0) return;
  for (const name of names) {
    if (fs.existsSync(path.join(toDir, name))) {
      throw new Error(`目标文件夹里已有同名${label}：${name}，请换一个空文件夹`);
    }
  }
  const moved = [];
  try {
    for (const name of names) {
      const src = path.join(fromDir, name);
      const dst = path.join(toDir, name);
      await moveOne(src, dst);
      moved.push({ src, dst });
    }
  } catch (err) {
    for (const item of moved.reverse()) {
      try {
        await moveOne(item.dst, item.src);
      } catch {
        /* 回滚尽力而为 */
      }
    }
    throw err;
  }
}

/**
 * 迁移缓存根目录（cover/meta 按账号分目录 + 全局 audio）：
 * - 只搬 accounts/<key>/{cover,meta}，绝不搬 dataDir/accounts/<key>/chosen_lyrics.json；
 * - 旧全局 cover/meta（未迁移/guest fallback）一并搬；
 * - 目标账号目录可能已有 chosen 等 data 文件，只合并 cover/meta 子目录；
 * - 失败时按逆序回滚已搬项。
 */
export async function moveCacheDirectoryParts(oldRoot, targetRoot, label = '缓存文件') {
  const movedParts = [];
  const movePart = async (from, to) => {
    if (samePath(from, to)) return;
    if (!fs.existsSync(from)) return;
    await moveDirectoryContents(from, to, label);
    movedParts.push({ from, to });
  };
  try {
    await movePart(path.join(oldRoot, 'audio'), path.join(targetRoot, 'audio'));
    await movePart(path.join(oldRoot, 'cover'), path.join(targetRoot, 'cover'));
    await movePart(path.join(oldRoot, 'meta'), path.join(targetRoot, 'meta'));
    let accountKeys = [];
    try {
      accountKeys = fs
        .readdirSync(path.join(oldRoot, 'accounts'), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      accountKeys = [];
    }
    for (const key of accountKeys) {
      if (key !== 'guest' && !/^[0-9a-f]{16}$/.test(key)) continue;
      for (const part of ['cover', 'meta']) {
        await movePart(
          path.join(oldRoot, 'accounts', key, part),
          path.join(targetRoot, 'accounts', key, part),
        );
      }
    }
    return movedParts;
  } catch (err) {
    for (const item of movedParts.reverse()) {
      await moveDirectoryContents(item.to, item.from, label).catch(() => {});
    }
    throw err;
  }
}
