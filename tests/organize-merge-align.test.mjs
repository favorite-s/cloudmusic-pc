import test from 'node:test';
import assert from 'node:assert/strict';
import { displayInfo, organizeTitle } from '../shared/naming.js';
import { groupingTitleKey, localDisplaySongs } from '../src/utils.ts';

test('整理合并规则对齐 Android 9.19.11 / iOS 2.3.6：上传时间戳只剥末尾合法日期时间', () => {
  const a = { id: 'a', name: '花粥 马雨阳 - 盗将行_20190730_220150.flac', size: 19_800_000 };
  const b = { id: 'b', name: '花粥 马雨阳 - 盗将行_20190814_011654.flac', size: 19_800_000 };
  const c = { id: 'c', name: '花粥 马雨阳 - 盗将行_20190730.flac', size: 19_800_000 };
  assert.equal(displayInfo(a, true).title, '盗将行');
  assert.equal(displayInfo(b, true).title, '盗将行');
  assert.equal(displayInfo(c, true).title, '盗将行');
  assert.equal(groupingTitleKey(a), '盗将行');
  assert.equal(groupingTitleKey(b), '盗将行');
  assert.equal(groupingTitleKey(c), '盗将行');
  // organize=false 时显示原始标题；raw 名本身不变。
  assert.equal(displayInfo(a, false).title, '盗将行_20190730_220150');
  assert.equal(a.name, '花粥 马雨阳 - 盗将行_20190730_220150.flac');
  // Live + 时间戳组合：显示保留 Live，分组剥版本词。
  const live = { id: 'l', name: '花粥 马雨阳 - 盗将行 (Live)_20190909_220150.flac', size: 1 };
  assert.equal(displayInfo(live, true).title, '盗将行 (Live)');
  assert.equal(groupingTitleKey(live), '盗将行');
  // 不误伤正常歌名与非法日期。
  assert.equal(organizeTitle('2002年的第一场雪'), '2002年的第一场雪');
  assert.equal(organizeTitle('7 Years'), '7 Years');
  assert.equal(organizeTitle('盗将行_20191399_999999'), '盗将行_20191399_999999');
  assert.equal(organizeTitle('盗将行_20190730_250150'), '盗将行_20190730_250150');
});

test('整理合并规则：纯数字歌名 _N 才剥；9277 / 9277☆…_3 / Track_2 不误杀', () => {
  const num = { id: 'n', name: 'dd - 230435527_2.mp3', artist: 'dd', title: '230435527_2', size: 1 };
  assert.equal(displayInfo(num, true).title, '230435527');
  assert.equal(groupingTitleKey(num), '230435527');
  assert.equal(displayInfo(num, false).title, '230435527_2');
  assert.equal(groupingTitleKey({ id: 'x', name: '深七 - 9277.mp3', size: 1 }), '9277');
  assert.equal(groupingTitleKey({ id: 'y', name: '深七 - 9277(1).mp3', size: 1 }), '9277');
  assert.equal(groupingTitleKey({ id: 'z', name: '某 - 9277☆免费资源微信kisslixu_3.mp3', size: 1 }), '9277☆免费资源微信kisslixu_3');
  assert.equal(groupingTitleKey({ id: 't', name: '某 - Track_2.mp3', size: 1 }), 'track_2');
});

test('整理合并行为：盗将行 3 个 19.8MB 变体在自动整理开时归为一组；merge 开时同名不同大小也合并', () => {
  const songs = [
    { id: 'd1', name: '花粥 马雨阳 - 盗将行_20190730_220150.flac', size: 19_800_000 },
    { id: 'd2', name: '花粥 马雨阳 - 盗将行_20190814_011654.flac', size: 19_800_000 },
    { id: 'd3', name: '花粥 马雨阳 - 盗将行.flac', size: 19_800_000 },
  ];
  assert.equal(localDisplaySongs(songs, { organize: true, mergeSameName: false, search: '' }).length, 1);
  assert.equal(localDisplaySongs(songs, { organize: true, mergeSameName: true, search: '' }).length, 1);
  const diff = [
    { id: 'e1', name: '某 - 同名.mp3', size: 3_000_000 },
    { id: 'e2', name: '某 - 同名.mp3', size: 30_000_000 },
  ];
  assert.equal(localDisplaySongs(diff, { organize: true, mergeSameName: false, search: '' }).length, 2);
  assert.equal(localDisplaySongs(diff, { organize: true, mergeSameName: true, search: '' }).length, 1);
});
