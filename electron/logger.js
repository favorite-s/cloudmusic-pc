/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import path from 'node:path';

const MAX_LOG_BYTES = 2 * 1024 * 1024;

function stamp() {
  const now = new Date();
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}

export class Logger {
  constructor(store) {
    this.store = store;
    this.file = path.join(store.dirs.logs, 'diag.log');
  }

  #append(text) {
    try {
      fs.appendFileSync(this.file, text, 'utf8');
      const stat = fs.statSync(this.file);
      if (stat.size > MAX_LOG_BYTES) {
        const buf = fs.readFileSync(this.file);
        // 从接近中点的换行之后开始保留：不截断 UTF-8 多字节字符，也不留半行。
        let tail = buf.subarray(Math.floor(buf.length / 2));
        const newline = tail.indexOf(0x0a);
        if (newline >= 0 && newline + 1 < tail.length) tail = tail.subarray(newline + 1);
        fs.writeFileSync(this.file, tail);
      }
    } catch {
      /* 日志失败不影响功能 */
    }
  }

  log(event) {
    if (!this.store.settings.diag) return;
    this.#append(`${stamp()} ${event}\n`);
  }

  verbose(event) {
    if (!this.store.settings.diag || !this.store.settings.diagVerbose) return;
    this.#append(`${stamp()} [v] ${event}\n`);
  }

  clear() {
    try {
      fs.writeFileSync(this.file, '', 'utf8');
    } catch {
      /* ignore */
    }
  }

  info() {
    return {
      file: this.file,
      exists: fs.existsSync(this.file),
      bytes: fs.existsSync(this.file) ? fs.statSync(this.file).size : 0,
    };
  }
}
