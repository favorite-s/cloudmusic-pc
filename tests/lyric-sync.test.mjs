import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/store.js';
import {
  FavoritesSync,
  favoriteOwnerFromBrief,
  mergeLyricSync,
  normalizeSharedLyricOffsets,
  normalizeSharedLyrics,
  parseFavoritesText,
  parseSharedExtras,
} from '../electron/favoritesSync.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-lyric-sync-'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

test('共享歌词/偏移规范化：逐 id 取较新、clamp ±30000、local: 不写同步字段', () => {
  const lyrics = normalizeSharedLyrics([
    { id: 'a', text: 'old', updatedAt: 10 },
    { id: 'a', text: 'new', updatedAt: 20 },
    { id: 'b', text: '   ', updatedAt: 30 },
    { id: 'local:abc', text: 'device only', updatedAt: 99 },
    { id: 'local:online:abc', text: 'online preview', updatedAt: 99 },
    { id: 123, text: 'number id', updatedAt: 5 },
  ]);
  assert.deepEqual(lyrics, [
    { id: 'a', text: 'new', updatedAt: 20 },
    { id: '123', text: 'number id', updatedAt: 5 },
  ]);
  const offsets = normalizeSharedLyricOffsets([
    { id: 'a', offset: 99999, updatedAt: 10 },
    { id: 'a', offset: 500, updatedAt: 20 },
    { id: 'b', offset: -99999, updatedAt: 10 },
    { id: 'local:abc', offset: 500, updatedAt: 99 },
  ]);
  assert.deepEqual(offsets, [
    { id: 'a', offset: 500, updatedAt: 20 },
    { id: 'b', offset: -30000, updatedAt: 10 },
  ]);
});

test('A/B 两首歌合并对拍：A 改歌词/偏移不影响 B；逐 id updatedAt 较新者胜，时间相同本机优先', () => {
  const localLyrics = [
    { id: 'A', text: 'A 本机新歌词', updatedAt: 2000 },
    { id: 'B', text: 'B 本机版本', updatedAt: 1000 },
  ];
  const remoteLyrics = [
    { id: 'A', text: 'A 云端旧歌词', updatedAt: 1000 },
    { id: 'B', text: 'B 云端同时间不同内容', updatedAt: 1000 },
    { id: 'C', text: 'C 云端较新歌词', updatedAt: 3000 },
  ];
  const localOffsets = [
    { id: 'A', offset: 500, updatedAt: 2000 },
    { id: 'B', offset: -500, updatedAt: 1000 },
  ];
  const remoteOffsets = [
    { id: 'A', offset: -1000, updatedAt: 1000 },
    { id: 'B', offset: 500, updatedAt: 1000 },
    { id: 'C', offset: 0, updatedAt: 3000 },
  ];
  const merged = mergeLyricSync(localLyrics, localOffsets, remoteLyrics, remoteOffsets);
  const byId = (list) => Object.fromEntries(list.map((row) => [row.id, row]));
  const lyrics = byId(merged.lyrics);
  const offsets = byId(merged.lyricOffsets);
  assert.equal(lyrics.A.text, 'A 本机新歌词');
  assert.equal(lyrics.B.text, 'B 本机版本', '同时间本机优先');
  assert.equal(lyrics.C.text, 'C 云端较新歌词', '云端较新应补入');
  assert.equal(offsets.A.offset, 500);
  assert.equal(offsets.B.offset, -500);
  assert.equal(offsets.C.offset, 0);
  assert.equal(merged.lyricsNeedUpload, true, 'A 本机较新 / B 同时间不同内容 → 需要补传');
  assert.equal(merged.lyricOffsetsNeedUpload, true);
  assert.deepEqual(merged.appliedLyrics.map((row) => row.id), ['C']);
  assert.deepEqual(merged.appliedOffsets.map((row) => row.id), ['C']);
  assert.equal(merged.lyrics.some((row) => row.id.startsWith('local:')), false);

  // 云端较新（B 1s→3s）时只应用 B，不影响 A 的本机新歌词 / 偏移。
  const remoteNewer = mergeLyricSync(
    [{ id: 'A', text: 'A 不变', updatedAt: 4000 }, { id: 'B', text: 'B 旧', updatedAt: 1000 }],
    [{ id: 'A', offset: 500, updatedAt: 4000 }, { id: 'B', offset: -500, updatedAt: 1000 }],
    [{ id: 'A', text: 'A 不变', updatedAt: 4000 }, { id: 'B', text: 'B 新', updatedAt: 3000 }],
    [{ id: 'A', offset: 500, updatedAt: 4000 }, { id: 'B', offset: 1000, updatedAt: 3000 }],
  );
  assert.equal(remoteNewer.lyricsNeedUpload, false);
  assert.equal(remoteNewer.lyricOffsetsNeedUpload, false);
  assert.deepEqual(remoteNewer.appliedLyrics.map((row) => row.id), ['B']);
  assert.deepEqual(remoteNewer.appliedOffsets.map((row) => row.id), ['B']);
  assert.equal(byId(remoteNewer.lyrics).A.text, 'A 不变');
  assert.equal(byId(remoteNewer.lyricOffsets).A.offset, 500);
  assert.equal(byId(remoteNewer.lyrics).B.text, 'B 新');
});

