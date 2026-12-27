/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 在线搜索结果上传到用户自己的天翼云盘 /云盘音乐。
 * 流程与 Android 9.18.0 的 OnlineUploader / CloudDrive 一致：
 *   下载校验 → 大小写不敏感唯一名 → PC 会话签名 createUploadFile → PUT → commit → 返回 fileId。
 * 只新建文件，绝不覆盖已有同名文件；不删除、不移动云盘里的任何旧文件。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { Readable, Transform } from 'node:stream';

const CLOUD = 'https://cloud.189.cn';
const API = 'https://api.cloud.189.cn';
const CLIENT = 'clientType=TELEMAC&version=1.0.0&channelId=web_cloud.189.cn';
const MUSIC_FOLDER_NAME = '云盘音乐';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

function httpDate() {
  return new Date().toUTCString();
}

function safeJson(text) {
  try {
    // 天翼云盘的文件 / 上传任务 id 是 19 位整数，超过 JS 安全整数；先给 16 位以上的裸整数加引号，
    // 否则 JSON.parse 会把 uploadFileId 末几位舍入，commit 报 uploadFileId belonging to operId。
    return JSON.parse(String(text || '').replace(/"([A-Za-z0-9_]+)":(\d{16,})/g, '"$1":"$2"'));
  } catch {
    return null;
  }
}

function appendClient(url) {
  return `${url}${url.includes('?') ? '&' : '?'}${CLIENT}`;
}

function fieldOf(item, ...names) {
  for (const name of names) {
    if (item && item[name] != null && item[name] !== '') return item[name];
  }
  return '';
}

function entryOf(item, folder) {
  const id = fieldOf(item, 'id', 'fileId', 'folderId');
  const name = fieldOf(item, 'name', 'fileName');
  return {
    id: id == null ? '' : String(id),
    name: name == null ? '' : String(name),
    size: Number(fieldOf(item, 'size')) || 0,
    folder,
  };
}

function normalizeExt(ext) {
  let value = String(ext || '')
    .toLowerCase()
    .replace(/^\./, '')
    .trim();
  if (value === 'mpeg') value = 'mp3';
  if (value === 'aiff') value = 'aif';
  return /^[a-z0-9]{2,5}$/.test(value) ? value : '';
}

export function extOfResolved(resolved) {
  const fromFormat = normalizeExt(resolved && resolved.format);
  if (fromFormat) return fromFormat;
  try {
    const path = new URL(resolved && resolved.url).pathname;
    const dot = path.lastIndexOf('.');
    if (dot > 0) {
      const ext = normalizeExt(path.slice(dot + 1));
      if (ext) return ext;
    }
  } catch {
    /* ignore */
  }
  return (Number(resolved && resolved.bitrate) || 0) > 320 ? 'flac' : 'mp3';
}

/** 与 Android OnlineUploader.buildFileName 一致：`歌手 - 歌名.ext`，清理 Windows 非法字符。 */
export function buildUploadFileName(track, ext) {
  const artist = track && track.artist != null ? String(track.artist).trim() : '';
  const name = track && track.name != null ? String(track.name).trim() || '未知歌曲' : '未知歌曲';
  const base = artist ? `${artist} - ${name}` : name;
  let cleaned = '';
  for (const ch of base) {
    const code = ch.codePointAt(0);
    if (code < 32 || '<>:"/\\|?*'.includes(ch)) cleaned += ' ';
    else cleaned += ch;
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '').trim();
  if (!cleaned) cleaned = '未知歌曲';
  if (cleaned.length > 120) cleaned = cleaned.slice(0, 120).trim();
  const suffix = normalizeExt(ext) || 'mp3';
  return `${cleaned}.${suffix}`;
}

