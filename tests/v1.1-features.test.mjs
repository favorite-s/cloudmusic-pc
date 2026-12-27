import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../electron/store.js';
import { NameFixer } from '../electron/nameFixer.js';
import { Metadata } from '../electron/metadata.js';
import { readSidecarLyric, scanLocalMusicFolder } from '../electron/localMusic.js';
import { autoLaunchTarget, applyAutoLaunch, syncAutoLaunchOnStartup } from '../electron/startup.js';
import {
  checkForUpdate,
  compareVersions,
  evaluateRelease,
  RELEASES_PAGE_URL,
} from '../electron/updateChecker.js';
import {
  addQueueNext,
  clearQueueAfter,
  countQueueUpcoming,
  ensureQueueCurrent,
  moveQueueId,
  normalizeQueueIds,
  pickForwardQueueId,
  removeQueueId,
} from '../shared/playQueue.js';
import {
  DEFAULT_SHORTCUT_SETTINGS,
  SHORTCUT_ACTIONS,
  findShortcutConflicts,
  normalizeShortcut,
  parseShortcut,
  shortcutFromKeyboardEvent,
} from '../shared/shortcuts.js';
import { downloadedDisplaySongs } from '../src/utils.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
// 内部开发目录只有 README / 测试，没有公开仓库的 docs；跑本轮文档校验时读相邻公开工作副本。
// 公开仓库里 docs 就在本仓库内，始终读本仓库自己的文件。
const docsRoot = fs.existsSync(path.join(root, 'docs', 'CHANGELOG.md'))
  ? root
  : path.resolve(root, '..', 'cloudmusic-pc-github');
const readDoc = (rel) => fs.readFileSync(path.join(docsRoot, rel), 'utf8');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-v11-'));
}

