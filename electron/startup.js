/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */

/**
 * 计算开机自启要登记的可执行文件：
 * - 安装版用当前安装目录的 CloudMusicPC.exe；
 * - 便携版由 electron-builder 设置 PORTABLE_EXECUTABLE_FILE，优先用它，不能登记临时解压目录。
 */
export function autoLaunchTarget({
  isPackaged = false,
  platform = process.platform,
  execPath = process.execPath,
  env = process.env,
} = {}) {
  if (platform !== 'win32' || !isPackaged) return '';
  const portable = env && typeof env.PORTABLE_EXECUTABLE_FILE === 'string'
    ? env.PORTABLE_EXECUTABLE_FILE.trim()
    : '';
  return portable || String(execPath || '').trim();
}

function unsupportedResult() {
  return {
    ok: false,
    supported: false,
    openAtLogin: false,
    path: '',
    error: '仅 Windows 安装版或便携版支持开机自启',
  };
}

function readLoginItem(app, target) {
  if (!app || typeof app.getLoginItemSettings !== 'function') return null;
  try {
    const state = app.getLoginItemSettings({ path: target, args: [] });
    return state && typeof state === 'object' ? state : null;
  } catch {
    return null;
  }
}

/**
 * 同步 Windows 登录项。仅安装版/便携版生效；非打包环境直接返回 supported=false，避免把 Electron 开发程序写进开机项。
 * 用户主动开关时写入并回读确认；回读结果不符合预期会返回 ok=false，由主进程回滚设置并提示。
 */
export function applyAutoLaunch({
  app,
  enabled = false,
  isPackaged = app && app.isPackaged,
  platform = process.platform,
  execPath = process.execPath,
  env = process.env,
  logger = null,
} = {}) {
  const target = autoLaunchTarget({ isPackaged, platform, execPath, env });
  if (!target) return unsupportedResult();
  try {
    if (!app || typeof app.setLoginItemSettings !== 'function') {
      throw new Error('系统登录项接口不可用');
    }
    const want = Boolean(enabled);
    // 显式传 enabled，确保用户在 Windows“启动应用”里禁用后，再次手动开启能恢复。
    app.setLoginItemSettings({ openAtLogin: want, enabled: want, path: target, args: [] });
    let openAtLogin = want;
    const state = readLoginItem(app, target);
    if (state && typeof state.openAtLogin === 'boolean') {
      openAtLogin = state.openAtLogin;
      let effective = openAtLogin;
      if (typeof state.executableWillLaunchAtLogin === 'boolean') {
        effective = openAtLogin && state.executableWillLaunchAtLogin;
      }
      if (want !== effective) {
        const message = want
          ? '开机自启未生效，可能被 Windows“启动应用”设置禁用'
          : '开机自启未能关闭';
        try {
          logger?.log?.(
            `auto launch verify fail want=${want} open=${openAtLogin} effective=${effective}`,
          );
        } catch {
          /* ignore */
        }
        return { ok: false, supported: true, openAtLogin, path: target, error: message };
      }
    }
    try {
      logger?.log?.(`auto launch ${openAtLogin ? 'enabled' : 'disabled'} path=${target}`);
    } catch {
      /* ignore */
    }
    return { ok: true, supported: true, openAtLogin, path: target, error: '' };
  } catch (err) {
    const message = err && err.message ? err.message : '设置开机自启失败';
    try {
      logger?.log?.(`auto launch apply fail ${message}`);
    } catch {
      /* ignore */
    }
    return { ok: false, supported: true, openAtLogin: false, path: target, error: message };
  }
}

/**
 * 启动时只核对 / 修正登录项是否存在，不无条件重写：
 * 若用户已在 Windows“启动应用”里关闭云音乐（openAtLogin 仍为 true，但 StartupApproved 已禁用），
 * 再次启动不能通过 setLoginItemSettings(enabled:true) 把它重新打开。
 */
export function syncAutoLaunchOnStartup({
  app,
  enabled = false,
  isPackaged = app && app.isPackaged,
  platform = process.platform,
  execPath = process.execPath,
  env = process.env,
  logger = null,
} = {}) {
  const target = autoLaunchTarget({ isPackaged, platform, execPath, env });
  if (!target) return unsupportedResult();
  const want = Boolean(enabled);
  const state = readLoginItem(app, target);
  if (state && typeof state.openAtLogin === 'boolean' && state.openAtLogin === want) {
    try {
      logger?.log?.(`auto launch startup unchanged ${want ? 'enabled' : 'disabled'} path=${target}`);
    } catch {
      /* ignore */
    }
    return { ok: true, supported: true, openAtLogin: state.openAtLogin, path: target, error: '' };
  }
  return applyAutoLaunch({ app, enabled, isPackaged, platform, execPath, env, logger });
}
