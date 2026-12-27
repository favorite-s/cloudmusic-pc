/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 移动云盘授权安全存储：生产环境只使用 Electron safeStorage（Windows 下为 DPAPI）加密后
 * 落密文文件；safeStorage 不可用时拒绝持久化，不退化为明文。密文不写 settings、不写日志。
 */
import fs from 'node:fs';
import path from 'node:path';
import { normalizeMcloudAuth } from './mcloudClient.js';

export class McloudTokenVault {
  constructor({ dataDir, safeStorage, fileName = 'mcloud-auth.dpapi' }) {
    this.file = path.join(dataDir, 'secure', fileName);
    this.safeStorage = safeStorage;
    this.cached = null;
  }

  #available() {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  load() {
    if (this.cached !== null) return this.cached;
    if (!this.#available()) {
      this.cached = '';
      return '';
    }
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (!raw || raw.v !== 1 || typeof raw.ciphertext !== 'string' || !raw.ciphertext) {
        this.cached = '';
        return '';
      }
      const plain = this.safeStorage.decryptString(Buffer.from(raw.ciphertext, 'base64'));
      this.cached = normalizeMcloudAuth(plain);
      return this.cached;
    } catch {
      this.cached = '';
      return '';
    }
  }

  save(authorization) {
    const auth = normalizeMcloudAuth(authorization);
    if (!auth) throw new Error('移动云盘授权格式无效');
    if (!this.#available()) throw new Error('系统安全存储不可用，未保存移动云盘授权');
    const cipher = this.safeStorage.encryptString(auth);
    if (!Buffer.isBuffer(cipher) || cipher.length === 0) throw new Error('系统安全存储加密失败');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, JSON.stringify({ v: 1, ciphertext: cipher.toString('base64'), savedAt: Date.now() }));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.renameSync(tmp, this.file);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
      throw err;
    }
    this.cached = auth;
    return true;
  }

  clear() {
    this.cached = '';
    try { fs.rmSync(this.file, { force: true }); } catch { /* ignore */ }
  }

  has() {
    return Boolean(this.load());
  }
}
