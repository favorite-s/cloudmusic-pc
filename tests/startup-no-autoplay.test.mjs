import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('启动只恢复上次歌曲与断点，不自动播放；点播放后才继续', () => {
  const app = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');

  // 旧行为：直接按上次 playing 值自动续播——必须移除。
  assert.doesNotMatch(app, /wantPlayRef\.current\s*=\s*Boolean\(playback\.playing\)/);

  const marker = app.indexOf('启动只恢复上次歌曲与断点');
  assert.ok(marker > 0, '应有明确的启动不自动播放注释');
  const block = app.slice(marker, marker + 800);
  assert.match(block, /wantPlayRef\.current = false;/, '启动恢复时必须强制 wantPlayRef=false');
  assert.match(block, /setIsPlaying\(false\)/);
  assert.match(block, /setBuffering\(false\)/);
  assert.match(block, /songId: savedSong\.id/);
  assert.match(block, /position: savedPos/);
  assert.match(block, /duration: savedDuration/);
  assert.match(block, /playing: false/, '启动后应立即把落盘状态改为暂停');

  // 只有显式点播放（或用户切歌/拖动）才把 wantPlayRef 置 true 并 play。
  assert.match(app, /if \(wantPlayRef\.current\) \{\s*void audio\.play\(\)/);
});
