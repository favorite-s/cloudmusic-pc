/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import fs from 'node:fs';
import path from 'node:path';
import { LEGAL_NOTICE_VERSION } from '../shared/legalNotice.js';

/** 首次启动同意记录：只保存声明版本与时间，不接受旧版本或伪造的其他版本号。 */
export class LegalConsentStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'legal-consent.json');
  }

  status() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const accepted = Boolean(raw && raw.version === LEGAL_NOTICE_VERSION && Number(raw.acceptedAt) > 0);
      return { version: LEGAL_NOTICE_VERSION, accepted, acceptedAt: accepted ? Number(raw.acceptedAt) : 0 };
    } catch {
      return { version: LEGAL_NOTICE_VERSION, accepted: false, acceptedAt: 0 };
    }
  }

  accept(version) {
    if (version !== LEGAL_NOTICE_VERSION) throw new Error('声明版本已更新，请重新阅读');
    const acceptedAt = Date.now();
    const dir = path.dirname(this.file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}-${acceptedAt}`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, JSON.stringify({ version: LEGAL_NOTICE_VERSION, acceptedAt }), 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.file);
    return this.status();
  }
}
