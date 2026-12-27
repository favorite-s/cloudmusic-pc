/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 天翼云盘网页接口客户端。
 * 登录态来自 Electron persist:cloudmusic 分区的 Cookie（登录窗口写入）。
 * 接口与 Android 9.9.0 保持一致：
 *   listFiles.action → 曲库
 *   getFileInfo.action → downloadUrl → 手动跟随 302
 *   getFileDownloadUrl.action → 兜底直链
 */

export const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

const LIST_URL =
  'https://cloud.189.cn/api/open/file/listFiles.action?pageSize=60&pageNum=%d&mediaType=0&folderId=%s&iconOption=5&orderBy=name&descending=false';
const INFO_URL = 'https://cloud.189.cn/api/portal/getFileInfo.action?fileId=';
const FAST_URL_API =
  'https://cloud.189.cn/api/open/file/getFileDownloadUrl.action?noCache=%d&fileId=%s&dt=1';
const URL_TTL_MS = 4 * 60 * 1000;

export class CloudError extends Error {
  constructor(message, { authRequired = false } = {}) {
    super(message);
    this.name = 'CloudError';
    this.authRequired = authRequired;
  }
}

function keepIdsAsStrings(text) {
  return String(text).replace(/"id":(\d+)/g, '"id":"$1"');
}

function safeJson(text) {
  try {
    return JSON.parse(keepIdsAsStrings(text));
  } catch {
    return null;
  }
}

function qValue(value) {
  return value == null ? '' : String(value);
}

export function stripLimitRate(url) {
  if (!url) return url;
  return url
    .replace(/([?&])limitrate=[^&]*&?/gi, (_, prefix) => (prefix === '?' ? '?' : ''))
    .replace(/[?&]$/, '');
}

function hostOf(url) {
  try {
    return new URL(url.startsWith('//') ? `https:${url}` : url).host;
  } catch {
    return '?';
  }
}

function queryOf(url, key) {
  try {
    return new URL(url.startsWith('//') ? `https:${url}` : url).searchParams.get(key) || '-';
  } catch {
    return '-';
  }
}

export function isCloud189Host(hostname) {
  const host = String(hostname || '').toLowerCase();
  return host === 'cloud.189.cn' || host.endsWith('.cloud.189.cn');
}

export class CloudClient {
  /**
   * @param {object} opts
   * @param {import('electron').Session} opts.session
   * @param {{log:Function, verbose:Function}} opts.logger
   * @param {(loggedIn:boolean)=>void} [opts.onAuthChanged]
   */
  constructor({ session, logger, onAuthChanged }) {
    this.session = session;
    this.logger = logger;
    this.onAuthChanged = onAuthChanged || (() => {});
    this.urlCache = new Map();
    this.inflightResolve = new Map();
    // 登录态代次：退出/导入 Cookie 时递增；旧轮解析回来的直链不能回填/继续播放。
    this.authEpoch = 0;
    this.authDead = false;
  }

  bumpAuthEpoch() {
    this.authEpoch += 1;
    this.urlCache.clear();
    this.inflightResolve.clear();
  }

  async getCookieHeader() {
    try {
      const cookies = await this.session.cookies.get({ url: 'https://cloud.189.cn/' });
      return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    } catch {
      return '';
    }
  }

  headersBase(cookie) {
    const headers = {
      'User-Agent': DESKTOP_UA,
      Accept: 'application/json;charset=UTF-8',
      Referer: 'https://cloud.189.cn/',
      'Cache-Control': 'no-cache',
    };
    if (cookie) headers.Cookie = cookie;
    return headers;
  }

  async request(url, { method = 'GET', headers = {}, timeoutMs = 12000, redirect = 'follow', body } = {}) {
    const cookie = await this.getCookieHeader();
    const signal = AbortSignal.timeout(timeoutMs);
    const res = await fetch(url, {
      method,
      headers: { ...this.headersBase(cookie), ...headers },
      redirect,
      ...(body === undefined ? {} : { body }),
      signal,
    });
    const text = await res.text();
    return { res, text };
  }

  _noteAuthDead() {
    if (!this.authDead) {
      this.authDead = true;
      this.onAuthChanged(false);
    }
  }

