import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rangeCookieForUrl } from '../electron/range-source.js';
import { DownloadManager } from '../electron/downloadManager.js';
import { Store } from '../electron/store.js';
import { Scanner } from '../electron/scanner.js';
import { buildFavoritesText, parseFavoritesText } from '../electron/favoritesSync.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-review-fix-'));
}

test('审查 P1-1：Range Cookie 只发 cloud.189.cn 及子域，第三方 CDN 绝不带 Cookie', () => {
  const cookie = 'JSESSIONID=secret; COOKIE_LOGIN_USER=user';
  assert.equal(rangeCookieForUrl('https://cloud.189.cn/downloadFile.action?id=1', cookie), cookie);
  assert.equal(rangeCookieForUrl('https://download.cloud.189.cn/file/abc', cookie), cookie);
  assert.equal(rangeCookieForUrl('https://cloudcube.wuxi.cn/abc?sig=1', cookie), '');
  assert.equal(rangeCookieForUrl('https://oss-cn.example.com/abc', cookie), '');
  assert.equal(rangeCookieForUrl('https://evilcloud.189.cn.attacker.example/x', cookie), '');
  assert.equal(rangeCookieForUrl('https://cloud.189.cn.evil.example/x', cookie), '');
  assert.equal(rangeCookieForUrl('not a url', cookie), '');
});

test('审查 P1-2：清空下载缓存只删登记文件与已知 .part，不碰用户目录里的其它文件', async () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'downloads-index.json'), JSON.stringify({
      done1: { file: 'owned-song.mp3', name: 'Owned.mp3', size: 10, completedAt: 1 },
    }));
    fs.writeFileSync(path.join(dir, 'owned-song.mp3'), 'owned');
    fs.writeFileSync(path.join(dir, 'user-notes.txt'), 'user file must stay');
    fs.writeFileSync(path.join(dir, 'user-music.flac'), 'user music must stay');
    fs.writeFileSync(path.join(dir, 'job1.part'), '0123456789');
    fs.writeFileSync(path.join(dir, 'unknown.part'), 'not a known job');
    const store = {
      dirs: { download: dir },
      pathOf: (name) => path.join(dir, name),
      downloadPartPath: (id) => path.join(dir, `${String(id)}.part`),
      getSong: (id) => (id === 'job1' ? { id: 'job1', name: 'Job One.mp3', size: 1000 } : null),
      getLibrary: () => [],
    };
    const manager = new DownloadManager({
      store,
      cloud: {},
      logger: { log: () => {} },
      emit: () => {},
      emitFiles: () => {},
    });
    await manager.clearAll();
    assert.equal(fs.existsSync(path.join(dir, 'owned-song.mp3')), false, '登记的下载文件应删除');
    assert.equal(fs.existsSync(path.join(dir, 'job1.part')), false, '已知任务 .part 应删除');
    assert.equal(fs.existsSync(path.join(dir, 'user-notes.txt')), true, '用户自选目录的其它文件必须保留');
    assert.equal(fs.existsSync(path.join(dir, 'user-music.flac')), true);
    assert.equal(fs.existsSync(path.join(dir, 'unknown.part')), true, '未登记 .part 不归清理器管');
    assert.deepEqual(manager.downloadedIds(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('审查 P2-18：删除墓碑有 id 只按 id 匹配，同名同大小不同 id 不互相误伤', () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    store.applyDeletedEvents([{ id: 'A', name: '同名 - 歌手.mp3', size: 100, deleted: true, at: 1000 }]);
    assert.equal(store.containsDeleted('A', '同名 - 歌手.mp3', 100), true);
    assert.equal(store.containsDeleted('B', '同名 - 歌手.mp3', 100), false, '旧 ns 键误伤 B 已修复');
    store.applyDeletedEvents([{ id: 'B', name: '同名 - 歌手.mp3', size: 100, deleted: true, at: 2000 }]);
    assert.equal(store.containsDeleted('A', '同名 - 歌手.mp3', 100), true);
    assert.equal(store.containsDeleted('B', '同名 - 歌手.mp3', 100), true);
    store.restoreDeleted({ id: 'A', name: '同名 - 歌手.mp3', size: 100 }, 3000);
    assert.equal(store.containsDeleted('A', '同名 - 歌手.mp3', 100), false, '只恢复 A');
    assert.equal(store.containsDeleted('B', '同名 - 歌手.mp3', 100), true, 'B 不能因同名恢复');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('审查 P3-34：只有 id 缺 name 的收藏 build 不再丢弃，roundtrip 保留避免无限上传', () => {
  const items = [{ id: 'id-only-1', name: '', size: 123, addedAt: 456 }];
  const text = buildFavoritesText(items, { favoriteRemoved: [] });
  const parsed = parseFavoritesText(text);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'id-only-1');
  assert.equal(parsed[0].name, '');
  assert.equal(parsed[0].time, 456);
});

test('审查 P1-3：扫描任一页失败时不整体替换曲库，保留旧歌并标记 partial', async () => {
  const size = 3 * 1024 * 1024;
  const oldSongs = [
    { id: 'old-1', name: '旧歌一.mp3', size, addedAt: 1 },
    { id: 'old-2', name: '旧歌二.mp3', size, addedAt: 2 },
  ];
  let library = oldSongs.slice();
  const store = {
    get library() {
      return library;
    },
    getLibrary: () => library,
    setLibrary: (songs) => {
      library = songs;
    },
    containsDeleted: () => false,
    beginScanLive: () => {},
    applyNameFix: () => {},
    addLiveSongs: () => {},
    clearLiveSongs: () => {},
  };
  const page1Files = Array.from({ length: 60 }, (_, index) => ({
    id: `new-${index}`,
    name: `新歌-${index}.mp3`,
    size,
    isFolder: false,
    createDate: '2026-12-19 20:00:00',
  }));
  const cloud = {
    listFolder: async (_folderId, page) => {
      if (page === 1) return { files: page1Files, folders: [], count: 120 };
      throw new Error('模拟第二页网络超时');
    },
  };
  const scanner = new Scanner({
    store,
    cloud,
    logger: { log: () => {}, verbose: () => {} },
  });
  const result = await scanner.scan();
  assert.equal(result.partial, true);
  assert.equal(result.errors, 1);
  assert.equal(result.songs.some((song) => song.id === 'old-1'), true, '失败页里原有的旧歌不能丢');
  assert.equal(result.songs.some((song) => song.id === 'old-2'), true);
  assert.equal(result.songs.some((song) => song.id === 'new-0'), true);
  assert.equal(result.songs.length, 62);
  assert.match(result.message || '', /保留旧曲库/);
});