test('播放队列纯逻辑：去重、当前歌锚定、下一首插播、拖拽/移除/清空后续', () => {
  assert.deepEqual(normalizeQueueIds(['a', 'a', '', null, 'b', 3]), ['a', 'b', '3']);
  assert.deepEqual(normalizeQueueIds('not-array'), []);
  assert.deepEqual(ensureQueueCurrent(['a', 'b'], 'c'), ['c', 'a', 'b']);
  assert.deepEqual(ensureQueueCurrent(['a', 'b'], 'b'), ['a', 'b']);

  // 下一首选曲：顺序 / 随机预选 / 插播优先，预加载与真正切歌共用同一目标。
  assert.deepEqual(pickForwardQueueId(['a', 'b', 'c'], 'a', 0), {
    nextId: 'b',
    plannedId: '',
    source: 'order',
  });
  assert.equal(pickForwardQueueId(['a', 'b', 'c'], 'c', 0).nextId, 'a');
  assert.equal(pickForwardQueueId(['a', 'b', 'c'], 'missing', 0).nextId, 'a');
  assert.equal(pickForwardQueueId(['a', 'b', 'c'], 'a', 2).nextId, 'b');
  assert.deepEqual(pickForwardQueueId(['a', 'b', 'c'], 'a', 1, { random: 0 }), {
    nextId: 'b',
    plannedId: 'b',
    source: 'random',
  });
  assert.deepEqual(pickForwardQueueId(['a', 'b', 'c'], 'b', 1, { plannedId: 'a', random: 0.9 }), {
    nextId: 'a',
    plannedId: 'a',
    source: 'planned',
  });
  assert.deepEqual(
    pickForwardQueueId(['a', 'b', 'c'], 'a', 1, { pinnedId: 'c', plannedId: 'b', random: 0 }),
    { nextId: 'c', plannedId: '', source: 'pinned' },
  );
  assert.deepEqual(
    pickForwardQueueId(['a', 'b', 'c'], 'b', 1, { plannedId: 'missing', random: 1 }),
    { nextId: 'c', plannedId: 'c', source: 'random' },
  );
  assert.deepEqual(pickForwardQueueId(['a'], 'a', 1), {
    nextId: 'a',
    plannedId: '',
    source: 'single',
  });

  assert.deepEqual(addQueueNext(['a', 'b', 'c'], 'b', 'd'), ['a', 'b', 'd', 'c']);
  assert.deepEqual(addQueueNext(['a', 'b', 'c'], 'b', 'a'), ['b', 'a', 'c'], '已在队列里则移到下一首');
  assert.deepEqual(addQueueNext(['a', 'b', 'c'], 'b', 'c'), ['a', 'b', 'c'], '已经是下一首时顺序不变');
  assert.deepEqual(addQueueNext(['a', 'b', 'c'], 'b', 'b'), ['a', 'b', 'c'], '当前歌不移动');
  assert.deepEqual(addQueueNext(['a', 'c'], null, 'd'), ['d', 'a', 'c'], '没有当前歌时放到队首');

  assert.deepEqual(removeQueueId(['a', 'b', 'c'], 'b'), ['a', 'c']);
  assert.deepEqual(moveQueueId(['a', 'b', 'c', 'd'], 0, 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(moveQueueId(['a', 'b', 'c'], 2, 0), ['c', 'a', 'b']);
  assert.deepEqual(moveQueueId(['a', 'b'], 9, 0), ['a', 'b'], '越界索引不改变队列');
  assert.deepEqual(clearQueueAfter(['a', 'b', 'c', 'd'], 'b'), ['a', 'b']);
  assert.deepEqual(clearQueueAfter(['a', 'b'], 'x'), ['a', 'b'], '当前歌不在队列时不清空');
  assert.equal(countQueueUpcoming(['a', 'b', 'c'], 'b'), 1);
  assert.equal(countQueueUpcoming(['a', 'b'], 'x'), 2);
});

test('Store 1.1：启动/快捷键设置兼容持久化，播放队列随 playback 落盘且去重', () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    const defaults = store.getSettings();
    assert.equal(defaults.autoLaunch, false);
    assert.equal(defaults.startMinimized, false);
    assert.equal(defaults.globalShortcutsEnabled, true);
    assert.equal(defaults.shortcutPlayPause, 'Ctrl+Alt+Space');
    assert.equal(defaults.shortcutPrevious, 'Ctrl+Alt+Shift+Left');
    assert.equal(defaults.shortcutNext, 'Ctrl+Alt+Shift+Right');
    assert.equal(defaults.shortcutShowWindow, 'Ctrl+Alt+Shift+M');
    assert.equal(defaults.shortcutToggleDesktopLyrics, 'Ctrl+Alt+Shift+L');

    store.updateSettings({
      autoLaunch: true,
      startMinimized: true,
      shortcutPlayPause: 'ctrl + alt + p',
      shortcutNext: '',
      shortcutPrevious: 'bogus-value',
    });
    let next = store.getSettings();
    assert.equal(next.autoLaunch, true);
    assert.equal(next.startMinimized, true);
    assert.equal(next.shortcutPlayPause, 'Ctrl+Alt+P', '合法组合键规范化为 Ctrl+Alt+P');
    assert.equal(next.shortcutNext, '', '空字符串表示清除，不应回退默认');
    assert.equal(next.shortcutPrevious, 'Ctrl+Alt+Shift+Left', '非法组合键回退默认值');

    const reopened = new Store(dir);
    assert.equal(reopened.getSettings().autoLaunch, true);
    assert.equal(reopened.getSettings().startMinimized, true);
    assert.equal(reopened.getSettings().shortcutPlayPause, 'Ctrl+Alt+P');

    reopened.savePlayback({ songId: 's1', position: 100, queueIds: ['q1', 'q1', 'q2', '', 5] });
    assert.deepEqual(reopened.getPlayback().queueIds, ['q1', 'q2', '5']);
    const copy = reopened.getPlayback();
    copy.queueIds.push('external');
    assert.deepEqual(reopened.getPlayback().queueIds, ['q1', 'q2', '5'], 'getPlayback 返回副本');
    reopened.savePlayback({ position: 200 });
    assert.deepEqual(new Store(dir).getPlayback().queueIds, ['q1', 'q2', '5'], '后续进度保存不覆盖队列');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('旧 settings.json 缺新字段时升级不突变：启动默认关、快捷键默认启用', () => {
  const dir = tempDir();
  try {
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({
        theme: 'light',
        closeToTray: true,
        shortcutPlayPause: 'Ctrl+Alt+P',
        shortcutPrevious: 'Ctrl+Alt+Left',
        shortcutNext: 'Ctrl+Alt+Right',
        shortcutShowWindow: 'Ctrl+Alt+M',
        shortcutToggleDesktopLyrics: 'Ctrl+Alt+L',
      }),
    );
    const store = new Store(dir);
    const s = store.getSettings();
    assert.equal(s.theme, 'light');
    assert.equal(s.closeToTray, true);
    assert.equal(s.autoLaunch, false);
    assert.equal(s.startMinimized, false);
    assert.equal(s.globalShortcutsEnabled, true);
    assert.equal(s.shortcutPlayPause, 'Ctrl+Alt+P', '用户自定义快捷键保持不变');
    assert.equal(s.shortcutPrevious, 'Ctrl+Alt+Shift+Left', '旧默认值迁移为实测可用的新默认值');
    assert.equal(s.shortcutNext, 'Ctrl+Alt+Shift+Right');
    assert.equal(s.shortcutShowWindow, 'Ctrl+Alt+Shift+M');
    assert.equal(s.shortcutToggleDesktopLyrics, 'Ctrl+Alt+Shift+L');
    assert.equal(s.shortcutDefaultsVersion, 2);
    const reopened = new Store(dir).getSettings();
    assert.equal(reopened.shortcutPlayPause, 'Ctrl+Alt+P');
    assert.equal(reopened.shortcutPrevious, 'Ctrl+Alt+Shift+Left');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('快捷键规范化与冲突检测：录制事件转 accelerator、重复项标出、空值不冲突', () => {
  assert.equal(parseShortcut('Control+Alt+ArrowLeft'), 'Ctrl+Alt+Left');
  assert.equal(parseShortcut('Shift+Ctrl+K'), 'Ctrl+Shift+K');
  assert.equal(parseShortcut('Alt+Space'), 'Alt+Space');
  assert.equal(parseShortcut('Ctrl+Alt+'), null);
  assert.equal(parseShortcut('A'), null, '没有修饰键不算全局快捷键');
  assert.equal(parseShortcut('Shift+A'), null, '仅 Shift 不允许');
  assert.equal(normalizeShortcut('ctrl + alt + p'), 'Ctrl+Alt+P');
  assert.equal(normalizeShortcut('', DEFAULT_SHORTCUT_SETTINGS.shortcutPlayPause), '');
  assert.equal(
    normalizeShortcut('invalid', DEFAULT_SHORTCUT_SETTINGS.shortcutPlayPause),
    DEFAULT_SHORTCUT_SETTINGS.shortcutPlayPause,
  );
  assert.equal(
    shortcutFromKeyboardEvent({
      code: 'KeyK',
      ctrlKey: true,
      altKey: true,
      shiftKey: true,
      metaKey: false,
      isComposing: false,
    }),
    'Ctrl+Alt+Shift+K',
  );
  assert.equal(
    shortcutFromKeyboardEvent({ code: 'Space', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }),
    'Ctrl+Space',
  );
  assert.equal(
    shortcutFromKeyboardEvent({ code: 'ArrowRight', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false }),
    'Ctrl+Alt+Right',
  );
  assert.equal(shortcutFromKeyboardEvent({ code: 'KeyA', ctrlKey: false, altKey: false, metaKey: false }), null);
  assert.equal(shortcutFromKeyboardEvent({ code: 'Tab', ctrlKey: true }), null, '未支持的特殊键不保存');
  assert.equal(SHORTCUT_ACTIONS.length, 5);

  const duplicated = {
    shortcutPlayPause: 'Ctrl+Alt+Space',
    shortcutPrevious: 'ctrl+alt+space',
    shortcutNext: 'Ctrl+Alt+Right',
    shortcutShowWindow: '',
    shortcutToggleDesktopLyrics: '',
  };
  const conflicts = findShortcutConflicts(duplicated);
  assert.match(conflicts.playPause, /上一首/);
  assert.match(conflicts.previous, /播放 \/ 暂停/);
  assert.equal(conflicts.next, undefined);
  assert.equal(conflicts.showWindow, undefined);
  assert.deepEqual(findShortcutConflicts({ ...duplicated, shortcutPrevious: '' }), {});
});

test('更新检查纯逻辑：语义版本比较、新/旧/领先状态与发布说明', () => {
  assert.equal(compareVersions('1.1.0', '1.0.0'), 1);
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1);
  assert.equal(compareVersions('v1.1.0', '1.1.0'), 0);
  assert.equal(compareVersions('1.1.0-beta.1', '1.1.0'), -1);
  assert.equal(compareVersions('1.1.0-beta.2', '1.1.0-beta.1'), 1);
  assert.equal(compareVersions('bad', '1.1.0'), null);

  const release = {
    tag_name: 'v1.2.0',
    name: '云盘音乐 v1.2.0',
    body: '## 新功能\n- 更好的播放队列\n- 快捷键',
    html_url: 'https://github.com/favorite-s/cloudmusic-pc/releases/tag/v1.2.0',
    published_at: '2026-12-21T00:00:00Z',
  };
  const available = evaluateRelease('1.1.0', release);
  assert.equal(available.ok, true);
  assert.equal(available.status, 'available');
  assert.equal(available.latestVersion, '1.2.0');
  assert.match(available.notes, /更好的播放队列/);
  assert.equal(available.releaseUrl, release.html_url);
  assert.match(available.message, /发现新版本 v1\.2\.0/);

  const latest = evaluateRelease('1.2.0', release);
  assert.equal(latest.status, 'latest');
  assert.match(latest.message, /已是最新版本/);

  const ahead = evaluateRelease('1.3.0', release);
  assert.equal(ahead.status, 'ahead');
  assert.match(ahead.message, /尚未发布/);

  const weird = evaluateRelease('1.1.0', { tag_name: 'nightly' });
  assert.equal(weird.ok, false);
  assert.equal(weird.status, 'error');
});

test('更新检查请求：模拟成功/限流/断网均返回可展示结果，不抛异常', async () => {
  const payload = {
    tag_name: 'v1.2.0',
    name: '云盘音乐 v1.2.0',
    body: '更新说明正文',
    html_url: 'https://github.com/favorite-s/cloudmusic-pc/releases/tag/v1.2.0',
    published_at: '2026-12-21T00:00:00Z',
  };
  const okFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(payload),
  });
  const ok = await checkForUpdate({
    currentVersion: '1.1.0',
    fetchImpl: okFetch,
    apiUrl: 'https://api.github.com/repos/favorite-s/cloudmusic-pc/releases/latest',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.status, 'available');
  assert.equal(ok.latestVersion, '1.2.0');

  const limited = await checkForUpdate({
    currentVersion: '1.1.0',
    fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'rate limit' }),
    apiUrl: 'https://api.github.com/repos/favorite-s/cloudmusic-pc/releases/latest',
  });
  assert.equal(limited.ok, false);
  assert.equal(limited.status, 'error');
  assert.match(limited.message, /限流/);

  const offline = await checkForUpdate({
    currentVersion: '1.1.0',
    fetchImpl: async () => {
      throw new TypeError('fetch failed');
    },
    apiUrl: 'https://api.github.com/repos/favorite-s/cloudmusic-pc/releases/latest',
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.status, 'error');
  assert.match(offline.message, /检查更新失败/);
  assert.equal(offline.releaseUrl, RELEASES_PAGE_URL);
});

test('开机自启：仅打包 Windows 生效，便携版使用 PORTABLE_EXECUTABLE_FILE，登录项开关正确', () => {
  assert.equal(
    autoLaunchTarget({ isPackaged: true, platform: 'win32', execPath: 'C:\\CloudMusicPC\\CloudMusicPC.exe', env: {} }),
    'C:\\CloudMusicPC\\CloudMusicPC.exe',
  );
  assert.equal(
    autoLaunchTarget({
      isPackaged: true,
      platform: 'win32',
      execPath: 'C:\\Temp\\CloudMusicPC.exe',
      env: { PORTABLE_EXECUTABLE_FILE: 'D:\\Tools\\CloudMusic-1.1.0-Portable.exe' },
    }),
    'D:\\Tools\\CloudMusic-1.1.0-Portable.exe',
  );
  assert.equal(autoLaunchTarget({ isPackaged: false, platform: 'win32', execPath: 'electron.exe', env: {} }), '');
  assert.equal(autoLaunchTarget({ isPackaged: true, platform: 'linux', execPath: '/opt/app', env: {} }), '');

  const calls = [];
  let loginRequested = false;
  const fakeApp = {
    isPackaged: true,
    setLoginItemSettings(options) {
      calls.push(options);
      loginRequested = Boolean(options.openAtLogin);
    },
    getLoginItemSettings() {
      return { openAtLogin: loginRequested };
    },
  };
  const enabled = applyAutoLaunch({
    app: fakeApp,
    enabled: true,
    isPackaged: true,
    platform: 'win32',
    execPath: 'C:\\CloudMusicPC\\CloudMusicPC.exe',
    env: {},
    logger: { log: () => {} },
  });
  assert.equal(enabled.ok, true);
  assert.equal(enabled.supported, true);
  assert.equal(enabled.openAtLogin, true);
  assert.deepEqual(calls[0], {
    openAtLogin: true,
    enabled: true,
    path: 'C:\\CloudMusicPC\\CloudMusicPC.exe',
    args: [],
  });

  const disabled = applyAutoLaunch({
    app: fakeApp,
    enabled: false,
    isPackaged: true,
    platform: 'win32',
    execPath: 'C:\\CloudMusicPC\\CloudMusicPC.exe',
    env: {},
  });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.openAtLogin, false);
  assert.equal(calls[1].openAtLogin, false);
  assert.equal(calls[1].enabled, false);

  const before = calls.length;
  const unsupported = applyAutoLaunch({
    app: fakeApp,
    enabled: true,
    isPackaged: false,
    platform: 'win32',
    execPath: 'electron.exe',
    env: {},
  });
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.ok, false);
  assert.equal(calls.length, before, '开发环境不能写系统登录项');

  const mismatchApp = {
    isPackaged: true,
    setLoginItemSettings() {},
    getLoginItemSettings() {
      return { openAtLogin: false, executableWillLaunchAtLogin: false };
    },
  };
  const mismatch = applyAutoLaunch({
    app: mismatchApp,
    enabled: true,
    isPackaged: true,
    platform: 'win32',
    execPath: 'C:\\CloudMusicPC\\CloudMusicPC.exe',
    env: {},
  });
  assert.equal(mismatch.ok, false, '回读仍为关闭时必须报告失败，不能假装已开启');
  assert.match(mismatch.error, /未生效|禁用/);

  // 用户已在 Windows“启动应用”里关闭时，启动只读核对，不能再次写 enabled:true 把它重新打开。
  const startupCalls = [];
  const stableApp = {
    isPackaged: true,
    setLoginItemSettings(options) {
      startupCalls.push(options);
    },
    getLoginItemSettings() {
      return { openAtLogin: true, executableWillLaunchAtLogin: false };
    },
  };
  const synced = syncAutoLaunchOnStartup({
    app: stableApp,
    enabled: true,
    isPackaged: true,
    platform: 'win32',
    execPath: 'C:\\CloudMusicPC\\CloudMusicPC.exe',
    env: {},
  });
  assert.equal(synced.ok, true);
  assert.equal(startupCalls.length, 0, '启动时不要重写 Windows 已禁用的启动项');
});

