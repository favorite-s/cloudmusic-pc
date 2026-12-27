/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import http from 'node:http';
import fs from 'node:fs';
import { extOf } from '../shared/naming.js';
import { pumpRange } from './range-source.js';

const MIME_BY_EXT = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  wma: 'audio/x-ms-wma',
  ape: 'audio/ape',
};

const PLACEHOLDER_GRADIENTS = [
  ['#2D6CDF', '#1DB954'],
  ['#4B6CB7', '#182848'],
  ['#834D9B', '#D04ED6'],
  ['#FF512F', '#DD2476'],
  ['#0A84FF', '#5E5CE6'],
  ['#FF9500', '#FF3B30'],
  ['#11998E', '#38EF7D'],
  ['#EE0979', '#FF6A00'],
];

function musicForType(name) {
  return MIME_BY_EXT[extOf(name)] || 'application/octet-stream';
}

function hashString(value) {
  let h = 2166136261;
  const text = String(value || '');
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function placeholderSvg(id) {
  const colors = PLACEHOLDER_GRADIENTS[hashString(id) % PLACEHOLDER_GRADIENTS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${colors[0]}"/>
      <stop offset="1" stop-color="${colors[1]}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="64" fill="url(#g)"/>
  <g transform="translate(66 66) scale(3.52)" fill="#ffffff" fill-opacity=".88">
    <path d="M66,26 L46,30 L46,62 C43.6,61 40.6,61 37.6,61.8 C32.6,63.2 29,66.8 29,70.8 C29,74.8 32.6,77.2 37.6,75.8 C42.6,74.4 46,69.8 46,65.8 L46,44 L66,40 L66,58 C63.6,57 60.6,57 57.6,57.8 C52.6,59.2 49,62.8 49,66.8 C49,70.8 52.6,73.2 57.6,71.8 C62.6,70.4 66,65.8 66,61.8 Z"/>
  </g>
</svg>`;
}

function sniffImage(buf) {
  if (!buf || buf.length < 12) return 'image/jpeg';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (buf.subarray(4, 12).toString('ascii').includes('ftypavif')) return 'image/avif';
  return 'image/jpeg';
}

function parseRange(header, total) {
  if (!header) return { start: 0, end: total - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!match || (match[1] === '' && match[2] === '')) return null;
  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number.parseInt(match[2], 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = Number.parseInt(match[1], 10);
    end = match[2] === '' ? total - 1 : Math.min(Number.parseInt(match[2], 10), total - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) return null;
  return { start, end, partial: true };
}

function baseHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges, Content-Type',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Cross-Origin-Resource-Policy': 'cross-origin',
    ...extra,
  };
}

function writeChunk(res, chunk, signal) {
  return new Promise((resolve, reject) => {
    if (res.destroyed || signal.aborted) {
      const err = new Error('客户端已断开');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const onAbort = () => {
      const err = new Error('客户端已断开');
      err.name = 'AbortError';
      reject(err);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    res.write(chunk, (err) => {
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    });
  });
}

/**
 * 本地媒体服务：浏览器播放器只访问 127.0.0.1 的随机端口。
 * 远程音频由这里并行 Range 拉取再按顺序吐给播放器，既避开 CDN 单连接限速，
 * 又不会把云盘 Cookie 暴露给渲染进程。
 */
export class MediaServer {
  constructor({ store, cloud, metadata, downloads, online, logger }) {
    this.store = store;
    this.cloud = cloud;
    this.metadata = metadata;
    this.downloads = downloads;
    this.online = online || null;
    this.logger = logger;
    this.server = null;
    this.baseUrl = '';
  }

  async start() {
    this.server = http.createServer((req, res) => {
      this.#handle(req, res).catch((err) => {
        this.logger.log(`media server error ${err && err.message}`);
        if (!res.headersSent) {
          res.writeHead(500, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
          res.end(JSON.stringify({ error: 'internal error' }));
        } else {
          res.destroy();
        }
      });
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    const address = this.server.address();
    this.baseUrl = `http://127.0.0.1:${address.port}`;
    this.logger.log(`media server listening ${this.baseUrl}`);
    return this.baseUrl;
  }

  stop() {
    try {
      this.server?.close();
    } catch {
      /* ignore */
    }
  }

  async #handle(req, res) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, baseHeaders());
      res.end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, baseHeaders({ Allow: 'GET, HEAD, OPTIONS' }));
      res.end();
      return;
    }
    let url;
    try {
      url = new URL(req.url, 'http://127.0.0.1');
    } catch {
      res.writeHead(400, baseHeaders());
      res.end();
      return;
    }
    if (url.pathname === '/health') {
      res.writeHead(200, baseHeaders({ 'Content-Type': 'text/plain' }));
      res.end('ok');
      return;
    }
    const streamMatch = /^\/stream\/([^/]+)$/.exec(url.pathname);
    if (streamMatch) {
      await this.#handleStream(req, res, decodeURIComponent(streamMatch[1]));
      return;
    }
    const coverMatch = /^\/cover\/([^/]+)$/.exec(url.pathname);
    if (coverMatch) {
      await this.#handleCover(req, res, decodeURIComponent(coverMatch[1]));
      return;
    }
    res.writeHead(404, baseHeaders({ 'Content-Type': 'text/plain' }));
    res.end('not found');
  }

  async #handleStream(req, res, id) {
    const song = this.store.getSong(id);
    if (!song) {
      res.writeHead(404, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
      res.end(JSON.stringify({ error: 'song not found' }));
      return;
    }
    this.logger.verbose(`stream req id=${id} range=${req.headers.range || '-'}`);
    let local = null;
    try {
      local =
        this.downloads.getDownloadedFile(song) ||
        this.store.findAutoAudio(song) ||
        this.store.getLocalMusicFile?.(song.id) ||
        this.online?.getPreviewFile?.(song.id);
    } catch {
      local = null;
    }
    let total = Number(song.size) || 0;
    if (local) {
      try {
        total = fs.statSync(local).size;
      } catch {
        local = null;
      }
    }
    if (!total) {
      res.writeHead(404, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
      res.end(JSON.stringify({ error: 'empty file' }));
      return;
    }
    const range = parseRange(req.headers.range, total);
    if (!range) {
      res.writeHead(416, baseHeaders({ 'Content-Range': `bytes */${total}` }));
      res.end();
      return;
    }
    const headers = baseHeaders({
      'Content-Type': musicForType(song.name),
      'Accept-Ranges': 'bytes',
      'Content-Length': String(range.end - range.start + 1),
      ...(range.partial
        ? { 'Content-Range': `bytes ${range.start}-${range.end}/${total}` }
        : {}),
      'Cache-Control': 'no-store',
    });
    if (req.method === 'HEAD') {
      res.writeHead(range.partial ? 206 : 200, headers);
      res.end();
      return;
    }
    if (local) {
      res.writeHead(range.partial ? 206 : 200, headers);
      const readStream = fs.createReadStream(local, { start: range.start, end: range.end });
      readStream.on('error', (err) => {
        this.logger.log(`local stream fail ${song.name} ${err.message}`);
        res.destroy(err);
      });
      res.on('close', () => readStream.destroy());
      readStream.pipe(res);
      return;
    }

    // 在线试听：还没完整落盘时，直接 Range 代理远端直链，边播边缓存（首次起播不再等整首下载）。
    let previewInfo = null;
    try {
      previewInfo = this.online?.getPreviewStreamInfo?.(song.id) || null;
      if (previewInfo && previewInfo.url) {
        await this.#proxyPreviewStream(req, res, range, headers, previewInfo);
        return;
      }
    } catch (err) {
      this.logger.log(`online preview stream lookup fail ${err && err.message ? err.message : err}`);
    }
    // local:online: 只是试听会话 ID，绝不是云盘 fileId。没有可用的在线流时直接报错，
    // 绝不落入下面的云盘 resolveSong（否则切换移动云盘后会把试听 id 当移动文件去取链）。
    if (song.online || String(song.id).startsWith('local:online:')) {
      this.logger.log(`online preview stream unavailable id=${song.id}`);
      if (!res.headersSent) {
        res.writeHead(503, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
        res.end(JSON.stringify({ error: '在线试听地址暂不可用，请重新取链' }));
      }
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    let started = false;
    try {
      const url = await this.cloud.resolveSong(song.id, { force: false });
      const cookie = await this.cloud.getCookieHeader();
      if (controller.signal.aborted) return;
      res.writeHead(range.partial ? 206 : 200, headers);
      res.flushHeaders();
      started = true;
      await pumpRange({
        cloud: this.cloud,
        songId: song.id,
        url,
        cookie,
        totalSize: total,
        start: range.start,
        end: range.end,
        purpose: 'stream',
        // 单连接会被 CDN 的 x-obs-traffic-limit 限速（约 50KB/s）；FLAC 平均要 110–120KB/s，
        // 403 抖动时 4 路并发只剩约 95KB/s 会断流。提到 6 路留出读前缓冲余量。
        concurrency: 6,
        logger: this.logger,
        signal: controller.signal,
        onChunk: async (chunk) => {
          await writeChunk(res, chunk, controller.signal);
        },
      });
      if (!res.destroyed) res.end();
    } catch (err) {
      if (controller.signal.aborted || (err && err.name === 'AbortError')) return;
      this.logger.log(`stream fail ${song.name} ${err && err.message}`);
      if (!started && !res.headersSent) {
        res.writeHead(502, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
        res.end(JSON.stringify({ error: err && err.message ? err.message : 'stream failed' }));
      } else if (!res.destroyed) {
        res.destroy(err);
      }
    }
  }

  async #proxyPreviewStream(req, res, range, headers, info) {
    if (req.method === 'HEAD') {
      res.writeHead(range.partial ? 206 : 200, headers);
      res.end();
      return;
    }
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    let started = false;
    try {
      const remote = await fetch(info.url, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/122.0.0.0 Safari/537.36',
          Accept: '*/*',
          Range: `bytes=${range.start}-${range.end}`,
          ...(info.referer ? { Referer: info.referer } : {}),
        },
        signal: controller.signal,
      });
      if (remote.status !== 206 && !(remote.status === 200 && !range.partial)) {
        try {
          await remote.body?.cancel?.();
        } catch {
          /* ignore */
        }
        throw new Error(`远端 HTTP ${remote.status}`);
      }
      if (!remote.body) throw new Error('远端响应为空');
      res.writeHead(range.partial ? 206 : 200, headers);
      res.flushHeaders();
      started = true;
      for await (const chunk of remote.body) {
        if (res.destroyed || controller.signal.aborted) break;
        if (!res.write(chunk)) await new Promise((resolve) => res.once('drain', resolve));
      }
      if (!res.destroyed) res.end();
    } catch (err) {
      if (controller.signal.aborted) return;
      this.logger.log(`online preview proxy fail ${err && err.message ? err.message : err}`);
      if (!started) {
        if (!res.headersSent) {
          res.writeHead(502, baseHeaders({ 'Content-Type': 'application/json; charset=utf-8' }));
          res.end(JSON.stringify({ error: err && err.message ? err.message : 'online preview stream failed' }));
        }
      } else if (!res.destroyed) {
        res.destroy(err);
      }
    }
  }

  async #handleCover(req, res, id) {
    const song = this.store.getSong(id);
    if (!song) {
      res.writeHead(404, baseHeaders({ 'Content-Type': 'text/plain' }));
      res.end('not found');
      return;
    }
    const file = this.metadata.getCoverFile(song);
    if (file) {
      try {
        const bytes = fs.readFileSync(file);
        res.writeHead(200, baseHeaders({
          'Content-Type': sniffImage(bytes),
          'Content-Length': String(bytes.length),
          // 封面已有独立的 data/cover 文件缓存；不要让 Chromium HTTP 缓存再存一份全尺寸封面
          // （否则“网页缓存”会随封面浏览涨到几百 MB）。音频流同样已是 no-store。
          'Cache-Control': 'no-store',
        }));
        if (req.method === 'HEAD') res.end();
        else res.end(bytes);
        return;
      } catch {
        /* fall through to placeholder */
      }
    }
    // 在线试听歌曲没有账号封面缓存：用搜索结果里的远程封面地址，由主进程代取并缓存在本机。
    if (song.onlineCoverUrl) {
      try {
        const bytes = await this.online?.fetchCover?.(song.onlineCoverUrl);
        if (bytes && bytes.length > 0) {
          res.writeHead(200, baseHeaders({
            'Content-Type': sniffImage(bytes),
            'Content-Length': String(bytes.length),
            'Cache-Control': 'no-store',
          }));
          if (req.method === 'HEAD') res.end();
          else res.end(bytes);
          return;
        }
      } catch {
        /* fall through to placeholder */
      }
    }
    // 不等待网络：先给占位图，封面下载完成后主进程会通知界面刷新。否则滚动列表时
    // 每个封面请求背后都压一串网易云搜索，会拖慢照片墙。
    this.metadata.enqueueCoverPrefetch([song]);
    const svg = placeholderSvg(song.id);
    const bytes = Buffer.from(svg, 'utf8');
    res.writeHead(200, baseHeaders({
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Content-Length': String(bytes.length),
      'Cache-Control': 'no-store',
    }));
    if (req.method === 'HEAD') res.end();
    else res.end(bytes);
  }
}
