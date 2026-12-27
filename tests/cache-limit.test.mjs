import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CacheManager } from '../electron/cacheManager.js';

const MB = 1024 * 1024;

function makeStore(limitMb) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-cache-test-'));
  const audio = path.join(root, 'audio');
  fs.mkdirSync(audio, { recursive: true });
  return { root, audio, store: { dirs: { audio }, settings: { cacheLimitMb: limitMb, preload: true } } };
}

test('自动缓存上限默认 120MB，允许 10–4096MB 并夹紧越界值', () => {
  const { root, store } = makeStore(undefined);
  const manager = new CacheManager({ store });
  assert.equal(manager.limitBytes(), 120 * MB);
  store.settings.cacheLimitMb = 5;
  assert.equal(manager.limitBytes(), 10 * MB);
  store.settings.cacheLimitMb = 9999;
  assert.equal(manager.limitBytes(), 4096 * MB);
  store.settings.cacheLimitMb = 150;
  assert.equal(manager.limitBytes(), 150 * MB);
  fs.rmSync(root, { recursive: true, force: true });
});

test('trim 同时计入未完成 .part、按最旧淘汰并保护当前歌曲；summary 只把完整文件算首数', () => {
  const { root, audio, store } = makeStore(10);
  const make = (name, mtime) => {
    const p = path.join(audio, name);
    fs.writeFileSync(p, Buffer.alloc(4 * MB, 0));
    fs.utimesSync(p, mtime, mtime);
  };
  make('a.audio', 100);
  make('b.audio.part', 200);
  make('c.audio', 300);
  const manager = new CacheManager({ store });
  manager.currentSongId = 'a'; // a 正在播放，不能淘汰
  const before = manager.summary();
  assert.deepEqual(before, { count: 2, bytes: 12 * MB });
  assert.equal(manager.trim(), true);
  // a 被保护 → 淘汰最旧的 b.part；剩 a + c = 8MB ≤ 10MB
  assert.equal(fs.existsSync(path.join(audio, 'a.audio')), true);
  assert.equal(fs.existsSync(path.join(audio, 'b.audio.part')), false);
  assert.equal(fs.existsSync(path.join(audio, 'c.audio')), true);
  assert.deepEqual(manager.summary(), { count: 2, bytes: 8 * MB });
  // 再加一个 .part：保护 a 后，按最旧淘汰 c（不是刚写的 d）。
  fs.writeFileSync(path.join(audio, 'd.audio.part'), Buffer.alloc(4 * MB, 0));
  assert.equal(manager.trim(), true);
  assert.equal(fs.existsSync(path.join(audio, 'a.audio')), true);
  assert.equal(fs.existsSync(path.join(audio, 'c.audio')), false);
  assert.equal(fs.existsSync(path.join(audio, 'd.audio.part')), true);
  assert.equal(manager.summary().bytes, 8 * MB);
  fs.rmSync(root, { recursive: true, force: true });
});