/** 大小写不敏感唯一文件名；同名自动另存 (2)、(3)…，绝不覆盖。 */
export function uniqueFileName(original, taken) {
  const names = new Set();
  for (const value of taken || []) names.add(String(value || '').toLowerCase());
  if (!names.has(original.toLowerCase())) return original;
  const dot = original.lastIndexOf('.');
  let stem = original;
  let ext = '';
  if (dot > 0 && dot < original.length - 1) {
    stem = original.slice(0, dot);
    ext = original.slice(dot);
  }
  for (let i = 2; i < 10000; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

/** 下载内容头校验：至少像音频，避免把网页/错误 JSON 上传到云盘。 */
export function validateAudioHeader(head, ext) {
  const h = Buffer.isBuffer(head) ? head : Buffer.from(head || []);
  const e = normalizeExt(ext);
  if (h.length < 4) return false;
  const ascii = (start, text) =>
    h.length >= start + text.length && h.subarray(start, start + text.length).toString('latin1') === text;
  switch (e) {
    case 'flac':
      return ascii(0, 'fLaC') || ascii(0, 'ID3');
    case 'mp3':
      return ascii(0, 'ID3') || (h[0] === 0xff && (h[1] & 0xe0) === 0xe0);
    case 'm4a':
    case 'mp4':
      return h.length >= 8 && ascii(4, 'ftyp');
    case 'wav':
      return ascii(0, 'RIFF');
    case 'ape':
      return ascii(0, 'MAC ');
    case 'ogg':
    case 'opus':
      return ascii(0, 'OggS');
    case 'aif':
      return ascii(0, 'FORM');
    default:
      return true;
  }
}

export function md5File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').toUpperCase()));
  });
}

function pcSign(session, operate, url, date) {
  const path = new URL(url).pathname;
  const text = `SessionKey=${session.key}&Operate=${operate}&RequestURI=${path}&Date=${date}`;
  return crypto.createHmac('sha1', Buffer.from(session.secret, 'utf8')).update(text, 'utf8').digest('hex').toUpperCase();
}

/**
 * 只读/上传云盘文件的最小封装；复用 PC 已登录的 Electron session Cookie。
 * 不读取/修改共享收藏名单；不会删除或覆盖云盘文件。
 */
export class CloudUploader {
  constructor({ cloud, logger }) {
    this.cloud = cloud;
    this.logger = logger || { log: () => {} };
    this.session = null;
    this.folder = null;
    this.folderCookie = '';
  }

  invalidateSession() {
    this.session = null;
  }

