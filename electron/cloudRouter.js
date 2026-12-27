/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 统一云盘门面：同一套曲库/播放器/下载/缓存只看当前 active provider。
 * mc:<fileId> 永远走移动云盘；local:* 与 URL 永不进云盘解析；其它 id 走天翼原实现。
 */
export class CloudRouter {
  constructor({ tianyi, mcloudService, accounts, logger }) {
    this.tianyi = tianyi;
    this.mcloud = mcloudService;
    this.accounts = accounts;
    this.logger = logger || { log() {} };
  }

  get activeProvider() {
    return this.accounts.active;
  }

  isMcloudActive() {
    return this.accounts.active === 'mcloud';
  }

  isMcloudSongId(id) {
    return String(id || '').startsWith('mc:');
  }

  isOnlineOrLocalId(id) {
    const value = String(id || '');
    return value.startsWith('local:') || value.includes('://');
  }

  /** 供旧调用点读取天翼登录态/接口（不改变当前 active 选择）。 */
  getCookieHeader(...args) {
    if (this.isMcloudActive()) return Promise.resolve('');
    return this.tianyi.getCookieHeader(...args);
  }

  async resolveSong(songId, { force = false, signal } = {}) {
    const id = String(songId || '');
    if (this.isOnlineOrLocalId(id)) {
      const err = new Error('在线试听/本地音频不使用云盘 fileId 取链');
      err.localOnly = true;
      throw err;
    }
    if (id.startsWith('mc:')) return this.mcloud.resolveSong(id, { force, signal });
    if (this.isMcloudActive()) {
      // 当前曲库命名空间是移动，不应出现无前缀 id；明确拒绝，避免误当移动文件。
      throw new Error('该歌曲不属于当前移动云盘账号，请重新扫描');
    }
    return this.tianyi.resolveSong(id, { force, signal });
  }

  // 以下为天翼既有方法的显式透传：同步/登录/上传按 active 分支调用，不会把移动授权交给它们。
  request(...args) { return this.tianyi.request(...args); }
  checkAuth(...args) { return this.tianyi.checkAuth(...args); }
  getUserBriefInfo(...args) { return this.tianyi.getUserBriefInfo(...args); }
  getRsaKey(...args) { return this.tianyi.getRsaKey(...args); }
  listFolder(...args) { return this.tianyi.listFolder(...args); }
  downloadFileText(...args) { return this.tianyi.downloadFileText(...args); }
  deleteCloudFile(...args) { return this.tianyi.deleteCloudFile(...args); }
  bumpAuthEpoch(...args) { return this.tianyi.bumpAuthEpoch?.(...args); }
}
