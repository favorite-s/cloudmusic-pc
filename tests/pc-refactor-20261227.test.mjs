/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 2026-12-27 PC 重构回归：全部使用内存/临时目录假实现，不访问真实云盘、不读真实登录态。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyPromoAudio, filterPromoTracks } from '../shared/onlineFilter.js';
import { parseLrc, formatSize, isNumericPlaceholderSong } from '../shared/naming.js';
import { lyricFrame, projectPreviewPosition, PREVIEW_REFRESH_MS } from '../shared/lyricTiming.js';
import {
  normalizeMcloudAuth, mcloudOwnerKey, isMcloudMusicName, pickMcloudDownloadUrl, mcloudCalSign, McloudClient,
} from '../electron/mcloudClient.js';
import { McloudTokenVault } from '../electron/mcloudTokenVault.js';
import { McloudService, nextAvailableMcloudName } from '../electron/mcloudService.js';
import { CloudAccounts } from '../electron/cloudAccounts.js';
import { CloudRouter } from '../electron/cloudRouter.js';
import { LyricSearchCache, lyricSearchCacheKey } from '../electron/lyricSearchCache.js';
import { parseContentRange, validatePartialResponse, extractValidator, sameValidator, EntityGuard } from '../electron/transferGuard.js';
import { Store } from '../electron/store.js';
import { McloudFavoritesSync } from '../electron/mcloudFavoritesSync.js';
import { parseFavoritesText } from '../electron/favoritesSync.js';
import { OnlineService } from '../electron/onlineService.js';
import { saveImportedScriptText } from '../electron/scriptImport.js';
import { organizeTianyi } from '../electron/tianyiOrganize.js';
import { parseScriptBatch, saveImportedScriptBatch } from '../electron/scriptBatchImport.js';
import { localDisplaySongs, favoriteDisplaySongs, filterSongs, buildFavoriteLookup } from '../src/utils.ts';
import { LegalConsentStore } from '../electron/legalConsent.js';
import { LEGAL_NOTICE_VERSION, LEGAL_NOTICE_SECTIONS, LEGAL_NOTICE_TEXT } from '../shared/legalNotice.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-pc-refactor-'));
const auth = 'Basic ' + Buffer.from('pc:13800138000:abcdef1234567890').toString('base64');

test('移动云盘：授权规范化/稳定命名空间/音频白名单排除 mp4', () => {
  assert.equal(normalizeMcloudAuth(Buffer.from('pc:13800138000:abcdef1234567890').toString('base64')), auth);
  assert.equal(normalizeMcloudAuth('Bearer abc'), '');
  assert.match(mcloudOwnerKey(auth), /^mcloud_[0-9a-f]{16}$/);
  assert.equal(mcloudOwnerKey(auth), mcloudOwnerKey(auth));
  assert.notEqual(mcloudOwnerKey(auth), mcloudOwnerKey('Basic ' + Buffer.from('pc:13900139000:abcdef1234567890').toString('base64')));
  for (const n of ['a.mp3', 'b.FLAC', 'c.m4a', 'd.wav', 'e.aiff', 'f.dff']) assert.equal(isMcloudMusicName(n), true, n);
  assert.equal(isMcloudMusicName('movie.mp4'), false);
  assert.equal(isMcloudMusicName('cover.jpg'), false);
});

test('移动云盘：复合签名是确定性的，对紧凑 body 的空白/顺序敏感', () => {
  const ts = '2026-12-27 13:00:00';
  const rand = '0123456789abcdef';
  const sig = mcloudCalSign('{"fileId":"x"}', ts, rand);
  assert.match(sig, /^[0-9A-F]{32}$/);
  assert.equal(sig, mcloudCalSign('{"fileId":"x"}', ts, rand));
  assert.notEqual(sig, mcloudCalSign('{"fileId": "x"}', ts, rand));
  assert.notEqual(sig, mcloudCalSign('{"fileId":"y"}', ts, rand));
  assert.equal(sig, '966C20877A0DA38F9A901060AD702122');
});

test('移动 getDownloadUrl：cdnUrl=null 不取成字符串 null，只接受 data.url http/https', () => {
  assert.equal(pickMcloudDownloadUrl({ data: { cdnUrl: null, url: 'https://download5.mcloud.139.com/a' } }), 'https://download5.mcloud.139.com/a');
  assert.equal(pickMcloudDownloadUrl({ data: { cdnUrl: 'null', url: 'http://x.test/file' } }), 'http://x.test/file');
  assert.equal(pickMcloudDownloadUrl({ data: { cdnUrl: 'null', url: 'javascript:alert(1)' } }), '');
  assert.equal(pickMcloudDownloadUrl({ data: null }), '');
});

