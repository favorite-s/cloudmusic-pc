/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Keyboard,
  Monitor,
  Power,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { api } from '../api';
import {
  DEFAULT_SHORTCUT_SETTINGS,
  SHORTCUT_ACTIONS,
  findShortcutConflicts,
  normalizeShortcut,
  shortcutFromKeyboardEvent,
} from '../../shared/shortcuts.js';
import type {
  AppInfo,
  AutoLaunchStatus,
  Settings,
  ShortcutStatus,
} from '../types';

interface StartupShortcutSettingsProps {
  info: AppInfo | null;
  settings: Settings;
  onUpdateSettings: (patch: Partial<Settings>) => Promise<Settings | void>;
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
}

function ToggleRow({
  title,
  desc,
  checked,
  disabled,
  icon,
  onChange,
}: {
  title: string;
  desc?: string;
  checked: boolean;
  disabled?: boolean;
  icon?: ReactNode;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`switch-row ${checked ? 'checked' : ''}`}
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      {icon && <span className="settings-row-icon">{icon}</span>}
      <span className="switch-row-text">
        <span className="switch-row-title">{title}</span>
        {desc && <span className="switch-row-desc">{desc}</span>}
      </span>
      <span className="switch-pill" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
    </button>
  );
}

/**
 * 启动与全局快捷键设置：
 * - 开机自启只在 Windows 安装版/便携版里真正写系统登录项；
 * - 快捷键支持录制、清除、恢复默认；录制时临时注销已有全局快捷键，避免旧组合键误触发；
 * - 主进程注册失败或应用内重复都会明确提示，不会假装生效。
 */
