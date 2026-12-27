import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FavoritesSync,
  buildFavoritesFileName,
  buildFavoritesText,
  favoriteAddedAt,
  favoriteItemKey,
  favoriteListsEqual,
  favoriteRemovedListsEqual,
  isFavoritesFileName,
  mergeFavoriteItems,
  mergeFavoritesV2,
  mergeDeletedEvents,
  normalizeDeletedEvents,
  normalizeFavoriteRecord,
  normalizeFavoriteRemoved,
  parseSharedExtras,
  parseFavoritesText,
  pickLatestFavoriteFile,
  shouldUploadFavorites,
  uploadFavoritesFile,
} from '../electron/favoritesSync.js';
import { Store } from '../electron/store.js';
import {
  favoriteGroupedSongs,
  versionBaseTitle,
} from '../src/utils.ts';

// ---------------------------------------------------------------------------
// 同步标准 v2 测试夹具：假云盘 + 真 Store（临时目录），不联网、不启动 Electron。
// ---------------------------------------------------------------------------

const FILE_OLD = '云盘音乐收藏名单-20200101-000000-000.json';
const FILE_LATEST = '云盘音乐收藏名单-20200102-000000-000.json';
const FILE_LEGACY = '云音乐收藏名单-20200101-000000-000.json';

const fav = (id, name, addedAt, size = 10) => ({ id, name, size, addedAt });
const tomb = (id, name, removedAt, size = 10) => ({ id, name, size, removedAt });

function createFakeCloud() {
  let nextId = 5000;
  let opClock = 1000;
  const cloud = {
    files: [],
    deleted: [],
    downloads: [],
    listFolder: async () => ({
      files: cloud.files.map((file) => ({
        id: file.id,
        name: file.name,
        size: file.size,
        lastOpTime: file.lastOpTime,
      })),
      folders: [],
      count: cloud.files.length,
    }),
    downloadFileText: async (id) => {
      const file = cloud.files.find((entry) => entry.id === String(id));
      if (!file) throw new Error(`fake cloud: file ${id} not found`);
      cloud.downloads.push(file.id);
      return file.text;
    },
    deleteCloudFile: async (id) => {
      const index = cloud.files.findIndex((entry) => entry.id === String(id));
      if (index < 0) throw new Error(`fake cloud: file ${id} not found`);
      cloud.deleted.push(cloud.files[index].name);
      cloud.files.splice(index, 1);
    },
    getCookieHeader: async () => 'fake-cookie',
    getUserBriefInfo: async () => ({
      sessionKey: 'fake-session',
      encryptAccount: 'pc-v2-test-owner',
    }),
  };
  cloud.addFile = (name, payload, options = {}) => {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
    const file = {
      id: String(options.id || nextId++),
      name,
      size: Buffer.byteLength(text, 'utf8'),
      lastOpTime: options.lastOpTime || String(++opClock).padStart(8, '0'),
      text,
    };
    cloud.files.push(file);
    return file;
  };
  cloud.uploader = (options = {}) => {
    const uploads = [];
    let attempts = 0;
    return {
      uploads,
      get attempts() {
        return attempts;
      },
      uploadFile: async ({ name, text }) => {
        attempts += 1;
        if (options.fail && options.fail(attempts, name, text)) {
          throw new Error('模拟上传失败');
        }
        cloud.addFile(name, text);
        uploads.push({ name, text });
        return true;
      },
    };
  };
  return cloud;
}

function createStoreFixture({ favorites = [], tombstones = [], state = {}, rawFavorites = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-fav-v2-'));
  if (rawFavorites !== null) {
    fs.writeFileSync(path.join(dir, 'favorites.json'), rawFavorites, 'utf8');
  }
  const store = new Store(dir);
  if (rawFavorites === null && (favorites.length || tombstones.length)) {
    store.replaceFavorites(favorites, tombstones);
  }
  store.setFavoritesSyncState({
    owner: '',
    dirty: false,
    syncedOnce: true,
    revision: 0,
    lastFile: '',
    lastSyncAt: 0,
    lastError: '',
    ...state,
  });
  return { dir, store };
}

function createSync({ store, cloud, uploadFile }) {
  const statuses = [];
  const favoriteEvents = [];
  const libraryEvents = [];
  const logs = [];
  const sync = new FavoritesSync({
    store,
    cloud,
    logger: { log: (line) => logs.push(String(line)) },
    emitStatus: (status) => statuses.push(status),
    emitFavorites: (items) => favoriteEvents.push(items),
    emitLibraryChanged: (library, deleted) => libraryEvents.push({ library, deleted }),
    uploadFile,
  });
  return { sync, statuses, favoriteEvents, libraryEvents, logs };
}

function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

test('收藏名单文件名只接受严格时间戳前缀，不误删手工备份', () => {
  assert.equal(isFavoritesFileName('云盘音乐收藏名单-20261219-155320-712.json'), true);
  assert.equal(isFavoritesFileName('云音乐收藏名单-20261219-155320-712.json'), true);
  assert.equal(isFavoritesFileName('云盘音乐收藏名单-手工备份.json'), false);
  assert.equal(isFavoritesFileName('云盘音乐收藏名单-20261219-155320-712.json.bak'), false);
  assert.equal(isFavoritesFileName('我的云盘音乐收藏名单-20261219-155320-712.json'), false);
  assert.equal(isFavoritesFileName('云盘音乐收藏名单-20261219-155320.json'), false);
  const name = buildFavoritesFileName(new Date(2026, 11, 19, 15, 53, 20, 712));
  assert.equal(name, '云盘音乐收藏名单-20261219-155320-712.json');
  assert.equal(isFavoritesFileName(name), true);
});

test('最新名单按 lastOpTime、旧前缀和文件名排序', () => {
  const files = [
    { id: '1', name: '云盘音乐收藏名单-20261218-100000-000.json', lastOpTime: '2026-12-18 10:00:00' },
    { id: '2', name: '云音乐收藏名单-20261219-120000-000.json', lastOpTime: '2026-12-19 12:00:00' },
    { id: '3', name: '云盘音乐收藏名单-20261219-120000-001.json', lastOpTime: '2026-12-19 12:00:00' },
    { id: '4', name: '云盘音乐收藏名单-手工备份.json', lastOpTime: '2026-12-20 12:00:00' },
  ];
  assert.equal(pickLatestFavoriteFile(files).id, '3');
  assert.equal(pickLatestFavoriteFile([files[0], files[1]]).id, '2');
  assert.equal(pickLatestFavoriteFile([]), null);
});

test('收藏 JSON 兼容旧 list 字段、保留同名不同 id 的重复收藏', () => {
  const text = JSON.stringify({
    app: '云盘音乐',
    format: 1,
    list: [
      { id: 1001, name: '许嵩 - 清明雨上 [mqms2].flac', size: 123, addedAt: 456 },
      { name: '没有 id 的旧收藏.mp3' },
      { id: 'blank-name' },
      'invalid',
    ],
  });
  const items = parseFavoritesText(text);
  assert.equal(items.length, 3);
  assert.deepEqual(items[0], {
    id: '1001',
    name: '许嵩 - 清明雨上 [mqms2].flac',
    clean: '许嵩 - 清明雨上.flac',
    size: 123,
    time: 456,
  });
  assert.equal(items[1].id, '');
  assert.equal(items[1].time, 0);
  // 只有 id 没有 name 的条目保留原始数据，但不参与上传（与 Android buildJson 一致）。
  assert.equal(items[2].id, 'blank-name');
  assert.equal(items[2].name, '');

  const duplicate = parseFavoritesText(
    JSON.stringify({
      favorites: [
        { id: 'a', name: '同一首.mp3', size: 10, addedAt: 1 },
        { id: 'b', name: '同一首.mp3', size: 10, addedAt: 2 },
      ],
    }),
  );
  assert.equal(duplicate.length, 2);
  assert.equal(new Set(duplicate.map((item) => item.id)).size, 2);
  assert.equal(parseFavoritesText('not json'), null);
  assert.equal(parseFavoritesText('{"app":"云盘音乐"}'), null);
});

test('写入名单结构与 Android 兼容，roundtrip 不丢字段', () => {
  const items = [
    { id: 'a', name: '同一首 [mqms2].flac', clean: '同一首.flac', size: 10, time: 1000 },
    { id: 'b', name: '同一首 [mqms2].flac', clean: '同一首.flac', size: 11, time: 2000 },
    { id: '', name: '只有名字.mp3', clean: '只有名字.mp3', size: 12, time: 0 },
  ];
  const text = buildFavoritesText(items);
  const root = JSON.parse(text);
  assert.equal(root.app, '云盘音乐');
  assert.equal(root.format, 1);
  assert.equal(root.favorites.length, 3);
  assert.equal(root.favorites[0].id, 'a');
  assert.equal(root.favorites[0].addedAt, 1000);
  assert.equal(root.favorites[1].id, 'b');
  assert.equal(root.favorites[1].addedAt, 2000);
  assert.equal(root.favorites[2].id, undefined);
  assert.equal('clean' in root.favorites[0], false);
  const parsed = parseFavoritesText(text);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].time, 1000);
  assert.equal(parsed[1].time, 2000);
});