test('移动 Client：列表分页/取链/上传 PUT 不带授权头', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url, init });
    return new Response('', { status: 200 });
  };
  const client = new McloudClient({ fetchImpl });
  const posted = [];
  client.post = async (_auth, endpoint, data) => {
    posted.push({ endpoint, data });
    if (endpoint === '/file/list') return { success: true, data: { items: [{ fileId: 'f1', name: 'x.flac', size: 10, type: 'file' }, { id: 'd1', name: 'dir', type: 'folder' }], nextPageCursor: '' } };
    if (endpoint === '/file/getDownloadUrl') return { success: true, data: { cdnUrl: null, url: 'https://cdn.test/x' } };
    if (endpoint === '/file/create') return { success: true, data: { fileId: 'new1', uploadId: 'up1', partInfos: [{ uploadUrl: 'https://upload.test/put' }] } };
    if (endpoint === '/file/complete') return { success: true, data: {} };
    throw new Error(`unexpected ${endpoint}`);
  };
  const page = await client.listFiles(auth, '/', '');
  assert.deepEqual(page.items.map((x) => [x.id, x.folder]), [['f1', false], ['d1', true]]);
  assert.equal(await client.getDownloadUrl(auth, 'f1'), 'https://cdn.test/x');
  const payload = Buffer.from('hello mcloud');
  assert.equal(await client.uploadFile(auth, '/', '名单.json', payload), 'new1');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'https://upload.test/put');
  assert.equal(requests[0].init.headers.Authorization, undefined);
  assert.equal(requests[0].init.headers['Content-Type'], 'application/octet-stream');
  assert.deepEqual(Buffer.from(requests[0].init.body), payload);
  const create = posted.find((x) => x.endpoint === '/file/create');
  assert.equal(create.data.contentHashAlgorithm, 'SHA256');
  assert.equal(create.data.partInfos[0].partSize, payload.length);
  assert.deepEqual(posted.map((x) => x.endpoint), ['/file/list', '/file/getDownloadUrl', '/file/create', '/file/complete']);
});

test('移动令牌 vault：DPAPI 适配器密文落盘，明文不出现；不可用拒绝保存', () => {
  const dir = tmp();
  const fakeSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(Buffer.from(s).map((b) => b ^ 0x5a)),
    decryptString: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString(),
  };
  const vault = new McloudTokenVault({ dataDir: dir, safeStorage: fakeSafe });
  assert.equal(vault.save(auth), true);
  const raw = fs.readFileSync(vault.file, 'utf8');
  assert.ok(!raw.includes('13800138000'));
  assert.ok(!raw.includes(auth.split(' ')[1]));
  const reopened = new McloudTokenVault({ dataDir: dir, safeStorage: fakeSafe });
  assert.equal(reopened.load(), auth);
  reopened.clear();
  assert.equal(reopened.has(), false);
  const unavailable = new McloudTokenVault({ dataDir: dir, safeStorage: { isEncryptionAvailable: () => false } });
  assert.throws(() => unavailable.save(auth), /系统安全存储不可用/);
  assert.equal(fs.readdirSync(path.join(dir, 'secure')).length, 0);
});

test('移动扫描：递归 BFS，只收音频白名单；mp4 与其他目录不误收', async () => {
  const dir = tmp();
  const store = new Store(dir);
  const pages = {
    '/': { items: [{ id: 'v', name: 'movie.mp4', size: 9, folder: false }, { id: 'a', name: 'A.flac', size: 20, folder: false }, { id: 'sub', name: '子目录', folder: true }] },
    sub: { items: [{ id: 'b', name: 'B.MP3', size: 11, folder: false }] },
  };
  const client = { listFiles: async (_a, parent) => ({ items: pages[parent]?.items || [], nextCursor: '' }) };
  const service = new McloudService({ client, vault: { load: () => auth }, logger: { log() {} }, store });
  const done = [];
  const res = await service.scan({ onDone: (r) => done.push(r) });
  assert.deepEqual(res.songs.map((s) => s.id).sort(), ['mc:a', 'mc:b']);
  assert.equal(res.songs.some((s) => s.name.endsWith('.mp4')), false);
  assert.equal(done.length, 1);
  assert.equal(store.getLibrary().length, 2);
});

const memoryMcloud = ({ target = [], root = [] } = {}) => {
  const calls = [];
  const state = { target: [...target], root: [...root] };
  const client = {
    calls,
    state,
    ensureMusicFolder: async () => { calls.push(['ensureFolder']); return 'mfolder'; },
    listAllItems: async (_a, parent) => {
      calls.push(['list', parent]);
      if (parent === '/') return [...state.root];
      // 模拟移动后目录索引延迟：前两次看不到本次移动的文件。
      const moves = calls.filter((c) => c[0] === 'move').length;
      if (moves > 0 && calls.filter((c) => c[0] === 'list' && c[1] === 'mfolder').length <= 3) {
        return state.target.slice(0, Math.max(0, state.target.length - 1));
      }
      return [...state.target];
    },
    renameFile: async (_a, id, name) => { calls.push(['rename', id, name]); state.root = state.root.map((x) => (x.id === id ? { ...x, name } : x)); },
    moveFiles: async (_a, ids, parent) => {
      calls.push(['move', ...ids, parent]);
      for (const it of state.root.filter((x) => ids.includes(x.id))) state.target.push({ ...it, parentId: parent });
    },
    deleteFiles: async () => { throw new Error('整理绝不能删除文件'); },
  };
  return { client, calls, state };
};

