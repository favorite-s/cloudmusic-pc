import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../electron/store.js';
import { FavoritesSync, favoriteOwnerFromBrief } from '../electron/favoritesSync.js';
import { moveCacheDirectoryParts } from '../electron/storage.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-account-cache-'));
}
function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

test('账号 owner 只用稳定 encryptAccount：不随 sessionKey 变化，也不回退 sessionKey', () => {
  const a1 = favoriteOwnerFromBrief({
    encryptAccount: 'Encrypt-ABC',
    userAccount: '180****5606',
    sessionKey: 'session-one',
  });
  const a2 = favoriteOwnerFromBrief({
    encryptAccount: 'Encrypt-ABC',
    userAccount: '180****5606',
    sessionKey: 'session-two-different',
  });
  assert.match(a1, /^[0-9a-f]{16}$/);
  assert.equal(a1, a2, '同账号重新登录 sessionKey 变了，owner/cache 目录也必须不变');
  assert.notEqual(a1, favoriteOwnerFromBrief({ encryptAccount: 'Encrypt-OTHER' }));
  assert.equal(favoriteOwnerFromBrief({ sessionKey: 'only-session' }), '', '不能把 sessionKey 当账号');
  assert.equal(
    favoriteOwnerFromBrief({ userAccount: '180****5606', sessionKey: 's1' }),
    favoriteOwnerFromBrief({ userAccount: '180****5606', sessionKey: 's2' }),
  );
});