test('Store 账号级偏移按歌曲保存：A/B 互不影响、±30000 clamp、换号各存各的、设备层独立', () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    store.setLyricOffset('songA', 500);
    store.setLyricOffset('songB', -1500);
    assert.equal(store.getLyricOffset('songA'), 500);
    assert.equal(store.getLyricOffset('songB'), -1500);
    assert.equal(store.getLyricOffset('songC'), 0, '无记录=0，不继承 A/B');
    assert.equal(store.getLyricOffset('songC'), 0);
    store.setLyricOffset('songA', 99999);
    store.setLyricOffset('songB', -99999);
    assert.equal(store.getLyricOffset('songA'), 30000);
    assert.equal(store.getLyricOffset('songB'), -30000);
    assert.equal(store.getSettings().lyricOffsetMs, 0, '不再使用全局偏移设置');

    // 设备层独立：local: 歌曲的偏移走 localLyrics，不写账号同步 JSON。
    store.setLocalLyricOffset('local:test1', 1500);
    assert.equal(store.getLocalLyric('local:test1').offsetMs, 1500);
    assert.equal(store.getLocalLyric('songA')?.offsetMs, undefined);
    assert.equal(store.getAccountLyricSyncRows().offsets.some((row) => row.id.startsWith('local:')), false);
    const rows = store.getAccountLyricSyncRows().offsets;
    assert.deepEqual(rows.map((row) => [row.id, row.offset]).sort(), [
      ['songA', 30000],
      ['songB', -30000],
    ]);

    // 换号：账号 A 的 offsets 保留在自己的账号文件，B 不继承；切回 A 恢复。
    store.setAccountOwner('aaaaaaaaaaaaaaaa', { label: 'A' });
    store.setLyricOffset('songA', 777);
    assert.equal(store.getLyricOffset('songA'), 777);
    store.setAccountOwner('bbbbbbbbbbbbbbbb', { label: 'B' });
    assert.equal(store.getLyricOffset('songA'), 0, '账号 B 不能继承账号 A 的按歌曲偏移');
    store.setLyricOffset('songA', -600);
    assert.equal(store.getLyricOffset('songA'), -600);
    store.setAccountOwner('aaaaaaaaaaaaaaaa', { label: 'A' });
    assert.equal(store.getLyricOffset('songA'), 777);
    // 账号 B 的快照重新加载
    store.setAccountOwner('bbbbbbbbbbbbbbbb', { label: 'B' });
    assert.equal(store.getLyricOffset('songA'), -600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Store 应用云端歌词：只覆盖对应 id，A/B 不同 chosen 不串；local: 被忽略', () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    store.chooseLyric({ id: 'A', name: 'A.mp3' }, '[00:00.00] A 本机', '自定义');
    assert.equal(store.applySyncedLyrics([{ id: 'B', text: '[00:00.00] B 云端', updatedAt: 1234 }]), 1);
    assert.equal(store.getChosenLyric({ id: 'A', name: 'A.mp3' }).lrc, '[00:00.00] A 本机');
    assert.equal(store.getChosenLyric({ id: 'B', name: 'B.mp3' }).lrc, '[00:00.00] B 云端');
    assert.equal(store.applySyncedLyrics([{ id: 'local:x', text: '[00:00.00] x', updatedAt: 99 }]), 0);
    assert.equal(store.applySyncedLyricOffsets([{ id: 'B', offset: 500, updatedAt: 1234 }]), 1);
    assert.equal(store.getLyricOffset('A'), 0);
    assert.equal(store.getLyricOffset('B'), 500);
    const rows = store.getAccountLyricSyncRows();
    const map = Object.fromEntries(rows.lyrics.map((row) => [row.id, row]));
    assert.equal(map.A.text, '[00:00.00] A 本机');
    assert.equal(map.B.text, '[00:00.00] B 云端');
    assert.equal(rows.lyrics.some((row) => row.id.startsWith('local:')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FavoritesSync 共享文件：A/B 不同歌词/偏移按 id 合并上传，远端较新 B 只改 B；二次同步稳定不再上传', async () => {
  const dir = tempDir();
  try {
    const owner = favoriteOwnerFromBrief({ encryptAccount: 'Stable-Account-A' });
    const dataDir = path.join(dir, 'data');
    writeJson(path.join(dataDir, 'accounts', owner, 'chosen_lyrics.json'), {
      'i:A': { lrc: '[00:00.00] A 本机新词', source: '自定义', at: 4000 },
      'i:B': { lrc: '[00:00.00] B 本机旧词', source: '自定义', at: 1000 },
    });
    writeJson(path.join(dataDir, 'accounts', owner, 'lyric-offsets.json'), {
      A: { offset: 500, updatedAt: 4000 },
      B: { offset: -500, updatedAt: 1000 },
    });
    writeJson(path.join(dataDir, 'favorites-sync.json'), { owner, dirty: false, syncedOnce: true });
    const remote = {
      app: '云盘音乐',
      format: 1,
      favorites: [{ id: 'A', name: 'A.mp3', size: 3_000_000, addedAt: 100 }],
      lyrics: [
        { id: 'A', text: '[00:00.00] A 云端旧词', updatedAt: 1000 },
        { id: 'B', text: '[00:00.00] B 云端新词', updatedAt: 3000 },
        { id: 'local:device', text: '[00:00.00] 不该同步', updatedAt: 9000 },
      ],
      lyricOffsets: [
        { id: 'A', offset: -500, updatedAt: 1000 },
        { id: 'B', offset: 1000, updatedAt: 3000 },
        { id: 'local:device', offset: 500, updatedAt: 9000 },
      ],
      favoriteRemoved: [],
    };
    const cloudFiles = [];
    const cloudTexts = new Map();
    let uploadCalls = 0;
    const remoteText = JSON.stringify(remote);
    cloudFiles.push({ id: 'remote-1', name: '云盘音乐收藏名单-20261220-010000-000.json', size: remoteText.length });
    cloudTexts.set('remote-1', remoteText);
    const cloud = {
      getCookieHeader: async () => 'cookie',
      getUserBriefInfo: async () => ({
        encryptAccount: 'Stable-Account-A',
        userAccount: '180****0001',
        sessionKey: 's',
      }),
      listFolder: async () => ({ files: cloudFiles.slice(), folders: [], count: cloudFiles.length }),
      downloadFileText: async (id) => cloudTexts.get(String(id)) || '',
      deleteCloudFile: async (id) => {
        const at = cloudFiles.findIndex((file) => file.id === id);
        if (at >= 0) cloudFiles.splice(at, 1);
        return true;
      },
    };
    // Store 在 owner 已知时直接挂载该账号目录。
    const store = new Store(dataDir);
    store.setAccountOwner(owner, { label: 'A' });
    const sync = new FavoritesSync({
      store,
      cloud,
      logger: { log: () => {} },
      uploadFile: async ({ name, text }) => {
        uploadCalls += 1;
        const id = `upload-${uploadCalls}`;
        cloudTexts.set(id, text);
        cloudFiles.push({ id, name, size: text.length });
        return true;
      },
    });
    const changes = [];
    sync.emitLyricsChanged = () => changes.push('lyrics');
    try {
      const result = await sync.requestManual();
      assert.equal(result.ok, true, result.message);
      assert.equal(uploadCalls, 1);
      assert.equal(store.getChosenLyric({ id: 'A', name: 'A.mp3' }).lrc, '[00:00.00] A 本机新词');
      assert.equal(store.getChosenLyric({ id: 'B', name: 'B.mp3' }).lrc, '[00:00.00] B 云端新词');
      assert.equal(store.getLyricOffset('A'), 500);
      assert.equal(store.getLyricOffset('B'), 1000);
      assert.deepEqual(store.getAccountLyricSyncRows().lyrics.map((row) => row.id).sort(), ['A', 'B']);
      assert.equal(changes.length >= 1, true, '远端较新的 B 歌词/偏移写回账号层后应通知界面重读');
      const uploaded = cloudTexts.get('upload-1');
      const parsed = parseFavoritesText(uploaded);
      assert.equal(parsed.length, 1);
      const extras = parseSharedExtras(uploaded);
      const lyricMap = Object.fromEntries(extras.lyrics.map((row) => [row.id, row]));
      const offsetMap = Object.fromEntries(extras.lyricOffsets.map((row) => [row.id, row]));
      assert.equal(lyricMap.A.text, '[00:00.00] A 本机新词');
      assert.equal(lyricMap.B.text, '[00:00.00] B 云端新词');
      assert.equal(offsetMap.A.offset, 500);
      assert.equal(offsetMap.B.offset, 1000);
      assert.equal(lyricMap['local:device'], undefined);
      assert.equal(offsetMap['local:device'], undefined);

      // 再同步一次：没有新改动 → 不应再上传（歌词 / 偏移合并稳定，不震荡）。
      const again = await sync.requestManual();
      assert.equal(again.ok, true, again.message);
      assert.equal(uploadCalls, 1, '二次同步应稳定不再上传');
    } finally {
      sync.dispose();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