  _throwIfAuth(payload, status) {
    const message = payload ? qValue(payload.res_message || payload.error || payload.msg) : '';
    if (
      status === 401 ||
      /InvalidSessionKey|userSessionBO is null|not login|not logged/i.test(message) ||
      String(payload && payload.res_code).includes('InvalidSessionKey')
    ) {
      this._noteAuthDead();
      throw new CloudError(message || '登录已过期，请重新登录', { authRequired: true });
    }
  }

  async checkAuth() {
    let res;
    let text;
    try {
      ({ res, text } = await this.request(
        LIST_URL.replace('%d', '1').replace('%s', '-11'),
        { timeoutMs: 10000 },
      ));
    } catch (err) {
      const wrapped = new CloudError('网络连接失败');
      wrapped.network = true;
      throw wrapped;
    }
    const json = safeJson(text);
    if (res.ok && json && json.fileListAO) {
      this.authDead = false;
      return true;
    }
    try {
      this._throwIfAuth(json, res.status);
    } catch (err) {
      // 登录失效与网络错误分开：这里明确是会话无效。
      return false;
    }
    return false;
  }

  async listFolder(folderId, page) {
    const url = LIST_URL.replace('%d', String(page)).replace('%s', encodeURIComponent(String(folderId)));
    const { res, text } = await this.request(url, { timeoutMs: 15000 });
    const json = safeJson(text);
    this._throwIfAuth(json, res.status);
    if (!json) throw new CloudError(`云盘返回无法解析（HTTP ${res.status}）`);
    if (json.res_code !== 0 && json.res_code !== '0') {
      throw new CloudError(json.res_message || `云盘返回错误（${json.res_code}）`);
    }
    const ao = json.fileListAO;
    if (!ao) throw new CloudError(json.res_message || '云盘未返回文件列表');
    const files = Array.isArray(ao.fileList) ? ao.fileList : [];
    const folders = Array.isArray(ao.folderList) ? ao.folderList : [];
    const count = Number.isFinite(Number(ao.count)) ? Number(ao.count) : -1;
    return { files, folders, count };
  }

  async getUserBriefInfo() {
    const { res, text } = await this.request(
      'https://cloud.189.cn/api/portal/v2/getUserBriefInfo.action',
      { timeoutMs: 15000 },
    );
    const json = safeJson(text);
    this._throwIfAuth(json, res.status);
    if (!res.ok || !json || (json.res_code !== 0 && json.res_code !== '0')) {
      throw new CloudError((json && (json.res_message || json.msg)) || `获取账号信息失败（HTTP ${res.status}）`);
    }
    return json;
  }

  async getRsaKey() {
    const { res, text } = await this.request(
      'https://cloud.189.cn/api/security/generateRsaKey.action',
      { timeoutMs: 15000 },
    );
    const json = safeJson(text);
    this._throwIfAuth(json, res.status);
    if (!res.ok || !json || (json.res_code !== 0 && json.res_code !== '0') || !json.pkId || !json.pubKey) {
      throw new CloudError((json && (json.res_message || json.msg)) || `获取上传密钥失败（HTTP ${res.status}）`);
    }
    return json;
  }