test('移动整理：只移动不删除/不覆盖，重名先改 (2)，fileId 保留，延迟索引退避核验', async () => {
  const dir = tmp();
  const store = new Store(dir);
  store.setAccountOwner(mcloudOwnerKey(auth), { label: '测试' });
  store.setLibrary([{ id: 'mc:f1', name: '同一首.flac', size: 100 }, { id: 'mc:f2', name: '另一首.flac', size: 80 }, { id: 'tianyi', name: '不是移动歌曲', size: 9 }]);
  const m = memoryMcloud({
    target: [{ id: 'old', name: '同一首.flac', size: 5, folder: false }],
    root: [{ id: 'f2', name: '另一首.flac', size: 80, folder: false }, { id: 'f1', name: '同一首.flac', size: 100, folder: false }, { id: 'v', name: 'x.mp4', size: 9, folder: false }],
  });
  let sleeps = 0;
  const service = new McloudService({ client: m.client, vault: { load: () => auth }, logger: { log() {} }, store, sleep: async () => { sleeps += 1; } });
  const res = await service.organize();
  assert.deepEqual({ total: res.total, already: res.already, moved: res.moved, renamed: res.renamed }, { total: 2, already: 0, moved: 2, renamed: 1 });
  assert.ok(sleeps >= 2, '目录索引延迟时必须退避重列');
  assert.deepEqual(m.calls.find((c) => c[0] === 'rename'), ['rename', 'f1', '同一首 (2).flac']);
  assert.equal(m.calls.some((c) => c[0] === 'delete'), false);
  assert.deepEqual(m.state.target.map((x) => x.id).sort(), ['f1', 'f2', 'old']);
  assert.equal(store.getLibrary().find((x) => x.id === 'mc:f1').name, '同一首 (2).flac');
  assert.equal(store.getLibrary().find((x) => x.id === 'tianyi').name, '不是移动歌曲');
  assert.equal(nextAvailableMcloudName('a.mp3', new Set(['a.mp3', 'a (2).mp3'])), 'a (3).mp3');
});

test('CloudAccounts：双方授权各自保留，只持久化 active；router 拒绝 local:/URL 与错 provider', async () => {
  const dir = tmp();
  const accounts = new CloudAccounts({ dataDir: dir });
  assert.equal(accounts.active, 'tianyi');
  accounts.setActive('mcloud');
  assert.equal(new CloudAccounts({ dataDir: dir }).active, 'mcloud');
  let tianyiCalls = 0;
  let mcloudCalls = 0;
  const router = new CloudRouter({
    accounts,
    tianyi: { resolveSong: async () => { tianyiCalls += 1; return 't'; } },
    mcloudService: { resolveSong: async (id) => { mcloudCalls += 1; assert.equal(id, 'mc:ok'); return 'm'; } },
  });
  assert.equal(await router.resolveSong('mc:ok'), 'm');
  assert.equal(mcloudCalls, 1);
  await assert.rejects(() => router.resolveSong('local:online:abc'), /不使用云盘/);
  await assert.rejects(() => router.resolveSong('https://x.test/a'), /不使用云盘/);
  await assert.rejects(() => router.resolveSong('123456'), /不属于当前移动云盘/);
  assert.equal(mcloudCalls, 1);
  assert.equal(tianyiCalls, 0);
});

test('推广音频过滤：品牌+推广/占位/酷我<45s，保留正常含下载/风格/45s整', () => {
  const reject = [
    { name: '酷我音乐APP下载', artist: '酷我' }, { name: '立即下载客户端', artist: 'KuWo' },
    { name: '酷我音乐', artist: '' }, { name: '下载App听歌', artist: '', album: '酷狗音乐' },
    { name: '酷我音乐', artist: '某', durationMs: 12000 }, { name: '请下载某某', artist: '' },
    { name: '正版音乐盒', artist: '酷我', durationMs: 200000 },
  ];
  for (const t of reject) assert.ok(classifyPromoAudio(t), `应过滤 ${JSON.stringify(t)}`);
  const keep = [
    { name: '下载', artist: '李宇春', durationMs: 200000 }, { name: '酷我风格', artist: '某独立乐队', album: '专辑名', durationMs: 200000 },
    { name: '再见', artist: 'G.E.M.邓紫棋', album: '新的心跳', durationMs: 206000 }, { name: '酷我广告曲', artist: '某', durationMs: 45000 },
    { name: '酷我片段', artist: '某', durationMs: 0 }, { name: '广告', artist: '某', album: '酷我', durationMs: 10000 },
  ];
  for (const t of keep) assert.equal(classifyPromoAudio(t), null, `不应误杀 ${JSON.stringify(t)}`);
  const result = filterPromoTracks([...reject, ...keep]);
  assert.equal(result.tracks.length, keep.length);
  assert.equal(result.dropped.length, reject.length);
});