test('已下载页先取已下载候选：较小下载版本不再被全库更大代表挤掉，计数口径一致', () => {
  const songs = [
    { id: 'big', name: '歌手 - 同名歌.flac', size: 30_000_000 },
    { id: 'small', name: '歌手 - 同名歌.mp3', size: 10_000_000 },
    { id: 'other', name: '另一位 - 别的歌.mp3', size: 5_000_000 },
  ];
  const onlySmall = downloadedDisplaySongs(songs, new Set(['small']), {
    organize: true,
    mergeSameName: true,
    search: '',
  });
  assert.deepEqual(onlySmall.map((song) => song.id), ['small'], '下载的小版本必须显示，不能被未下载的大版本替代');
  const both = downloadedDisplaySongs(songs, new Set(['big', 'small']), {
    organize: true,
    mergeSameName: false,
    search: '',
  });
  assert.deepEqual(both.map((song) => song.id), ['big', 'small'], '同名大差版本分别保留');
  assert.deepEqual(
    downloadedDisplaySongs(songs, new Set(), { organize: true, mergeSameName: false, search: '' }),
    [],
  );
  const searched = downloadedDisplaySongs(songs, new Set(['small', 'other']), {
    organize: true,
    mergeSameName: true,
    search: '同名',
  });
  assert.deepEqual(searched.map((song) => song.id), ['small']);

  const app = read('src/App.tsx');
  assert.match(app, /downloadedDisplaySongs\(downloadedSongs, downloadedSet/);
  assert.match(app, /downloadedDisplayCount/);
  assert.doesNotMatch(app, /downloadedCount=\{files\.downloadedIds\.length\}/);
  assert.match(app, /queueRef\.current = playQueueSongs;/);
  assert.doesNotMatch(app, /queueRef\.current = queueSongs;/, '播放队列不能再直接跟随当前可见列表');
});

test('名字整理网络失败不写 namecheck，稍后重试成功补全歌手', async () => {
  const library = [{ id: 's1', name: '孤勇者.mp3', size: 5_000_000 }];
  const fixes = new Map();
  const checked = new Set();
  const logs = [];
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
  let calls = 0;
  const metadata = {
    lookupName: async () => {
      calls += 1;
      if (calls === 1) throw new Error('模拟 fetch 超时');
      return ['陈奕迅', '孤勇者'];
    },
  };
  const fixer = new NameFixer({
    store,
    metadata,
    logger: { log: (line) => logs.push(String(line)) },
    retryDelayMs: 350,
  });
  fixer.schedule(0);
  try {
    const firstDeadline = Date.now() + 3000;
    while (!logs.some((line) => /networkFail=1/.test(line)) && Date.now() < firstDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(logs.some((line) => /networkFail=1/.test(line)), `应记录一次网络失败: ${logs.join(' | ')}`);
    assert.equal(checked.has('孤勇者.mp3'), false, '网络失败的歌曲不能永久写入 namecheck');
    assert.equal(fixes.size, 0);

    const secondDeadline = Date.now() + 5000;
    while (!fixes.has('孤勇者.mp3') && Date.now() < secondDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    assert.equal(calls, 2, '失败后应自动重试一次');
    assert.deepEqual(fixes.get('孤勇者.mp3'), ['陈奕迅', '孤勇者']);
    assert.equal(checked.has('孤勇者.mp3'), true);
  } finally {
    fixer.stop();
  }
});

test('metadata.lookupName 把网络/接口失败显式抛出，不当作“确认无匹配”', async () => {
  const originalFetch = globalThis.fetch;
  try {
    const metadata = new Metadata({
      store: {},
      logger: { log: () => {}, verbose: () => {} },
    });
    const failures = [
      { status: 503, body: 'upstream unavailable' },
      { status: 403, body: '{"code":403,"msg":"forbidden"}' },
      { status: 200, body: '{"code":-460,"msg":"Cheating"}' },
      { status: 200, body: '' },
    ];
    for (const failure of failures) {
      globalThis.fetch = async () => ({
        status: failure.status,
        ok: failure.status >= 200 && failure.status < 300,
        text: async () => failure.body,
      });
      await assert.rejects(
        () => metadata.lookupName('孤勇者.mp3'),
        /name lookup network failed/,
        `HTTP ${failure.status} / ${failure.body || '(empty)'} 应被视为临时失败`,
      );
    }
    globalThis.fetch = async () => ({
      status: 200,
      ok: true,
      text: async () =>
        JSON.stringify({
          code: 200,
          result: { songs: [{ name: '孤勇者', ar: [{ name: '陈奕迅' }] }], songCount: 1 },
        }),
    });
    assert.deepEqual(await metadata.lookupName('孤勇者.mp3'), ['陈奕迅', '孤勇者']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('v1.1.0 功能接线：主进程注册全局快捷键/启动最小化/更新检查，界面有录制与更新说明入口', () => {
  const main = read('electron/main.js');
  assert.match(main, /globalShortcut\.register\(/);
  assert.match(main, /globalShortcut\.unregister\(item\.accelerator\)/);
  assert.match(main, /applyGlobalShortcuts\('startup'\)/);
  assert.match(main, /shortcuts:setSuspended/);
  assert.match(main, /startMinimized && tray/);
  assert.match(main, /startup minimized to tray/);
  assert.match(main, /applyAutoLaunchSetting/);
  assert.match(main, /update:check/);
  assert.match(main, /update:openRelease/);
  assert.match(read('electron/updateChecker.js'), /CLOUDMUSIC_UPDATE_URL/);

  const preload = read('electron/preload.cjs');
  assert.match(preload, /shortcuts:\s*\{/);
  assert.match(preload, /update:\s*\{/);
  assert.match(preload, /autoLaunchStatus/);
  assert.match(preload, /'shortcuts:changed'/);
  assert.match(preload, /'app:launchStatus'/);

  const settings = read('src/components/SettingsView.tsx');
  assert.match(settings, /<StartupShortcutSettings/);
  assert.match(settings, /<UpdateChecker/);
  assert.match(settings, /先下载云盘最新名单，再逐项合并/);

  const shortcutUi = read('src/components/StartupShortcutSettings.tsx');
  assert.match(shortcutUi, /开机自动启动/);
  assert.match(shortcutUi, /启动时最小化到托盘/);
  assert.match(shortcutUi, /启用全局快捷键/);
  assert.match(shortcutUi, /api\.shortcuts\.setSuspended\(true\)/);
  assert.match(shortcutUi, /重复/);
  assert.match(shortcutUi, /重试注册/);
  assert.match(shortcutUi, /data-shortcut-capture="true"/);
  assert.match(shortcutUi, /if \(!resumed\)/, '快捷键保存失败也要恢复注册');

  const updateUi = read('src/components/UpdateChecker.tsx');
  assert.match(updateUi, /检查更新/);
  assert.match(updateUi, /打开发布页/);
  assert.match(updateUi, /更新说明/);
  assert.match(updateUi, /api\.update\.check\(\)/);
  assert.doesNotMatch(updateUi, /setInterval/, '更新检查不应自动轮询');
  assert.doesNotMatch(updateUi, /autoUpdater|autoInstall/, '不做静默自动更新');

  const queueUi = read('src/components/QueuePanel.tsx');
  assert.match(queueUi, /播放队列/);
  assert.match(queueUi, /用当前列表更新/);
  assert.match(queueUi, /清空后续/);
  assert.match(queueUi, /onPointerDown/);
  assert.match(queueUi, /ArrowUp/);
  assert.match(queueUi, /下一首播放/);
  assert.match(queueUi, /crossesCurrent/, '拖拽不能越过当前歌曲');
  const appQueue = read('src/App.tsx');
  assert.match(appQueue, /pinnedNextRef/, '随机模式要消费“下一首播放”的显式意图');
  assert.match(appQueue, /if \(!visibleSongs\.length\)/, '搜索无结果时不能把队列缩成只剩当前歌');
  assert.match(appQueue, /pickForwardQueueId\(/);
  assert.match(appQueue, /getUpcomingSong/, '预加载/滚动缓存要用与切歌相同的下一首');
  assert.match(appQueue, /api\.cache\.auto\(next\.id\)/);
  assert.match(appQueue, /const cacheDelay = currentIsLocal \? 500 : 1800/);
  assert.doesNotMatch(
    appQueue,
    /settingsRef\.current\?\.preload && currentIsLocal/,
    '在线流播放时也要允许缓存下一首，否则滚动缓存没有起点',
  );
  const cacheManager = read('electron/cacheManager.js');
  assert.doesNotMatch(cacheManager, /if \(this\.currentLocal === false\) return/);

  const playerBarUi = read('src/components/PlayerBar.tsx');
  assert.match(playerBarUi, /接下来 \$\{queueUpcomingCount\} 首/);
  assert.doesNotMatch(playerBarUi, /pb-queue-count|99\+/, '播放条队列按钮不再显示 99+ 数字角标');
  const nowPlayingUi = read('src/components/NowPlayingView.tsx');
  assert.doesNotMatch(nowPlayingUi, /np-queue-count|99\+/, '正在播放页队列按钮不再显示数字角标');
});

test('v1.1.0 版本与公开文档：版本号、CHANGELOG、播放队列/快捷键/更新检查说明及同步口径', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.version, '2.2.0');
  const readme = read('README.md');
  assert.match(readme, /2\.2\.0/);
  assert.match(readme, /播放队列/);
  assert.match(readme, /全局快捷键/);
  assert.match(readme, /检查更新/);
  assert.doesNotMatch(readme, /同步采用“最新名单为准”的整份文件方式/);
  assert.match(readme, /merge-first|逐项合并|墓碑/);
  const changelog = readDoc('docs/CHANGELOG.md');
  assert.match(changelog, /## v1\.1\.0/);
  assert.match(changelog, /播放队列/);
  assert.match(changelog, /v1\.0\.0/);
  const usage = readDoc('docs/USAGE.md');
  assert.match(usage, /当前版本 \*\*v2\.2\.0\*\*/);
  assert.doesNotMatch(usage, /不是逐条合并/);
  const architecture = readDoc('docs/ARCHITECTURE.md');
  assert.doesNotMatch(architecture, /不是实时逐条合并/);
  assert.match(architecture, /v2\.2\.0/);
});

test('云盘曲库跟账号走：A/B 各自快照、退出隐藏、重登恢复；设备歌词与下载歌曲不跟账号', () => {
  const dir = tempDir();
  try {
    const songA = { id: 'a1', name: '歌手A - 歌A.mp3', size: 5_000_000 };
    const songA2 = { id: 'a2', name: '歌手A - 歌A2.mp3', size: 6_000_000 };
    const songB = { id: 'b1', name: '歌手B - 歌B.mp3', size: 7_000_000 };
    fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify([songA]));
    fs.writeFileSync(
      path.join(dir, 'favorites-sync.json'),
      JSON.stringify({ owner: 'aaaaaaaaaaaaaaaa', dirty: false, syncedOnce: true }),
    );
    let store = new Store(dir);
    assert.equal(store.getAccountKey(), 'aaaaaaaaaaaaaaaa');
    assert.deepEqual(store.getLibrary().map((song) => song.id), ['a1']);
    assert.equal(
      fs.existsSync(path.join(dir, 'accounts', 'aaaaaaaaaaaaaaaa', 'library.json')),
      true,
      '旧全局曲库首次读取应复制给当前账号',
    );
    store.setLibrary([songA2]);
    assert.deepEqual(store.getLibrary().map((song) => song.id), ['a2']);

    store.setAccountOwner('bbbbbbbbbbbbbbbb', { label: 'B 账号' });
    assert.deepEqual(store.getLibrary(), [], '新账号不能继承 A 的云盘曲库');
    store.setLibrary([songB]);
    store.saveLocalLyric('a2', { lrc: '[00:00.00] A2 本机歌词', source: '本机修改', chosen: true, offsetMs: 500 });
    assert.equal(store.getLocalLyric('a2').offsetMs, 500);

    store.setAccountOwner('aaaaaaaaaaaaaaaa', { label: 'A 账号' });
    assert.deepEqual(store.getLibrary().map((song) => song.id), ['a2'], '切回 A 恢复 A 的曲库');
    assert.equal(store.getLocalLyric('a2')?.lrc, '[00:00.00] A2 本机歌词', '设备歌词换号仍在');
    assert.equal(store.getLocalLyric('a2')?.offsetMs, 500, '设备歌词偏移换号仍在');

    store.setAccountOwner('', { label: '' });
    assert.deepEqual(store.getLibrary(), [], '退出后云盘曲库隐藏');
    assert.equal(store.getLocalLyric('a2')?.lrc, '[00:00.00] A2 本机歌词', '退出后设备歌词不丢');

    store = new Store(dir);
    assert.equal(store.getAccountKey(), 'guest');
    assert.deepEqual(store.getLibrary(), []);
    store.setAccountOwner('aaaaaaaaaaaaaaaa', { label: 'A 账号' });
    assert.deepEqual(store.getLibrary().map((song) => song.id), ['a2']);
    assert.equal(store.getLocalLyric('a2')?.lrc, '[00:00.00] A2 本机歌词');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('扫描本地音乐：只收音频、递归子目录、稳定 local id、读同名 lrc；设备级 store.getSong 可用', async () => {
  const dir = tempDir();
  try {
    const folder = path.join(dir, 'my music');
    fs.mkdirSync(path.join(folder, '子目录'), { recursive: true });
    const mp3 = path.join(folder, '歌手甲 - 本地歌.mp3');
    const flac = path.join(folder, '子目录', '歌手乙 - 嵌套歌.flac');
    fs.writeFileSync(mp3, Buffer.alloc(4096, 1));
    fs.writeFileSync(flac, Buffer.alloc(8192, 2));
    fs.writeFileSync(path.join(folder, '说明.txt'), 'not audio');
    fs.writeFileSync(path.join(folder, 'cover.jpg'), Buffer.alloc(128));
    fs.writeFileSync(path.join(folder, '歌手甲 - 本地歌.lrc'), '[00:00.00]本机侧车歌词');
    const result = await scanLocalMusicFolder(folder, { logger: { log: () => {} } });
    assert.equal(result.entries.length, 2);
    assert.equal(result.errors.length, 0);
    assert.equal(result.entries.every((entry) => entry.id.startsWith('local:')), true);
    assert.equal(new Set(result.entries.map((entry) => entry.id)).size, 2);
    const entry = result.entries.find((item) => item.path === mp3);
    assert.equal(readSidecarLyric(entry.path), '[00:00.00]本机侧车歌词');
    const again = await scanLocalMusicFolder(folder, { logger: { log: () => {} } });
    assert.equal(again.entries.find((item) => item.path === mp3).id, entry.id, '同路径重扫 id 稳定');

    const store = new Store(path.join(dir, 'data'));
    const state = store.setLocalMusic(folder, result.entries);
    assert.equal(state.songs.length, 2);
    assert.equal(Object.hasOwn(state.songs[0], 'path'), false, '渲染层不暴露本机绝对路径');
    assert.equal(store.getSong(entry.id).name, entry.name);
    assert.equal(store.getLocalMusicFile(entry.id), entry.path);
    assert.equal(store.getLocalMusicState().folder, folder);
    store.clearLocalMusic();
    assert.equal(store.getLocalMusicState().songs.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('设备级歌词优先于账号歌词；偏移可在本地歌词记录里更新', () => {
  const dir = tempDir();
  try {
    const store = new Store(dir);
    store.saveLocalLyric('d1', {
      lrc: '[00:00.00] 本机歌词',
      source: '本机修改',
      chosen: true,
    });
    store.setLocalLyricOffset('d1', 750);
    store.setLocalLyricOffset('d1', 99999);
    assert.equal(store.getLocalLyric('d1').offsetMs, 30000, '偏移夹在 ±30 秒（三端统一）');
    const metadata = new Metadata({ store, logger: { log: () => {}, verbose: () => {} } });
    metadata.isDeviceLocal = (id) => id === 'd1';
    assert.deepEqual(metadata.getCachedLyric({ id: 'd1', name: '本机.mp3' }), {
      lrc: '[00:00.00] 本机歌词',
      source: '本机修改',
      chosen: true,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('本地音乐界面接线：云盘音乐改名、本地音乐/已下载/已删除顺序、设置独立扫描按钮', () => {
  const sidebar = read('src/components/Sidebar.tsx');
  assert.match(sidebar, /<span>云盘音乐<\/span>/);
  const cloudAt = sidebar.indexOf('<span>云盘音乐</span>');
  const favAt = sidebar.indexOf('<span>我喜欢的</span>');
  const recentAt = sidebar.indexOf('<span>最近播放</span>');
  const localMusicAt = sidebar.indexOf('<span>本地音乐</span>');
  const downloadedAt = sidebar.indexOf('<span>已下载</span>');
  const deletedAt = sidebar.indexOf('<span>已删除</span>');
  assert.ok(
    cloudAt >= 0 && favAt > cloudAt && recentAt > favAt && localMusicAt > recentAt && downloadedAt > localMusicAt && deletedAt > downloadedAt,
    '侧栏顺序应为 云盘音乐→我喜欢的→最近播放→本地音乐→已下载→已删除',
  );
  const library = read('src/components/LibraryView.tsx');
  assert.match(library, /local: '云盘音乐'/);
  assert.match(library, /localmusic: '本地音乐'/);
  assert.match(library, /downloaded: '已下载'/);
  const settings = read('src/components/LocalMusicSettings.tsx');
  assert.match(settings, /api\.localMusic\.chooseFolder\(\)/);
  assert.match(settings, /重新扫描/);
  assert.match(settings, /顶部.*扫描.*云盘|顶部的“扫描”仍然只扫描云盘/);
  const main = read('electron/main.js');
  assert.match(main, /scanLocalMusicFolder\(folder/);
  assert.match(main, /localMusic:chooseFolder/);
  assert.match(main, /captureLocalLyricOnDownload/);
  assert.match(main, /localLyrics:setOffset/);
  const app = read('src/App.tsx');
  assert.match(app, /if \(tab === 'localmusic'\)/);
  assert.match(app, /downloadedDisplaySongs\(downloadedSongs, downloadedSet/);
  assert.match(app, /api\.localMusic\.status\(\)/);
  assert.match(app, /api\.localLyrics\s*\.get\(currentId\)/);
  assert.match(app, /localMusicCount=\{localMusicDisplayCount\}/);
});
