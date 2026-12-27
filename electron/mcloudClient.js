/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 *//*!
 * 云盘音乐 · 电脑版
 * 中国移动云盘（yun.139.com）客户端。协议为独立 Node 实现，只做官方网页会话已有授权的
 * 校验、列目录、取直链、上传与文件管理。授权只作为参数传入，不写日志、不落明文配置。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { Readable } from 'node:stream';

export const MCLOUD_BASE = 'https://personal-kd-njs.yun.139.com/hcy';
export const MCLOUD_LOGIN_URL = 'https://yun.139.com/w/';
export const MCLOUD_REFERER = 'https://yun.139.com/';
export const MCLOUD_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
export const MCLOUD_AUDIO_EXTENSIONS = Object.freeze([
  'mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'wma', 'ape', 'opus', 'aiff', 'aif', 'dsf', 'dff',
]);
const AUDIO_RE = /\.(mp3|flac|wav|m4a|aac|ogg|wma|ape|opus|aiff|aif|dsf|dff)$/i;
const MUSIC_FOLDER = '云盘音乐';
const VERSION = '7.17.4';
const CLIENT_ID = '10701';
const DEVICE_INFO = '||9|7.17.4|edge||6bcccd2a27658b8342c5ffe03e5d91be||windows 10||zh-CN|||';
const CLIENT_INFO_FULL = `${DEVICE_INFO}ZWRnZQ==||`;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_SMALL_UPLOAD = 4 * 1024 * 1024;
const MAX_LARGE_UPLOAD = 1024 * 1024 * 1024;

export class McloudError extends Error {
  constructor(message, { code = '', auth = false } = {}) {
    super(message);
    this.name = auth ? 'McloudAuthError' : 'McloudError';
    this.code = code;
    this.authRequired = Boolean(auth);
  }
}

export function isMcloudAuthError(err) {
  return Boolean(err && (err.authRequired || err.name === 'McloudAuthError'));
}

/** 只接受音频白名单；明确排除 .mp4 视频。 */
export function isMcloudMusicName(name) {
  return AUDIO_RE.test(String(name || '').trim());
}

export function normalizeMcloudAuth(raw) {
  let value = String(raw == null ? '' : raw).trim();
  if (!value) return '';
  if (/^basic\s+/i.test(value)) value = value.replace(/^basic\s+/i, '').trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return '';
  try {
    const decoded = Buffer.from(value, 'base64').toString('utf8');
    const parts = decoded.split(':');
    if (parts.length < 3 || parts[0].toLowerCase() !== 'pc' || !parts[2] || parts[2].length < 8) return '';
    return `Basic ${value}`;
  } catch {
    return '';
  }
}

export function mcloudPhoneFromAuth(auth) {
  const normalized = normalizeMcloudAuth(auth);
  if (!normalized) return '';
  try {
    const parts = Buffer.from(normalized.slice(6), 'base64').toString('utf8').split(':');
    const phone = String(parts[1] || '').replace(/\D/g, '');
    return phone.length >= 6 ? phone : '';
  } catch {
    return '';
  }
}

export function maskMcloudPhone(phone) {
  const p = String(phone || '');
  return p.length >= 7 ? `${p.slice(0, 3)}****${p.slice(-4)}` : p ? '已登录' : '';
}

/** 账号命名空间：只暴露稳定手机号的哈希，不在目录名/日志里写明文手机号或授权。 */
export function mcloudOwnerKey(auth) {
  const normalized = normalizeMcloudAuth(auth);
  if (!normalized) return 'guest';
  const identity = mcloudPhoneFromAuth(normalized) || normalized.slice(6);
  return `mcloud_${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 16)}`;
}