  /**
   * 下载任意云盘文件文本（收藏名单用）。
   * 手动跟 302，只对 cloud.189.cn 及其子域带 Cookie，绝不把会话 Cookie 发给 CDN。
   */
  async downloadFileText(fileId, { attempts = 5 } = {}) {
    let lastError = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        const { res, text } = await this.request(
          INFO_URL + encodeURIComponent(String(fileId)),
          { timeoutMs: 15000 },
        );
        const json = safeJson(text);
        this._throwIfAuth(json, res.status);
        if (!res.ok) throw new CloudError(`读取文件信息失败（HTTP ${res.status}）`);
        const rawUrl = this._extractField(text, 'downloadUrl');
        if (!rawUrl) throw new CloudError('云盘未返回文件下载地址');
        let current = stripLimitRate(rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl);
        let body = null;
        let hops = 0;
        let sameUrlRetries = 0;
        while (hops < 8) {
          const url = new URL(current);
          const headers = {
            'User-Agent': DESKTOP_UA,
            Referer: 'https://cloud.189.cn/',
            Accept: '*/*',
          };
          if (url.protocol === 'https:' && isCloud189Host(url.hostname)) {
            const cookie = await this.getCookieHeader();
            if (cookie) headers.Cookie = cookie;
          }
          const r = await fetch(current, {
            method: 'GET',
            redirect: 'manual',
            headers,
            signal: AbortSignal.timeout(15000),
          });
          const location = r.headers.get('location');
          if (r.status >= 300 && r.status < 400 && location) {
            try {
              await r.body?.cancel();
            } catch {
              /* ignore */
            }
            current = stripLimitRate(new URL(location, current).href);
            hops += 1;
            continue;
          }
          // 收藏名单体积很小，CDN 偶发 403；像流播放块一样同一地址先短退避重试，
          // 仍失败再由外层重新 getFileInfo 换一条直链。绝不把 Cookie 发给 CDN。
          if ((r.status === 403 || r.status === 429 || r.status >= 500) && sameUrlRetries < 2) {
            try {
              await r.body?.cancel();
            } catch {
              /* ignore */
            }
            sameUrlRetries += 1;
            this.logger.verbose(
              `fav download retry http=${r.status} host=${hostOf(current)} try=${sameUrlRetries}`,
            );
            await new Promise((resolve) => setTimeout(resolve, 260 * sameUrlRetries));
            continue;
          }
          const textBody = await r.text();
          if (!r.ok) throw new CloudError(`下载名单失败（HTTP ${r.status}）`);
          body = textBody;
          break;
        }
        if (body == null) throw new CloudError('下载名单重定向失败');
        return body;
      } catch (err) {
        lastError = err;
        if (err instanceof CloudError && err.authRequired) throw err;
        if (attempt < attempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 350 * (attempt + 1)));
        }
      }
    }
    throw lastError || new CloudError('下载名单失败');
  }

  async deleteCloudFile(fileId) {
    const url = `https://cloud.189.cn/api/open/file/deleteFile.action?fileId=${encodeURIComponent(String(fileId))}`;
    const { res, text } = await this.request(url, { method: 'POST', timeoutMs: 15000 });
    const json = safeJson(text);
    this._throwIfAuth(json, res.status);
    if (!res.ok || !json || (json.res_code !== 0 && json.res_code !== '0')) {
      throw new CloudError((json && (json.res_message || json.msg)) || `删除旧名单失败（HTTP ${res.status}）`);
    }
    return true;
  }

  async resolveSong(songId, { force = false } = {}) {
    const sid = String(songId);
    if (!sid) throw new CloudError('缺少歌曲 ID');
    const epoch = this.authEpoch;
    const cached = this.urlCache.get(sid);
    if (!force && cached && Date.now() - cached.at < URL_TTL_MS) return cached.url;

    let pending = this.inflightResolve.get(sid);
    if (!pending || force) {
      pending = this._resolveUncached(sid).finally(() => {
        if (this.inflightResolve.get(sid) === pending) this.inflightResolve.delete(sid);
      });
      this.inflightResolve.set(sid, pending);
    }
    const url = await pending;
    if (epoch !== this.authEpoch) {
      throw new CloudError('登录状态已变化，请重新播放以获取新的直链');
    }
    this.urlCache.set(sid, { url, at: Date.now() });
    return url;
  }

  async _resolveUncached(sid) {
    let lastError = null;
    try {
      const info = await this._resolveFromInfo(sid);
      if (info) return info;
    } catch (err) {
      if (err instanceof CloudError && err.authRequired) throw err;
      lastError = err;
      this.logger.log(`native info fail id=${sid} ${err && err.message}`);
    }
    try {
      const fast = await this._resolveFromFast(sid);
      if (fast) return fast;
    } catch (err) {
      if (err instanceof CloudError && err.authRequired) throw err;
      lastError = err;
      this.logger.log(`native fast fail id=${sid} ${err && err.message}`);
    }
    throw new CloudError(lastError ? lastError.message : '取直链失败');
  }

  _extractField(body, field) {
    const json = safeJson(body);
    if (json) {
      if (typeof json[field] === 'string' && json[field]) return json[field];
      for (const value of Object.values(json)) {
        if (value && typeof value === 'object' && typeof value[field] === 'string' && value[field]) {
          return value[field];
        }
      }
    }
    const key = `"${field}"`;
    const at = String(body || '').indexOf(key);
    if (at < 0) return null;
    const colon = body.indexOf(':', at + key.length);
    const quote = body.indexOf('"', colon + 1);
    if (quote < 0) return null;
    const end = body.indexOf('"', quote + 1);
    return end > quote ? body.slice(quote + 1, end) : null;
  }

  async _followToCdn(url, sid) {
    const cookie = await this.getCookieHeader();
    let current = stripLimitRate(url);
    if (current.startsWith('//')) current = `https:${current}`;
    for (let hop = 0; hop < 6; hop += 1) {
      let hostname = '';
      try {
        hostname = new URL(current).hostname;
      } catch {
        /* ignore */
      }
      const res = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': DESKTOP_UA,
          Referer: 'https://cloud.189.cn/',
          // 只对 cloud.189.cn 自己发会话 Cookie；CDN（cloudcube 等）绝不带 Cookie。
          ...(cookie && isCloud189Host(hostname) ? { Cookie: cookie } : {}),
        },
        signal: AbortSignal.timeout(12000),
      });
      const location = res.headers.get('location');
      try {
        await res.body?.cancel();
      } catch {
        /* ignore */
      }
      this.logger.verbose(`native http code=${res.status} from=${hostOf(current)} to=${hostOf(location)}`);
      if (res.status >= 300 && res.status < 400 && location) {
        let next = new URL(location, current).href;
        next = stripLimitRate(next);
        current = next;
        if (!current.includes('downloadFile.action')) {
          this.logger.log(
            `native url src=redirect host=${hostOf(current)} limit=${queryOf(current, 'x-obs-traffic-limit')} expires=${queryOf(current, 'X-Amz-Expires')} date=${queryOf(current, 'X-Amz-Date')}`,
          );
          return current;
        }
      } else {
        break;
      }
    }
    // 若最后一个地址仍是取链地址，播放器在请求时会自动跟随，但只对 302 有效；
    // 返回 URL 本身让 Range 请求（fetch follow）处理。
    if (current && !current.includes('downloadFile.action')) return current;
    throw new CloudError(`直链重定向失败 (${sid})`);
  }

  async _resolveFromInfo(sid) {
    const { res, text } = await this.request(INFO_URL + encodeURIComponent(sid));
    const json = safeJson(text);
    this._throwIfAuth(json, res.status);
    const rawUrl = this._extractField(text, 'downloadUrl');
    if (!rawUrl) throw new CloudError('getFileInfo 未返回 downloadUrl');
    let url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
    url = stripLimitRate(url);
    this.logger.verbose(
      `native raw id=${sid} src=info host=${hostOf(url)} limitrate=${queryOf(url, 'limitrate')} limit=${queryOf(url, 'x-obs-traffic-limit')}`,
    );
    if (url.includes('downloadFile.action')) return this._followToCdn(url, sid);
    this.logger.log(
      `native url src=info host=${hostOf(url)} limit=${queryOf(url, 'x-obs-traffic-limit')} expires=${queryOf(url, 'X-Amz-Expires')} date=${queryOf(url, 'X-Amz-Date')}`,
    );
    return url;
  }

  async _resolveFromFast(sid) {
    const apiUrl =
      FAST_URL_API.replace('%d', String(Date.now())).replace('%s', encodeURIComponent(sid));
    const { res, text } = await this.request(apiUrl);
    const json = safeJson(text);
    this._throwIfAuth(json, res.status);
    const rawUrl = this._extractField(text, 'fileDownloadUrl');
    if (!rawUrl) throw new CloudError('getFileDownloadUrl 未返回 fileDownloadUrl');
    let url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
    url = stripLimitRate(url);
    this.logger.verbose(
      `native raw id=${sid} src=fast host=${hostOf(url)} limitrate=${queryOf(url, 'limitrate')} limit=${queryOf(url, 'x-obs-traffic-limit')}`,
    );
    if (url.includes('downloadFile.action')) return this._followToCdn(url, sid);
    this.logger.log(
      `native url src=fast host=${hostOf(url)} limit=${queryOf(url, 'x-obs-traffic-limit')} expires=${queryOf(url, 'X-Amz-Expires')} date=${queryOf(url, 'X-Amz-Date')}`,
    );
    return url;
  }
}
