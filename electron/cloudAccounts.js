/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 云盘 provider 选择（tianyi | mcloud）。这里只保存 active 名称；授权分别保存在
 * 天翼独立 Chromium 分区与移动 DPAPI 密文 vault，切换绝不清理任何一方授权。
 */
import fs from 'node:fs';
import path from 'node:path';

export const CLOUD_PROVIDERS = Object.freeze(['tianyi', 'mcloud']);
export const CLOUD_PROVIDER_LABELS = Object.freeze({ tianyi: '天翼云盘', mcloud: '移动云盘' });

export function normalizeProvider(value) {
  return value === 'mcloud' ? 'mcloud' : 'tianyi';
}

export class CloudAccounts {
  constructor({ dataDir }) {
    this.file = path.join(dataDir, 'cloud-accounts.json');
    this.active = this.#load();
  }

  #load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return normalizeProvider(raw && raw.active);
    } catch {
      return 'tianyi';
    }
  }

  #save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ active: this.active, updatedAt: Date.now() }), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  setActive(provider) {
    const next = normalizeProvider(provider);
    if (next === this.active && fs.existsSync(this.file)) return this.active;
    this.active = next;
    this.#save();
    return this.active;
  }
}