/** Java URLEncoder → Go QueryEscape 的 RFC3986 编码：保留 !'()*~，空格为 %20。 */
export function mcloudEncodeUriComponent(value) {
  return encodeURIComponent(String(value == null ? '' : value)).replace(/[!'()*~]/g, (ch) => ch);
}

function md5Hex(value) {
  return crypto.createHash('md5').update(String(value == null ? '' : value), 'utf8').digest('hex');
}

/** 对即将实际发送的紧凑 body 计算复合 MD5 签名；纯函数，可单测。 */
export function mcloudCalSign(body, ts, rand) {
  const enc = mcloudEncodeUriComponent(body);
  const sorted = enc.split('').sort().join('');
  const b64 = Buffer.from(sorted, 'utf8').toString('base64');
  const h1 = md5Hex(b64);
  const h2 = md5Hex(`${ts}:${rand}`);
  return md5Hex(`${h1}${h2}`).toUpperCase();
}

function nowStamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

function randomHex(length = 16) {
  return crypto.randomBytes((length + 1) / 2).toString('hex').slice(0, length);
}

function decodeBody(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return Buffer.from(bytes).toString('utf8');
    }
  }
}

function checkRoot(root) {
  if (!root || typeof root !== 'object') throw new McloudError('移动云盘接口无响应');
  if (root.success === true || root.success === 'true') return root;
  const code = String(root.code || '');
  const msg = String(root.message || root.msg || '');
  if (code.includes('04000005') || /验证失败|登录已失效|未登录/.test(msg) || /认证失败/.test(msg)) {
    throw new McloudError(`移动云盘登录已失效，请重新登录${msg ? `（${msg}）` : ''}`, { code, auth: true });
  }
  throw new McloudError(`移动云盘：${msg || '接口失败'}${code ? ` [${code}]` : ''}`, { code });
}

export function parseMcloudItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.fileId ?? raw.id ?? '').trim();
  if (!id) return null;
  const type = String(raw.type ?? '');
  const fileType = String(raw.fileType ?? '');
  const folder = type
    ? ['folder', 'dir', 'directory'].includes(type.toLowerCase())
    : fileType === '2' || fileType.toLowerCase() === 'folder';
  return {
    id,
    parentId: String(raw.parentFileId ?? raw.parentId ?? ''),
    name: String(raw.name ?? raw.fileName ?? ''),
    folder,
    size: Number(raw.size ?? raw.fileSize ?? 0) || 0,
  };
}

/** 响应 data.cdnUrl=null 时跳过 null/"null"，只接受有效 http(s) 的 data.url。 */
export function pickMcloudDownloadUrl(payload) {
  const data = payload && typeof payload === 'object' && Object.hasOwn(payload, 'data') ? payload.data : payload;
  if (typeof data === 'string') {
    const value = data.trim();
    return /^https?:\/\//i.test(value) && value.toLowerCase() !== 'null' ? value : '';
  }
  if (!data || typeof data !== 'object') return '';
  for (const key of ['cdnUrl', 'url', 'downloadUrl', 'downloadURL', 'contentUrl', 'fileUrl', 'presignedUrl']) {
    const raw = data[key];
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value || value.toLowerCase() === 'null' || !/^https?:\/\//i.test(value)) continue;
    return value;
  }
  return '';
}

export class McloudClient {
  constructor({ fetchImpl, logger, base = MCLOUD_BASE, now = () => new Date() } = {}) {
    this.fetchImpl = typeof fetchImpl === 'function' ? fetchImpl : globalThis.fetch.bind(globalThis);
    this.logger = logger || { log: () => {} };
    this.base = base;
    this.now = now;
  }