test('首次接入合并：remote 与 local 都保留，id 为键、同 id 取较新 addedAt', () => {
  const remote = [
    { id: 'a', name: 'A.mp3', clean: 'A.mp3', size: 1, time: 100 },
    { id: 'b', name: '同一首.mp3', clean: '同一首.mp3', size: 2, time: 100 },
  ];
  const local = [
    { id: 'a', name: 'A.mp3', clean: 'A.mp3', size: 1, time: 300 },
    { id: 'c', name: '同一首.mp3', clean: '同一首.mp3', size: 3, time: 50 },
    { id: 'd', name: '本机新收藏.mp3', clean: '本机新收藏.mp3', size: 4, time: 200 },
  ];
  const merged = mergeFavoriteItems(remote, local);
  assert.equal(merged.length, 4);
  assert.equal(merged.find((item) => item.id === 'a').time, 300);
  assert.equal(merged.find((item) => item.id === 'b').name, '同一首.mp3');
  assert.equal(merged.find((item) => item.id === 'c').name, '同一首.mp3');
  assert.equal(merged.find((item) => item.id === 'd').name, '本机新收藏.mp3');
  // 同名但不同 id 不能被合并掉。
  assert.equal(new Set(merged.map((item) => item.id)).size, 4);
});

test('没有 id 的旧收藏以 name 为键，空条目被跳过', () => {
  assert.equal(favoriteItemKey({ id: '', name: 'x.mp3' }), 'n:x.mp3');
  assert.equal(favoriteItemKey({ id: '1', name: 'x.mp3' }), 'i:1');
  assert.equal(favoriteItemKey(null), '');
  const merged = mergeFavoriteItems(
    [{ id: '', name: '旧.mp3', time: 10 }],
    [{ id: '', name: '旧.mp3', time: 20 }],
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].time, 20);
});

test('上传前拒绝不符合规则的测试文件名（不触发网络）', async () => {
  await assert.rejects(
    () => uploadFavoritesFile({ cloud: {}, logger: null, name: 'favorites-test.json', text: '{}' }),
    /不符合收藏名单规则/,
  );
});

