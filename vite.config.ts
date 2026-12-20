/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const AUTHOR_BANNER =
  '/*! 云盘音乐 · 电脑版 | 原创作者：栖叶 | Copyright (c) 2026 栖叶 | MIT License | 请保留作者署名 */';

// 生产 JS 包也带作者 banner（CSS banner 由 styles.css 顶部的 /*! ... */ 保留）。
const authorBannerPlugin = {
  name: 'cloudmusic-author-banner',
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === 'chunk' && file.fileName.endsWith('.js')) {
        file.code = AUTHOR_BANNER + '\n' + file.code;
      }
    }
  },
};

export default defineConfig({
  base: './',
  plugins: [react(), authorBannerPlugin],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
