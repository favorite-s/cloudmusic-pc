import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const AUTHOR = '栖叶';

test('原创作者署名：源码、构建产物元数据、关于页与文档均已标注「栖叶」', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.author, AUTHOR, 'package.json author 应为 栖叶');
  assert.match(String(pkg.build?.copyright || ''), /栖叶/, '构建 copyright 应包含 栖叶');
  assert.match(read('LICENSE'), new RegExp(`Copyright \\(c\\) 2026 ${AUTHOR}`), 'LICENSE 版权人应为 栖叶');
  assert.match(read('NOTICE'), /原创作者：栖叶/, 'NOTICE 应写明原创作者');
  assert.match(read('README.md'), /作者：.*栖叶/, 'README 应署名作者');

  // 核心源码文件均有作者头（防盗 / 原创标识，不影响运行逻辑）。
  const core = [
    'electron/main.js',
    'electron/lyrics.html',
    'electron/preload.cjs',
    'src/App.tsx',
    'src/styles.css',
    'src/components/SettingsView.tsx',
    'shared/lyricColors.js',
    'vite.config.ts',
    'build/installer.nsh',
  ];
  for (const rel of core) {
    assert.match(read(rel), new RegExp(AUTHOR), `${rel} 缺少作者署名`);
  }
  assert.match(read('src/components/SettingsView.tsx'), /作者：栖叶/, '关于页应显示作者：栖叶');
  assert.match(read('vite.config.ts'), /原创作者：栖叶/, '生产构建 banner 应带作者署名');
  assert.match(read('index.html'), /<meta name="author" content="栖叶"/, '入口 HTML 应有 author meta');

  // 所有 .ts/.tsx/.js/.cjs/.mjs/.css 源码均应带作者头。
  const files = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(rel);
      else if (/\.(ts|tsx|js|cjs|mjs|css)$/.test(ent.name)) files.push(rel);
    }
  };
  for (const d of ['electron', 'src', 'shared', 'scripts']) walk(d);
  files.push('vite.config.ts');
  assert.ok(files.length >= 40, '源码文件数量异常');
  const missing = files.filter((rel) => !read(rel).includes('原创作者：栖叶'));
  assert.deepEqual(missing, [], `以下源码缺作者头: ${missing.join(', ')}`);
});

test('作者标识只含版权/原创信息，不含提示词或代理痕迹', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.doesNotMatch(JSON.stringify(pkg), /prompt|提示词/i);
  const notice = read('NOTICE');
  assert.doesNotMatch(notice, /提示词|prompt|agent|ChatGPT|OpenAI|Claude|DeepSeek/i);
  // 署名只是静态注释 / 文案 / 元数据，不参与运行时逻辑。
  const app = read('src/App.tsx');
  assert.doesNotMatch(app, /栖叶.*(?:throw|return|if\s*\()/);
  assert.match(app, /原创作者：栖叶/);
});
