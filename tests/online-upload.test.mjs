import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  CloudUploader,
  buildUploadFileName,
  extOfResolved,
  uniqueFileName,
  validateAudioHeader,
} from '../electron/onlineUploader.js';
import { Store } from '../electron/store.js';
import { OnlineService } from '../electron/onlineService.js';

test('在线文件名：清理非法字符、限制长度，重名大小写不敏感地自动 (2)', () => {
  assert.equal(
    buildUploadFileName({ artist: '歌手:A/B', name: '歌名? "测试"', album: 'x' }, 'flac'),
    '歌手 A B - 歌名 测试.flac',
  );
  assert.equal(buildUploadFileName({ artist: '', name: '  无名  ' }, 'mp3'), '无名.mp3');
  assert.equal(extOfResolved({ url: 'https://x/y.flac?token=1', format: '', bitrate: 0 }), 'flac');
  assert.equal(extOfResolved({ url: 'https://x/y', format: 'mpeg', bitrate: 128 }), 'mp3');
  const taken = new Set(['a - b.mp3', 'a - b (2).mp3']);
  assert.equal(uniqueFileName('A - B.mp3', taken), 'A - B (3).mp3');
  assert.equal(uniqueFileName('other.mp3', taken), 'other.mp3');
  assert.ok(buildUploadFileName({ artist: 'a', name: '长'.repeat(200) }, 'mp3').length <= 124);
});

test('下载音频头校验：支持 FLAC / ID3 / MPEG / M4A / WAV，拒绝网页', () => {
  assert.equal(validateAudioHeader(Buffer.from('fLaC0000'), 'flac'), true);
  assert.equal(validateAudioHeader(Buffer.from('ID3\x04\x00\x00'), 'mp3'), true);
  assert.equal(validateAudioHeader(Buffer.from([0xff, 0xfb, 0x90, 0x64]), 'mp3'), true);
  const m4a = Buffer.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
  assert.equal(validateAudioHeader(m4a, 'm4a'), true);
  assert.equal(validateAudioHeader(Buffer.from('RIFFxxxxWAVE'), 'wav'), true);
  assert.equal(validateAudioHeader(Buffer.from('<html><body>'), 'mp3'), false);
  assert.equal(validateAudioHeader(Buffer.from('fLaC'), 'mp3'), false);
});

