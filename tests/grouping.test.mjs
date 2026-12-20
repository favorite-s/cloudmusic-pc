import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFavoriteLookup,
  favoriteDisplaySongs,
  groupingTitleKey,
  localDisplaySongs,
} from '../src/utils.ts';

const songs = [
  { id: 'f1', name: '买辣椒也用券 - 起风了.mp3', size: 10_000_000 },
  { id: 'f2', name: '买辣椒也用券 - 起风了（旧版）.flac', size: 30_000_000 },
  { id: 'f3', name: '另一歌手 - 起风了 (Live).mp3', size: 10_200_000 },
  { id: 'x1', name: '甲 - 素颜.mp3', size: 5_000_000 },
  { id: 'x2', name: '乙&丙 - 素颜 [mqms2].flac', size: 20_000_000 },
  { id: 'z', name: '丁 - 别的歌.flac', size: 8_000_000 },
];

test('分组歌名对齐手机：基础歌名忽略歌手/版本；无歌手时保留前导序号', () => {
  assert.equal(groupingTitleKey({ id: '1', name: '01 Intro.m4a', size: 1 }), '01intro');
  assert.equal(groupingTitleKey({ id: '2', name: '01 I Want You.m4a', size: 1 }), '01iwantyou');
  assert.equal(groupingTitleKey(songs[0]), '起风了');
  assert.equal(groupingTitleKey(songs[1]), '起风了');
  assert.equal(groupingTitleKey(songs[2]), '起风了');
  assert.equal(groupingTitleKey(songs[3]), '素颜');
  // 有 artist/title 补全时以补全值为准（与手机 SongName.of 一致）。
  assert.equal(
    groupingTitleKey({ id: '3', name: '01 乱序.mp3', artist: '歌手', title: '歌名（Live）', size: 1 }),
    '歌名',
  );
});

test('同名合并开启：忽略歌手与版本说明，同基础歌名只留一首；收藏优先取最大收藏', () => {
  const on = localDisplaySongs(songs, { organize: true, mergeSameName: true, search: '' });
  assert.deepEqual(on.map((s) => s.id), ['f2', 'x2', 'z']);
  const favLookup = buildFavoriteLookup([
    { id: 'f1', name: songs[0].name, clean: '', size: 10_000_000, time: 100 },
    { id: 'f3', name: songs[2].name, clean: '', size: 10_200_000, time: 200 },
  ]);
  const withFav = localDisplaySongs(songs, {
    organize: true,
    mergeSameName: true,
    favoriteLookup: favLookup,
    search: '',
  });
  // 起风了组有两个收藏版本：取更大的收藏 f3（不是无收藏时最大的 f2）。
  assert.deepEqual(withFav.map((s) => s.id), ['f3', 'x2', 'z']);
});

test('同名合并关闭：<0.5MB 的同名版本自动合并，不同大小版本分别保留', () => {
  const off = localDisplaySongs(songs, { organize: true, mergeSameName: false, search: '' });
  // 起风了：f2(30MB) 单独；f3(10.2MB)+f1(10MB) 相差 0.2MB 合并 -> f3。
  // 素颜：x2(20MB) 与 x1(5MB) 相差 15MB，分别保留。加别的歌共 5 组。
  assert.deepEqual(off.map((s) => s.id), ['f2', 'f3', 'x2', 'x1', 'z']);
  assert.equal(localDisplaySongs(songs.slice(0, 2), { organize: true, mergeSameName: false, search: '' }).length, 2);
});

test('我喜欢的：按分组规则取收藏代表版本，合并关闭也按 <0.5MB 簇分组', () => {
  const favorites = [
    { id: 'f1', name: songs[0].name, clean: '', size: 10_000_000, time: 100 },
    { id: 'x1', name: songs[3].name, clean: '', size: 5_000_000, time: 200 },
  ];
  const merged = favoriteDisplaySongs(songs, favorites, {
    organize: true,
    mergeSameName: true,
    search: '',
  });
  assert.deepEqual(merged.map((s) => s.id), ['x1', 'f1']);
  const separate = favoriteDisplaySongs(songs, favorites, {
    organize: true,
    mergeSameName: false,
    search: '',
  });
  assert.deepEqual(separate.map((s) => s.id), ['x1', 'f1']);
  assert.deepEqual(
    favoriteDisplaySongs(songs, favorites, { organize: true, mergeSameName: true, search: '起风' }).map((s) => s.id),
    ['f1'],
  );
});

test('自动整理关闭时同名合并不筛非音乐；两者都关时全部原样显示', () => {
  const withNonMusic = [
    ...songs,
    { id: 'n1', name: '英语听力课程.mp3', size: 3_000_000 },
  ];
  assert.equal(localDisplaySongs(withNonMusic, { organize: true, mergeSameName: true, search: '' }).length, 3);
  assert.equal(localDisplaySongs(withNonMusic, { organize: false, mergeSameName: false, search: '' }).length, 7);
  const titleOnly = localDisplaySongs(withNonMusic, {
    organize: false,
    mergeSameName: true,
    search: '',
  });
  assert.equal(titleOnly.some((s) => s.id === 'n1'), true);
  // 自动整理关、同名合并开：起风了三版仍按基础歌名合并为一组。
  assert.equal(titleOnly.some((s) => s.id === 'f2'), true);
});