  async post(authorization, endpoint, data = {}, { signal } = {}) {
    const auth = normalizeMcloudAuth(authorization);
    if (!auth) throw new McloudError('移动云盘未登录或授权格式无效', { auth: true });
    const body = JSON.stringify(data ?? {});
    const ts = nowStamp(this.now());
    const rand = randomHex(16);
    const headers = {
      Accept: 'application/json, text/plain, */*',
      'Content-Type': 'application/json;charset=UTF-8',
      Authorization: auth,
      'CMS-DEVICE': 'default',
      caller: 'web',
      'mcloud-channel': '1000101',
      'mcloud-client': CLIENT_ID,
      'mcloud-route': '001',
      'mcloud-sign': `${ts},${rand},${mcloudCalSign(body, ts, rand)}`,
      'mcloud-version': VERSION,
      'x-yun-api-version': 'v1',
      'x-yun-app-channel': '10000034',
      'x-yun-channel-source': '10000034',
      'x-yun-client-info': CLIENT_INFO_FULL,
      'x-yun-module-type': '100',
      'x-yun-svc-type': '1',
      'x-DeviceInfo': DEVICE_INFO,
      'x-huawei-channelSrc': '10000034',
      'x-inner-ntwk': '2',
      'x-m4c-caller': 'PC',
      'x-m4c-src': '10002',
      'x-SvcType': '1',
      'Inner-Hcy-Router-Https': '1',
      Origin: 'https://yun.139.com',
      Referer: MCLOUD_REFERER,
    };
    const timeout = AbortSignal.timeout(30000);
    let res;
    try {
      res = await this.fetchImpl(`${this.base}${endpoint}`, {
        method: 'POST',
        headers,
        body,
        redirect: 'follow',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
    } catch (err) {
      if (err && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
        throw new McloudError('移动云盘请求超时或已取消');
      }
      throw new McloudError('移动云盘网络请求失败');
    }
    let bytes;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch {
      throw new McloudError(`移动云盘响应读取失败（HTTP ${res.status}）`);
    }
    if (bytes.length > MAX_RESPONSE_BYTES) throw new McloudError('移动云盘接口响应过大');
    if (res.status === 401 || res.status === 403) {
      throw new McloudError(`移动云盘登录已失效，请重新登录（HTTP ${res.status}）`, { auth: true });
    }
    let root = null;
    try {
      root = JSON.parse(decodeBody(bytes));
    } catch {
      root = null;
    }
    if (!root) throw new McloudError(`移动云盘接口返回异常（HTTP ${res.status}）`);
    return checkRoot(root);
  }

  async validateAuth(authorization, { signal } = {}) {
    const auth = normalizeMcloudAuth(authorization);
    if (!auth) return { ok: false, error: '授权格式无效' };
    try {
      await this.listFiles(auth, '/', '', { signal });
      const phone = mcloudPhoneFromAuth(auth);
      return { ok: true, account: maskMcloudPhone(phone), owner: mcloudOwnerKey(auth) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '移动云盘授权校验失败', authRequired: isMcloudAuthError(err) };
    }
  }

  async listFiles(authorization, parentId = '/', pageCursor = '', options = {}) {
    const root = await this.post(authorization, '/file/list', {
      parentFileId: parentId ? String(parentId) : '/',
      pageInfo: { pageSize: 100, pageCursor: pageCursor || '' },
      orderBy: 'updated_at',
      orderDirection: 'DESC',
      imageThumbnailStyleList: ['Small', 'Middle', 'Big', 'Large'],
    }, options);
    const d = root.data && typeof root.data === 'object' ? root.data : {};
    let arr = Array.isArray(d.items) ? d.items : Array.isArray(root.items) ? root.items : null;
    if (!arr && d.fileListAO && Array.isArray(d.fileListAO.fileList)) arr = d.fileListAO.fileList;
    const items = [];
    for (const raw of arr || []) {
      const item = parseMcloudItem(raw);
      if (item) items.push(item);
    }
    let nextCursor = '';
    if (typeof d.nextPageCursor === 'string') nextCursor = d.nextPageCursor;
    if (!nextCursor && typeof d.nextCursor === 'string') nextCursor = d.nextCursor;
    return { items, nextCursor };
  }

  async listAllItems(authorization, parentId = '/', { maxPages = 500, signal } = {}) {
    const out = [];
    const seen = new Set();
    let cursor = '';
    for (let guard = 0; guard < maxPages; guard += 1) {
      const page = await this.listFiles(authorization, parentId, cursor, { signal });
      out.push(...page.items);
      const next = page.nextCursor || '';
      if (!next || seen.has(next)) break;
      seen.add(next);
      cursor = next;
    }
    return out;
  }

  async getDownloadUrl(authorization, fileId, options = {}) {
    const root = await this.post(authorization, '/file/getDownloadUrl', { fileId: String(fileId || '') }, options);
    const url = pickMcloudDownloadUrl(root);
    if (!url) throw new McloudError('移动云盘没有返回有效的下载地址');
    return url;
  }

  #uploadMeta(parentId, name, size, hash) {
    return {
      parentFileId: parentId || '/',
      name: name || '',
      type: 'file',
      size,
      contentHash: hash,
      contentHashAlgorithm: 'SHA256',
      contentType: 'application/octet-stream',
      parallelUpload: false,
      fileRenameMode: 'auto_rename',
      partInfos: [{ partNumber: 1, partSize: size, contentHash: hash }],
    };
  }

  #checkCreateData(root) {
    const d = root && root.data && typeof root.data === 'object' ? root.data : null;
    if (!d) throw new McloudError('移动云盘创建上传任务无数据');
    const uploadUrl = Array.isArray(d.partInfos)
      ? String((d.partInfos.find((p) => p && typeof p.uploadUrl === 'string' && p.uploadUrl) || {}).uploadUrl || '')
      : '';
    return { data: d, fileId: String(d.fileId || ''), uploadId: String(d.uploadId || ''), uploadUrl, rapid: Boolean(d.exist || d.rapidUpload) };
  }