test('上传链路：PC 会话签名 → createUploadFile → PUT 流 → commit → fileId；缺失 /云盘音乐 时自动创建', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-online-upload-'));
  const file = path.join(dir, 'upload-test.mp3');
  fs.writeFileSync(file, Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00'), Buffer.alloc(4096, 7)]));
  let putBytes = 0;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/put')) {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        putBytes = Buffer.concat(chunks).length;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    res.writeHead(404);
    res.end('no');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const putUrl = `http://127.0.0.1:${port}/put`;
  const seen = [];
  let rootFolders = [{ id: 'folder-music', name: '云盘音乐' }];
  const cloud = {
    async getCookieHeader() {
      return 'COOKIE=abc';
    },
    async request(url, options = {}) {
      seen.push({ url, options });
      if (url.includes('unifyLoginForPC.action')) {
        return {
          res: { status: 200, url: 'https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html?paras=abc' },
          text: '',
        };
      }
      if (url.includes('getSessionForPC.action')) {
        return { res: { status: 200 }, text: JSON.stringify({ sessionKey: 'SKEY', sessionSecret: 'SSEC' }) };
      }
      if (url.includes('/createUploadFile.action')) {
        return {
          res: { status: 200 },
          text: JSON.stringify({
            res_code: 0,
            uploadFileId: 'up1',
            fileDataExists: 0,
            fileUploadUrl: putUrl,
            fileCommitUrl: 'https://api.cloud.189.cn/commitUploadFile.action',
          }),
        };
      }
      if (url.includes('/commitUploadFile.action')) {
        return { res: { status: 200 }, text: '<root><id>998877</id></root>' };
      }
      if (url.includes('/v2/createFolder.action')) {
        return { res: { status: 200 }, text: JSON.stringify({ res_code: 0, fileId: 'folder-new' }) };
      }
      throw new Error(`unexpected mock URL ${url}`);
    },
    async listFolder(folderId, page) {
      if (folderId === '-11' && page === 1) {
        return { files: [], folders: rootFolders, count: rootFolders.length };
      }
      return { files: [], folders: [], count: 0 };
    },
  };
  try {
    const uploader = new CloudUploader({ cloud, logger: { log: () => {} } });
    const folderId = await uploader.ensureMusicFolder();
    assert.equal(folderId, 'folder-music');
    const fileId = await uploader.uploadFile(file, '歌手 - 歌.mp3', folderId, () => {});
    assert.equal(fileId, '998877');
    assert.equal(putBytes, fs.statSync(file).size, 'PUT 应发送完整文件内容');
    const init = seen.find((item) => item.url.includes('/createUploadFile.action'));
    assert.ok(init);
    assert.ok(String(init.options.body).includes('parentFolderId=folder-music'));
    assert.ok(String(init.options.body).includes('fileName=%E6%AD%8C%E6%89%8B+-+%E6%AD%8C.mp3'));
    assert.match(String(init.options.headers.Signature), /^[0-9A-F]{40}$/);
    assert.equal(init.options.headers.SessionKey, 'SKEY');
    const commit = seen.find((item) => item.url.includes('/commitUploadFile.action'));
    assert.ok(commit);
    assert.ok(String(commit.options.body).includes('uploadFileId=up1'));
    assert.match(String(commit.options.headers.Signature), /^[0-9A-F]{40}$/);

    // 默认没有 /云盘音乐 时：只创建这个目录，再用于上传。
    rootFolders = [];
    const uploader2 = new CloudUploader({ cloud, logger: { log: () => {} } });
    const created = await uploader2.ensureMusicFolder();
    assert.equal(created, 'folder-new');
    const create = seen.find((item) => item.url.includes('/v2/createFolder.action'));
    assert.ok(create);
    assert.ok(create.url.includes('fileName=%E4%BA%91%E7%9B%98%E9%9F%B3%E4%B9%90'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('在线源配置默认无任何预置连接；保存后本机持久化；上传增量入当前账号曲库', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-online-store-'));
  try {
    const store = new Store(dir);
    assert.deepEqual(store.getOnlineConfig().sources, [], '默认不能带任何预置在线源');
    assert.equal(store.getOnlineConfig().enabled, true);
    assert.equal(store.getOnlineConfig().quality, 0);
    const saved = store.setOnlineConfig({
      enabled: false,
      quality: 2,
      sources: [
        { id: 'src-a', name: '我的连接', type: 'gd', baseUrl: 'https://example.test/api.php', token: 'secret-token', gdSource: 'netease', enabled: true },
      ],
    });
    assert.equal(saved.enabled, false);
    assert.equal(saved.quality, 2);
    assert.equal(saved.sources[0].token, 'secret-token');
    const again = new Store(dir);
    assert.equal(again.getOnlineConfig().sources.length, 1);
    assert.equal(again.getOnlineConfig().sources[0].baseUrl, 'https://example.test/api.php');

    const added = store.addUploadedSong({ id: 'upload-1', name: '歌手 - 新歌.flac', size: 3_000_000 });
    assert.equal(added.id, 'upload-1');
    assert.deepEqual(store.getLibrary().map((song) => song.id), ['upload-1']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OnlineService 全链路（本地模拟 flac 源 + 模拟云盘）：搜索 → 试听准备 → 上传增量入库', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-online-service-'));
  // 2.1MB 有效 ID3 头音频，足够通过上传的 ≥2MB + 音频头校验（这里只测链路，不实际解码播放）。
  const audio = Buffer.concat([Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00'), Buffer.alloc(2_150_000, 3)]);
  let serverBody = null;
  let cloudPut = 0;
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && (req.url === '/' || req.url.startsWith('/?'))) {
      res.writeHead(200, { 'set-cookie': 'sid=abc; Path=/', 'content-type': 'text/html' });
      res.end('<html>mock</html>');
      return;
    }
    if (req.method === 'POST' && req.url.startsWith('/ajax.php?act=search')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          code: 0,
          data: {
            list: [{
              id: 't100',
              name: '在线测试曲',
              artist: '在线歌手',
              album_name: '测试专辑',
              pic_url: '',
              duration: '210',
              time: 1700000000,
              sign: 'sign123',
              minfo: [{ format: 'mp3', bitrate: '320', size: '2.1 MB', level: 'standard' }],
            }],
          },
        }));
      });
      return;
    }
    if (req.method === 'POST' && req.url.startsWith('/ajax.php?act=getUrl')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        code: 0,
        data: { url: `http://127.0.0.1:${server.address().port}/audio.mp3`, format: 'mp3', bitrate: 320 },
      }));
      return;
    }
    if (req.method === 'GET' && req.url.startsWith('/audio.mp3')) {
      res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': String(audio.length) });
      res.end(audio);
      return;
    }
    if (req.method === 'PUT' && req.url.startsWith('/put')) {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        cloudPut = Buffer.concat(chunks).length;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
      return;
    }
    res.writeHead(404);
    res.end('no');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const cloud = {
    async getCookieHeader() {
      return 'COOKIE=abc';
    },
    async request(url, options = {}) {
      if (url.includes('unifyLoginForPC.action')) {
        return {
          res: { status: 200, url: 'https://m.cloud.189.cn/zhuanti/2020/loginErrorPc/index.html?paras=abc' },
          text: '',
        };
      }
      if (url.includes('getSessionForPC.action')) {
        return { res: { status: 200 }, text: JSON.stringify({ sessionKey: 'SKEY', sessionSecret: 'SSEC' }) };
      }
      if (url.includes('/createUploadFile.action')) {
        return {
          res: { status: 200 },
          text: JSON.stringify({
            res_code: 0,
            uploadFileId: 'up-svc',
            fileDataExists: 0,
            fileUploadUrl: `${base}/put`,
            fileCommitUrl: 'https://api.cloud.189.cn/commitUploadFile.action',
          }),
        };
      }
      if (url.includes('/commitUploadFile.action')) return { res: { status: 200 }, text: '<id>777888</id>' };
      if (url.includes('/v2/createFolder.action')) return { res: { status: 200 }, text: '{"res_code":0,"fileId":"newfold"}' };
      if (options.method === 'POST' && url.includes('/ajax.php')) {
        // OnlineService 的模拟在线源请求走全局 fetch，不会经过这里。
        throw new Error('unexpected cloud request');
      }
      throw new Error(`unexpected mock URL ${url}`);
    },
    async listFolder(folderId, page) {
      if (folderId === '-11' && page === 1) return { files: [], folders: [{ id: 'fold-music', name: '云盘音乐' }], count: 1 };
      if (folderId === 'fold-music' && page === 1) {
        return { files: [{ id: 'old', name: '已有歌曲.mp3', size: 3_000_000 }], folders: [], count: 1 };
      }
      return { files: [], folders: [], count: 0 };
    },
  };
  try {
    const store = new Store(path.join(dir, 'data'));
    store.setOnlineConfig({
      enabled: true,
      quality: 1,
      sources: [{ id: 'src-local', name: '本地测试源', type: 'flac', baseUrl: base, token: '', gdSource: '', enabled: true }],
    });
    const events = [];
    let uploaded = null;
  const service = new OnlineService({
    store,
    cloud,
    builtinSearch: false,
      logger: { log: () => {}, verbose: () => {} },
      dataDir: path.join(dir, 'data'),
      emitProgress: (payload) => events.push(payload),
      onUploaded: (payload) => {
        uploaded = payload;
      },
    });
    store.setExtraSongProvider((id) => service.getSong(id));

    const found = await service.search('测试');
    assert.equal(found.errors.length, 0);
    assert.equal(found.tracks.length, 1);
    assert.equal(found.tracks[0].name, '在线测试曲');
    assert.equal(found.tracks[0].sourceId, 'src-local');
    assert.equal(found.tracks[0].apiToken, undefined, '不能把在线源内部字段/Token 发给渲染层');
    assert.equal(found.tracks[0].qualitySummary, 'MP3 320k · 2.1 MB');
    const key = found.tracks[0].key;

    const preview = await service.preparePreview(key);
    assert.match(preview.song.id, /^local:online:[0-9a-f]{20}$/);
    assert.equal(preview.song.online, true);
    assert.equal(preview.song.artist, '在线歌手');
    assert.equal(preview.song.title, '在线测试曲');
    // 大文件/大小已知时 preparePreview 会先返回歌曲走流式播放，后台再落盘缓存；这里等后台缓存完成。
    for (let i = 0; i < 200 && !service.getPreviewFile(preview.song.id); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(service.getPreviewFile(preview.song.id));
    assert.equal(service.isDeviceLocal(preview.song.id), true);
    assert.equal(store.getSong(preview.song.id).name, preview.song.name);
    assert.equal(store.getLocalMusicState().songs.length, 0, '试听不能进入本地音乐列表');
    assert.equal(store.getLibrary().length, 0, '试听不能写入云盘曲库');
    assert.ok(events.some((item) => item.kind === 'preview') || service.getPreviewStreamInfo(preview.song.id));

    assert.equal(store.getSong('not-exist'), null);
    const result = await service.upload(key);
    assert.equal(result.song.id, '777888');
    assert.equal(result.name, '在线歌手 - 在线测试曲.mp3');
    assert.equal(result.songs.length, 1);
    assert.equal(store.getLibrary()[0].id, '777888');
    assert.equal(uploaded.song.id, '777888');
    assert.equal(cloudPut, audio.length, '上传应发送完整音频内容');
    assert.ok(events.some((item) => item.kind === 'upload' && item.percent === 100));
    serverBody = audio.length;
    assert.ok(serverBody > 2 * 1024 * 1024);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