test('退出登录会清空本机收藏与同步状态并广播空列表', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-fav-test-'));
  let favorites = [
    { id: 'a', name: 'A.mp3', clean: 'A.mp3', size: 1, time: 1 },
  ];
  let savedState = {
    owner: 'old-owner',
    dirty: true,
    syncedOnce: true,
    revision: 7,
    lastFile: '云盘音乐收藏名单-20261219-155320-712.json',
    lastSyncAt: 123,
    lastError: 'x',
  };
  const store = {
    dataDir: tempDir,
    getFavorites: () => favorites.map((item) => ({ ...item })),
    clearFavorites: () => {
      favorites = [];
      return [];
    },
    clearDeletedHistory: () => {
      deletedCleared += 1;
    },
    clearAccountLyrics: () => {
      lyricsCleared += 1;
    },
    setAccountOwner: (owner) => {
      accountOwnerAfter = owner;
      return { changed: true, key: owner || 'guest', previous: 'old-account', migrated: 0 };
    },
    getFavoritesSyncState: () => savedState,
    setFavoritesSyncState: (state) => {
      savedState = state;
    },
  };
  const events = [];
  const statuses = [];
  let deletedCleared = 0;
  let lyricsCleared = 0;
  let accountOwnerAfter = 'old-account';
  const sync = new FavoritesSync({
    store,
    cloud: {},
    logger: { log: () => {} },
    emitStatus: (status) => statuses.push(status),
    emitFavorites: (items) => events.push(items),
  });
  sync.resetForLogout();
  assert.deepEqual(favorites, []);
  assert.deepEqual(events, [[]]);
  assert.equal(savedState.owner, '');
  assert.equal(savedState.dirty, false);
  assert.equal(savedState.syncedOnce, false);
  assert.equal(savedState.revision, 0);
  assert.equal(savedState.lastFile, '');
  assert.equal(statuses.at(-1).state, 'idle');
  assert.equal(statuses.at(-1).count, 0);
  assert.equal(sync.status().state, 'idle');
  assert.equal(deletedCleared, 1, '退出登录必须清掉旧账号的本机删除/恢复墓碑');
  assert.equal(accountOwnerAfter, '', '退出登录必须切到 guest 账号缓存目录');
  assert.equal(lyricsCleared, 0, '退出/换号不删除旧账号歌词缓存（账号分目录保留，换回不重下）');
  const backups = fs.readdirSync(tempDir).filter((name) => name.startsWith('favorites-backup-logout-'));
  assert.equal(backups.length, 1);
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('本机改动会增加 revision、标记 dirty 并排队同步', () => {
  let savedState = null;
  const store = {
    dataDir: '.',
    getFavorites: () => [],
    clearFavorites: () => [],
    getFavoritesSyncState: () => savedState,
    setFavoritesSyncState: (state) => {
      savedState = state;
    },
  };
  const statuses = [];
  const sync = new FavoritesSync({
    store,
    cloud: {},
    logger: { log: () => {} },
    emitStatus: (status) => statuses.push(status),
    emitFavorites: () => {},
  });
  sync.noteLocalChange();
  assert.equal(sync.status().dirty, true);
  assert.equal(sync.status().revision, 1);
  assert.equal(sync.status().state, 'pending');
  assert.equal(statuses.at(-1).state, 'pending');
  sync.dispose();
});

test('同一份共享文件的 lyrics / lyricOffsets / deleted / favoriteRemoved 在 PC 上传收藏时原样保留', () => {
  const extras = {
    lyrics: [{ id: 'song-1', text: '[00:00.000] 测试歌词', updatedAt: 123456 }],
    lyricOffsets: [{ id: 'song-1', offset: 500, updatedAt: 234567 }],
    deleted: [
      { id: 'song-2', name: '测试 - 已删除.mp3', size: 30, deletedAt: 345678 },
      { id: 'song-3', name: '测试 - 已恢复.mp3', size: 40, restoredAt: 456789 },
    ],
    favoriteRemoved: [
      { id: 'song-4', name: '测试 - 已取消收藏.mp3', size: 50, removedAt: 567890 },
    ],
  };
  const text = buildFavoritesText(
    [{ id: 'song-1', name: '测试 - 歌.mp3', clean: '测试 - 歌.mp3', size: 10, time: 1 }],
    extras,
  );
  const root = JSON.parse(text);
  assert.deepEqual(root.lyrics, extras.lyrics);
  assert.deepEqual(root.lyricOffsets, extras.lyricOffsets);
  assert.deepEqual(root.deleted, extras.deleted);
  assert.deepEqual(root.favoriteRemoved, extras.favoriteRemoved);
  assert.deepEqual(parseSharedExtras(text), extras);
  // 没有 extras 时不凭空写空数组，旧客户端/旧文件结构保持兼容。
  const plain = JSON.parse(buildFavoritesText([{ id: 'song-1', name: '测试 - 歌.mp3', time: 1 }]));
  assert.equal('lyrics' in plain, false);
  assert.equal('lyricOffsets' in plain, false);
  assert.equal('deleted' in plain, false);
  assert.equal('favoriteRemoved' in plain, false);
  // 旧文件缺 favoriteRemoved：parseSharedExtras 直接给空数组，旧文件/坏 JSON 都不报错。
  assert.deepEqual(parseSharedExtras('{}'), { favoriteRemoved: [] });
  assert.deepEqual(parseSharedExtras('not json'), { favoriteRemoved: [] });
  const legacyExtras = parseSharedExtras(
    JSON.stringify({ favorites: [], lyrics: [], deleted: [] }),
  );
  assert.deepEqual(legacyExtras.favoriteRemoved, []);
  assert.deepEqual(normalizeFavoriteRemoved(legacyExtras.favoriteRemoved), []);
});

test('deleted[] 墓碑合并：远端较新才应用、本机较新/缺失要补传、时间相同删除优先', () => {
  const localDeleted = [{ id: 'a', name: 'A.mp3', size: 10, deletedAt: 100 }];
  const remoteSame = [{ id: 'a', name: 'A.mp3', size: 10, deletedAt: 100 }];
  let merged = mergeDeletedEvents(localDeleted, remoteSame);
  assert.equal(merged.applied.length, 0);
  assert.equal(merged.needsUpload, false);

  // 远端较新且是恢复：应用远端事件
  merged = mergeDeletedEvents(localDeleted, [
    { id: 'a', name: 'A.mp3', size: 10, restoredAt: 200 },
  ]);
  assert.equal(merged.applied.length, 1);
  assert.equal(merged.applied[0].deleted, false);
  assert.equal(merged.applied[0].at, 200);
  assert.equal(merged.needsUpload, false);

  // 本机较新：不应用远端旧事件，需要补传
  merged = mergeDeletedEvents(localDeleted, [
    { id: 'a', name: 'A.mp3', size: 10, restoredAt: 50 },
  ]);
  assert.equal(merged.applied.length, 0);
  assert.equal(merged.needsUpload, true);

  // 本机独有：需要补传；远端独有：应用
  merged = mergeDeletedEvents(localDeleted, [
    { id: 'b', name: 'B.mp3', size: 20, restoredAt: 300 },
  ]);
  assert.equal(merged.applied.length, 1);
  assert.equal(merged.applied[0].id, 'b');
  assert.equal(merged.needsUpload, true);

  // 同一时刻冲突：删除优先（两台设备得到同一结论）
  merged = mergeDeletedEvents(
    [{ id: 'c', name: 'C.mp3', size: 30, restoredAt: 400 }],
    [{ id: 'c', name: 'C.mp3', size: 30, deletedAt: 400 }],
  );
  assert.equal(merged.applied.length, 1);
  assert.equal(merged.applied[0].deleted, true);
  assert.equal(merged.needsUpload, false);

  // 无 id 的旧记录按 name+size 归一化，非法条目丢弃
  assert.equal(normalizeDeletedEvents([{ id: '', name: '旧.mp3', size: 7, deletedAt: 0 }]).length, 1);
  assert.equal(normalizeDeletedEvents([{ name: '缺时间.mp3', size: 7 }, null, 'x']).length, 0);
});

test('Store 删除/恢复写墓碑并持久化，applyDeletedEvents 会改曲库与已删除名单', async () => {
  const { Store } = await import('../electron/store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-deleted-test-'));
  try {
    const songA = { id: 'a', name: 'A - 歌.mp3', size: 5000000 };
    const songB = { id: 'b', name: 'B - 歌.mp3', size: 6000000 };
    const store = new Store(dir);
    store.setLibrary([songA, songB]);
    store.deleteSong('a');
    let events = store.getDeletedEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].id, 'a');
    assert.equal(events[0].deletedAt > 0, true);
    assert.equal(store.containsDeleted('a', songA.name, songA.size), true);

    store.restoreDeleted(store.listDeleted()[0]);
    events = store.getDeletedEvents();
    assert.equal(events.length, 1);
    assert.equal(events[0].restoredAt > 0, true);
    assert.equal(store.containsDeleted('a', songA.name, songA.size), false);

    // 远端把 B 删除 → 应用后 B 从曲库消失、进入已删除名单
    assert.equal(
      store.applyDeletedEvents([
        { id: 'b', name: songB.name, size: songB.size, deleted: true, at: 123456789 },
      ]),
      true,
    );
    assert.equal(store.getLibrary().some((s) => s.id === 'b'), false);
    assert.equal(store.listDeleted().some((r) => r.id === 'b'), true);

    // 重新打开（新 Store）能读回墓碑和恢复记录
    const reopened = new Store(dir);
    assert.equal(reopened.containsDeleted('b', songB.name, songB.size), true);
    assert.equal(
      reopened.getDeletedEvents().some((e) => e.id === 'a' && e.restoredAt > 0),
      true,
    );
    // 远端恢复 B → 删除记录移除、恢复墓碑写入、B 回到曲库
    reopened.applyDeletedEvents([
      { id: 'b', name: songB.name, size: songB.size, deleted: false, at: 223456789 },
    ]);
    assert.equal(reopened.containsDeleted('b', songB.name, songB.size), false);
    assert.equal(reopened.getLibrary().some((s) => s.id === 'b'), true);
    assert.equal(
      reopened.getDeletedEvents().some((e) => e.id === 'b' && e.restoredAt === 223456789),
      true,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('收藏页按基础歌名合并同名收藏，优先保留收藏版本（含旧版/多收藏）', () => {
  assert.equal(versionBaseTitle('起风了（旧版）'), '起风了');
  assert.equal(versionBaseTitle('起风了 (Live)'), '起风了');
  assert.equal(versionBaseTitle('小丑面具 (2013现场)'), '小丑面具');
  assert.equal(versionBaseTitle('起风了'), '起风了');
  assert.equal(versionBaseTitle('（仅括号）'), '（仅括号）');

  const songs = [
    { id: 'a1', name: '买辣椒也用券 - 起风了 [mqms2].mp3', size: 12944433 },
    { id: 'a2', name: '买辣椒也用券 - 起风了（旧版）.flac', size: 38816037 },
    { id: 'a3', name: '买辣椒也用券 - 起风了.mp3', size: 30000000 },
    { id: 'h1', name: '名决 - 黄沙.mp3', size: 13228037 },
    { id: 't1', name: '许嵩 - 清明雨上 [mqms2].flac', size: 24000000 },
    { id: 't2', name: '许嵩 - 清明雨上 [mqms2].flac', size: 23900000 },
    { id: 'other', name: '周杰伦 - 晴天.flac', size: 30000000 },
  ];
  const favorites = [
    { id: 'a1', name: '买辣椒也用券 - 起风了 [mqms2].mp3', clean: '', size: 12944433, time: 100 },
    { id: 'a2', name: '买辣椒也用券 - 起风了（旧版）.flac', clean: '', size: 38816037, time: 200 },
    { id: 'a3', name: '买辣椒也用券 - 起风了.mp3', clean: '', size: 30000000, time: 50 },
    // 云端旧 id 已不在本机曲库，靠 name + size 恢复显示。
    { id: 'old-huangsha', name: '名决 - 黄沙.mp3', clean: '', size: 13228037, time: 400 },
    { id: 't1', name: '许嵩 - 清明雨上 [mqms2].flac', clean: '', size: 24000000, time: 300 },
    { id: 't2', name: '许嵩 - 清明雨上 [mqms2].flac', clean: '', size: 23900000, time: 250 },
    { id: 'missing', name: '不存在的歌.mp3', clean: '', size: 1, time: 500 },
  ];
  const rows = favoriteGroupedSongs(songs, favorites, '');
  assert.deepEqual(rows.map((song) => song.id), ['h1', 't1', 'a2']);
  assert.equal(rows.find((song) => song.id === 'a2').size, 38816037);
  // “同名歌曲合并”关闭时：每条收藏按自己的版本显示，不合并、不带出同名的未收藏版本。
  const separateRows = favoriteGroupedSongs(songs, favorites, '', { merge: false });
  assert.deepEqual(separateRows.map((song) => song.id), ['h1', 't1', 't2', 'a2', 'a1', 'a3']);
  assert.deepEqual(favoriteGroupedSongs(songs, favorites, '黄沙').map((song) => song.id), ['h1']);
  assert.deepEqual(favoriteGroupedSongs(songs, favorites, '起风了').map((song) => song.id), ['a2']);
  assert.equal(favoriteGroupedSongs(songs, [], '').length, 0);
});

// ---------------------------------------------------------------------------
// 同步标准 v2（SYNC-STANDARD-v2.md）：favoriteRemoved 收藏墓碑 + merge-first
// ---------------------------------------------------------------------------

test('v2 纯函数：key 规则、同 key 取最大事件、无效墓碑丢弃、签名比较与缺省时间', () => {
  assert.equal(favoriteItemKey({ id: '7', name: 'x.mp3' }), 'i:7');
  assert.equal(favoriteItemKey({ id: '', name: 'x.mp3' }), 'n:x.mp3');
  assert.equal(favoriteItemKey({ id: 0, name: 'zero.mp3' }), 'i:0');
  assert.equal(favoriteItemKey(null), '');
  assert.equal(favoriteAddedAt({ addedAt: 123 }), 123);
  assert.equal(favoriteAddedAt({ time: 456 }), 456);
  assert.equal(favoriteAddedAt({ addedAt: 0, time: 456 }), 456, '旧内部 time 字段兼容映射');
  assert.equal(favoriteAddedAt({}), 0);
  assert.equal(normalizeFavoriteRecord({ name: '无 id.mp3', time: 9 }).addedAt, 9);
  assert.equal(normalizeFavoriteRecord({ id: 'only-id' }).addedAt, 0);
  assert.equal(normalizeFavoriteRecord(null), null);

  // 多条收藏取最大 addedAt；缺 addedAt 当作 0
  let merged = mergeFavoritesV2(
    [
      { id: 'a', name: 'A.mp3', size: 1, addedAt: 100 },
      { id: 'a', name: 'A.mp3', size: 1, addedAt: 400 },
    ],
    [],
    [
      { id: 'a', name: 'A.mp3', size: 1, time: 300 },
      { id: '', name: '无 id.mp3', size: 2, addedAt: 50 },
    ],
    [],
  );
  assert.equal(merged.favorites.length, 2);
  assert.equal(merged.favorites.find((item) => item.id === 'a').addedAt, 400);
  assert.equal(merged.favorites.find((item) => item.name === '无 id.mp3').addedAt, 50);
  assert.equal(merged.favorites.find((item) => item.name === '无 id.mp3').time, 50);

  // 多条墓碑取最大 removedAt；无 id 的也用 name 作为 key
  merged = mergeFavoritesV2(
    [],
    [
      { id: 'a', name: 'A.mp3', removedAt: 100 },
      { id: 'a', name: 'A.mp3', removedAt: 800 },
    ],
    [],
    [
      { id: '', name: '无 id.mp3', removedAt: 200 },
      { name: '无 id.mp3', removedAt: 900 },
    ],
  );
  assert.deepEqual(merged.favorites, []);
  assert.equal(merged.favoriteRemoved.find((item) => item.id === 'a').removedAt, 800);
  assert.equal(merged.favoriteRemoved.find((item) => item.name === '无 id.mp3').removedAt, 900);

  // 无效墓碑（removedAt<=0 / 无 key）丢弃；缺 addedAt 的收藏保留但 addedAt=0
  merged = mergeFavoritesV2(
    [{ id: 'b', name: 'B.mp3', size: 3 }],
    [
      { id: 'b', name: 'B.mp3', removedAt: 0 },
      { id: '', name: '' },
      { id: 'c', removedAt: 5 },
      'bad',
    ],
    [],
    [],
  );
  assert.equal(merged.favorites.length, 1);
  assert.equal(merged.favorites[0].addedAt, 0);
  assert.equal(merged.favoriteRemoved.length, 1);
  assert.equal(merged.favoriteRemoved[0].id, 'c');

  // 与 Android favoriteSig / tombstoneSig 同口径：key → 值；顺序无关
  assert.equal(
    favoriteListsEqual(
      [{ id: 'a', name: 'A.mp3', size: 1, addedAt: 10 }],
      [{ id: 'a', name: 'A.mp3', size: 1, addedAt: 10 }],
    ),
    true,
  );
  assert.equal(
    favoriteListsEqual(
      [{ id: 'a', name: 'A.mp3', size: 1, addedAt: 10 }],
      [{ id: 'a', name: 'A.mp3', size: 1, addedAt: 11 }],
    ),
    false,
  );
  assert.equal(
    favoriteRemovedListsEqual(
      [{ id: 'a', name: 'A.mp3', size: 1, removedAt: 10 }],
      [{ id: 'a', name: 'A.mp3', size: 1, removedAt: 10 }],
    ),
    true,
  );
  assert.equal(
    favoriteRemovedListsEqual(
      [{ id: 'a', name: 'A.mp3', size: 1, removedAt: 10 }],
      [{ id: 'a', name: 'A.mp3', size: 1, removedAt: 11 }],
    ),
    false,
  );
});

test('§4-1 手机取消收藏 X(removedAt=1000) 胜过电脑旧收藏 X(addedAt=500)：合并无 X、保留 X 墓碑', async () => {
  const remoteRemoved = [tomb('x', 'X - 歌.mp3', 1000)];
  const local = [fav('x', 'X - 歌.mp3', 500)];
  const merged = mergeFavoritesV2([], remoteRemoved, local, []);
  assert.deepEqual(merged.favorites, []);
  assert.equal(merged.favoriteRemoved.length, 1);
  assert.equal(merged.favoriteRemoved[0].id, 'x');
  assert.equal(merged.favoriteRemoved[0].removedAt, 1000);
  assert.equal(merged.favoriteRemoved[0].name, 'X - 歌.mp3');
  assert.equal(merged.favoriteRemoved[0].size, 10);

  // 完整 mock 同步：下载远端 → 合并落本机（与 remote 无差异 → 不上传）
  const cloud = createFakeCloud();
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [],
    favoriteRemoved: remoteRemoved,
  });
  const { dir, store } = createStoreFixture({ favorites: local });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.deepEqual(store.getFavorites(), []);
    assert.deepEqual(store.getFavoriteRemoved(), remoteRemoved);
    assert.equal(uploader.uploads.length, 0);
    assert.deepEqual(cloud.files.map((file) => file.name), [latest.name]);
    assert.equal(cloud.downloads[0], latest.id);
    assert.equal(store.getFavoritesSyncState().lastFile, latest.name);
    assert.equal(store.getFavoritesSyncState().dirty, false);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('v2 账号隔离：clearAccountLyrics 清 chosen/meta 歌词缓存并重置全局歌词偏移', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-fav-v2-'));
  try {
    const store = new Store(dir);
    const song = { id: 'lyr-a', name: 'LyrA.mp3', size: 3 * 1024 * 1024 };
    store.chooseLyric(song, '[00:01.00] A 账号改过的歌词', '自定义');
    store.writeMetaLyric('lyr-other', '[00:02.00] 自动缓存歌词', '自动匹配', false);
    fs.writeFileSync(path.join(store.dirs.meta, 'lyr-a.off'), '500', 'utf8');
    fs.writeFileSync(path.join(store.dirs.meta, 'lyr-a.miss'), '', 'utf8');
    store.updateSettings({ lyricOffsetMs: 500 });
    assert.equal(store.getChosenLyric(song).lrc.includes('A 账号'), true);
    assert.equal(fs.existsSync(path.join(store.dirs.meta, 'lyr-other.lrc')), true);
    store.clearAccountLyrics();
    assert.equal(store.getChosenLyric(song), null);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(store.accountDataDir, 'chosen_lyrics.json'), 'utf8')),
      {},
    );
    for (const ext of ['lrc', 'src', 'chosen', 'off', 'miss']) {
      assert.equal(fs.existsSync(path.join(store.dirs.meta, `lyr-a.${ext}`)), false, `lyr-a.${ext} 应被清掉`);
    }
    assert.equal(fs.existsSync(path.join(store.dirs.meta, 'lyr-other.lrc')), false, '自动缓存歌词也应清掉');
    assert.equal(store.getSettings().lyricOffsetMs, 0, '全局歌词偏移应重置');
    const reopened = new Store(dir);
    assert.equal(reopened.getChosenLyric(song), null);
    assert.equal(reopened.getSettings().lyricOffsetMs, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('§4-2 电脑 dirty 新加 Y、远端仅歌词/偏移更新：仍先下载合并，Y 与歌词/偏移都保留并上传', async () => {
  const cloud = createFakeCloud();
  const lyrics = [{ id: 's1', text: '[00:00.000] 手机刚改的歌词', updatedAt: 5000 }];
  const lyricOffsets = [{ id: 's1', offset: 500, updatedAt: 5000 }];
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('x', 'X - 歌.mp3', 500)],
    lyrics,
    lyricOffsets,
    favoriteRemoved: [],
  });
  const { dir, store } = createStoreFixture({
    favorites: [fav('x', 'X - 歌.mp3', 500), fav('y', 'Y - 新歌.mp3', 2000)],
    state: { dirty: true, revision: 1, syncedOnce: true },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(cloud.downloads[0], latest.id, 'dirty 也必须先下载最新远端');
    assert.equal(uploader.uploads.length, 1);
    const uploaded = JSON.parse(uploader.uploads[0].text);
    assert.deepEqual(uploaded.favorites.map((f) => f.id).sort(), ['x', 'y']);
    assert.equal(uploaded.favorites.find((f) => f.id === 'y').addedAt, 2000);
    assert.deepEqual(uploaded.lyrics, lyrics);
    assert.deepEqual(uploaded.lyricOffsets, lyricOffsets);
    assert.deepEqual(uploaded.favoriteRemoved, []);
    assert.equal(uploaded.format, 1);
    assert.equal(store.getFavorites().length, 2);
    assert.equal(store.getFavoritesSyncState().dirty, false);
    assert.deepEqual(cloud.files.map((f) => f.name), [uploader.uploads[0].name]);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('§4-3 电脑重新收藏 X(addedAt=3000) 胜过手机墓碑 removedAt=1000：收藏赢、本地/上传均无 X 墓碑', async () => {
  const pure = mergeFavoritesV2(
    [],
    [tomb('x', 'X - 歌.mp3', 1000)],
    [fav('x', 'X - 歌.mp3', 3000)],
    [tomb('x', 'X - 歌.mp3', 1000)],
  );
  assert.equal(pure.favorites.length, 1);
  assert.equal(pure.favorites[0].id, 'x');
  assert.equal(pure.favorites[0].addedAt, 3000);
  assert.deepEqual(pure.favoriteRemoved, []);

  const cloud = createFakeCloud();
  cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [],
    favoriteRemoved: [tomb('x', 'X - 歌.mp3', 1000)],
  });
  const { dir, store } = createStoreFixture({
    favorites: [fav('x', 'X - 歌.mp3', 3000)],
    tombstones: [tomb('x', 'X - 歌.mp3', 1000)],
    state: { syncedOnce: true },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(uploader.uploads.length, 1);
    const uploaded = JSON.parse(uploader.uploads[0].text);
    assert.deepEqual(
      uploaded.favorites.map((f) => ({ id: f.id, addedAt: f.addedAt })),
      [{ id: 'x', addedAt: 3000 }],
    );
    assert.deepEqual(uploaded.favoriteRemoved, []);
    assert.deepEqual(
      store.getFavorites().map((f) => ({ id: f.id, time: f.time, addedAt: f.addedAt })),
      [{ id: 'x', time: 3000, addedAt: 3000 }],
    );
    assert.deepEqual(store.getFavoriteRemoved(), []);
    assert.deepEqual(cloud.files.map((f) => f.name), [uploader.uploads[0].name]);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('§4-4 removedAt == addedAt → 删除优先（双向）；多 1ms 则收藏胜', () => {
  const remoteWins = mergeFavoritesV2(
    [],
    [tomb('x', 'X - 歌.mp3', 1000)],
    [fav('x', 'X - 歌.mp3', 1000)],
    [],
  );
  assert.deepEqual(remoteWins.favorites, []);
  assert.equal(remoteWins.favoriteRemoved.length, 1);
  assert.equal(remoteWins.favoriteRemoved[0].removedAt, 1000);

  // 本地取消 vs 远端同时间收藏：仍删除优先
  const localWins = mergeFavoritesV2(
    [fav('x', 'X - 歌.mp3', 1000)],
    [],
    [],
    [tomb('x', 'X - 歌.mp3', 1000)],
  );
  assert.deepEqual(localWins.favorites, []);
  assert.equal(localWins.favoriteRemoved.length, 1);
  assert.equal(localWins.favoriteRemoved[0].removedAt, 1000);

  // 同一个 key 同时出现在本地收藏与本地墓碑：同时间也删除优先
  const sameDevice = mergeFavoritesV2(
    [],
    [],
    [fav('x', 'X - 歌.mp3', 1000)],
    [tomb('x', 'X - 歌.mp3', 1000)],
  );
  assert.deepEqual(sameDevice.favorites, []);
  assert.equal(sameDevice.favoriteRemoved.length, 1);

  const addWins = mergeFavoritesV2(
    [],
    [tomb('x', 'X - 歌.mp3', 1000)],
    [fav('x', 'X - 歌.mp3', 1001)],
    [],
  );
  assert.equal(addWins.favorites.length, 1);
  assert.equal(addWins.favorites[0].addedAt, 1001);
  assert.deepEqual(addWins.favoriteRemoved, []);
});

test('§4-5 旧收藏缺 addedAt 按 0：remote 墓碑 removedAt>0 胜；迁移回写不凭空造 addedAt', async () => {
  const legacyFav = { id: 'legacy', name: '旧收藏 - 无时间.mp3', size: 9 };
  assert.equal(parseFavoritesText(JSON.stringify({ favorites: [legacyFav] }))[0].time, 0);
  assert.equal(
    parseFavoritesText(JSON.stringify({ favorites: [{ id: 't', name: 'T.mp3', time: 777 }] }))[0]
      .time,
    777,
    '旧内部 time 字段可兼容映射',
  );

  const cancelled = mergeFavoritesV2(
    [],
    [tomb('legacy', legacyFav.name, 1000, 9)],
    [legacyFav],
    [],
  );
  assert.deepEqual(cancelled.favorites, []);
  assert.equal(cancelled.favoriteRemoved.length, 1);
  assert.equal(cancelled.favoriteRemoved[0].removedAt, 1000);

  // 没被取消的旧收藏保留，addedAt=0；buildFavoritesText 回写仍是 0
  const kept = mergeFavoritesV2([], [], [legacyFav], []);
  assert.equal(kept.favorites.length, 1);
  assert.equal(kept.favorites[0].addedAt, 0);
  assert.equal(kept.favorites[0].time, 0);
  const built = JSON.parse(buildFavoritesText(kept.favorites));
  assert.equal(built.favorites[0].addedAt, 0);
  assert.equal(built.favorites[0].name, legacyFav.name);

  // 旧 favorites.json（既无 addedAt 也无 time）→ Store 载入 time/addedAt 都是 0；
  // 同步上传回写 addedAt: 0，而不是 Date.now()。
  const cloud = createFakeCloud();
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [{ ...legacyFav }],
    favoriteRemoved: [],
  });
  const { dir, store } = createStoreFixture({
    rawFavorites: JSON.stringify({ items: [legacyFav] }),
    state: { dirty: true, revision: 1, syncedOnce: true },
  });
  assert.equal(store.getFavorites()[0].time, 0);
  assert.equal(store.getFavorites()[0].addedAt, 0);
  assert.deepEqual(store.getFavoriteRemoved(), []);
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(uploader.uploads.length, 1);
    const uploaded = JSON.parse(uploader.uploads[0].text);
    assert.equal(uploaded.favorites[0].id, 'legacy');
    assert.equal(uploaded.favorites[0].addedAt, 0, '旧收藏回写不能造新 addedAt');
    assert.equal(store.getFavorites()[0].addedAt, 0);
    assert.notEqual(uploader.uploads[0].name, latest.name);
    assert.equal(store.getFavoritesSyncState().lastFile, uploader.uploads[0].name);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('§4-6 只有歌词/偏移（无收藏）也要上传建立名单；全空则不同步成功', async () => {
  const noLatest = { latest: null };
  assert.equal(shouldUploadFavorites({ ...noLatest, lyricsNeedUpload: true }), true);
  assert.equal(shouldUploadFavorites({ ...noLatest, lyricOffsetsNeedUpload: true }), true);
  assert.equal(shouldUploadFavorites({ ...noLatest, deletedNeedUpload: true }), true);
  assert.equal(
    shouldUploadFavorites({ ...noLatest, mergedFavorites: [fav('a', 'A.mp3', 1)] }),
    true,
  );
  assert.equal(
    shouldUploadFavorites({ ...noLatest, mergedRemoved: [tomb('a', 'A.mp3', 1)] }),
    true,
  );
  assert.equal(shouldUploadFavorites(noLatest), false);

  // 有 latest 时收藏相同，但本地歌词/偏移较新（needsUpload）仍要补传
  assert.equal(
    shouldUploadFavorites({
      latest: { id: '1' },
      remoteFavorites: [],
      mergedFavorites: [],
      lyricsNeedUpload: true,
    }),
    true,
  );
  assert.equal(
    shouldUploadFavorites({
      latest: { id: '1' },
      remoteFavorites: [],
      mergedFavorites: [],
      lyricOffsetsNeedUpload: true,
    }),
    true,
  );
  assert.equal(
    shouldUploadFavorites({ latest: { id: '1' }, remoteFavorites: [], mergedFavorites: [] }),
    false,
  );
  // latest.legacy（旧前缀）即使内容相同也必须迁移上传
  assert.equal(
    shouldUploadFavorites({
      latest: { id: '1', legacy: true },
      remoteFavorites: [],
      mergedFavorites: [],
    }),
    true,
  );

  // PC 端可实际落地的“无收藏”场景：无 latest，本机只有取消墓碑 → 上传建立名单
  const cloud = createFakeCloud();
  const { dir, store } = createStoreFixture({
    favorites: [],
    tombstones: [tomb('x', 'X - 歌.mp3', 1000)],
    state: { dirty: true, revision: 1, syncedOnce: false },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(uploader.uploads.length, 1);
    const uploaded = JSON.parse(uploader.uploads[0].text);
    assert.deepEqual(uploaded.favorites, []);
    assert.deepEqual(uploaded.favoriteRemoved, [tomb('x', 'X - 歌.mp3', 1000)]);
    assert.deepEqual(store.getFavoriteRemoved(), [tomb('x', 'X - 歌.mp3', 1000)]);
    assert.equal(store.getFavoritesSyncState().syncedOnce, true);
    assert.equal(store.getFavoritesSyncState().lastFile, uploader.uploads[0].name);
  } finally {
    sync.dispose();
    cleanup(dir);
  }

  // 无 latest 且本机全空：不同步成功，不建空名单
  const emptyCloud = createFakeCloud();
  const empty = createStoreFixture({ state: { syncedOnce: false } });
  const emptyUploader = emptyCloud.uploader();
  const emptySync = createSync({ store: empty.store, cloud: emptyCloud, uploadFile: emptyUploader.uploadFile });
  try {
    const result = await emptySync.sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(emptyUploader.uploads.length, 0);
    assert.equal(emptyCloud.files.length, 0);
    assert.equal(empty.store.getFavoritesSyncState().syncedOnce, true);
    assert.equal(empty.store.getFavoritesSyncState().dirty, false);
  } finally {
    emptySync.sync.dispose();
    cleanup(empty.dir);
  }
});

test('§4-7 无本地改动且合并结果等于 remote：不上传，只删比 latest 旧的文件并保留 latest', async () => {
  const cloud = createFakeCloud();
  const oldFile = cloud.addFile(FILE_OLD, { app: '云盘音乐', format: 1, favorites: [] });
  const latestPayload = {
    app: '云盘音乐',
    format: 1,
    favorites: [{ id: 'x', name: 'X - 歌.mp3', size: 10, addedAt: 500 }],
    favoriteRemoved: [],
  };
  const latest = cloud.addFile(FILE_LATEST, latestPayload);
  const { dir, store } = createStoreFixture({
    favorites: [fav('x', 'X - 歌.mp3', 500)],
    state: { syncedOnce: true },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(uploader.uploads.length, 0, '合并结果等于 remote 时不能上传');
    assert.deepEqual(cloud.files.map((f) => f.name), [latest.name], '只保留 latest');
    assert.deepEqual(cloud.deleted, [oldFile.name], '只删比 latest 旧的文件');
    assert.equal(cloud.downloads[0], latest.id);
    const state = store.getFavoritesSyncState();
    assert.equal(state.dirty, false);
    assert.equal(state.syncedOnce, true);
    assert.equal(state.lastFile, latest.name);
    assert.equal(store.getFavorites()[0].id, 'x');
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('§4-8 上传失败：旧文件仍在、dirty 仍 true、本机合并结果保留；下次重试成功后删旧', async () => {
  const cloud = createFakeCloud();
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('x', 'X - 歌.mp3', 500)],
    favoriteRemoved: [],
  });
  const { dir, store } = createStoreFixture({
    favorites: [fav('x', 'X - 歌.mp3', 500), fav('y', 'Y - 新歌.mp3', 2000)],
    state: { dirty: true, revision: 1, syncedOnce: true },
  });
  const uploader = cloud.uploader({ fail: (attempt) => attempt === 1 });
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const first = await sync.requestManual();
    assert.equal(first.ok, false);
    assert.match(first.message, /模拟上传失败/);
    assert.equal(uploader.attempts, 1);
    assert.deepEqual(cloud.files.map((f) => f.name), [latest.name], '失败不能删旧文件');
    assert.equal(cloud.files.length, 1);
    const failedState = store.getFavoritesSyncState();
    assert.equal(failedState.dirty, true, '上传失败必须保留 dirty');
    assert.equal(failedState.lastFile, '');
    assert.match(failedState.lastError, /模拟上传失败/);
    // 本机合并结果已先落盘（Y 还在），等待重试
    assert.deepEqual(store.getFavorites().map((f) => f.id).sort(), ['x', 'y']);

    // 下一次自动重试（mock）：上传成功 → 才删旧、dirty 清零
    const second = await sync.requestSync({ retry: true });
    assert.equal(second.ok, true);
    assert.equal(uploader.attempts, 2);
    assert.equal(uploader.uploads.length, 1);
    assert.deepEqual(cloud.files.map((f) => f.name), [uploader.uploads[0].name]);
    assert.equal(cloud.deleted.includes(latest.name), true);
    const okState = store.getFavoritesSyncState();
    assert.equal(okState.dirty, false);
    assert.equal(okState.lastFile, uploader.uploads[0].name);
    assert.equal(okState.lastError, '');
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('§4-9 两端同时：手机取消 X(removedAt=2000)、电脑新增 Y(addedAt=2000) → X 取消、Y 保留', async () => {
  const remotePayload = {
    app: '云盘音乐',
    format: 1,
    favorites: [],
    favoriteRemoved: [tomb('x', 'X - 歌.mp3', 2000)],
  };
  const pure = mergeFavoritesV2(
    [],
    remotePayload.favoriteRemoved,
    [fav('x', 'X - 歌.mp3', 500), fav('y', 'Y - 新歌.mp3', 2000)],
    [],
  );
  assert.deepEqual(pure.favorites.map((f) => ({ id: f.id, addedAt: f.addedAt })), [
    { id: 'y', addedAt: 2000 },
  ]);
  assert.deepEqual(
    pure.favoriteRemoved.map((t) => ({ id: t.id, removedAt: t.removedAt })),
    [{ id: 'x', removedAt: 2000 }],
  );

  const cloud = createFakeCloud();
  cloud.addFile(FILE_LATEST, remotePayload);
  const { dir, store } = createStoreFixture({
    favorites: [fav('x', 'X - 歌.mp3', 500), fav('y', 'Y - 新歌.mp3', 2000)],
    state: { dirty: true, revision: 1, syncedOnce: true },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(uploader.uploads.length, 1);
    const uploaded = JSON.parse(uploader.uploads[0].text);
    assert.deepEqual(
      uploaded.favorites.map((f) => ({ id: f.id, addedAt: f.addedAt })),
      [{ id: 'y', addedAt: 2000 }],
    );
    assert.deepEqual(
      uploaded.favoriteRemoved.map((t) => ({ id: t.id, removedAt: t.removedAt })),
      [{ id: 'x', removedAt: 2000 }],
    );
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['y']);
    assert.deepEqual(
      store.getFavoriteRemoved().map((t) => ({ id: t.id, removedAt: t.removedAt })),
      [{ id: 'x', removedAt: 2000 }],
    );
    assert.deepEqual(cloud.files.map((f) => f.name), [uploader.uploads[0].name]);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('§4-10 dirty 仅因删除记录/歌词：先下载合并，远端新增收藏 A 不丢，并保留歌词/删除事件', async () => {
  const lyrics = [{ id: 's9', text: '[00:00.000] 远端歌词', updatedAt: 9000 }];
  const cloud = createFakeCloud();
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('a', 'A - 手机新加.mp3', 500)],
    lyrics,
    favoriteRemoved: [],
    deleted: [],
  });
  const { dir, store } = createStoreFixture({
    favorites: [],
    state: { dirty: true, revision: 1, syncedOnce: true },
  });
  store.addDeleted({ id: 'd1', name: 'D - 本机删除.mp3', size: 30 }, 1500);
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(cloud.downloads[0], latest.id, 'dirty 仅因删除记录也必须先下载远端');
    assert.equal(uploader.uploads.length, 1);
    const uploaded = JSON.parse(uploader.uploads[0].text);
    assert.deepEqual(
      uploaded.favorites.map((f) => ({ id: f.id, addedAt: f.addedAt })),
      [{ id: 'a', addedAt: 500 }],
      '远端新增收藏 A 不能丢',
    );
    assert.deepEqual(uploaded.lyrics, lyrics);
    assert.deepEqual(uploaded.deleted, [
      { id: 'd1', name: 'D - 本机删除.mp3', size: 30, deletedAt: 1500 },
    ]);
    assert.deepEqual(uploaded.favoriteRemoved, []);
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['a'], '远端新增收藏已落本机');
    assert.equal(store.getFavoritesSyncState().dirty, false);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('v2 旧前缀 legacy 名单：先下载合并再迁移上传，favoriteRemoved/歌词原样带入', async () => {
  const cloud = createFakeCloud();
  cloud.addFile(FILE_LEGACY, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('r', 'R - 远端.mp3', 100), fav('x', 'X - 被取消.mp3', 100)],
    favoriteRemoved: [tomb('x', 'X - 被取消.mp3', 2000)],
    lyrics: [{ id: 's', text: 'legacy lyric', updatedAt: 123 }],
  });
  const { dir, store } = createStoreFixture({
    favorites: [
      fav('r', 'R - 远端.mp3', 100),
      fav('x', 'X - 被取消.mp3', 500),
      fav('l', 'L - 本机.mp3', 1500),
    ],
    state: { syncedOnce: false },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(uploader.uploads.length, 1);
    const uploaded = JSON.parse(uploader.uploads[0].text);
    assert.deepEqual(uploaded.favorites.map((f) => f.id), ['r', 'l']);
    assert.deepEqual(uploaded.favoriteRemoved, [tomb('x', 'X - 被取消.mp3', 2000)]);
    assert.deepEqual(uploaded.lyrics, [{ id: 's', text: 'legacy lyric', updatedAt: 123 }]);
    assert.equal(isFavoritesFileName(uploader.uploads[0].name), true);
    assert.equal(uploader.uploads[0].name.startsWith('云盘音乐收藏名单-'), true);
    assert.deepEqual(
      cloud.files.map((f) => f.name),
      [uploader.uploads[0].name],
      '迁移后删旧前缀文件',
    );
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['r', 'l']);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('v2 deleted[] 整合保留：远端较新删除事件应用本机并广播，已相等则不上传', async () => {
  const cloud = createFakeCloud();
  cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('a', 'A.mp3', 500)],
    deleted: [{ id: 't', name: 'T - 远端删.mp3', size: 40, deletedAt: 2000 }],
    favoriteRemoved: [],
  });
  const { dir, store } = createStoreFixture({ favorites: [fav('a', 'A.mp3', 500)] });
  store.setLibrary([
    { id: 't', name: 'T - 远端删.mp3', size: 40 },
    { id: 'a', name: 'A.mp3', size: 10 },
  ]);
  const uploader = cloud.uploader();
  const { sync, libraryEvents } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.equal(uploader.uploads.length, 0);
    assert.equal(store.getLibrary().some((s) => s.id === 't'), false);
    assert.equal(store.containsDeleted('t', 'T - 远端删.mp3', 40), true);
    assert.equal(libraryEvents.length, 1);
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['a']);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('v2 并发：下载完发现本机 revision 变了 → 本轮重试，不应用旧合并结果、不上传', async () => {
  const cloud = createFakeCloud();
  cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('remote', 'R - 远端新加.mp3', 500)],
    favoriteRemoved: [],
  });
  const { dir, store } = createStoreFixture({
    favorites: [fav('local', 'L - 本机.mp3', 400)],
    state: { syncedOnce: true },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  const originalDownload = cloud.downloadFileText;
  cloud.downloadFileText = async (id) => {
    const text = await originalDownload(id);
    sync.noteLocalChange({ userAction: false });
    return text;
  };
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, false);
    assert.match(result.message, /同步期间有改动|正在重试/);
    assert.equal(uploader.uploads.length, 0);
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['local'], '不应用旧合并结果');
    assert.equal(store.getFavoritesSyncState().dirty, true);
    assert.equal(sync.status().dirty, true);
    assert.equal(cloud.files.length, 1);

    // 关掉钩子后再同步一次：重新下载 → 合并 local + remote → 上传
    cloud.downloadFileText = originalDownload;
    const retry = await sync.requestManual();
    assert.equal(retry.ok, true);
    assert.equal(uploader.uploads.length, 1);
    const uploaded = JSON.parse(uploader.uploads[0].text);
    assert.deepEqual(uploaded.favorites.map((f) => f.id).sort(), ['local', 'remote']);
    assert.equal(store.getFavoritesSyncState().dirty, false);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('v2 代次：同步途中退出登录使本轮失效，不把旧合并结果写回', async () => {
  const cloud = createFakeCloud();
  cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('remote', 'R - 远端.mp3', 500)],
    favoriteRemoved: [],
  });
  const { dir, store } = createStoreFixture({
    favorites: [fav('local', 'L - 本机.mp3', 400)],
    state: { syncedOnce: true },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  const originalDownload = cloud.downloadFileText;
  cloud.downloadFileText = async (id) => {
    const text = await originalDownload(id);
    sync.resetForLogout();
    return text;
  };
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, false);
    assert.equal(result.cancelled, true);
    assert.equal(uploader.uploads.length, 0);
    assert.deepEqual(store.getFavorites(), []);
    assert.deepEqual(store.getFavoriteRemoved(), []);
    assert.equal(store.getFavoritesSyncState().dirty, false);
    assert.equal(cloud.files.length, 1, '云端名单保留');
    assert.equal(sync.status().state, 'idle');
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('Store v2：旧 favorites.json 兼容载入、取消写墓碑、重新收藏清墓碑、replace/clear 同时落盘', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-fav-store-v2-'));
  try {
    // 旧格式：{items} 无 addedAt/time、无 removed；另含旧内部 time 字段
    fs.writeFileSync(
      path.join(dir, 'favorites.json'),
      JSON.stringify({
        items: [
          { id: 'legacy', name: '旧收藏.mp3', size: 7 },
          { id: 'timed', name: '带 time.mp3', size: 8, time: 1234 },
        ],
      }),
    );
    let store = new Store(dir);
    let favs = store.getFavorites();
    assert.equal(favs.length, 2);
    assert.equal(favs.find((f) => f.id === 'legacy').time, 0);
    assert.equal(favs.find((f) => f.id === 'legacy').addedAt, 0);
    assert.equal(favs.find((f) => f.id === 'timed').time, 1234);
    assert.equal(favs.find((f) => f.id === 'timed').addedAt, 1234);
    assert.deepEqual(store.getFavoriteRemoved(), []);

    // replaceFavorites(items, removed) 同时落两表且不改时间
    store.replaceFavorites(
      [
        { id: 'a', name: 'A.mp3', size: 10, addedAt: 500 },
        { id: 'b', name: 'B.mp3', size: 11, time: 600 },
      ],
      [{ id: 'c', name: 'C.mp3', size: 12, removedAt: 700 }],
    );
    store = new Store(dir);
    favs = store.getFavorites();
    assert.deepEqual(
      favs.map((f) => ({ id: f.id, addedAt: f.addedAt, time: f.time, size: f.size })),
      [
        { id: 'a', addedAt: 500, time: 500, size: 10 },
        { id: 'b', addedAt: 600, time: 600, size: 11 },
      ],
    );
    assert.deepEqual(store.getFavoriteRemoved(), [
      { id: 'c', name: 'C.mp3', size: 12, removedAt: 700 },
    ]);
    const rawFile = JSON.parse(fs.readFileSync(path.join(dir, 'favorites.json'), 'utf8'));
    assert.equal(Array.isArray(rawFile.items), true);
    assert.equal(Array.isArray(rawFile.removed), true);

    // 取消 a：写墓碑并从收藏移除（removedAt=now，含 id/name/size）
    const beforeRemove = Date.now();
    let res = store.toggleFavorite({ id: 'a', name: 'A.mp3', size: 10 });
    assert.equal(res.favorite, false);
    assert.equal(store.getFavorites().some((f) => f.id === 'a'), false);
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['b']);
    let tombA = store.getFavoriteRemoved().filter((e) => e.id === 'a');
    assert.equal(tombA.length, 1);
    assert.equal(tombA[0].name, 'A.mp3');
    assert.equal(tombA[0].size, 10);
    assert.equal(tombA[0].removedAt >= beforeRemove, true);
    assert.equal(store.getFavoriteRemoved().some((e) => e.id === 'c'), true, '别的 key 墓碑保留');

    // 重新收藏 a：清同 key 墓碑、addedAt=now；别的 key 墓碑保留
    const beforeAdd = Date.now();
    res = store.toggleFavorite({ id: 'a', name: 'A.mp3', size: 10 });
    assert.equal(res.favorite, true);
    assert.equal(store.getFavoriteRemoved().some((e) => e.id === 'a'), false, '重新收藏清同 key 墓碑');
    assert.equal(store.getFavoriteRemoved().some((e) => e.id === 'c'), true);
    const readded = store.getFavorites().find((f) => f.id === 'a');
    assert.equal(readded.addedAt >= beforeAdd, true);
    assert.equal(readded.time, readded.addedAt);

    // 再取消：写回墓碑（单条，removedAt 较新，不重复）
    const beforeSecondRemove = Date.now();
    res = store.toggleFavorite({ id: 'a', name: 'A.mp3', size: 10 });
    assert.equal(res.favorite, false);
    tombA = store.getFavoriteRemoved().filter((e) => e.id === 'a');
    assert.equal(tombA.length, 1);
    assert.equal(tombA[0].removedAt >= beforeSecondRemove, true);
    assert.equal(tombA[0].removedAt >= readded.addedAt, true);

    // 反复「重新收藏 → 取消」仍只保留一条 a 墓碑
    store.toggleFavorite({ id: 'a', name: 'A.mp3', size: 10 });
    store.toggleFavorite({ id: 'a', name: 'A.mp3', size: 10 });
    assert.equal(store.getFavoriteRemoved().filter((e) => e.id === 'a').length, 1);

    // 持久化可重读
    store = new Store(dir);
    assert.equal(store.getFavorites().some((f) => f.id === 'a'), false);
    assert.equal(store.getFavoriteRemoved().some((e) => e.id === 'a' && e.removedAt > 0), true);
    assert.equal(store.getFavoriteRemoved().some((e) => e.id === 'c' && e.removedAt === 700), true);

    // clearFavorites 同时清 favorites + favoriteRemoved
    store.clearFavorites();
    store = new Store(dir);
    assert.deepEqual(store.getFavorites(), []);
    assert.deepEqual(store.getFavoriteRemoved(), []);

    // 旧格式 raw array 也能幂等加载
    fs.writeFileSync(
      path.join(dir, 'favorites.json'),
      JSON.stringify([{ id: 'raw', name: 'Raw.mp3', size: 3 }]),
    );
    store = new Store(dir);
    assert.equal(store.getFavorites().length, 1);
    assert.equal(store.getFavorites()[0].time, 0);
    assert.deepEqual(store.getFavoriteRemoved(), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2 账号隔离：clearDeletedHistory 清空本机删除/恢复墓碑并落盘，不影响其它账号文件', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-fav-v2-'));
  try {
    const store = new Store(dir);
    const song = { id: 'iso-a', name: 'ISO-A.mp3', size: 3 * 1024 * 1024 };
    store.setLibrary([song]);
    store.deleteSong('iso-a');
    assert.equal(store.getDeletedEvents().length > 0, true);
    assert.equal(store.containsDeleted('iso-a', song.name, song.size), true);
    store.clearDeletedHistory();
    assert.deepEqual(store.getDeletedEvents(), []);
    assert.equal(store.containsDeleted('iso-a', song.name, song.size), false);
    const reopened = new Store(dir);
    assert.deepEqual(reopened.getDeletedEvents(), [], '旧账号删除墓碑不能在新账号重启后复活');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('v2 新设备首次同步：远端 favoriteRemoved 应用到本机（跨设备生效），无改动不上传', async () => {
  const cloud = createFakeCloud();
  const remoteRemoved = [tomb('x', 'X - 取消.mp3', 1000)];
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('b', 'B - 保留.mp3', 500)],
    favoriteRemoved: remoteRemoved,
    lyrics: [{ id: 's1', text: '[00:00.000] 云端歌词', updatedAt: 900 }],
  });
  const { dir, store } = createStoreFixture({ favorites: [], tombstones: [], state: { syncedOnce: false } });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, true);
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['b']);
    assert.deepEqual(store.getFavoriteRemoved(), remoteRemoved);
    assert.equal(uploader.uploads.length, 0);
    assert.deepEqual(cloud.files.map((file) => file.name), [latest.name]);
    assert.equal(store.getFavoritesSyncState().lastFile, latest.name);
    assert.equal(store.getFavoritesSyncState().dirty, false);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('审查 P1-5：上传前二次读最新名单解析失败 → 终止上传，不丢手机歌词/偏移', async () => {
  const cloud = createFakeCloud();
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('x', 'X - 歌.mp3', 500)],
    favoriteRemoved: [],
    lyrics: [{ id: 'x', lrc: '[00:00.00] 手机刚写的歌词' }],
    lyricOffsets: [{ id: 'x', offsetMs: 250 }],
  });
  const { dir, store } = createStoreFixture({
    favorites: [fav('x', 'X - 歌.mp3', 500), fav('y', 'Y - 新歌.mp3', 2000)],
    state: { dirty: true, revision: 1, syncedOnce: true },
  });
  const originalDownload = cloud.downloadFileText;
  let downloads = 0;
  cloud.downloadFileText = async (id) => {
    downloads += 1;
    if (downloads >= 2) return '<html><body>502 Bad Gateway</body></html>';
    return originalDownload(id);
  };
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, false);
    assert.equal(uploader.attempts, 0, '最新名单解析失败绝不能上传空 extras 的新文件');
    assert.deepEqual(cloud.files.map((f) => f.id), [latest.id], '旧名单不能被删除');
    assert.equal(store.getFavoritesSyncState().dirty, true);
    assert.deepEqual(store.getFavorites().map((f) => f.id).sort(), ['x', 'y']);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('审查 P2-19：上传前云端出现更新的名单 → 放弃本轮上传，不覆盖另一台设备', async () => {
  const cloud = createFakeCloud();
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('x', 'X - 歌.mp3', 500)],
    favoriteRemoved: [],
  });
  const { dir, store } = createStoreFixture({
    favorites: [fav('x', 'X - 歌.mp3', 500), fav('y', 'Y - 新歌.mp3', 2000)],
    state: { dirty: true, revision: 1, syncedOnce: true },
  });
  const originalDownload = cloud.downloadFileText;
  let injected = false;
  cloud.downloadFileText = async (id) => {
    const text = await originalDownload(id);
    if (!injected) {
      injected = true;
      cloud.addFile('云盘音乐收藏名单-20991231-235959-999.json', {
        app: '云盘音乐',
        format: 1,
        favorites: [fav('x', 'X - 歌.mp3', 500), fav('z', 'Z - 另一台新加.mp3', 3000)],
        favoriteRemoved: [],
      }, { lastOpTime: '99999999' });
    }
    return text;
  };
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, false);
    assert.equal(uploader.attempts, 0, '基线（latest）变了不得上传旧合并结果');
    assert.equal(cloud.files.length, 2);
    assert.equal(cloud.files.some((f) => f.id === latest.id), true);
    assert.equal(store.getFavoritesSyncState().dirty, true);
    assert.match(String(result.message), /重新合并|更新/);
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('审查 P2-15：拿不到稳定 owner 时跳过合并/上传，不把旧账号收藏并入新账号', async () => {
  const cloud = createFakeCloud();
  const latest = cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('x', 'X - 远端.mp3', 500)],
    favoriteRemoved: [],
  });
  cloud.getUserBriefInfo = async () => ({ sessionKey: 'only-session-no-account' });
  const { dir, store } = createStoreFixture({
    favorites: [fav('y', 'Y - 旧账号本机.mp3', 2000)],
    state: { dirty: true, revision: 1, syncedOnce: true },
  });
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const result = await sync.requestManual();
    assert.equal(result.ok, false);
    assert.equal(result.skipped, true);
    assert.equal(uploader.attempts, 0);
    assert.equal(cloud.files.length, 1);
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['y'], '本机旧收藏原样保留等待确认 owner');
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('审查 P1-4：登录/导入新 Cookie 时 resetForSessionChange 取消在途同步，并按新 owner 重跑', async () => {
  const cloud = createFakeCloud();
  cloud.addFile(FILE_LATEST, {
    app: '云盘音乐',
    format: 1,
    favorites: [fav('x', 'B 账号的收藏.mp3', 500)],
    favoriteRemoved: [],
  });
  const { dir, store } = createStoreFixture({
    favorites: [fav('a', 'A 账号本机收藏.mp3', 100)],
    state: { owner: 'old-account-owner', dirty: true, revision: 1, syncedOnce: true },
  });
  let brief = { encryptAccount: 'Account-A', sessionKey: 'session-1', userAccount: 'A***' };
  cloud.getUserBriefInfo = async () => ({ ...brief });
  let releaseFirstList;
  const gate = new Promise((resolve) => {
    releaseFirstList = resolve;
  });
  const originalList = cloud.listFolder;
  let listCalls = 0;
  cloud.listFolder = async (...args) => {
    listCalls += 1;
    if (listCalls === 1) await gate;
    return originalList(...args);
  };
  const uploader = cloud.uploader();
  const { sync } = createSync({ store, cloud, uploadFile: uploader.uploadFile });
  try {
    const firstPromise = sync.requestSync({ manual: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    // 模拟“登录窗口成功/导入 Cookie 换到 B”：取消旧轮，旧轮醒来必须作废。
    brief = { encryptAccount: 'Account-B', sessionKey: 'session-2', userAccount: 'B***' };
    sync.resetForSessionChange();
    releaseFirstList();
    const first = await firstPromise;
    assert.equal(first.cancelled, true, '旧账号在途轮次必须取消，不能把 A 的合并结果写回');
    for (let i = 0; i < 60; i += 1) {
      if (
        store.getFavorites().length > 0 &&
        store.getFavoritesSyncState().owner &&
        sync.status().state !== 'syncing'
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const ownerB = store.getFavoritesSyncState().owner;
    assert.notEqual(ownerB, 'old-account-owner');
    assert.equal(store.getAccountKey(), ownerB, '缓存目录已切到新 owner');
    assert.deepEqual(store.getFavorites().map((f) => f.id), ['x'], '最终应用的是 B 账号云端收藏，不是 A 的旧本机收藏');
    assert.equal(uploader.attempts, 0, 'B 首次合并无需上传');
  } finally {
    sync.dispose();
    cleanup(dir);
  }
});

test('strict-id 收藏：同名同大小副本不连带判收藏，也不会误取消其他 id 的收藏', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-fav-strict-id-'));
  try {
    const store = new Store(dir);
    const favA = { id: '523621', name: '许嵩 - 摄影艺术 [mqms2].flac', size: 31893338 };
    const favB = { id: '125551', name: '许嵩 - 摄影艺术 [mqms2].flac', size: 31893338 };
    store.toggleFavorite(favA);
    assert.equal(store.isFavorite(favA), true);
    assert.equal(store.isFavorite(favB), false, '同名同大小但 id 不同不能算已收藏');
    const addedB = store.toggleFavorite(favB);
    assert.equal(addedB.favorite, true);
    assert.deepEqual(store.getFavorites().map((f) => f.id).sort(), ['125551', '523621']);
    const removedA = store.toggleFavorite(favA);
    assert.equal(removedA.favorite, false);
    assert.deepEqual(
      store.getFavorites().map((f) => f.id),
      ['125551'],
      '取消一个 id 的收藏不应连带移除同名副本的收藏',
    );
    assert.equal(store.getFavoriteRemoved().some((event) => event.id === '523621'), true);
    assert.equal(store.getFavoriteRemoved().some((event) => event.id === '125551'), false);
  } finally {
    cleanup(dir);
  }
});