test('歌词时间轴：预览与正式共用 lyricFrame；正 offset 提前、末句、80ms 外推且暂停不动', () => {
  const parsed = parseLrc('[00:01.00]第一句\n[00:03.00]第二句\n[00:05.00]最后一句');
  const at = lyricFrame(parsed, 2000, 0, 9000);
  assert.equal(at.index, 0); assert.ok(Math.abs(at.progress - 0.5) < 1e-9);
  assert.equal(lyricFrame(parsed, 2600, 0, 9000).index, 0);
  assert.equal(lyricFrame(parsed, 2600, 500, 9000).index, 1, '正偏移把播放位置视作更晚，歌词更早');
  assert.equal(lyricFrame(parsed, 2000, -500, 9000).index, 0);
  assert.equal(lyricFrame(parsed, 2000, 0, 9000).progress, lyricFrame({ ...parsed }, 2000, 0, 9000).progress);
  const last = lyricFrame(parsed, 7000, 0, 9000);
  assert.equal(last.index, 2); assert.ok(Math.abs(last.progress - 0.5) < 1e-9);
  assert.equal(PREVIEW_REFRESH_MS, 80);
  assert.equal(projectPreviewPosition(1000, 500, 580, true), 1080);
  assert.equal(projectPreviewPosition(1000, 500, 580, false), 1000);
  assert.equal(projectPreviewPosition(1000, 500, 99999, true), 1200);
});

test('歌词搜索缓存：10 分钟 TTL、24 条真正 LRU、深拷贝隔离、空结果不缓存', () => {
  let now = 1000;
  const cache = new LyricSearchCache({ now: () => now });
  for (let i = 0; i < 24; i += 1) cache.set(`k${i}`, [{ id: i, lyric: `l${i}` }]);
  assert.equal(cache.size, 24);
  assert.equal(cache.get('k0')[0].id, 0, '访问 k0 后它变为最近使用');
  cache.set('k24', [{ id: 24 }]);
  assert.equal(cache.size, 24);
  assert.equal(cache.get('k1'), null, '应淘汰最久未用的 k1，而不是刚访问的 k0');
  assert.ok(cache.get('k0'));
  const copy = cache.get('k0'); copy[0].id = 999;
  assert.equal(cache.get('k0')[0].id, 0, '外部修改不能污染缓存');
  cache.set('empty', []); assert.equal(cache.get('empty'), null);
  now += 10 * 60 * 1000; assert.equal(cache.get('k0'), null, 'TTL 到期失效');
  assert.notEqual(lyricSearchCacheKey(' A  B ', 'S', 1000), lyricSearchCacheKey('a b', 's', 2000));
  assert.equal(lyricSearchCacheKey(' A  B ', 'S', 1000), lyricSearchCacheKey('a b', 's', 1000));
});

test('断点续传校验：Content-Range 起点/总长/短范围、强 ETag 优先、身份变化整代重置', () => {
  assert.deepEqual(parseContentRange('bytes 100-199/1000'), { start: 100, end: 199, total: 1000, length: 100 });
  for (const bad of ['bytes 0-1/*', 'bytes */1000', 'bytes 0-1/2, 4-5/6', 'items 0-1/2', 'bytes 5-4/10', 'bytes 0-10/10']) assert.equal(parseContentRange(bad), null, bad);
  const h206 = new Headers({ 'Content-Range': 'bytes 100-199/1000', 'Content-Length': '100', ETag: '"v1"' });
  assert.equal(validatePartialResponse({ status: 206, headers: h206, requestedStart: 100, requestedEnd: 199, expectedTotal: 1000 }).ok, true);
  assert.equal(validatePartialResponse({ status: 206, headers: h206, requestedStart: 101, requestedEnd: 199, expectedTotal: 1000 }).ok, false);
  assert.equal(validatePartialResponse({ status: 206, headers: h206, requestedStart: 100, requestedEnd: 199, expectedTotal: 999 }).reset, true);
  assert.equal(validatePartialResponse({ status: 206, headers: h206, requestedStart: 100, requestedEnd: 299, expectedTotal: 1000, exactEnd: true }).ok, false);
  assert.equal(validatePartialResponse({ status: 206, headers: h206, requestedStart: 100, requestedEnd: 199, contentLength: 99 }).ok, false);
  assert.equal(extractValidator(new Headers({ ETag: 'W/"weak"', 'Last-Modified': 'Mon, 01 Jan 2024 00:00:00 GMT' })).kind, 'last-modified');
  assert.equal(sameValidator({ kind: 'etag', value: '"a"' }, { kind: 'etag', value: '"a"' }), true);
  const g = new EntityGuard(1000, { kind: 'etag', value: '"v1"' });
  assert.equal(g.accept(206, new Headers({ ETag: '"v2"', 'Last-Modified': 'Mon, 01 Jan 2024 00:00:00 GMT' })).reset, true, 'ETag 变化时不能用 Last-Modified 伪装同一实体');
  assert.equal(g.accept(206, new Headers({ ETag: '"v1"' })).ok, true);
  const g2 = new EntityGuard(1000, null);
  assert.equal(g2.accept(206, new Headers({ ETag: '"new"' })).frozenNow, true);
  assert.equal(g2.accept(206, new Headers({})).reset, true);
});

