import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../electron/store.js';
import {
  LYRIC_COLORS,
  effectiveLyricColor,
  normalizeFloatFontScale,
  normalizeLyricColor,
} from '../shared/lyricColors.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('桌面歌词色卡：6 个共享颜色 + 兼容旧自定义颜色归一化', () => {
  assert.equal(LYRIC_COLORS.length, 6);
  assert.deepEqual(
    LYRIC_COLORS.map((item) => item.value),
    ['#1DB954', '#FF375F', '#0A84FF', '#FFD60A', '#BF5AF2', '#FFFFFF'],
  );
  assert.equal(normalizeLyricColor('#ff375f'), '#FF375F');
  assert.equal(normalizeLyricColor('#0A84FF'), '#0A84FF');
  assert.equal(normalizeLyricColor('not-a-color', '#1DB954'), '#1DB954');
  assert.equal(normalizeLyricColor('', '#FFD60A'), '#FFD60A');
  assert.equal(normalizeFloatFontScale(undefined), 1);
  assert.equal(normalizeFloatFontScale(1.26), 1.3);
  assert.equal(normalizeFloatFontScale(9), 1.6);
  assert.equal(normalizeFloatFontScale(0.1), 0.7);
  assert.equal(normalizeFloatFontScale('bad', 1.1), 1.1);

  // 浅色模式白色/黄色自动转深色，避免扫光隐身；深色模式保持原色。
  assert.equal(effectiveLyricColor('#FFFFFF', 'light'), '#242428');
  assert.equal(effectiveLyricColor('#FFD60A', 'light'), '#8A5A00');
  assert.equal(effectiveLyricColor('#FFFFFF', 'dark'), '#FFFFFF');
  assert.equal(effectiveLyricColor('#0A84FF', 'light'), '#0A84FF');
});