export function StartupShortcutSettings({
  info,
  settings,
  onUpdateSettings,
  pushToast,
}: StartupShortcutSettingsProps) {
  const [shortcutStatus, setShortcutStatus] = useState<ShortcutStatus | null>(null);
  const [autoLaunchStatus, setAutoLaunchStatus] = useState<AutoLaunchStatus | null>(null);
  const [recording, setRecording] = useState<string | null>(null);
  const [captureError, setCaptureError] = useState('');
  const [registryBusy, setRegistryBusy] = useState(false);
  const recordingRef = useRef<string | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const autoLaunchSupported = Boolean(info?.isPackaged && info?.platform === 'win32');

  const updateRecording = useCallback((actionId: string | null) => {
    recordingRef.current = actionId;
    setRecording(actionId);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api.shortcuts
      .status()
      .then((status) => {
        if (!cancelled) setShortcutStatus(status);
      })
      .catch(() => {});
    void api.app
      .autoLaunchStatus()
      .then((status) => {
        if (!cancelled) setAutoLaunchStatus(status);
      })
      .catch(() => {});
    const offs = [
      api.on('shortcuts:changed', (status: ShortcutStatus) => setShortcutStatus(status)),
      api.on('app:launchStatus', (status: AutoLaunchStatus) => {
        setAutoLaunchStatus(status);
        if (status && status.supported && !status.ok && status.error) {
          pushToast('error', '开机自启设置失败', status.error);
        }
      }),
    ];
    return () => {
      cancelled = true;
      for (const off of offs) off();
    };
  }, [pushToast]);

  const cancelRecording = useCallback(async () => {
    updateRecording(null);
    setCaptureError('');
    try {
      setShortcutStatus(await api.shortcuts.setSuspended(false));
    } catch {
      /* 主进程有 20 秒兜底恢复；这里不阻塞界面 */
    }
  }, [updateRecording]);

  const applyShortcut = useCallback(
    async (actionId: string, accelerator: string) => {
      const action = SHORTCUT_ACTIONS.find((item) => item.id === actionId);
      if (!action) return;
      updateRecording(null);
      setCaptureError('');
      let resumed = false;
      try {
        const saved = await onUpdateSettings({ [action.settingKey]: accelerator });
        if (!saved) {
          setCaptureError('本次修改没有保存成功，请重试。');
          return;
        }
        const finalStatus = await api.shortcuts.setSuspended(false);
        resumed = true;
        setShortcutStatus(finalStatus);
        const failure = finalStatus.failures.find((item) => item.action === actionId);
        if (failure) {
          pushToast(
            'error',
            '快捷键未生效',
            `${action.label}：${accelerator} 可能被系统或其它程序占用；设置已保存，可重试注册或换一个组合键。`,
          );
        } else {
          pushToast(
            'success',
            accelerator ? '快捷键已保存' : '快捷键已清除',
            `${action.label}：${accelerator || '未设置'}`,
          );
        }
      } catch (err) {
        setCaptureError(err instanceof Error ? err.message : '快捷键保存失败');
      } finally {
        // 保存失败/异常也必须恢复注册，不能让全部全局快捷键一直停用到 20 秒兜底。
        if (!resumed) {
          try {
            setShortcutStatus(await api.shortcuts.setSuspended(false));
          } catch {
            /* ignore */
          }
        }
      }
    },
    [onUpdateSettings, pushToast, updateRecording],
  );

  const beginRecording = useCallback(
    async (actionId: string) => {
      if (recordingRef.current === actionId) {
        await cancelRecording();
        return;
      }
      if (recordingRef.current) await cancelRecording();
      setCaptureError('');
      updateRecording(actionId);
      try {
        setShortcutStatus(await api.shortcuts.setSuspended(true));
      } catch (err) {
        updateRecording(null);
        setCaptureError(err instanceof Error ? err.message : '无法进入快捷键录制状态');
      }
    },
    [cancelRecording, updateRecording],
  );

  useEffect(() => {
    if (!recording) return;
    const actionIdAtStart = recording;
    const onKeyDown = (event: KeyboardEvent) => {
      const actionId = recordingRef.current;
      if (!actionId || actionId !== actionIdAtStart) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.repeat || event.isComposing) return;
      if (event.key === 'Escape') {
        void cancelRecording();
        return;
      }
      if (
        (event.key === 'Backspace' || event.key === 'Delete') &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey
      ) {
        void applyShortcut(actionId, '');
        return;
      }
      const accelerator = shortcutFromKeyboardEvent(event);
      if (!accelerator) {
        setCaptureError('组合键需要包含 Ctrl 或 Alt（可加 Shift），请重新按下；Esc 取消。');
        return;
      }
      const action = SHORTCUT_ACTIONS.find((item) => item.id === actionId);
      const other = SHORTCUT_ACTIONS.find(
        (item) =>
          item.id !== actionId &&
          normalizeShortcut(settingsRef.current[item.settingKey]) === accelerator,
      );
      if (other) {
        setCaptureError(`与「${other.label}」重复，请换一个组合键；Esc 取消。`);
        pushToast('error', '快捷键重复', `“${accelerator}”已用于「${other.label}」，本次未保存。`);
        return;
      }
      if (action) void applyShortcut(actionId, accelerator);
    };
    const onBlur = () => {
      void cancelRecording();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
    };
  }, [recording, applyShortcut, cancelRecording, pushToast]);

  useEffect(
    () => () => {
      if (recordingRef.current) {
        recordingRef.current = null;
        void api.shortcuts.setSuspended(false).catch(() => {});
      }
    },
    [],
  );

  const clearShortcut = async (action: (typeof SHORTCUT_ACTIONS)[number]) => {
    if (recording) return;
    const saved = await onUpdateSettings({ [action.settingKey]: '' });
    if (saved) pushToast('success', '快捷键已清除', `${action.label}：未设置`);
  };

  const resetShortcuts = async () => {
    if (recording) return;
    const saved = await onUpdateSettings({ ...DEFAULT_SHORTCUT_SETTINGS });
    if (saved) pushToast('success', '已恢复默认快捷键', '播放、切歌、显示主窗口和桌面歌词的默认组合键已恢复。');
  };

  const retryRegistration = async () => {
    if (recording) return;
    setRegistryBusy(true);
    try {
      setShortcutStatus(await api.shortcuts.reapply());
    } catch (err) {
      pushToast('error', '重新注册快捷键失败', err instanceof Error ? err.message : '');
    } finally {
      setRegistryBusy(false);
    }
  };

  const conflicts = findShortcutConflicts(settings) as Record<string, string>;
  const failureMap = new Map(
    (shortcutStatus?.failures || []).map((failure) => [failure.action, failure]),
  );

  let shortcutSummary = '正在读取全局快捷键状态…';
  if (shortcutStatus) {
    if (!shortcutStatus.supported) {
      shortcutSummary = '当前系统环境不支持全局快捷键。';
    } else if (!settings.globalShortcutsEnabled) {
      shortcutSummary = '全局快捷键已关闭；打开后可自定义组合键。';
    } else if (shortcutStatus.suspended) {
      shortcutSummary = '正在录制快捷键，其它全局快捷键已暂时停用。';
    } else if (shortcutStatus.failures.length > 0) {
      shortcutSummary = `已注册 ${shortcutStatus.registered.length} 个，有 ${shortcutStatus.failures.length} 个未生效，详见下方提示。`;
    } else if (shortcutStatus.registered.length > 0) {
      shortcutSummary = `已注册 ${shortcutStatus.registered.length} 个全局快捷键，云音乐在后台或最小化时也能控制。`;
    } else {
      shortcutSummary = '尚未注册任何全局快捷键，请设置至少一个组合键。';
    }
  }
  const hasShortcutTrouble = Boolean(
    shortcutStatus &&
      shortcutStatus.enabled &&
      !shortcutStatus.suspended &&
      (shortcutStatus.failures.length > 0 || Object.keys(conflicts).length > 0),
  );

  return (
    <section className="settings-card glass startup-shortcut-card">
      <div className="settings-card-head">
        <div>
          <h2>启动与快捷键</h2>
          <p>
            开机自启和启动时最小化只影响 Windows 桌面版；全局快捷键可在云音乐后台或最小化时控制播放。
            所有设置都可以恢复默认。
          </p>
        </div>
        <Keyboard size={20} className="settings-card-icon" />
      </div>

      <ToggleRow
        icon={<Power size={17} />}
        title="开机自动启动"
        desc={
          autoLaunchSupported
            ? '登录 Windows 后自动启动云音乐。安装版登记当前程序路径，便携版登记便携程序本身；可在系统“启动应用”里关闭。'
            : '仅 Windows 安装版 / 便携版可用（当前为开发环境）。'
        }
        checked={settings.autoLaunch}
        disabled={!autoLaunchSupported}
        onChange={(checked) => void onUpdateSettings({ autoLaunch: checked })}
      />
      {autoLaunchStatus && autoLaunchStatus.supported && !autoLaunchStatus.ok && autoLaunchStatus.error ? (
        <div className="settings-alert" role="alert">
          <AlertTriangle size={15} />
          <span>开机自启未生效：{autoLaunchStatus.error}</span>
        </div>
      ) : null}
      <ToggleRow
        icon={<Monitor size={17} />}
        title="启动时最小化到托盘"
        desc="开启后启动时只显示托盘图标，不弹出主窗口；点托盘图标、再次运行程序或按“显示主窗口”快捷键即可打开。建议配合开机自启使用。"
        checked={settings.startMinimized}
        onChange={(checked) => void onUpdateSettings({ startMinimized: checked })}
      />
      <ToggleRow
        icon={<Keyboard size={17} />}
        title="启用全局快捷键"
        desc="默认开启。若与系统或其它软件冲突，会在下方标出未注册成功项；可以修改组合键或关闭此开关。"
        checked={settings.globalShortcutsEnabled}
        disabled={Boolean(shortcutStatus && !shortcutStatus.supported)}
        onChange={(checked) => void onUpdateSettings({ globalShortcutsEnabled: checked })}
      />

      <div className="shortcut-heading-row">
        <div>
          <div className="switch-row-title">全局快捷键组合</div>
          <div className="switch-row-desc">{shortcutSummary}</div>
        </div>
        <button
          type="button"
          className="btn btn-glass btn-small"
          onClick={() => void resetShortcuts()}
          disabled={recording !== null || !settings.globalShortcutsEnabled}
        >
          <RotateCcw size={13} />
          恢复默认
        </button>
      </div>

      {hasShortcutTrouble ? (
        <div className="settings-alert" role="alert">
          <AlertTriangle size={15} />
          <div className="settings-alert-text">
            <span>
              {Object.keys(conflicts).length > 0
                ? '有重复的快捷键组合，请修改其中一项；重复项不会生效。'
                : '有快捷键未注册成功，可能被系统或其它程序占用。可以换一个组合键，或释放后点“重试注册”。'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-glass btn-small"
            disabled={registryBusy || recording !== null}
            onClick={() => void retryRegistration()}
          >
            {registryBusy ? <RefreshCw size={13} className="spin" /> : <RefreshCw size={13} />}
            重试注册
          </button>
        </div>
      ) : null}

      {captureError ? (
        <div className="settings-alert" role="alert" aria-live="polite">
          <AlertTriangle size={15} />
          <span>{captureError}</span>
        </div>
      ) : null}

      <div className="shortcut-list" aria-label="全局快捷键列表">
        {SHORTCUT_ACTIONS.map((action) => {
          const accelerator = normalizeShortcut(settings[action.settingKey]);
          const isRecording = recording === action.id;
          const conflict = conflicts[action.id];
          const failure = failureMap.get(action.id);
          const errorText = conflict ? `与「${conflict}」重复` : failure ? failure.reason : '';
          return (
            <div
              key={action.id}
              className={`shortcut-row ${isRecording ? 'recording' : ''} ${errorText ? 'has-error' : ''}`}
              data-shortcut-row={action.id}
            >
              <div className="shortcut-row-main">
                <span className="shortcut-label">{action.label}</span>
                <kbd className="shortcut-keys" aria-live="polite">
                  {isRecording ? '请按下新的组合键…' : accelerator || '未设置'}
                </kbd>
              </div>
              <div className="shortcut-row-actions">
                {isRecording ? (
                  <button
                    type="button"
                    className="btn btn-primary btn-small"
                    data-shortcut-capture="true"
                    onClick={() => void cancelRecording()}
                    title="取消录制（Esc）"
                  >
                    按下组合键…
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn btn-glass btn-small"
                    data-shortcut-capture="true"
                    onClick={() => void beginRecording(action.id)}
                    disabled={recording !== null || !settings.globalShortcutsEnabled}
                    title="点击后按下新的组合键"
                  >
                    修改
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  onClick={() => void clearShortcut(action)}
                  disabled={recording !== null || !accelerator || !settings.globalShortcutsEnabled}
                  title="不使用此快捷键"
                >
                  清除
                </button>
              </div>
              {errorText ? (
                <div className="shortcut-row-error" role="alert">
                  <AlertTriangle size={13} />
                  {errorText}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="shortcut-foot">
        <span>
          点击“修改”后按下组合键（至少包含 Ctrl 或 Alt，可加 Shift）；Esc 取消，单独按 Backspace 清除。
        </span>
        {recording ? <span className="shortcut-recording-hint">正在录制，其它全局快捷键暂时停用。</span> : null}
      </div>
    </section>
  );
}