test('移动收藏同步：复用 v2 合并/墓碑/歌词透传；上传前重列，见新名单后才删旧', async () => {
  const dir = tmp();
  const store = new Store(dir);
  const owner = mcloudOwnerKey(auth);
  store.setAccountOwner(owner, { label: '测试' });
  store.toggleFavorite({ id: 'mc:local', name: '本机新收藏.flac', size: 20 });
  const oldName = '云盘音乐收藏名单-20261227-100000-000.json';
  const remoteJson = JSON.stringify({ app: '云盘音乐', format: 1, favorites: [{ id: 'mc:remote', name: '远端旧收藏.mp3', size: 10, addedAt: 100 }], favoriteRemoved: [{ id: 'mc:gone', name: 'x', size: 1, removedAt: 500 }], lyrics: [{ id: 'mc:lyrics', text: '[00:00.00]保留', updatedAt: 100 }], lyricOffsets: [{ id: 'mc:lyrics', offset: 500, updatedAt: 100 }], deleted: [] });
  let files = [{ id: 'old1', name: oldName, size: remoteJson.length, folder: false }];
  let uploaded = null;
  const calls = [];
  const client = {
    listAllItems: async () => { calls.push('list'); return files.map((x) => ({ ...x })); },
    getDownloadUrl: async () => 'https://cdn.test/list',
    downloadBuffer: async () => Buffer.from(remoteJson),
    uploadFile: async (_a, parent, name, buf) => { calls.push('upload'); assert.equal(parent, '/'); uploaded = { name, text: buf.toString('utf8') }; files.push({ id: 'new1', name, size: buf.length, folder: false }); return 'new1'; },
    deleteFiles: async (_a, ids) => { calls.push(['delete', ...ids]); files = files.filter((f) => !ids.includes(f.id)); },
  };
  const emitted = [];
  const service = { client, getAuth: () => auth, owner: () => owner };
  const sync = new McloudFavoritesSync({ store, service, logger: { log() {} }, emitStatus: (s) => emitted.push(s), emitFavorites: () => {} });
  const result = await sync.requestManual();
  assert.equal(result.ok, true, result.message);
  assert.ok(uploaded && /^云盘音乐收藏名单-\d{8}-\d{6}-\d{3}\.json$/.test(uploaded.name));
  assert.deepEqual(parseFavoritesText(uploaded.text).map((x) => x.id).sort(), ['mc:local', 'mc:remote']);
  const sent = JSON.parse(uploaded.text);
  assert.deepEqual(sent.favoriteRemoved, [{ id: 'mc:gone', name: 'x', size: 1, removedAt: 500 }]);
  assert.equal(sent.lyrics[0].text, '[00:00.00]保留');
  assert.equal(sent.lyricOffsets[0].offset, 500);
  assert.deepEqual(sent.deleted, []);
  assert.ok(calls.lastIndexOf('list') > calls.indexOf('upload'), '上传后必须重新列目录确认新名单可见');
  assert.ok(calls.findIndex((x) => Array.isArray(x) && x[0] === 'delete') > calls.lastIndexOf('list'), `确认可见之后才允许删旧 ${JSON.stringify(calls)}`);
  assert.deepEqual(calls[calls.length - 1], ['delete', 'old1']);
  assert.deepEqual(store.getFavorites().map((x) => x.id).sort(), ['mc:local', 'mc:remote']);
  assert.equal(sync.status().lastFile, uploaded.name);
  assert.equal(files.length, 1);
});

test('切换防串库：停留在 guest 的旧天翼曲库不能迁移给登录后的移动账号', () => {
  const dir = tmp();
  const store = new Store(dir);
  // 模拟切换时存储指针已是 guest，但仍残留上一个 provider 的内存曲库。
  store.setAccountOwner('', { label: '' });
  store.setLibrary([{ id: '824702292981210242', name: '旧天翼歌曲.flac', size: 126000000 }]);
  // 修复后的切换流程：在 guest 指针下显式清空工作曲库，再切到移动命名空间。
  assert.equal(store.getAccountKey(), 'guest');
  store.setLibrary([]);
  const owner = mcloudOwnerKey(auth);
  store.setAccountOwner(owner, { label: '移动测试' });
  assert.deepEqual(store.getLibrary(), []);
  assert.equal(store.getAccountKey(), owner);
  // 已写入该移动账号自己的库，再切回/切回移动仍独立存在。
  store.setLibrary([{ id: 'mc:real1', name: '移动真实歌曲.flac', size: 22822833 }]);
  store.setAccountOwner(owner, { label: '移动测试' });
  assert.deepEqual(store.getLibrary().map((s) => s.id), ['mc:real1']);
});

test('曲库总量自适应：超过 1GB 显示 GB，超过 1TB 显示 TB，小文件仍保留 MB/KB', () => {
  assert.equal(formatSize(142162.1 * 1024 * 1024), '138.8 GB');
  assert.equal(formatSize(1024 ** 3), '1.0 GB');
  assert.equal(formatSize(1024 ** 4 * 2.5), '2.50 TB');
  assert.equal(formatSize(7.6 * 1024 * 1024), '7.6 MB');
  assert.match(formatSize(500 * 1024), /KB$/);
});

