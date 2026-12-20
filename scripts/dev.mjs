/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
const port = 5173;
let vite = null;
let electron = null;
let closing = false;

function stop(code = 0) {
  if (closing) return;
  closing = true;
  try {
    electron?.kill();
  } catch {
    /* ignore */
  }
  try {
    vite?.kill();
  } catch {
    /* ignore */
  }
  process.exitCode = code;
}

async function waitForServer(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      /* not ready */
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

vite = spawn(
  process.execPath,
  [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
  { cwd: root, stdio: 'inherit' },
);
vite.on('exit', (code) => {
  if (!closing && code !== 0) stop(code || 1);
});

const url = `http://127.0.0.1:${port}`;
if (!(await waitForServer(url))) {
  console.error('Vite dev server did not start in time.');
  stop(1);
} else {
  const env = {
    ...process.env,
    VITE_DEV_SERVER_URL: url,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    ELECTRON_DISABLE_SANDBOX: '1',
  };
  // 在 DSH / VS Code 终端里会继承 ELECTRON_RUN_AS_NODE=1，Electron 会退化成纯 Node。
  delete env.ELECTRON_RUN_AS_NODE;
  electron = spawn(electronPath, ['.'], {
    cwd: root,
    stdio: 'inherit',
    env,
  });
  electron.on('exit', (code) => stop(code || 0));
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
