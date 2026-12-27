import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFavoriteLookup,
  filterSongs,
  lyricTitleOnly,
  organizeSongs,
} from '../src/utils.ts';
import { displayInfo, songKey } from '../shared/naming.js';
import { NameFixer } from '../electron/nameFixer.js';

const songs = [
  { id: '1', name: '许嵩 - 清明雨上 [mqms2].flac', size: 24026538 },
  { id: '2', name: '许嵩 - 清明雨上 [mqms2].flac', size: 23953850 },
  { id: '3', name: '王建房 - 在人间 [mqms2].flac', size: 23633774 },
  { id: '4', name: '英语听力课程.mp3', size: 3000000 },
];

test('songKey 不把下载后缀/扩展名当成不同歌曲', () => {
  assert.equal(songKey('许嵩 - 清明雨上 [mqms2].flac'), songKey('许嵩 - 清明雨上.mp3'));
  assert.equal(songKey('青狐媚.mp3'), '青狐媚');
});

test('organizeSongs 默认合并同名并过滤非音乐', () => {
  const list = organizeSongs(songs, true);
  assert.deepEqual(
    list.map((song) => song.id),
    ['1', '3'],
  );
});

test('organizeSongs 打开同名分别显示后保留同名版本', () => {
  const list = organizeSongs(songs, true, true);
  assert.deepEqual(
    list.map((song) => song.id),
    ['1', '2', '3'],
  );
});

test('organizeSongs 关闭自动整理时按原列表返回', () => {
  assert.deepEqual(
    organizeSongs(songs, false).map((song) => song.id),
    ['1', '2', '3', '4'],
  );
});

test('补全歌手后，同名 MP3 与带歌手 FLAC 会合并', () => {
  const list = [
    { id: 'untagged', name: '最美的期待.mp3', size: 8437763, artist: '南征北战NZBZ', title: '最美的期待' },
    { id: 'flac', name: '南征北战NZBZ - 最美的期待.flac', size: 29488085 },
    { id: 'flac2', name: '南征北战NZBZ - 最美的期待 [mqms2].flac', size: 29227597 },
  ];
  assert.deepEqual(
    organizeSongs(list, true).map((song) => song.id),
    ['flac'],
  );
});

test('最近播放按播放时间倒序并只保留记录中的歌曲', () => {
  const options = {
    tab: 'recent',
    search: '',
    organize: true,
    showDuplicates: false,
    recentLookup: new Map([
      ['1', 100],
      ['3', 300],
      ['999', 900],
    ]),
    favLookup: buildFavoriteLookup([]),
    downloadedIds: new Set(),
  };
  assert.deepEqual(
    filterSongs(songs, 0, options).map((song) => song.id),
    ['3', '1'],
  );
});

test('filterSongs 搜索与同名开关联动', () => {
  const base = {
    tab: 'local',
    search: '清明雨上',
    organize: true,
    recentLookup: new Map(),
    favLookup: buildFavoriteLookup([]),
    downloadedIds: new Set(),
  };
  assert.equal(filterSongs(songs, 0, { ...base, showDuplicates: false }).length, 1);
  assert.equal(filterSongs(songs, 0, { ...base, showDuplicates: true }).length, 2);
});

test('歌词卡片隐藏来源厂商，只保留歌词名称', () => {
  assert.equal(lyricTitleOnly('QQ音乐 · 抽离'), '抽离');
  assert.equal(lyricTitleOnly('LRCLIB · 在人间 - 王建房'), '在人间 - 王建房');
  assert.equal(lyricTitleOnly('QQ音乐（已修改）'), '已修改');
  assert.equal(lyricTitleOnly('自动匹配'), '自动匹配');
  assert.equal(lyricTitleOnly(''), '');
});

test('未知歌手的文件名会去掉曲目序号，同时不误伤数字开头的歌名', () => {
  assert.equal(displayInfo({ name: '01 I Want You.m4a' }, true).title, 'I Want You');
  assert.equal(displayInfo({ name: '03睡皇后-g.e.m.邓紫棋' }, true).artist, 'g.e.m.邓紫棋');
  assert.equal(displayInfo({ name: '03睡皇后-g.e.m.邓紫棋' }, true).title, '睡皇后');
  assert.equal(displayInfo({ name: '1984.mp3' }, true).title, '1984');
  assert.equal(displayInfo({ name: '24K Magic.mp3' }, true).title, '24K Magic');
  assert.equal(displayInfo({ name: '2 Become 1.mp3' }, true).title, '2 Become 1');
});

test('NameFixer 本地补全未知歌手、联网补全、并纠正反序', async () => {
  const library = [
    { id: 'a', name: '最美的期待.mp3', size: 8437763 },
    { id: 'b', name: '南征北战NZBZ - 最美的期待.flac', size: 29488085 },
    { id: 'c', name: '01 I Want You.m4a', size: 8710462 },
    { id: 'd', name: '体面.mp3', size: 8842128 },
    { id: 'e', name: '于文文 - 体面 [mqms2].flac', size: 28000000 },
    { id: 'f', name: '大开眼戒-陈奕迅', size: 9000000 },
    { id: 'g', name: '周杰伦 - 晴天.flac', size: 30000000 },
  ];
  const fixes = new Map();
  const checked = new Set();
  const store = {
    settings: { organize: true },
    getLibrary: () => library.map((song) => ({ ...song })),
    hasNameFix: (raw) => fixes.has(raw),
    isNameChecked: (raw) => checked.has(raw),
    markNameChecked: (raw) => checked.add(raw),
    flushNameChecks: () => {},
    putNameFix: (raw, artist, title) => fixes.set(raw, [artist, title]),
    getSong: (id) => library.find((song) => song.id === id) || null,
    saveLibrary: () => {},
  };
  const calls = [];
  const online = {
    '01 I Want You.m4a': ['蛋堡', 'I Want You'],
    '大开眼戒-陈奕迅': ['陈奕迅', '大开眼戒'],
    '最美的期待.mp3': ['周笔畅', '最美的期待'],
  };
  const metadata = {
    lookupName: async (raw) => {
      calls.push(raw);
      return online[raw] || null;
    },
  };
  const logs = [];
  const fixer = new NameFixer({
    store,
    metadata,
    logger: { log: (line) => logs.push(String(line)) },
  });
  fixer.schedule(0);
  const startedAt = Date.now();
  while (!logs.some((line) => line.startsWith('namefix checked=')) && Date.now() - startedAt < 8000) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  fixer.stop();
  const byId = Object.fromEntries(library.map((song) => [song.id, song]));
  assert.equal(byId.a.artist, '南征北战NZBZ');
  assert.equal(byId.a.title, '最美的期待');
  assert.equal(byId.c.artist, '蛋堡');
  assert.equal(byId.c.title, 'I Want You');
  assert.equal(byId.d.artist, '于文文');
  assert.equal(byId.f.artist, '陈奕迅');
  assert.equal(byId.f.title, '大开眼戒');
  assert.equal(calls.includes('最美的期待.mp3'), false, '有本地同名匹配时不应联网');
  assert.deepEqual(
    [...calls].sort(),
    [
      '01 I Want You.m4a',
      '大开眼戒-陈奕迅',
      '周杰伦 - 晴天.flac',
      '于文文 - 体面 [mqms2].flac',
      '南征北战NZBZ - 最美的期待.flac',
    ].sort(),
  );
  assert.match(logs[logs.length - 1], /local=2 online=1 swapped=1/);
});