test('导入脚本文本：txt 内容原样存为本地 .js，保留 Unicode/注释且不覆盖已有脚本', () => {
  const dir = tmp();
  const source = '\uFEFF/* 用户自己的测试脚本文本 */\nmodule.exports = { name: "示例", note: "中文" };\n';
  const a = saveImportedScriptText({ dataDir: dir, name: '我的源.txt', text: source });
  const content = fs.readFileSync(new URL(a.baseUrl), 'utf8');
  assert.ok(content.startsWith('/* 用户自己的测试脚本文本 */'));
  assert.ok(content.includes('中文'));
  assert.ok(a.fileName.endsWith('.js'));
  assert.equal(a.name, '我的源');
  const b = saveImportedScriptText({ dataDir: dir, name: '我的源', text: 'module.exports = {};' });
  assert.notEqual(a.fileName, b.fileName);
  assert.equal(fs.readFileSync(new URL(a.baseUrl), 'utf8'), content);
  assert.throws(() => saveImportedScriptText({ dataDir: dir, name: '空', text: '   \n' }), /为空/);
  assert.throws(() => saveImportedScriptText({ dataDir: dir, name: '大', text: 'x'.repeat(4 * 1024 * 1024 + 1) }), /4MB/);
});

test('天翼目录刷新晚到：provider 已切换时目录结果不得写入新账号曲库', async () => {
  const dir = tmp();
  const store = new Store(dir);
  store.setAccountOwner(mcloudOwnerKey(auth), { label: '移动测试' });
  store.setLibrary([{ id: 'mc:mine', name: '移动歌曲.flac', size: 20 }]);
  const service = new OnlineService({
    store,
    cloud: { getCookieHeader: async () => '', isMcloudActive: () => true },
    logger: { log() {}, verbose() {} },
    dataDir: dir,
    builtinSearch: false,
  });
  let still = true;
  service.uploader = {
    ensureMusicFolder: async () => 'tianyi-folder',
    listFolderAll: async () => {
      still = false; // 模拟等待天翼目录响应期间用户切到移动
      return [{ id: '824702292981210242', name: '旧天翼歌曲.flac', size: 123, folder: false }];
    },
  };
  const r = await service.refreshMusicFolderUploads({ isCurrent: () => still });
  assert.equal(r.aborted, true);
  assert.deepEqual(store.getLibrary().map((s) => s.id), ['mc:mine']);
});

test('天翼整理与移动同一口径：同盘移动不删除不覆盖，重名先改 (2)，保留 ID 并退避核验', async () => {
  const dir = tmp();
  const store = new Store(dir);
  store.setAccountOwner('aaaaaaaaaaaaaaaa', { label: 'T' });
  store.setLibrary([{ id: '101', name: '同名歌曲.flac', size: 3000000 }, { id: '102', name: '另一首.mp3', size: 4000000 }]);
  const calls = [];
  const target = [{ id: 'old', name: '同名歌曲.flac', size: 123, folder: false }];
  const names = new Map([['101', '同名歌曲.flac'], ['102', '另一首.mp3']]);
  let verifyLists = 0;
  const uploader = {
    ensureMusicFolder: async () => 'folder-1',
    async listFolderAll(folderId) {
      assert.equal(folderId, 'folder-1');
      if (calls.some((c) => c[0] === '/batch/createBatchTask.action')) {
        verifyLists += 1;
        // 前两轮模拟云端目录索引延迟，第三轮全部可见。
        if (verifyLists <= 2) return target.slice(0, target.length - 1);
      }
      return target.map((x) => ({ ...x }));
    },
    async pcPost(pathName, query, form) {
      calls.push([pathName, query, form]);
      if (pathName === '/renameFile.action') names.set(query.fileId, query.destFileName);
      if (pathName === '/batch/createBatchTask.action') {
        assert.equal(form.type, 'MOVE');
        assert.equal(form.targetFolderId, 'folder-1');
        const info = JSON.parse(form.taskInfos)[0];
        assert.equal(info.isFolder, 0);
        target.push({ id: info.fileId, name: info.fileName, size: 1, folder: false });
      }
      return { res_code: '0' };
    },
  };
  let sleeps = 0;
  const res = await organizeTianyi({ store, uploader, logger: { log() {} }, sleep: async () => { sleeps += 1; } });
  assert.deepEqual({ total: res.total, already: res.already, moved: res.moved, renamed: res.renamed }, { total: 2, already: 0, moved: 2, renamed: 1 });
  assert.ok(sleeps >= 2, '索引延迟应退避重列');
  assert.equal(names.get('101'), '同名歌曲 (2).flac');
  assert.equal(names.get('102'), '另一首.mp3');
  assert.equal(calls.some((c) => /delete|trash|remove/i.test(c[0])), false, '整理不得调用删除');
  assert.deepEqual(target.map((x) => x.id).sort(), ['101', '102', 'old'], '目标原名文件不被覆盖');
  assert.equal(store.getLibrary().find((s) => s.id === '101').name, '同名歌曲 (2).flac');
});

