/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** 把设置页粘贴的 LX 脚本文本原样保存为设备上的 .js（UTF-8 + fsync），不写日志内容。 */
export function saveImportedScriptText({ dataDir, text, name = '' }) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  if (!raw.trim()) throw new Error('脚本文本为空');
  const bytes = Buffer.byteLength(raw, 'utf8');
  if (bytes > 4 * 1024 * 1024) throw new Error('LX 脚本过大（上限 4MB）');
  const base =
    String(name || '')
      .trim()
      .replace(/\.(?:js|txt)$/i, '')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(/[. ]+$/g, '')
      .slice(0, 60) || '导入的在线音源';
  const dir = path.join(dataDir, 'lx-imports');
  fs.mkdirSync(dir, { recursive: true });
  const fileName = `${base}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}.js`;
  const target = path.join(dir, fileName);
  const fd = fs.openSync(target, 'wx');
  try {
    fs.writeFileSync(fd, raw, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return { fileName, name: base, baseUrl: pathToFileURL(target).href, bytes };
}