test('桌面歌词方向与颜色设置持久化：floatVertical 默认 false，旧设置缺字段兼容', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudmusic-lyric-options-'));
  try {
    const store = new Store(dir);
    assert.equal(store.getSettings().floatVertical, false, '默认横排，旧用户升级不突变');
    assert.equal(store.getSettings().lyricColor, '#1DB954');
    assert.equal(store.getSettings().floatFontScale, 1);
    store.updateSettings({ floatVertical: true, lyricColor: '#ff375f' });
    store.updateSettings({ floatFontScale: 1.3 });
    assert.equal(store.getSettings().floatVertical, true);
    assert.equal(store.getSettings().lyricColor, '#FF375F');
    const reopened = new Store(dir);
    assert.equal(reopened.getSettings().floatVertical, true);
    assert.equal(reopened.getSettings().lyricColor, '#FF375F');
    assert.equal(reopened.getSettings().floatFontScale, 1.3);
    reopened.updateSettings({ lyricColor: 'bad-color' });
    assert.equal(reopened.getSettings().lyricColor, '#FF375F', '非法颜色保留上一个有效值');
    reopened.updateSettings({ floatFontScale: 99 });
    assert.equal(reopened.getSettings().floatFontScale, 1.6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('浮窗有竖排/色卡入口；设置页有方向与色卡；主进程/桥接支持浮窗直接改设置', () => {
  const html = fs.readFileSync(path.join(root, 'electron', 'lyrics.html'), 'utf8');
  assert.match(html, /writing-mode:\s*vertical-rl/);
  assert.match(html, /\.stage\.vertical/);
  assert.match(html, /id="orient"/);
  assert.match(html, /一键切换为竖排/);
  assert.match(html, /一键切换为横排/);
  assert.doesNotMatch(html, /id="tray"/, '色卡必须常显在面板上，不能再藏进弹出层');
  assert.match(html, /id="swatches"/);
  assert.match(html, /api\.setOptions|api\.onOptions|api\.onUpdate/);
  assert.match(html, /applyOptions/);
  assert.match(html, /stage\.classList\.toggle\('vertical'/, '竖排切换必须作用在背景面板上');
  assert.match(html, /\.stage\.panel-open/, '点击歌词后才出现的背景面板样式');
  assert.match(html, /background:\s*transparent/, '默认/移走时应只有透明背景上的歌词文字');
  assert.match(html, /上一首/);
  assert.match(html, /下一首/);
  assert.match(html, /暂停/);
  assert.match(html, /播放/);
  assert.match(html, /id="prevTrack"/);
  assert.match(html, /id="playPause"/);
  assert.match(html, /id="nextTrack"/);
  assert.match(html, /id="fontDown"/);
  assert.match(html, /id="fontUp"/);
  assert.match(html, /HIDE_DELAY_MS = 1200/, '鼠标移走要延迟收起，留出移到边缘/调整大小的时间');
  assert.match(html, /state\.resizing/, '拉伸期间不能收起面板');
  assert.match(html, /state\.fontScale/, '字体大小设置应参与字号计算');
  assert.match(html, /event\.target\.closest\('\.line'\)/, '必须点到歌词文字才展开面板，不是整个透明区域');
  assert.match(html, /setMouseThrough/, '收起时透明大窗应点击穿透');
  assert.match(html, /class="control-layer"/, '横排播放控制组与色卡/设置控件需分层布局');
  assert.match(html, /grid-template-columns:\s*1fr auto 1fr/, '横排：左选项 / 中色卡 / 右播放+关闭 三栏');
  assert.match(html, /class="left-controls"/);
  assert.match(html, /class="right-controls"/);
  assert.match(html, /\.controls > \.swatches\s*\{\s*justify-self:\s*center/, '色卡应在横排面板居中');
  assert.match(html, /\.left-controls\s*\{\s*justify-self:\s*end/, '左侧字体箭头+横竖切换应贴近居中色卡');
  assert.match(html, /\.right-controls\s*\{\s*justify-self:\s*start/, '右侧播放组+关闭应贴近居中色卡');
  assert.match(html, /width:\s*min\(560px, calc\(100% - 24px\)\)/, '三组控制应收在居中 560px 栏内，不贴窗口两边');
  assert.doesNotMatch(html, /filter:\s*drop-shadow/, '扫光文字不再叠加昂贵的 drop-shadow filter');
  assert.match(html, /-webkit-text-stroke:\s*0\.9px rgba\(0, 0, 0, 0\.72\)/, '白色背景上歌词需深色描边才可见');
  assert.match(html, /paint-order:\s*stroke fill/, '描边应在文字填充下方，不盖住扫光渐变');
  assert.match(html, /lastFitKey/, '扫光进度更新不能每帧重新 fitLyrics 强制布局');
  assert.match(html, /@property --p/);
  assert.doesNotMatch(html, /transition:\s*--p\b/, '桌面歌词改为本机 rAF 恒速推进，不再用会变速的 CSS transition');
  assert.match(html, /function sweepTick/, '桌面歌词应在浮窗内逐帧推进 --p');
  assert.match(html, /state\.anchorProgress \+ \(now - state\.anchorTime\) \/ state\.spanMs/, '按当前句真实时长恒速推进');
  assert.match(html, /diffMs > 80/, '换句/暂停/拖动才重新对齐，同句内不因回传抖动重置');
  assert.match(html, /spanMs/, '桌面歌词需要当前句时长');
  assert.match(html, /setPanelOpen/);
  assert.match(html, /mouseleave/);
  assert.match(html, /startMove/);

  const settings = fs.readFileSync(path.join(root, 'src', 'components', 'SettingsView.tsx'), 'utf8');
  assert.match(settings, /桌面歌词方向/);
  assert.match(settings, /歌词色卡/);
  assert.match(settings, /floatVertical:\s*true/);
  assert.match(settings, /LYRIC_COLORS\.map/);
  assert.match(settings, /lyricColor:\s*item\.value/);

  const nowPlaying = fs.readFileSync(path.join(root, 'src', 'components', 'NowPlayingView.tsx'), 'utf8');
  assert.match(nowPlaying, /from '\.\.\/\.\.\/shared\/lyricColors\.js'/);
  assert.doesNotMatch(nowPlaying, /const LYRIC_COLORS:/, '色卡定义应只在 shared/lyricColors.js 维护');

  const main = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
  assert.match(main, /resizeLyricWindowForOrientation/);
  assert.match(main, /desktopLyrics:setOptions/);
  assert.match(main, /desktopLyrics:control/);
  assert.match(main, /lyrics-window:move-start/);
  assert.match(main, /floatFontScale/);
  assert.match(main, /vertical:\s*\{\s*width:\s*180,\s*height:\s*700\s*\}/, '竖排默认应与横排厚度接近（180×700，约 1:3.9）');
  assert.match(html, /\.stage:not\(\.vertical\) \.lines\s*\{\s*padding:\s*40px 150px 0/, '横排歌词应在控制行下方区域垂直居中（不再偏上）');
  assert.match(main, /desktopLyrics:setMouseThrough/);
  assert.match(main, /setIgnoreMouseEvents\(true, \{ forward: true \}\)/);
  assert.match(main, /vertical:\s*Boolean\(payload\.vertical\)/);
  assert.match(main, /lyric:options/);
  assert.match(main, /desktopLyrics:options/);
  assert.match(main, /floatVertical/);

  const app = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8');
  assert.match(app, /vertical:\s*Boolean\(settings\?\.floatVertical\)/);
  assert.match(app, /desktopLyrics:options/);

  const lyricPreload = fs.readFileSync(path.join(root, 'electron', 'lyric-preload.cjs'), 'utf8');
  assert.match(lyricPreload, /setOptions:/);
  assert.match(lyricPreload, /onOptions/);
  assert.match(lyricPreload, /control:/);
  assert.match(lyricPreload, /startMove:/);
  assert.match(lyricPreload, /setMouseThrough:/);

  const css = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8');
  assert.match(css, /@property --lyric-progress/);
  assert.match(css, /@property --pb-lyric-progress/);
  assert.match(css, /transition:\s*--lyric-progress\s+0\.12s\s+linear/);
  assert.match(css, /transition:\s*--pb-lyric-progress\s+0\.12s\s+linear/);

  const npView = fs.readFileSync(path.join(root, 'src', 'components', 'NowPlayingView.tsx'), 'utf8');
  const pb = fs.readFileSync(path.join(root, 'src', 'components', 'PlayerBar.tsx'), 'utf8');
  assert.match(npView, /effectiveLyricColor\(lyricColor, theme\)/);
  assert.match(npView, /color=\{sweepColor\}/);
  assert.match(pb, /effectiveLyricColor\(lyricColor, theme\)/);
  assert.match(app, /theme=\{effectiveTheme\}/, 'App 需要把解析后的主题传给正在播放页/底部条');
  assert.match(app, /floatLineSpanMs/, 'App 需要把当前句总时长随桌面歌词 payload 下发');
  assert.match(app, /advancing:\s*isPlaying && !buffering/, 'App 需要告知浮窗何时可以推进扫光（缓冲时暂停）');
  assert.match(main, /spanMs:\s*Math\.max\(0,\s*Number\(payload\.spanMs\) \|\| 0\)/);
  assert.match(main, /advancing:\s*Boolean\(payload\.advancing\)/);
});