test('批量导入文本：一个文件里多个带 @name 的 LX 脚本各自拆出、命名并保存为独立源', () => {
  const text = [
    '/**', ' * @name 音源甲', ' * @version 1.0', ' */', 'module.exports = { name: "甲" };',
    '================ 音源乙 ================',
    '/**', ' * @name 音源乙', ' * @version 2.0', ' */', '(function(){ globalThis.demo = "乙"; })();',
    '---------------- 音源丙 ----------------',
    '/**', ' * @name 音源丙', ' * @version 3.0', ' */', 'globalThis.demo = "丙";',
  ].join('\n');
  const parsed = parseScriptBatch(text);
  assert.equal(parsed.format, 'concatenated-scripts');
  assert.deepEqual(parsed.entries.map((e) => e.name), ['音源甲', '音源乙', '音源丙']);
  assert.equal(parsed.entries.length, 3);
  assert.ok(parsed.entries.every((e) => e.kind === 'local' && !e.text.includes('音源乙 =')));
  const dir = tmp();
  const saved = saveImportedScriptBatch({ dataDir: dir, text });
  assert.equal(saved.count, 3);
  assert.equal(new Set(saved.sources.map((s) => s.baseUrl)).size, 3);
  for (const src of saved.sources) {
    assert.equal(src.type, 'lx');
    assert.equal(src.importedKind, 'local');
    assert.ok(fs.readFileSync(new URL(src.baseUrl), 'utf8').includes('@name'));
  }
});

test('批量导入文本：JSON 合集与每行一个链接的合集都逐个添加，名称去重', () => {
  const json = JSON.stringify({
    sources: [
      { name: '本地脚本一', script: '/** @name 脚本一 */\nmodule.exports = { a: 1 };' },
      { name: '远程源二', url: 'https://example.test/sources/remote-two.js' },
      'https://example.test/lx/remote-three/latest.js',
    ],
  });
  const parsedJson = parseScriptBatch(json);
  assert.equal(parsedJson.format, 'json');
  assert.equal(parsedJson.entries.length, 3);
  assert.deepEqual(parsedJson.entries.map((e) => e.kind), ['local', 'url', 'url']);
  assert.equal(parsedJson.entries[1].name, '远程源二');
  assert.equal(parsedJson.entries[2].name, 'remote-three');
  const urls = [
    '# 我的音乐源合集',
    '长青：https://sources.test/lx/changqing/latest.js',
    '- [飞长道](https://sources.test/lx/feichangdao/latest.js)',
    'https://sources.test/lx/fish/latest.js',
    '',
  ].join('\n');
  const parsedUrls = parseScriptBatch(urls);
  assert.equal(parsedUrls.format, 'url-list');
  assert.deepEqual(parsedUrls.entries.map((e) => e.name), ['长青', '飞长道', 'fish']);
  assert.ok(parsedUrls.entries.every((e) => e.kind === 'url'));
  const dir = tmp();
  const saved = saveImportedScriptBatch({ dataDir: dir, text: urls });
  assert.equal(saved.count, 3);
  assert.deepEqual(saved.sources.map((s) => s.baseUrl), parsedUrls.entries.map((e) => e.url));
  assert.equal(fs.existsSync(path.join(dir, 'lx-imports')), false, '纯链接合集不产生本地脚本文件');
  assert.throws(() => parseScriptBatch('这不是脚本也不是链接'), /没有识别到有效/);
});

test('本地脚本文本自动识别：UTF-16、Markdown 代码块、带说明文字及宽松链接合集', () => {
  const script = '/**\n * @name 编码识别测试源\n */\nconst demo = { ok: true };';
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(script, 'utf16le')]);
  const fromUtf16 = parseScriptBatch(utf16);
  assert.equal(fromUtf16.format, 'single-script');
  assert.equal(fromUtf16.entries[0].name, '编码识别测试源');
  assert.match(fromUtf16.entries[0].text, /const demo/);
  const fenced = parseScriptBatch(`下面是我保存的脚本：\n\n\`\`\`javascript\n${script}\n\`\`\`\n\n请导入。`);
  assert.equal(fenced.entries.length, 1);
  assert.match(fenced.entries[0].text, /const demo/);
  const prose = parseScriptBatch(`脚本文本如下：\n${script}\n以上为全部内容，谢谢。`);
  assert.equal(prose.format, 'embedded-script');
  assert.match(prose.entries[0].text, /const demo/);
  const loose = parseScriptBatch('1. 源甲 https://example.test/sources/alpha.js 推荐\n2. 备用源：https://example.test/sources/beta.js');
  assert.equal(loose.format, 'url-list');
  assert.deepEqual(loose.entries.map((e) => e.url), ['https://example.test/sources/alpha.js', 'https://example.test/sources/beta.js']);
  assert.throws(() => parseScriptBatch('const broken = ;'), /语法无法识别/);
});