  /**
   * PC 签名接口请求：真实会话下不带网页 Cookie（与 Android CloudDrive.pcPost 一致，避免
   * Web 会话用户与 PC sessionKey 的 operId 混用导致 commit 报 uploadFileId belonging to operId）。
   * 单元测试的 fake cloud 没有 session.cookies，则退回可注入的 cloud.request。
   */
  async requestPc(url, { method = 'POST', headers = {}, body, timeoutMs = 30000 } = {}) {
    if (this.cloud.session && typeof this.cloud.session.cookies?.get === 'function') {
      const res = await fetch(url, {
        method,
        headers: { 'User-Agent': DESKTOP_UA, ...headers },
        ...(body === undefined ? {} : { body }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      return { res, text: await res.text() };
    }
    return this.cloud.request(url, { method, headers, body, timeoutMs });
  }

  /**
   * PC 会话兑换需要 189 系全部 Cookie（尤其 e.189.cn 的 SSO；Android 的 pcCookie 同样合并 cloud/e 域）。
   * 只用于 unifyLoginForPC / getSessionForPC；普通云盘 API 仍使用 CloudClient 自己的 Cookie 白名单。
   */
  async getPcCookieHeader() {
    try {
      const ses = this.cloud.session;
      if (ses && typeof ses.cookies?.get === 'function') {
        const all = await ses.cookies.get({});
        const pairs = new Map();
        for (const cookie of Array.isArray(all) ? all : []) {
          const domain = String(cookie.domain || '').toLowerCase();
          if (!/(^|\.)189\.cn$/.test(domain)) continue;
          if (!cookie.name || cookie.value == null) continue;
          pairs.set(cookie.name, cookie.value);
        }
        if (pairs.size > 0) {
          return [...pairs].map(([name, value]) => `${name}=${value}`).join('; ');
        }
      }
    } catch {
      /* fall through to cloud cookie */
    }
    try {
      return await this.cloud.getCookieHeader();
    } catch {
      return '';
    }
  }

  async getPcSession() {
    const cookie = await this.getPcCookieHeader();
    if (!cookie) throw new Error('云盘登录已失效，请重新登录');
    if (this.session && this.session.cookie === cookie) return this.session;
    const ret = 'https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html';
    const entry =
      'https://cloud.189.cn/unifyLoginForPC.action?appId=8025431004&clientType=10020' +
      `&returnURL=${encodeURIComponent(ret)}&timeStamp=${Date.now()}`;
    // 真实 Electron 会话：手动逐跳跟随 302 并在每一跳带全 189 Cookie。
    // 不能交给 fetch 自动 follow（跨域重定向可能丢手动 Cookie；Node fetch 不共享浏览器 Cookie Jar）。
    if (this.cloud.session && typeof this.cloud.session.cookies?.get === 'function') {
      const jar = new Map();
      for (const part of cookie.split(';')) {
        const at = part.indexOf('=');
        if (at > 0) jar.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
      }
      const cookieOfJar = () => [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
      let url = entry;
      let lastResponse = null;
      for (let hop = 0; hop < 12; hop += 1) {
        const response = await fetch(url, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': DESKTOP_UA,
            Cookie: cookieOfJar(),
            Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
          },
          signal: AbortSignal.timeout(30000),
        });
        lastResponse = response;
        try {
          const setCookies =
            typeof response.headers.getSetCookie === 'function'
              ? response.headers.getSetCookie()
              : [response.headers.get('set-cookie') || ''];
          for (const raw of setCookies) {
            const first = String(raw || '').split(';')[0];
            const at = first.indexOf('=');
            if (at > 0) jar.set(first.slice(0, at).trim(), first.slice(at + 1).trim());
          }
        } catch {
          /* ignore set-cookie parse errors */
        }
        const location = response.headers.get('location') || '';
        if (location && response.status >= 300 && response.status < 400) {
          url = new URL(location, url).toString();
          continue;
        }
        break;
      }
      if (!lastResponse) throw new Error('云盘网页登录状态无法换取 PC 会话，请重新登录');
      const finalUrl = url;
      if (!finalUrl.includes('paras=') || !finalUrl.includes('loginErrorPc')) {
        throw new Error('云盘网页登录状态无法换取 PC 会话，请重新登录');
      }
      const su =
        'https://api.cloud.189.cn/getSessionForPC.action?clientType=TELEMAC&version=1.0.0' +
        `&channelId=web_cloud.189.cn&redirectURL=${encodeURIComponent(finalUrl)}`;
      const sessionResponse = await fetch(su, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': DESKTOP_UA,
          Cookie: cookieOfJar(),
          Accept: 'application/json;charset=UTF-8',
        },
        signal: AbortSignal.timeout(30000),
      });
      if (sessionResponse.status !== 200) throw new Error(`PC 会话接口 HTTP ${sessionResponse.status}`);
      const sessionText = await sessionResponse.text();
      const j = safeJson(sessionText) || {};
      if (!j.sessionKey || !j.sessionSecret) throw new Error(j.res_message || '获取 PC 会话失败');
      this.session = { cookie, key: String(j.sessionKey), secret: String(j.sessionSecret) };
      this.logger.log('online upload pc session ready');
      return this.session;
    }
    let r = await this.cloud.request(entry, {
      timeoutMs: 30000,
      headers: { Cookie: cookie, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
    });
    const finalUrl = (r.res && r.res.url) || '';
    if (!finalUrl.includes('paras=') || !finalUrl.includes('loginErrorPc')) {
      throw new Error('云盘网页登录状态无法换取 PC 会话，请重新登录');
    }
    const su =
      'https://api.cloud.189.cn/getSessionForPC.action?clientType=TELEMAC&version=1.0.0' +
      `&channelId=web_cloud.189.cn&redirectURL=${encodeURIComponent(finalUrl)}`;
    r = await this.cloud.request(su, {
      timeoutMs: 30000,
      // 需要携带全部 PC Cookie（尤其 e.189.cn 的 SSO）；CloudClient 默认只带 cloud.189.cn。
      headers: { Cookie: cookie, Accept: 'application/json;charset=UTF-8' },
    });
    if (r.res.status !== 200) throw new Error(`PC 会话接口 HTTP ${r.res.status}`);
    const j = safeJson(r.text) || {};
    if (!j.sessionKey || !j.sessionSecret) {
      throw new Error(j.res_message || '获取 PC 会话失败');
    }
    this.session = { cookie, key: String(j.sessionKey), secret: String(j.sessionSecret) };
    this.logger.log('online upload pc session ready');
    return this.session;
  }

  async pcPost(pathName, query, form) {
    const session = await this.getPcSession();
    const date = httpDate();
    const sig = pcSign(session, 'POST', `${API}${pathName}`, date);
    let url = `${API}${pathName}?${CLIENT}`;
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        url += `&${encodeURIComponent(key)}=${encodeURIComponent(value == null ? '' : value)}`;
      }
    }
    const headers = {
      SessionKey: session.key,
      'Sign-Type': '1',
      Signature: sig,
      Date: date,
      'X-Request-ID': crypto.randomUUID(),
      Accept: 'application/json;charset=UTF-8',
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
    };
    const body = form ? new URLSearchParams(form).toString() : '';
    const r = await this.requestPc(url, { method: 'POST', headers, body, timeoutMs: 30000 });
    const j = safeJson(r.text);
    if (r.res.status !== 200) {
      const detail = j ? `${j.res_code || ''} ${j.res_message || ''}`.trim() : '';
      if (r.res.status === 401 || r.res.status === 403 || /session/i.test(detail)) this.invalidateSession();
      throw new Error(`PC 接口 HTTP ${r.res.status}${detail ? `：${detail}` : ''}`);
    }
    if (!j) throw new Error('PC 接口返回异常');
    const rc = String(j.res_code);
    if (rc !== '0') {
      const msg = j.res_message || '';
      const codeText = j.res_code == null ? '' : String(j.res_code);
      if (/session/i.test(msg) || ['InvalidSessionKey', 'NotLogin', 'TokenExpired'].includes(codeText)) {
        this.invalidateSession();
      }
      throw new Error(`${msg || 'PC 接口失败'}${codeText ? ` (${codeText})` : ''}`);
    }
    return j;
  }

  async listFolderAll(folderId) {
    const out = [];
    let total = -1;
    for (let page = 1; page <= 200; page += 1) {
      const data = await this.cloud.listFolder(folderId, page);
      const folders = Array.isArray(data.folders) ? data.folders : [];
      const files = Array.isArray(data.files) ? data.files : [];
      for (const folder of folders) {
        const entry = entryOf(folder, true);
        if (entry.id && entry.name) out.push(entry);
      }
      for (const file of files) {
        const entry = entryOf(file, false);
        if (entry.id && entry.name) out.push(entry);
      }
      if (total < 0) total = Number.isFinite(Number(data.count)) ? Number(data.count) : -1;
      const len = folders.length + files.length;
      if (len === 0) break;
      if (total >= 0 ? page * 60 >= total : len < 60) break;
    }
    return out;
  }

  async ensureMusicFolder() {
    const cookie = await this.cloud.getCookieHeader();
    if (this.folder && this.folderCookie === cookie) return this.folder;
    const root = await this.listFolderAll('-11');
    let found = root.find((entry) => entry.folder && entry.name === MUSIC_FOLDER_NAME);
    if (!found) {
      const url = `${CLOUD}/v2/createFolder.action?parentId=-11&fileName=${encodeURIComponent(MUSIC_FOLDER_NAME)}`;
      const r = await this.cloud.request(url, { timeoutMs: 30000 });
      if (r.res.status !== 200) throw new Error(`创建 /云盘音乐 文件夹 HTTP ${r.res.status}`);
      const j = safeJson(r.text) || {};
      const id = j.fileId || j.id;
      if (!id) throw new Error(j.res_message || j.msg || '创建 /云盘音乐 文件夹失败');
      found = { id: String(id), name: MUSIC_FOLDER_NAME, size: 0, folder: true };
      this.logger.log('online upload created music folder');
    }
    this.folder = found.id;
    this.folderCookie = cookie;
    return this.folder;
  }

  async putUploadFile(session, url, uploadId, filePath, size, onProgress) {
    const date = httpDate();
    const sig = pcSign(session, 'PUT', url, date);
    // 与已验证的 cloud189-mcp / Python 参考一致：fetch 流式 PUT，不手写 Content-Length（由运行时 chunked）。
    let sent = 0;
    let lastNotify = 0;
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        sent += chunk.length;
        const now = Date.now();
        if (now - lastNotify >= 400 || sent >= size) {
          lastNotify = now;
          try {
            onProgress(Math.min(100, Math.floor((sent * 100) / Math.max(1, size))), sent, size);
          } catch {
            /* ignore */
          }
        }
        callback(null, chunk);
      },
    });
    const body = Readable.toWeb(fs.createReadStream(filePath).pipe(counter));
    let res;
    try {
      res = await fetch(url, {
        method: 'PUT',
        headers: {
          'User-Agent': DESKTOP_UA,
          SessionKey: session.key,
          Date: date,
          Signature: sig,
          'Edrive-UploadFileId': uploadId,
          Accept: 'application/json;charset=UTF-8',
          'Content-Type': 'application/octet-stream',
          'Edrive-UploadFileRange': `0-${size}`,
          ResumePolicy: '1',
        },
        body,
        duplex: 'half',
        signal: AbortSignal.timeout(120000),
      });
    } catch (err) {
      throw new Error(`上传中断：${err && err.message ? err.message : err}`);
    }
    const text = await res.text();
    if (res.status !== 200) {
      this.invalidateSession();
      throw new Error(`上传文件 HTTP ${res.status}${text ? `：${text.slice(0, 120)}` : ''}`);
    }
    if (/error/i.test(text) && !text.includes('UploadFileCompeletedError')) {
      this.invalidateSession();
      throw new Error(`上传返回错误：${text.slice(0, 120)}`);
    }
  }

  /** 上传本地临时文件到指定目录；返回云端 fileId（可能为空字符串，由调用方列目录确认）。 */
  async uploadFile(filePath, fileName, folderId, onProgress = () => {}) {
    if (!filePath || !fs.existsSync(filePath)) throw new Error('本地临时文件不存在');
    const size = fs.statSync(filePath).size;
    if (size <= 0) throw new Error('本地临时文件为空');
    const session = await this.getPcSession();
    try { onProgress(0, '计算文件校验值…'); } catch { /* ignore */ }
    const md5 = await md5File(filePath);
    const init = await this.pcPost('/createUploadFile.action', null, {
      parentFolderId: folderId,
      baseFileId: '',
      fileName,
      size: String(size),
      md5,
      lastWrite: '',
      localPath: filePath,
      opertype: '1',
      flag: '1',
      resumePolicy: '1',
      isLog: '0',
    });
    const uploadId = init.uploadFileId;
    if (!uploadId) throw new Error('创建上传任务失败');
    try {
      const commitProbe = new URL(String(init.fileCommitUrl || 'https://invalid.local/'));
      this.logger.log(
        `online upload init uploadId=${String(uploadId)} len=${String(uploadId).length} type=${typeof init.uploadFileId} dataExists=${init.fileDataExists} commitHost=${commitProbe.host} commitPath=${commitProbe.pathname} queryKeys=${[...commitProbe.searchParams.keys()].join(',')}`,
      );
    } catch {
      /* ignore diagnostic log */
    }
    const dataExists = Number(init.fileDataExists) === 1;
    if (!dataExists) {
      const uploadUrl = init.fileUploadUrl;
      if (!uploadUrl) throw new Error('上传接口没有返回上传地址');
      try { onProgress(0, '上传中…'); } catch { /* ignore */ }
      await this.putUploadFile(session, appendClient(uploadUrl), uploadId, filePath, size, (percent, sent, total) => {
        try {
          onProgress(percent, `正在上传 ${percent}%（${Math.round(sent / 1024 / 1024)} / ${Math.round(total / 1024 / 1024)} MB）`);
        } catch {
          /* ignore */
        }
      });
      // 给服务端一点落盘时间；部分上传网关刚 PUT 完立刻 commit 会偶发认不到 upload 任务。
      await new Promise((resolve) => setTimeout(resolve, 180));
    }
    const commitUrl = init.fileCommitUrl;
    if (!commitUrl) throw new Error('上传接口没有返回提交地址');
    const cu = appendClient(commitUrl);
    const date = httpDate();
    const sig = pcSign(session, 'POST', cu, date);
    const headers = {
      SessionKey: session.key,
      Date: date,
      Signature: sig,
      Accept: 'application/json;charset=UTF-8',
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    const body = new URLSearchParams({
      uploadFileId: uploadId,
      opertype: '1',
      isLog: '0',
      ResumePolicy: '1',
    }).toString();
    try { onProgress(100, '提交上传…'); } catch { /* ignore */ }
    const r = await this.requestPc(cu, { method: 'POST', headers, body, timeoutMs: 60000 });
    if (r.res.status !== 200) {
      if (r.res.status === 401 || r.res.status === 403) this.invalidateSession();
      throw new Error(`提交上传 HTTP ${r.res.status}${r.text ? `：${String(r.text).slice(0, 180)}` : ''}`);
    }
    const m = /<id>\s*(-?\d+)\s*<\/id>/.exec(r.text);
    if (m) return m[1];
    const j = safeJson(r.text);
    if (j && (j.fileId || j.id)) return String(j.fileId || j.id);
    return '';
  }
}