  async #putRaw(uploadUrl, body, byteLength) {
    if (!/^https?:\/\//i.test(uploadUrl)) throw new McloudError('移动云盘上传地址无效');
    const res = await this.fetchImpl(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(byteLength) },
      body,
      duplex: body && typeof body.pipe === 'function' ? 'half' : undefined,
      signal: AbortSignal.timeout(180000),
    });
    if (!res.ok) {
      try { await res.body?.cancel?.(); } catch { /* ignore */ }
      throw new McloudError(`移动云盘上传 HTTP ${res.status}`);
    }
  }

  /** 小文件（同步名单）create → PUT → complete；返回 fileId（秒传缺 fileId 时按目录列表补查）。 */
  async uploadFile(authorization, parentId, name, bytes, { signal } = {}) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (!buf.length) throw new McloudError('上传内容为空');
    if (buf.length > MAX_SMALL_UPLOAD) throw new McloudError('名单文件过大');
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const root = await this.post(authorization, '/file/create', this.#uploadMeta(parentId, name, buf.length, hash), { signal });
    const task = this.#checkCreateData(root);
    if (task.rapid) return await this.#resolveUploadedId(authorization, task.fileId, parentId, name, buf.length, signal);
    if (!task.uploadUrl) throw new McloudError('移动云盘未返回上传地址');
    await this.#putRaw(task.uploadUrl, buf, buf.length);
    if (!task.fileId || !task.uploadId) {
      // 兜底：uploadId 可从 uploadUrl 查询串取得（Android 小上传路径）。
      try {
        const u = new URL(task.uploadUrl);
        if (!task.uploadId) task.uploadId = u.searchParams.get('uploadId') || '';
        if (!task.fileId) task.fileId = u.searchParams.get('fileId') || '';
      } catch { /* ignore */ }
    }
    if (!task.fileId || !task.uploadId) throw new McloudError('移动云盘上传任务缺少 fileId/uploadId');
    await this.post(authorization, '/file/complete', {
      contentHash: hash, contentHashAlgorithm: 'SHA256', fileId: task.fileId, uploadId: task.uploadId,
    }, { signal });
    return task.fileId;
  }

  async #resolveUploadedId(authorization, fileId, parentId, name, size, signal) {
    if (fileId) return fileId;
    const items = await this.listAllItems(authorization, parentId || '/', { signal });
    return (items.find((it) => !it.folder && it.name === name && (!size || it.size === size)) || {}).id || '';
  }

  /** 大文件：两次 64KiB 流式读（先 SHA-256，再上传），不整首进内存；仅单分片协议。 */
  async uploadLargeFile(authorization, parentId, name, filePath, { onProgress, signal } = {}) {
    const stat = await fsp.stat(filePath).catch(() => null);
    if (!stat || !stat.isFile() || stat.size <= 0) throw new McloudError('上传文件不存在或为空');
    if (stat.size > MAX_LARGE_UPLOAD) throw new McloudError('文件超过 1GB 上限');
    const hash = await new Promise((resolve, reject) => {
      const h = crypto.createHash('sha256');
      const rs = fs.createReadStream(filePath);
      rs.on('data', (chunk) => h.update(chunk));
      rs.on('error', reject);
      rs.on('end', () => resolve(h.digest('hex')));
    });
    if (signal?.aborted) throw new McloudError('上传已取消');
    const root = await this.post(authorization, '/file/create', this.#uploadMeta(parentId, name, stat.size, hash), { signal });
    const task = this.#checkCreateData(root);
    if (task.rapid) return await this.#resolveUploadedId(authorization, task.fileId, parentId, name, stat.size, signal);
    if (!task.uploadUrl || !task.uploadId) throw new McloudError('移动云盘上传任务缺少上传地址或 uploadId');
    if (!/^https?:\/\//i.test(task.uploadUrl)) throw new McloudError('移动云盘上传地址无效');
    let sent = 0;
    let last = 0;
    const source = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
    // 用 Transform 计数并让背压自然传递。
    const { Transform } = await import('node:stream');
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        sent += chunk.length;
        const now = Date.now();
        if (onProgress && (now - last >= 300 || sent === stat.size)) {
          last = now;
          try { onProgress(sent, stat.size); } catch { /* ignore */ }
        }
        cb(null, chunk);
      },
    });
    source.on('error', (err) => meter.destroy(err));
    source.pipe(meter);
    await this.#putRaw(task.uploadUrl, Readable.toWeb(meter), stat.size);
    if (sent !== stat.size) throw new McloudError('移动云盘上传字节数不完整');
    await this.post(authorization, '/file/complete', {
      contentHash: hash, contentHashAlgorithm: 'SHA256', fileId: task.fileId, uploadId: task.uploadId,
    }, { signal });
    return task.fileId;
  }

  async listAllItemsSafe(authorization, parentId = '/', options = {}) {
    return this.listAllItems(authorization, parentId, options);
  }

  async ensureFolder(authorization, parentId, name, { signal } = {}) {
    const parent = parentId || '/';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const items = await this.listAllItems(authorization, parent, { signal });
      const found = items.find((it) => it.folder && it.name === name && it.id);
      if (found) return found.id;
      if (attempt === 0) {
        await this.post(authorization, '/file/create', {
          parentFileId: parent, name, description: '', type: 'folder', fileRenameMode: 'force_rename',
        }, { signal });
      }
    }
    throw new McloudError(`移动云盘创建/定位目录失败：${name}`);
  }

  async ensureMusicFolder(authorization, options = {}) {
    return this.ensureFolder(authorization, '/', MUSIC_FOLDER, options);
  }

  async renameFile(authorization, fileId, newName, options = {}) {
    await this.post(authorization, '/file/update', { fileId: String(fileId || ''), fileName: String(newName || '') }, options);
  }

  async moveFiles(authorization, fileIds, toParentId, options = {}) {
    const ids = (fileIds || []).map(String).filter(Boolean);
    if (!ids.length) return;
    await this.post(authorization, '/file/batchMove', { fileIds: ids, toParentFileId: toParentId }, options);
  }

  async deleteFiles(authorization, fileIds, options = {}) {
    const ids = (fileIds || []).map(String).filter(Boolean);
    if (!ids.length) return;
    await this.post(authorization, '/file/batchDelete', { fileIds: ids }, options);
  }

  async downloadBuffer(url, { referer = MCLOUD_REFERER, maxBytes = 10 * 1024 * 1024, headers = {}, signal } = {}) {
    if (!/^https?:\/\//i.test(String(url || ''))) throw new McloudError('下载地址无效');
    const res = await this.fetchImpl(url, {
      method: 'GET', redirect: 'follow',
      headers: { 'User-Agent': MCLOUD_UA, Accept: '*/*', ...(referer ? { Referer: referer } : {}), ...headers },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
    });
    if (!res.ok) {
      try { await res.body?.cancel?.(); } catch { /* ignore */ }
      throw new McloudError(`移动云盘下载 HTTP ${res.status}`);
    }
    const reader = res.body?.getReader?.();
    if (!reader) return Buffer.from(await res.arrayBuffer());
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new McloudError('移动云盘下载内容超过大小上限');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
}

export { MUSIC_FOLDER as MCLOUD_MUSIC_FOLDER };