test('整理规则新增数字占位音频：dd-数字[_N] 不显示、不参与收藏/统计，但数据不删且可关整理恢复', () => {
  const junk = [
    'dd-211988085_2.mp3', 'dd-230435527_2.mp3', 'dd-270097629_2.mp3', 'dd-284088863_2.mp3',
    'dd-295787673_2.mp3', 'dd-297455656_2.mp3', 'dd-299515847_2.mp3', 'dd-299603511_2.mp3', 'dd-306688724_2.mp3',
  ].map((name, i) => ({ id: `j${i}`, name, size: 7_900_000 }));
  const normal = [
    { id: 'n1', name: 'dd - 晚安.mp3', size: 5_000_000 },
    { id: 'n2', name: '9277.flac', size: 30_000_000 },
    { id: 'n3', name: '王菲 - 红豆.flac', size: 26_000_000 },
  ];
  for (const song of junk) assert.equal(isNumericPlaceholderSong(song), true, song.name);
  for (const song of normal) assert.equal(isNumericPlaceholderSong(song), false, song.name);
  assert.equal(isNumericPlaceholderSong({ id: 'm1', name: 'x.mp3', artist: 'dd', title: '123456789' }), true);
  assert.equal(isNumericPlaceholderSong({ id: 'm2', name: 'x.mp3', artist: 'dd', title: '2024' }), false);
  const songs = [...junk, ...normal];
  const organized = localDisplaySongs(songs, { organize: true, mergeSameName: true, search: '' });
  assert.deepEqual(organized.map((s) => s.id).sort(), ['n1', 'n2', 'n3']);
  // 原始曲目仍在输入数组/本地库中，未删除也未改名。
  assert.equal(songs.length, 12);
  assert.equal(songs[0].name, 'dd-211988085_2.mp3');
  // 关闭自动整理后恢复显示，不在数据层删除。
  assert.equal(localDisplaySongs(songs, { organize: false, mergeSameName: false, search: '' }).length, 12);
  // 我喜欢的与按 tab 过滤同样不显示这些占位项。
  const favorites = [...junk.map((s, i) => ({ id: s.id, name: s.name, clean: s.name, size: s.size, time: 100 + i })), { id: 'n1', name: normal[0].name, clean: normal[0].name, size: normal[0].size, time: 50 }];
  assert.deepEqual(favoriteDisplaySongs(songs, favorites, { organize: true, mergeSameName: false }).map((s) => s.id), ['n1']);
  const filtered = filterSongs(songs, 0, { tab: 'local', search: '', organize: true, showDuplicates: false, recentLookup: new Map(), favLookup: buildFavoriteLookup([]), downloadedIds: new Set() });
  assert.deepEqual(filtered.map((s) => s.id).sort(), ['n1', 'n2', 'n3']);
});

test('首次启动声明：未同意/旧版本均未通过，仅当前版本可写入本机同意记录', () => {
  const dir = tmp();
  const consent = new LegalConsentStore(dir);
  assert.equal(consent.status().accepted, false);
  assert.throws(() => consent.accept('old-version'), /版本已更新/);
  assert.equal(consent.status().accepted, false);
  const accepted = consent.accept(LEGAL_NOTICE_VERSION);
  assert.equal(accepted.accepted, true);
  assert.ok(accepted.acceptedAt > 0);
  assert.equal(new LegalConsentStore(dir).status().accepted, true);
  fs.writeFileSync(path.join(dir, 'legal-consent.json'), JSON.stringify({ version: '旧版', acceptedAt: 1 }));
  assert.equal(new LegalConsentStore(dir).status().accepted, false, '声明更新后旧同意失效，需重新确认');
  assert.equal(LEGAL_NOTICE_SECTIONS.length >= 8, true);
  assert.match(LEGAL_NOTICE_TEXT, /24 小时内删除/);
  assert.match(LEGAL_NOTICE_TEXT, /洛雪音乐/);
  assert.match(LEGAL_NOTICE_TEXT, /不内置/);
  assert.match(LEGAL_NOTICE_TEXT, /自行承担/);
  assert.match(LEGAL_NOTICE_TEXT, /DSH（DeepSeek Harness）辅助生成/);
  assert.match(LEGAL_NOTICE_TEXT, /可能出错|可能存在代码错误/);
  assert.doesNotMatch(LEGAL_NOTICE_TEXT, /确实借鉴/);
});

test('公开版默认不内置在线音乐源：无配置时不发起内置搜索/榜单请求', async () => {
  const dir = tmp();
  const store = new Store(dir);
  let fetchCalls = 0;
  const service = new OnlineService({
    store,
    cloud: { getCookieHeader: async () => '', isMcloudActive: () => false },
    logger: { log() {}, verbose() {} },
    dataDir: dir,
    lxFetch: async () => { fetchCalls += 1; throw new Error('不应调用网络'); },
  });
  assert.equal(service.builtinSearch, false);
  assert.deepEqual(await service.leaderboardCharts(), []);
  await assert.rejects(() => service.leaderboard('93'), /不内置在线榜单/);
  await service.warmLeaderboard();
  assert.deepEqual(await service.suggest('晴天'), []);
  const result = await service.search('晴天');
  assert.deepEqual(result.tracks, []);
  assert.equal(fetchCalls, 0);
});
