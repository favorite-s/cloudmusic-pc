/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 天翼云盘无损整理：把当前天翼账号曲库里的云端歌曲同盘 MOVE 到根目录 /云盘音乐。
 * 与移动账号保持同一口径：不删除、不覆盖，重名先改 (2)/(3)…，保留 fileId，核对允许目录索引延迟。
 */
const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const foldName = (name) => String(name || '').trim().toLowerCase();

function availableName(name, taken) {
  const raw = String(name || '').trim() || 'audio';
  if (!taken.has(foldName(raw))) return raw;
  const at = raw.lastIndexOf('.');
  const base = at > 0 ? raw.slice(0, at) : raw;
  const ext = at > 0 ? raw.slice(at) : '';
  for (let n = 2; n <= 9999; n += 1) {
    const candidate = `${base} (${n})${ext}`;
    if (!taken.has(foldName(candidate))) return candidate;
  }
  return `${base} (${Date.now()})${ext}`;
}

export async function organizeTianyi({ store, uploader, logger, sleep = sleepReal, maxVerifyAttempts = 8 }) {
  const songs = store.getLibrary().filter((song) => song && song.id && !String(song.id).startsWith('mc:'));
  if (songs.length === 0) return { ok: true, total: 0, already: 0, moved: 0, renamed: 0, took: 0 };
  const startedAt = Date.now();
  const log = (message) => { try { logger?.log?.(`tianyi organize ${message}`); } catch { /* ignore */ } };
  const targetId = await uploader.ensureMusicFolder();
  const initial = await uploader.listFolderAll(targetId);
  const targetIds = new Set(initial.filter((entry) => !entry.folder).map((entry) => String(entry.id)));
  const taken = new Set(initial.filter((entry) => !entry.folder).map((entry) => foldName(entry.name)));
  let already = 0;
  let moved = 0;
  let renamed = 0;
  const pending = [];
  for (const song of songs) {
    const id = String(song.id);
    if (targetIds.has(id)) {
      already += 1;
      continue;
    }
    let targetName = String(song.name || '').trim() || `${id}.audio`;
    if (taken.has(foldName(targetName))) {
      const next = availableName(targetName, taken);
      await uploader.pcPost('/renameFile.action', { fileId: id, destFileName: next }, null);
      log(`rename id=${id.slice(0, 12)} oldLen=${targetName.length} newLen=${next.length}`);
      targetName = next;
      renamed += 1;
      song.name = next;
      song.title = undefined;
      song.artist = undefined;
      try { store.addUploadedSong(song); } catch { /* 下次扫描/重试仍可恢复 */ }
    }
    const taskInfos = JSON.stringify([{ fileId: id, fileName: targetName, isFolder: 0 }]);
    await uploader.pcPost('/batch/createBatchTask.action', null, {
      type: 'MOVE',
      taskInfos,
      targetFolderId: targetId,
    });
    taken.add(foldName(targetName));
    targetIds.add(id);
    moved += 1;
    pending.push({ id, name: targetName });
    log(`move submitted id=${id.slice(0, 12)} bytes=${Number(song.size) || 0}`);
  }
  if (pending.length > 0) {
    let missing = pending;
    for (let attempt = 0; attempt < Math.max(1, maxVerifyAttempts); attempt += 1) {
      const now = await uploader.listFolderAll(targetId);
      const visible = new Set(now.filter((entry) => !entry.folder).map((entry) => String(entry.id)));
      missing = pending.filter((p) => !visible.has(p.id));
      if (missing.length === 0) break;
      log(`verify pending=${missing.length} attempt=${attempt + 1}`);
      if (attempt < maxVerifyAttempts - 1) await sleep(500 + 300 * attempt);
    }
    if (missing.length > 0) {
      const names = missing.slice(0, 3).map((m) => m.name).join('、');
      throw new Error(`天翼云盘整理后核验未通过：${missing.length} 首暂未在 /云盘音乐 可见（${names}）；文件未删除，可稍后重试`);
    }
  }
  const took = Date.now() - startedAt;
  log(`done total=${songs.length} already=${already} moved=${moved} renamed=${renamed} took=${took}ms`);
  return { ok: true, total: songs.length, already, moved, renamed, took };
}