test('首次 owner 迁移旧全局 cover/meta/chosen；之后切账号不删旧目录、不重复迁移、换回不重下', () => {
  const dir = tempDir();
  try {
    // 旧版全局缓存 + 旧的 favorites-sync owner（首次升级时用于得知当前 owner）。
    writeFile(path.join(dir, 'cover', 'a.img'), 'cover-A');
    writeFile(path.join(dir, 'meta', 'a.lrc'), '[00:00.00] A legacy lyric');
    writeFile(path.join(dir, 'meta', 'a.chosen'), '1');
    writeFile(
      path.join(dir, 'chosen_lyrics.json'),
      JSON.stringify({ 'i:legacy-a': { lrc: '[00:00.00] A chosen', source: '自定义' } }),
    );
    writeFile(
      path.join(dir, 'favorites-sync.json'),
      JSON.stringify({ owner: 'aaaaaaaaaaaaaaaa', dirty: false, syncedOnce: true }),
    );

    const store = new Store(dir);
    assert.equal(store.getAccountKey(), 'aaaaaaaaaaaaaaaa');
    assert.equal(store.dirs.cover, path.join(dir, 'accounts', 'aaaaaaaaaaaaaaaa', 'cover'));
    assert.equal(store.dirs.meta, path.join(dir, 'accounts', 'aaaaaaaaaaaaaaaa', 'meta'));
    assert.equal(fs.existsSync(path.join(store.dirs.cover, 'a.img')), true);
    assert.equal(fs.existsSync(path.join(store.dirs.meta, 'a.lrc')), true);
    assert.equal(fs.existsSync(path.join(dir, 'cover', 'a.img')), false, '旧全局 cover 应已搬走');
    assert.equal(fs.existsSync(path.join(dir, 'meta', 'a.lrc')), false, '旧全局 meta 应已搬走');
    assert.equal(fs.existsSync(path.join(dir, 'chosen_lyrics.json')), false, '旧全局 chosen 应已搬走');
    assert.equal(
      store.getChosenLyric({ id: 'legacy-a', name: 'LegacyA.mp3' }).lrc,
      '[00:00.00] A chosen',
    );

    // 切到 B：A 的封面/歌词/chosen 保留，B 为空目录；offset 归零；不搬旧（已搬空）。
    store.updateSettings({ lyricOffsetMs: 500 });
    const toB = store.setAccountOwner('bbbbbbbbbbbbbbbb', { label: 'B 账号' });
    assert.equal(toB.changed, true);
    assert.equal(toB.migrated, 0);
    assert.equal(store.getAccountKey(), 'bbbbbbbbbbbbbbbb');
    assert.equal(store.getChosenLyric({ id: 'legacy-a', name: 'LegacyA.mp3' }), null);
    assert.equal(store.getSettings().lyricOffsetMs, 0);
    assert.equal(fs.existsSync(path.join(dir, 'accounts', 'aaaaaaaaaaaaaaaa', 'cover', 'a.img')), true);
    assert.equal(
      fs.readFileSync(path.join(dir, 'accounts', 'aaaaaaaaaaaaaaaa', 'chosen_lyrics.json'), 'utf8').includes('A chosen'),
      true,
    );

    // B 自己的 chosen/meta/cover 写入 B 目录，不能覆盖 A。
    store.chooseLyric({ id: 'b1', name: 'B1.mp3' }, '[00:00.00] B chosen', '自定义');
    store.writeMetaLyric('b1', '[00:00.00] B auto', '自动匹配', false);
    writeFile(path.join(store.dirs.cover, 'b1.img'), 'cover-B');
    assert.equal(store.getChosenLyric({ id: 'b1', name: 'B1.mp3' }).lrc, '[00:00.00] B chosen');
    assert.equal(fs.existsSync(path.join(dir, 'accounts', 'aaaaaaaaaaaaaaaa', 'cover', 'a.img')), true);

    // 换回 A：A 的自定义歌词/缓存还在（不重下），B 的保留。
    store.updateSettings({ lyricOffsetMs: 300 });
    const backA = store.setAccountOwner('aaaaaaaaaaaaaaaa', { label: 'A 账号' });
    assert.equal(backA.changed, true);
    assert.equal(backA.migrated, 0);
    assert.equal(store.getChosenLyric({ id: 'legacy-a', name: 'LegacyA.mp3' }).lrc, '[00:00.00] A chosen');
    assert.equal(store.getChosenLyric({ id: 'b1', name: 'B1.mp3' }), null);
    assert.equal(fs.existsSync(path.join(store.dirs.meta, 'a.lrc')), true);
    assert.equal(store.getSettings().lyricOffsetMs, 0);
    assert.equal(fs.existsSync(path.join(dir, 'accounts', 'bbbbbbbbbbbbbbbb', 'cover', 'b1.img')), true);
    assert.equal(
      fs.existsSync(path.join(dir, 'accounts', 'bbbbbbbbbbbbbbbb', 'meta', 'b1.lrc')),
      true,
    );

    // 退出 → guest：A/B 目录都保留，当前 chosen 为空；落盘账号指针 guest。
    const toGuest = store.setAccountOwner('', { label: '' });
    assert.equal(toGuest.changed, true);
    assert.equal(store.getAccountKey(), 'guest');
    assert.equal(store.getChosenLyric({ id: 'legacy-a', name: 'LegacyA.mp3' }), null);
    assert.equal(fs.existsSync(path.join(dir, 'accounts', 'aaaaaaaaaaaaaaaa', 'cover', 'a.img')), true);
    assert.equal(fs.existsSync(path.join(dir, 'accounts', 'bbbbbbbbbbbbbbbb', 'cover', 'b1.img')), true);
    const context = JSON.parse(fs.readFileSync(path.join(dir, 'account-context.json'), 'utf8'));
    assert.equal(context.key, 'guest');

    // 重启后仍是 guest；再登录 A 仍读回 A 的 chosen / 封面。
    const reopened = new Store(dir);
    assert.equal(reopened.getAccountKey(), 'guest');
    reopened.setAccountOwner('aaaaaaaaaaaaaaaa', { label: 'A 账号' });
    assert.equal(reopened.getChosenLyric({ id: 'legacy-a', name: 'LegacyA.mp3' }).lrc, '[00:00.00] A chosen');
    assert.equal(fs.existsSync(path.join(reopened.dirs.cover, 'a.img')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('account-context 优先于 favorites-sync owner；非法 owner 不会逃逸出 accounts 目录', () => {
  const dir = tempDir();
  try {
    writeFile(path.join(dir, 'favorites-sync.json'), JSON.stringify({ owner: 'aaaaaaaaaaaaaaaa' }));
    const store = new Store(dir);
    assert.equal(store.getAccountKey(), 'aaaaaaaaaaaaaaaa');
    const bad = store.setAccountOwner('../../outside');
    assert.equal(bad.changed, true);
    assert.equal(store.getAccountKey(), 'guest');
    assert.equal(store.dirs.cover.startsWith(path.join(dir, 'accounts', 'guest')), true);
    // 写回合法 owner 后，account-context 优先于旧的 favorites-sync owner。
    store.setAccountOwner('cccccccccccccccc', { label: 'C' });
    writeFile(path.join(dir, 'favorites-sync.json'), JSON.stringify({ owner: 'aaaaaaaaaaaaaaaa' }));
    const reopened = new Store(dir);
    assert.equal(reopened.getAccountKey(), 'cccccccccccccccc');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('未知 owner 时只读旧全局缓存 fallback，不把旧缓存搬给首次登录账号', async () => {
  const dir = tempDir();
  try {
    writeFile(path.join(dir, 'chosen_lyrics.json'), JSON.stringify({
      'i:first-a': { lrc: '[00:00.00] 旧全局自定义歌词', source: '自定义' },
    }));
    writeFile(path.join(dir, 'cover', 'first-a.img'), 'cover-legacy');
    writeFile(path.join(dir, 'meta', 'first-a.lrc'), '[00:00.00] legacy lyric');
    const store = new Store(dir);
    assert.equal(store.getAccountKey(), 'guest');
    assert.equal(store.guestLegacyFallback, true);
    assert.equal(store.dirs.cover, path.join(dir, 'cover'), '未确认 owner 时只读回退旧全局封面目录');
    assert.equal(
      store.getChosenLyric({ id: 'first-a', name: 'FirstA.mp3' }).lrc,
      '[00:00.00] 旧全局自定义歌词',
    );
    const ownerB = favoriteOwnerFromBrief({ encryptAccount: 'First-Owner-B' });
    const cloud = {
      getCookieHeader: async () => 'fake-cookie',
      getUserBriefInfo: async () => ({
        encryptAccount: 'First-Owner-B',
        userAccount: '180****0002',
        sessionKey: 'first-session',
      }),
      listFolder: async () => ({ files: [], folders: [], count: 0 }),
    };
    const sync = new FavoritesSync({
      store,
      cloud,
      logger: { log: () => {} },
      uploadFile: async () => true,
    });
    try {
      const result = await sync.requestManual();
      assert.equal(result.ok, true);
      assert.equal(store.getAccountKey(), ownerB);
      assert.equal(store.getChosenLyric({ id: 'first-a', name: 'FirstA.mp3' }), null, '首个登录账号不能认领旧全局歌词');
      assert.equal(fs.existsSync(path.join(dir, 'accounts', ownerB, 'cover', 'first-a.img')), false);
      assert.equal(fs.existsSync(path.join(dir, 'cover', 'first-a.img')), true, '旧全局文件必须原地保留');
      assert.equal(fs.existsSync(path.join(dir, 'chosen_lyrics.json')), true);
    } finally {
      sync.dispose();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('已确认 owner 启动迁移旧缓存；退出切 guest 保留目录；同账号换 sessionKey 重登回原目录', async () => {
  const dir = tempDir();
  try {
    writeFile(path.join(dir, 'chosen_lyrics.json'), JSON.stringify({
      'i:first-a': { lrc: '[00:00.00] 账号 A 改过的歌词', source: '自定义' },
    }));
    writeFile(path.join(dir, 'cover', 'first-a.img'), 'cover-A');
    writeFile(path.join(dir, 'meta', 'first-a.lrc'), '[00:00.00] A lyric');
    const ownerA = favoriteOwnerFromBrief({ encryptAccount: 'Stable-Account-A' });
    writeFile(
      path.join(dir, 'favorites-sync.json'),
      JSON.stringify({ owner: ownerA, dirty: false, syncedOnce: true }),
    );
    const store = new Store(dir);
    assert.equal(store.getAccountKey(), ownerA, '启动时已有收藏 owner 证据，可直接确认并迁移');
    assert.equal(store.legacyOwnerConfirmed, true);
    assert.equal(fs.existsSync(path.join(dir, 'accounts', ownerA, 'cover', 'first-a.img')), true);
    assert.equal(store.getChosenLyric({ id: 'first-a', name: 'FirstA.mp3' }).lrc, '[00:00.00] 账号 A 改过的歌词');
    const marker = JSON.parse(fs.readFileSync(path.join(dir, 'accounts', '.legacy-import.json'), 'utf8'));
    assert.equal(marker.ownerKey, ownerA);
    assert.equal(marker.done, true);

    let session = 1;
    let uploadCalls = 0;
    const cloudFiles = [];
    const cloudTexts = new Map();
    const cloud = {
      getCookieHeader: async () => 'fake-cookie',
      getUserBriefInfo: async () => ({
        encryptAccount: 'Stable-Account-A',
        userAccount: '180****0001',
        sessionKey: `session-${session}`,
      }),
      listFolder: async () => ({ files: cloudFiles.slice(), folders: [], count: cloudFiles.length }),
      downloadFileText: async (id) => cloudTexts.get(String(id)) || '',
    };
    const changes = [];
    const sync = new FavoritesSync({
      store,
      cloud,
      logger: { log: () => {} },
      onAccountChanged: (payload) => changes.push(payload),
      uploadFile: async ({ name, text }) => {
        uploadCalls += 1;
        const id = `uploaded-${uploadCalls}`;
        cloudTexts.set(id, text);
        cloudFiles.push({ id, name, size: text.length });
        return true;
      },
    });
    try {
      let result = await sync.requestManual();
      assert.equal(result.ok, true);
      assert.equal(store.getAccountKey(), ownerA);
      assert.equal(store.getChosenLyric({ id: 'first-a', name: 'FirstA.mp3' }).lrc, '[00:00.00] 账号 A 改过的歌词');
      assert.equal(uploadCalls, 1, '首次同步应把本机自定义歌词写进同一份共享名单');
      const firstUpload = cloudTexts.get('uploaded-1');
      assert.deepEqual(JSON.parse(firstUpload).lyrics, [
        { id: 'first-a', text: '[00:00.00] 账号 A 改过的歌词', updatedAt: 0 },
      ]);

      // 退出登录：切 guest，但不删除账号 A 的 chosen/cover/meta。
      sync.resetForLogout();
      assert.equal(store.getAccountKey(), 'guest');
      assert.equal(store.getChosenLyric({ id: 'first-a', name: 'FirstA.mp3' }), null);
      assert.equal(fs.existsSync(path.join(dir, 'accounts', ownerA, 'chosen_lyrics.json')), true);
      assert.equal(fs.existsSync(path.join(dir, 'accounts', ownerA, 'cover', 'first-a.img')), true);
      assert.equal(changes.at(-1).owner, '');
      assert.equal(sync.status().state, 'idle');

      // 同账号重新登录（新 sessionKey）：owner 不变，回到 A 的目录，chosen 不重下、不重搬。
      session = 2;
      result = await sync.requestManual();
      assert.equal(result.ok, true);
      assert.equal(store.getAccountKey(), ownerA);
      assert.equal(store.getChosenLyric({ id: 'first-a', name: 'FirstA.mp3' }).lrc, '[00:00.00] 账号 A 改过的歌词');
      assert.equal(changes.at(-1).owner, ownerA);
      assert.equal(fs.existsSync(path.join(dir, 'chosen_lyrics.json')), false, '退出后再登录不应重新迁移旧全局文件');
      assert.equal(uploadCalls, 1, '重登后云端已有同一份歌词，不应重复上传');
    } finally {
      sync.dispose();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('改缓存目录/恢复默认：只搬账号 cover/meta 与 audio，chosen 留 dataDir 且不冲突', async () => {
  const dir = tempDir();
  try {
    const dataDir = path.join(dir, 'data');
    const custom = path.join(dir, 'custom-cache');
    const owner = 'aaaaaaaaaaaaaaaa';
    writeFile(path.join(dataDir, 'accounts', owner, 'cover', 'a.img'), 'cover-A');
    writeFile(path.join(dataDir, 'accounts', owner, 'meta', 'a.lrc'), '[00:00.00] A lyric');
    writeFile(
      path.join(dataDir, 'accounts', owner, 'chosen_lyrics.json'),
      JSON.stringify({ 'i:a': { lrc: '[00:00.00] A chosen', source: '自定义' } }),
    );
    writeFile(path.join(dataDir, 'audio', 'a.audio'), 'audio-A');
    writeFile(path.join(dataDir, 'cover', 'legacy.img'), 'legacy-cover');
    writeFile(path.join(dataDir, 'meta', 'legacy.lrc'), 'legacy-lyric');

    // dataDir → 自定义缓存目录
    await moveCacheDirectoryParts(dataDir, custom);
    assert.equal(fs.existsSync(path.join(custom, 'accounts', owner, 'cover', 'a.img')), true);
    assert.equal(fs.existsSync(path.join(custom, 'accounts', owner, 'meta', 'a.lrc')), true);
    assert.equal(fs.existsSync(path.join(custom, 'audio', 'a.audio')), true);
    assert.equal(fs.existsSync(path.join(custom, 'cover', 'legacy.img')), true);
    assert.equal(
      fs.existsSync(path.join(dataDir, 'accounts', owner, 'chosen_lyrics.json')),
      true,
      'chosen_lyrics.json 必须留在 dataDir/accounts/<key>，不能被搬进缓存目录',
    );
    assert.equal(fs.existsSync(path.join(custom, 'accounts', owner, 'chosen_lyrics.json')), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', owner, 'cover', 'a.img')), false);

    // 模拟自定义目录使用后恢复默认：目标 dataDir/accounts/<key> 已有 chosen，仍必须成功合并且不覆盖。
    await moveCacheDirectoryParts(custom, dataDir);
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', owner, 'cover', 'a.img')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', owner, 'meta', 'a.lrc')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'audio', 'a.audio')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'cover', 'legacy.img')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', owner, 'chosen_lyrics.json')), true);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', owner, 'chosen_lyrics.json'), 'utf8'))[
        'i:a'
      ].lrc,
      '[00:00.00] A chosen',
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
