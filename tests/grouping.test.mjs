import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFavoriteLookup,
  compareFavoriteOrder,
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

test('我喜欢的排序：组内 max addedAt 降序、0 垫后，同时间用代表 id 字符串 UTF-16 降序（非数值）', () => {
  // 与 Android/iOS 共同的 id-first 规则：id "999" > "900" > "800" > "1000"（字符串比较，不转 Number）。
  const order = [
    { id: '1000', addedAt: 300, name: 'n', size: 10, titleKey: 'n' },
    { id: '900', addedAt: 300, name: 'n', size: 10, titleKey: 'n' },
    { id: '800', addedAt: 300, name: 'n', size: 10, titleKey: 'n' },
    { id: '999', addedAt: 300, name: 'n', size: 10, titleKey: 'n' },
    { id: '700', addedAt: 200, name: 'n', size: 10, titleKey: 'n' },
    { id: 'z0', addedAt: 0, name: 'n', size: 10, titleKey: 'n' },
    { id: '600', addedAt: 0, name: 'n', size: 10, titleKey: 'n' },
  ];
  const sorted = [...order].sort(compareFavoriteOrder);
  assert.deepEqual(sorted.map((row) => row.id), ['999', '900', '800', '1000', '700', 'z0', '600']);

  // 同 id（异常重复）再按 rawName → size → titleKey 兜底。
  const fallback = [
    { id: 'same', addedAt: 5, name: 'a', size: 10, titleKey: 'z' },
    { id: 'same', addedAt: 5, name: 'b', size: 10, titleKey: 'a' },
    { id: 'same', addedAt: 5, name: 'b', size: 20, titleKey: 'a' },
    { id: 'same', addedAt: 5, name: 'b', size: 20, titleKey: 'z' },
  ];
  assert.deepEqual(
    [...fallback].sort(compareFavoriteOrder).map((row) => `${row.name}:${row.size}:${row.titleKey}`),
    ['b:20:z', 'b:20:a', 'b:10:a', 'a:10:z'],
  );

  // 真实分组：组内 max addedAt 不是代表行自己的时间；同 size 收藏版取较小 id 作代表。
  const vectorSongs = [
    { id: '1000', name: '歌手 - 甲.mp3', size: 100 },
    { id: '999', name: '歌手 - 乙.mp3', size: 100 },
    { id: '900', name: '歌手 - 丙.mp3', size: 100 },
    { id: '800', name: '歌手 - 丁.mp3', size: 100 },
    { id: '700', name: '歌手 - 戊.mp3', size: 100 },
    { id: '600', name: '歌手 - 己.mp3', size: 100 },
    { id: 'z0', name: '歌手 - 零.mp3', size: 100 },
    { id: 'g1', name: '歌手 - 组内版本.mp3', size: 100 },
    { id: 'g2', name: '歌手 - 组内版本.flac', size: 200 },
    { id: 'h1', name: '歌手 - 同大小版本.flac', size: 200 },
    { id: 'h2', name: '歌手 - 同大小版本.mp3', size: 200 },
  ];
  const vectorFavorites = [
    { id: '1000', name: '歌手 - 甲.mp3', clean: '', size: 100, time: 300 },
    { id: '999', name: '歌手 - 乙.mp3', clean: '', size: 100, time: 300 },
    { id: '900', name: '歌手 - 丙.mp3', clean: '', size: 100, time: 300 },
    { id: '800', name: '歌手 - 丁.mp3', clean: '', size: 100, time: 300 },
    { id: '700', name: '歌手 - 戊.mp3', clean: '', size: 100, time: 200 },
    { id: '600', name: '歌手 - 己.mp3', clean: '', size: 100, time: 0 },
    { id: 'z0', name: '歌手 - 零.mp3', clean: '', size: 100, time: 0 },
    // g1 较小但收藏时间最新；组 ts 取 max=600，代表行是 size 更大的 g2。
    { id: 'g1', name: '歌手 - 组内版本.mp3', clean: '', size: 100, time: 600 },
    { id: 'g2', name: '歌手 - 组内版本.flac', clean: '', size: 200, time: 100 },
    // h1/h2 同 size 的收藏版：id 字符串 h1 < h2，取 h1 做代表（不依赖曲库先后）。
    { id: 'h1', name: '歌手 - 同大小版本.flac', clean: '', size: 200, time: 400 },
    { id: 'h2', name: '歌手 - 同大小版本.mp3', clean: '', size: 200, time: 400 },
  ];
  const displayed = favoriteDisplaySongs(vectorSongs, vectorFavorites, {
    organize: true,
    mergeSameName: true,
    search: '',
  });
  assert.deepEqual(
    displayed.map((song) => song.id),
    ['g2', 'h1', '999', '900', '800', '1000', '700', 'z0', '600'],
  );
  assert.deepEqual(
    favoriteDisplaySongs(vectorSongs, vectorFavorites, {
      organize: true,
      mergeSameName: true,
      search: '甲',
    }).map((song) => song.id),
    ['1000'],
    '搜索只过滤，不改变排序',
  );
});

test('收藏匹配 strict-id：有 id 严格按 id；同名同大小副本不再被算已收藏，仅缺 id 旧收藏回退文件名', () => {
  const dupSongs = [
    { id: '125551', name: '许嵩 - 摄影艺术 [mqms2].flac', size: 31893338 },
    { id: '523621', name: '许嵩 - 摄影艺术 [mqms2].flac', size: 31893338 },
    { id: '823341', name: '金志文&汤晓菲 - 肩上蝶 [mqms2].flac', size: 31061787 },
  ];
  const lookup = buildFavoriteLookup([
    { id: '523621', name: dupSongs[1].name, clean: '', size: 31893338, time: 100 },
  ]);
  assert.equal(lookup.has(dupSongs[0]), false, '同名同大小的不同 id 未被收藏');
  assert.equal(lookup.has(dupSongs[1]), true);
  assert.equal(lookup.timeOf(dupSongs[0]), 0);
  assert.equal(lookup.timeOf(dupSongs[1]), 100);
  assert.deepEqual(
    favoriteDisplaySongs(dupSongs, [
      { id: '523621', name: dupSongs[1].name, clean: '', size: 31893338, time: 100 },
    ], { organize: true, mergeSameName: true, search: '' }).map((song) => song.id),
    ['523621'],
    '组内代表必须是真正被收藏的版本，而不是同名副本',
  );

  // 缺 id 的旧收藏仍可按原名（或 clean）回退匹配。
  const legacy = buildFavoriteLookup([
    { id: '', name: dupSongs[2].name, clean: '', size: 0, time: 50 },
  ]);
  assert.equal(legacy.has(dupSongs[2]), true);
  assert.equal(legacy.timeOf(dupSongs[2]), 50);
  assert.deepEqual(
    favoriteDisplaySongs(dupSongs, [
      { id: '', name: dupSongs[2].name, clean: '', size: 0, time: 50 },
    ], { organize: true, mergeSameName: true, search: '' }).map((song) => song.id),
    ['823341'],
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
