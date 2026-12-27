/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Captions,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Download,
  FileText,
  FolderOpen,
  Globe,
  HardDrive,
  Image as ImageIcon,
  ListMusic,
  LoaderCircle,
  LogIn,
  LogOut,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  Sun,
  Trash2,
} from 'lucide-react';
import type {
  AppInfo,
  AuthStatus,
  CacheInfo,
  ConfirmOptions,
  FavoritesSyncStatus,
  Settings,
  ThemeMode,
} from '../types';
import { api } from '../api';
import { formatBytes } from '../utils';
import { LYRIC_COLORS } from '../../shared/lyricColors.js';
import { StartupShortcutSettings } from './StartupShortcutSettings';
import { UpdateChecker } from './UpdateChecker';
import { LocalMusicSettings } from './LocalMusicSettings';
import { OnlineSourceSettings } from './OnlineSourceSettings';
import { LegalNoticeModal } from './LegalNoticeModal';

interface SettingsViewProps {
  info: AppInfo | null;
  settings: Settings;
  auth: AuthStatus & { checking?: boolean };
  deletedCount: number;
  favoritesSync: FavoritesSyncStatus | null;
  favoriteGroupCount: number;
  onBack: () => void;
  onUpdateSettings: (patch: Partial<Settings>) => Promise<Settings | void>;
  onSyncFavorites: () => void;
  onOpenLogin: () => void;
  onLogout: () => void;
  onOpenDeleted: () => void;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
  onOpenDataDir: () => void;
  onOpenDownloadDir: () => void;
  onSyncSettings: (settings: Settings) => void;
  focusSection?: string;
  onFocusSection?: () => void;
}

function SwitchRow({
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

const THEME_OPTIONS: { value: ThemeMode; label: string; icon: ReactNode }[] = [
  { value: 'dark', label: '深色', icon: <Moon size={15} /> },
  { value: 'light', label: '浅色', icon: <Sun size={15} /> },
  { value: 'system', label: '跟随系统', icon: <Monitor size={15} /> },
];

export function SettingsView({
  info,
  settings,
  auth,
  deletedCount,
  favoritesSync,
  favoriteGroupCount,
  onBack,
  onUpdateSettings,
  onSyncFavorites,
  onOpenLogin,
  onLogout,
  onOpenDeleted,
  askConfirm,
  pushToast,
  onOpenDataDir,
  onOpenDownloadDir,
  onSyncSettings,
  focusSection,
  onFocusSection,
}: SettingsViewProps) {
  const [cache, setCache] = useState<CacheInfo | null>(null);
  const [cacheLoading, setCacheLoading] = useState(true);
  const [clearing, setClearing] = useState<string | null>(null);
  const [storageBusy, setStorageBusy] = useState<'download' | 'cache' | null>(null);
  const [cacheLimitInput, setCacheLimitInput] = useState(() => String(settings.cacheLimitMb ?? 120));
  const [cacheLimitSaving, setCacheLimitSaving] = useState(false);
  const [providerBusy, setProviderBusy] = useState<'tianyi' | 'mcloud' | ''>('');
  const [legalOpen, setLegalOpen] = useState(false);
  const [mcloudBusy, setMcloudBusy] = useState<'login' | 'organize' | ''>('');
  const [mcloudAuthInput, setMcloudAuthInput] = useState('');
  const [mcloudImporting, setMcloudImporting] = useState(false);
  const activeProvider = auth.provider === 'mcloud' ? 'mcloud' : 'tianyi';
  // 顶部状态、账号卡状态、登录/退出/同步按钮全部从同一份 providers 快照派生，避免两处显示不同。
  const tianyiLogged = auth.providers ? Boolean(auth.providers.tianyi?.loggedIn) : activeProvider === 'tianyi' && Boolean(auth.loggedIn);
  const mcloudLogged = auth.providers ? Boolean(auth.providers.mcloud?.loggedIn) : activeProvider === 'mcloud' && Boolean(auth.loggedIn);
  const activeLogged = activeProvider === 'mcloud' ? mcloudLogged : tianyiLogged;
  const activeLabel = activeProvider === 'mcloud' ? '移动云盘' : '天翼云盘';
  const mcloudAccount = auth.providers?.mcloud?.account || (activeProvider === 'mcloud' ? auth.account || '' : '');

  const switchProvider = async (provider: 'tianyi' | 'mcloud') => {
    if (provider === activeProvider || providerBusy || mcloudBusy) return;
    setProviderBusy(provider);
    try {
      const status = await api.cloud.switchProvider(provider);
      pushToast('success', `已切换到${provider === 'mcloud' ? '移动云盘' : '天翼云盘'}账号`, status.loggedIn ? '功能不变，正在使用该账号的曲库、收藏与同步。' : '该账号尚未登录，请在下方完成登录。');
    } catch (err) {
      pushToast('error', '切换云盘失败', err instanceof Error ? err.message : '');
    } finally {
      setProviderBusy('');
    }
  };

  const loginMcloud = async () => {
    setMcloudBusy('login');
    try {
      const ok = await api.mcloud.login();
      if (ok) pushToast('success', '移动云盘登录成功', '授权已使用系统安全存储加密保存；曲库与收藏自动同步。');
    } catch (err) {
      pushToast('error', '移动云盘登录失败', err instanceof Error ? err.message : '');
    } finally {
      setMcloudBusy('');
    }
  };

  const organizeCloud = async () => {
    const ok = await askConfirm({
      title: '整理云盘歌曲到 /云盘音乐？',
      message: '把当前账号曲库里的云端歌曲同盘移动到根目录 /云盘音乐。天翼云盘和移动云盘使用同一口径：不删除、不覆盖，重名先自动改 (2)/(3)…，保留原文件 ID。整理后会核对目标目录，云端索引延迟时最多等待约十秒。',
      confirmText: '开始无损整理',
    });
    if (!ok) return;
    setMcloudBusy('organize');
    try {
      const res = await api.cloud.organize();
      pushToast('success', '云盘整理完成', `共 ${res.total} 首：已就位 ${res.already}，本次移动 ${res.moved}（其中改名 ${res.renamed}）；未删除任何文件。`);
    } catch (err) {
      pushToast('error', '云盘整理未完成', err instanceof Error ? err.message : '');
    } finally {
      setMcloudBusy('');
    }
  };

  const importMcloudAuth = async () => {
    const raw = mcloudAuthInput.trim();
    if (!raw || mcloudImporting) return;
    setMcloudImporting(true);
    try {
      const res = await api.mcloud.importAuth(raw);
      setMcloudAuthInput('');
      if (res.ok) pushToast('success', '移动云盘授权校验成功', '授权已加密保存到系统安全存储，未写入配置或日志。');
      else pushToast('error', '移动云盘授权校验失败', res.error || '请确认授权来自官方网页会话且仍有效');
    } catch (err) {
      setMcloudAuthInput('');
      pushToast('error', '移动云盘授权校验失败', err instanceof Error ? err.message : '');
    } finally {
      setMcloudImporting(false);
    }
  };

  let favoritesSyncDesc = '登录后会自动同步云盘根目录的收藏名单。';
  if (activeLogged) {
    if (!favoritesSync) {
      favoritesSyncDesc = '启动后会自动同步云盘收藏名单。';
    } else if (favoritesSync.state === 'syncing') {
      favoritesSyncDesc = '正在自动同步云盘收藏名单…';
    } else if (favoritesSync.state === 'error') {
      favoritesSyncDesc = `自动同步未生效：${favoritesSync.lastError || favoritesSync.message || '请稍后重试'}；可点“手动同步”重试`;
    } else if (favoritesSync.state === 'pending') {
      favoritesSyncDesc = '本机收藏有改动，正在自动同步…';
    } else if (favoritesSync.syncedOnce) {
      const when = favoritesSync.lastSyncAt
        ? new Date(favoritesSync.lastSyncAt).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          })
        : '';
      const merged =
        favoritesSync.count !== favoriteGroupCount
          ? `（当前合并显示 ${favoriteGroupCount} 首）`
          : '';
      favoritesSyncDesc = `自动同步已开启 · 已同步 ${favoritesSync.count} 条收藏${merged}${when ? ` · ${when}` : ''}`;
    } else {
      favoritesSyncDesc = favoritesSync.message || '等待自动同步云盘收藏名单…';
    }
  }

  const refreshCache = async () => {
    setCacheLoading(true);
    try {
      setCache(await api.cache.info());
    } catch {
      setCache(null);
    } finally {
      setCacheLoading(false);
    }
  };

  useEffect(() => {
    void refreshCache();
  }, []);

  useEffect(() => {
    setCacheLimitInput(String(settings.cacheLimitMb ?? 120));
  }, [settings.cacheLimitMb]);

  useEffect(() => {
    if (focusSection !== 'online') return;
    const timer = window.setTimeout(() => {
      document.getElementById('settings-online-sources')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      onFocusSection?.();
    }, 360);
    return () => window.clearTimeout(timer);
  }, [focusSection, onFocusSection]);

  const handleClear = async (
    kind: 'lyrics' | 'covers' | 'audio' | 'downloads' | 'logs' | 'web',
    title: string,
    message: string,
  ) => {
    const ok = await askConfirm({
      title,
      message,
      confirmText: '清空',
      danger: true,
    });
    if (!ok) return;
    setClearing(kind);
    try {
      const next = await api.cache.clear(kind);
      setCache(next);
      pushToast('success', '已清理', title.replace(/？/g, ''));
    } catch (err) {
      pushToast('error', '清理失败', err instanceof Error ? err.message : String(err));
    } finally {
      setClearing(null);
    }
  };

  const audioPercent =
    cache && cache.audio.limitBytes > 0
      ? Math.min(100, (cache.audio.bytes / cache.audio.limitBytes) * 100)
      : 0;

  const applyCacheLimit = async () => {
    const raw = String(cacheLimitInput).trim();
    const mb = Number(raw);
    if (!raw || !Number.isInteger(mb) || mb < 10 || mb > 4096) {
      pushToast('error', '缓存上限无效', '请输入 10–4096 之间的整数 MB，默认 120 MB。');
      return;
    }
    if (mb === Number(settings.cacheLimitMb ?? 120)) {
      pushToast('info', '缓存上限未变化', `当前已是 ${mb} MB。`);
      return;
    }
    setCacheLimitSaving(true);
    try {
      const next = await onUpdateSettings({ cacheLimitMb: mb });
      if (!next || Number(next.cacheLimitMb) !== mb) return; // 失败时 App 已弹错误提示，不能假报“已保存”
      await refreshCache();
      pushToast('success', '缓存上限已保存', `自动缓存上限 ${mb} MB，超出后会淘汰最旧的缓存。`);
    } catch (err) {
      pushToast('error', '保存缓存上限失败', err instanceof Error ? err.message : String(err));
    } finally {
      setCacheLimitSaving(false);
    }
  };

  const applyStorageResult = async (
    result: { ok: boolean; canceled?: boolean; error?: string; settings?: Settings },
    successTitle: string,
  ) => {
    if (!result || result.canceled) return;
    if (!result.ok) {
      pushToast('error', '更改目录失败', result.error || '请换一个文件夹再试');
      return;
    }
    if (result.settings) onSyncSettings(result.settings);
    await refreshCache();
    pushToast('success', successTitle);
  };

  const chooseDownloadDir = async () => {
    setStorageBusy('download');
    try {
      await applyStorageResult(await api.storage.chooseDownloadDir(), '下载目录已更改');
    } catch (err) {
      pushToast('error', '更改下载目录失败', err instanceof Error ? err.message : String(err));
    } finally {
      setStorageBusy(null);
    }
  };
  const resetDownloadDir = async () => {
    setStorageBusy('download');
    try {
      await applyStorageResult(await api.storage.resetDownloadDir(), '已恢复默认下载目录');
    } catch (err) {
      pushToast('error', '恢复下载目录失败', err instanceof Error ? err.message : String(err));
    } finally {
      setStorageBusy(null);
    }
  };
  const chooseCacheDir = async () => {
    setStorageBusy('cache');
    try {
      await applyStorageResult(await api.storage.chooseCacheDir(), '缓存目录已更改');
    } catch (err) {
      pushToast('error', '更改缓存目录失败', err instanceof Error ? err.message : String(err));
    } finally {
      setStorageBusy(null);
    }
  };
  const resetCacheDir = async () => {
    setStorageBusy('cache');
    try {
      await applyStorageResult(await api.storage.resetCacheDir(), '已恢复默认缓存目录');
    } catch (err) {
      pushToast('error', '恢复缓存目录失败', err instanceof Error ? err.message : String(err));
    } finally {
      setStorageBusy(null);
    }
  };

  const cacheRow = (
    icon: ReactNode,
    title: string,
    detail: string,
    kind: 'lyrics' | 'covers' | 'audio' | 'downloads' | 'logs' | 'web',
    confirmTitle: string,
    confirmMessage: string,
    extra?: ReactNode,
  ) => (
    <div className="cache-row">
      <span className="settings-row-icon">{icon}</span>
      <div className="cache-row-text">
        <div className="switch-row-title">{title}</div>
        <div className="switch-row-desc">{detail}</div>
        {extra}
      </div>
      <button
        className="btn btn-glass btn-small"
        disabled={clearing === kind}
        onClick={() => void handleClear(kind, confirmTitle, confirmMessage)}
      >
        {clearing === kind ? <LoaderCircle size={14} className="spin" /> : <Trash2 size={14} />}
        清空
      </button>
    </div>
  );

  return (
    <section className="view settings-view">
      <div className="page-top">
        <button className="icon-button glass-circle" onClick={onBack} title="返回音乐库">
          <ArrowLeft size={20} />
        </button>
        <div className="page-top-text">
          <span className="eyebrow">云音乐</span>
          <h1>设置</h1>
        </div>
        <span className="version-pill">版本 {info?.version || '2.2.0'}</span>
      </div>

      <div className="settings-scroll">
        <div className="settings-page">
          <section className="settings-card glass">
            <div className="settings-card-head">
              <div>
                <h2>账号</h2>
                <p>账号之间互相独立。切换账号只切换到对应的曲库、收藏、缓存与同步状态，不退出其他账号、无需重新登录；界面和功能保持一致。移动授权仅以系统安全存储密文保存在本机。</p>
              </div>
              <span className={`account-chip ${activeLogged ? 'online' : ''}`}>
                {auth.checking ? (
                  <LoaderCircle size={13} className="spin" />
                ) : (
                  <Cloud size={14} />
                )}
                {auth.checking ? '检查中' : `${activeLabel} · ${activeLogged ? '已登录' : '未登录'}`}
              </span>
            </div>
            <div className="cloud-provider-switch" role="tablist" aria-label="切换云盘账号">
              <button
                type="button"
                role="tab"
                aria-selected={activeProvider === 'tianyi'}
                className={`cloud-provider-option ${activeProvider === 'tianyi' ? 'active' : ''}`}
                disabled={Boolean(providerBusy) || mcloudBusy !== ''}
                onClick={() => void switchProvider('tianyi')}
              >
                <Cloud size={15} />
                <span>天翼云盘</span>
                <small>{tianyiLogged ? '已登录' : '未登录 · 点击切换'}</small>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeProvider === 'mcloud'}
                className={`cloud-provider-option ${activeProvider === 'mcloud' ? 'active' : ''}`}
                disabled={Boolean(providerBusy) || mcloudBusy !== ''}
                onClick={() => void switchProvider('mcloud')}
              >
                <Cloud size={15} />
                <span>移动云盘</span>
                <small>{mcloudLogged ? `已登录${mcloudAccount ? ` · ${mcloudAccount}` : ''}` : '未登录 · 点击切换'}</small>
              </button>
            </div>
            {activeProvider === 'tianyi' ? (
            <div className="account-settings-row">
              <div className="account-settings-info">
                <div className="account-settings-name">天翼云盘</div>
                <div className="switch-row-desc">
                  {tianyiLogged
                    ? '当前正在使用这个账号；与移动云盘共用同一套曲库、收藏、本地音乐、播放器、下载和歌词功能。'
                    : '这个账号还没登录。可以用天翼登录窗口或导入浏览器 Cookie。'}
                </div>
              </div>
              <div className="settings-actions">
                {tianyiLogged ? (
                  <div className="account-unified-actions">
                    <button className="btn btn-glass btn-small" onClick={() => void organizeCloud()} disabled={mcloudBusy !== ''}>
                      {mcloudBusy === 'organize' ? <LoaderCircle size={14} className="spin" /> : <FolderOpen size={14} />}
                      整理云盘歌曲
                    </button>
                    <button className="btn btn-glass btn-small" onClick={onLogout}>
                      <LogOut size={14} />
                      退出登录
                    </button>
                  </div>
                ) : (
                  <>
                    <button className="btn btn-primary btn-small" onClick={onOpenLogin}>
                      <LogIn size={14} />
                      登录
                    </button>
                    <button className="btn btn-glass btn-small" onClick={onOpenLogin}>
                      <Cloud size={14} />
                      导入 Cookie
                    </button>
                  </>
                )}
              </div>
            </div>
            ) : (
            <div className="account-settings-row">
              <div className="account-settings-info">
                <div className="account-settings-name">移动云盘{mcloudAccount ? ` · ${mcloudAccount}` : ''}</div>
                <div className="switch-row-desc">
                  {mcloudLogged
                    ? '当前正在使用这个账号；与天翼云盘共用同一套曲库、收藏、本地音乐、播放器、下载和歌词功能。'
                    : '这个账号还没登录。请通过官方网页完成登录，或在下方粘贴官方会话授权（仅校验后加密保存，不写日志/配置）。'}
                </div>
              </div>
              <div className="settings-actions">
                {mcloudLogged ? (
                  <div className="account-unified-actions">
                    <button className="btn btn-glass btn-small" onClick={() => void organizeCloud()} disabled={mcloudBusy !== ''}>
                      {mcloudBusy === 'organize' ? <LoaderCircle size={14} className="spin" /> : <FolderOpen size={14} />}
                      整理云盘歌曲
                    </button>
                    <button className="btn btn-glass btn-small" onClick={onLogout}>
                      <LogOut size={14} />
                      退出登录
                    </button>
                  </div>
                ) : (
                  <button className="btn btn-primary btn-small" onClick={() => void loginMcloud()} disabled={mcloudBusy !== ''}>
                    {mcloudBusy === 'login' ? <LoaderCircle size={14} className="spin" /> : <LogIn size={14} />}
                    打开移动云盘官方登录
                  </button>
                )}
              </div>
            </div>
            )}
            {activeProvider === 'mcloud' && !mcloudLogged && (
              <div className="mcloud-auth-import">
                <label className="field">
                  <span>手动授权（可选，仅本机校验后加密保存）</span>
                  <input
                    className="text-input"
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    value={mcloudAuthInput}
                    onChange={(event) => setMcloudAuthInput(event.target.value)}
                    placeholder="粘贴官方会话的 Basic 授权"
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void importMcloudAuth();
                    }}
                  />
                </label>
                <button className="btn btn-glass btn-small" onClick={() => void importMcloudAuth()} disabled={!mcloudAuthInput.trim() || mcloudImporting}>
                  {mcloudImporting ? <LoaderCircle size={14} className="spin" /> : <CheckCircle2 size={14} />}
                  校验并登录
                </button>
              </div>
            )}
            <div className="account-settings-row favorites-sync-row">
              <div className="account-settings-info">
                <div className="account-settings-name">云同步（收藏 / 删除）</div>
                <div className="switch-row-desc">{favoritesSyncDesc}</div>
                {favoritesSync?.lastFile ? (
                  <div className="favorites-sync-file" title={favoritesSync.lastFile}>
                    最新名单：{favoritesSync.lastFile}
                  </div>
                ) : null}
                <div className="favorites-sync-hint">
                  自动同步会先下载云盘最新名单，再逐项合并：收藏按 addedAt / removedAt 取较新事件，
                  取消收藏和删除记录带墓碑；第一次接入不会用空数据覆盖云端。
                  电脑版不会消费手机端的歌词/偏移字段，只原样保留并透传，避免丢数据。
                  只有自动同步未生效时才需要点“手动同步”。
                </div>
              </div>
              <div className="settings-actions">
                <button
                  className="btn btn-glass btn-small"
                  onClick={onSyncFavorites}
                  disabled={!activeLogged || favoritesSync?.state === 'syncing'}
                  title={activeLogged ? '自动同步未生效时的手动重试；会立即核对并同步收藏与删除/恢复记录' : '登录后会自动同步'}
                >
                  {favoritesSync?.state === 'syncing' ? (
                    <LoaderCircle size={14} className="spin" />
                  ) : (
                    <RefreshCw size={14} />
                  )}
                  {favoritesSync?.state === 'syncing' ? '同步中…' : '手动同步'}
                </button>
              </div>
            </div>
            <SwitchRow
              title="自动同步完成提示"
              desc="默认开启：收藏/取消收藏、删除/恢复歌曲等自动同步成功或失败时显示 Toast 提示。关闭后这些自动提示不再弹出（自动同步照常运行）；手动同步仍显示结果。"
              checked={settings.syncToast !== false}
              onChange={(checked) => void onUpdateSettings({ syncToast: checked })}
            />
          </section>

          <section className="settings-card glass">
            <div className="settings-card-head">
              <div>
                <h2>外观</h2>
              </div>
              <Palette size={20} className="settings-card-icon" />
            </div>
            <div className="segmented theme-segmented" role="radiogroup" aria-label="外观主题">
              {THEME_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  role="radio"
                  aria-checked={settings.theme === option.value}
                  className={settings.theme === option.value ? 'active' : ''}
                  onClick={() => void onUpdateSettings({ theme: option.value })}
                >
                  {option.icon}
                  {option.label}
                </button>
              ))}
            </div>
            <div className="settings-inline-hint">
              当前：{settings.theme === 'system' ? '跟随系统' : settings.theme === 'light' ? '浅色模式' : '深色模式'}
            </div>
          </section>

          <section className="settings-card glass">
            <div className="settings-card-head">
              <div>
                <h2>曲库与播放</h2>
                <p>自动整理会去后缀、补全歌手、屏蔽非音乐；同名按基础歌名，体积差 &lt;0.5MB 的重复版本自动合并。打开“同名歌曲合并”可把同名的不同大小版本也合为一首。</p>
              </div>
              <ListMusic size={20} className="settings-card-icon" />
            </div>
            <SwitchRow
              title="自动整理曲库"
  desc="去掉 [mqms2]、(1) 这类下载后缀和开头的曲目序号；补全缺失的歌手（优先匹配曲库里同名的带歌手版本，其次联网核对）；纠正歌名/歌手顺序放反的文件；屏蔽课程、有声书这类非音乐音频，以及 dd-数字 这类数字占位音频（只隐藏显示，不删文件）；同名按基础歌名分组，体积差 <0.5MB 的重复版本自动合并保留最大（组内有收藏优先保留收藏）。关掉后完全按原始文件名显示，曲库数据不会被删改。"
              checked={settings.organize}
              onChange={(checked) => void onUpdateSettings({ organize: checked })}
            />
            <SwitchRow
              title="同名歌曲合并"
              desc="开启后，同名歌曲按基础歌名合为一首（不看歌手/版本说明，不论大小；组内有收藏优先保留收藏版本，多个收藏取最大）。关闭时同名的不同大小版本分别保留；自动整理仍会自动合并体积差 <0.5MB 的重复版本。默认关闭。"
              checked={settings.mergeSameName}
              onChange={(checked) => void onUpdateSettings({ mergeSameName: checked })}
            />
            <SwitchRow
              title="预加载歌曲"
              desc="播放时在后台把下一首缓存到本地（播放队列里的下一首），下次播放直接读本地文件，起播更快、断流也能放。自动缓存上限默认 120MB（可在下方设置，10–4096MB），超出自动淘汰最旧的；手动下载的歌曲单独保存在下载缓存，不参与滚动淘汰。"
              checked={settings.preload}
              onChange={(checked) => void onUpdateSettings({ preload: checked })}
            />
            <button className="entry-row" onClick={onOpenDeleted}>
              <span className="settings-row-icon">
                <Trash2 size={18} />
              </span>
              <span className="switch-row-text">
                <span className="switch-row-title">已从曲库删除的歌曲</span>
                <span className="switch-row-desc">
                  {deletedCount > 0
                    ? `已删除 ${deletedCount} 首 · 点击查看名单，可恢复到曲库`
                    : '没有已从曲库删除的歌曲'}
                </span>
              </span>
              <ChevronRight size={18} className="entry-arrow" />
            </button>
            <SwitchRow
              title="关闭窗口时最小化到托盘"
              desc="开启后点关闭不会退出，音乐继续播放；可以从任务栏托盘图标重新打开或退出。"
              checked={settings.closeToTray}
              onChange={(checked) => void onUpdateSettings({ closeToTray: checked })}
            />
          </section>

          <LocalMusicSettings askConfirm={askConfirm} pushToast={pushToast} />

          <OnlineSourceSettings pushToast={pushToast} askConfirm={askConfirm} />

          <StartupShortcutSettings
            info={info}
            settings={settings}
            onUpdateSettings={onUpdateSettings}
            pushToast={pushToast}
          />

          <section className="settings-card glass">
            <div className="settings-card-head">
              <div>
                <h2>桌面歌词</h2>
                <p>电脑版用置顶的桌面歌词窗口和 Windows 媒体控制替代手机状态栏歌词。</p>
              </div>
              <Captions size={20} className="settings-card-icon" />
            </div>
            <SwitchRow
              title="显示桌面歌词"
              desc="默认只在透明背景上显示扫光歌词（收起/移走时透明区域点击穿透，不挡其它应用）；点到歌词才展开背景面板，出现上一首/暂停/下一首、色卡、A↑/A↓ 字体调节、横竖一键切换和关闭。鼠标移走约 1.2 秒后收起；按住歌词/面板可拖动，拖四边/四角可调整大小。"
              checked={settings.floatVisible}
              onChange={(checked) => void onUpdateSettings({ floatVisible: checked })}
            />
            <SwitchRow
              title="桌面歌词双行"
              desc="开启时同时显示当前歌词和下一句；关闭后只显示当前行。"
              checked={settings.floatTwoLines}
              onChange={(checked) => void onUpdateSettings({ floatTwoLines: checked })}
            />
            <div className="float-option-row">
              <div className="float-option-info">
                <div className="switch-row-title">桌面歌词方向</div>
                <div className="switch-row-desc">
                  横排是宽条；竖排会把歌词竖排放置，并把浮窗切换成竖长条（以窗口中心为锚点，贴近边缘时自动避让工作区；仍可拖动/拉伸）。
                </div>
              </div>
              <div className="segmented" role="radiogroup" aria-label="桌面歌词方向">
                <button
                  type="button"
                  role="radio"
                  aria-checked={!settings.floatVertical}
                  className={!settings.floatVertical ? 'active' : ''}
                  onClick={() => void onUpdateSettings({ floatVertical: false })}
                >
                  横排
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={Boolean(settings.floatVertical)}
                  className={settings.floatVertical ? 'active' : ''}
                  onClick={() => void onUpdateSettings({ floatVertical: true })}
                >
                  竖排
                </button>
              </div>
            </div>
            <div className="float-option-row">
              <div className="float-option-info">
                <div className="switch-row-title">歌词色卡</div>
                <div className="switch-row-desc">
                  与正在播放页、桌面歌词浮窗共用；点色块立即生效并保存。浅色模式下白色会自动显示为深墨色、黄色显示为深琥珀色，保证扫光可读（原选择不变）。
                </div>
              </div>
              <div className="lyric-colors" role="group" aria-label="歌词色卡">
                {LYRIC_COLORS.map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    className={`lyric-color-dot ${
                      String(settings.lyricColor || '').toUpperCase() === item.value ? 'active' : ''
                    }`}
                    style={{ background: item.value }}
                    title={item.name}
                    aria-label={`歌词颜色：${item.name}`}
                    aria-pressed={String(settings.lyricColor || '').toUpperCase() === item.value}
                    onClick={() => void onUpdateSettings({ lyricColor: item.value })}
                  />
                ))}
              </div>
            </div>
          </section>

          <section className="settings-card glass">
            <div className="settings-card-head">
              <div>
                <h2>缓存与存储</h2>
                <p>
                  清空按钮只会删除对应内容，曲库列表、喜欢、已删除名单和登录状态都会保留。
                </p>
              </div>
              <HardDrive size={20} className="settings-card-icon" />
            </div>
            {cacheLoading && !cache ? (
              <div className="cache-loading">
                <LoaderCircle size={18} className="spin" />
                正在统计缓存…
              </div>
            ) : cache ? (
              <>
                {cacheRow(
                  <ImageIcon size={18} />,
                  '封面缓存',
                  `${cache.cover.count} 张 · ${formatBytes(cache.cover.bytes)}`,
                  'covers',
                  '清空封面缓存？',
                  '只删除封面图片，歌词、曲库列表和音频缓存都会保留。下次显示时会重新联网补封面。',
                )}
                {cacheRow(
                  <FileText size={18} />,
                  '歌词缓存',
                  `${cache.lyrics.count} 首 · ${formatBytes(cache.lyrics.bytes)}`,
                  'lyrics',
                  '清空歌词缓存？',
                  '会删除当前账号自动匹配的歌词和手动选择/修改的歌词；下载歌曲 / 本机扫描歌曲的设备歌词与偏移、本地音乐不受影响。下次播放时会重新搜索。',
                )}
                {cacheRow(
                  <Download size={18} />,
                  '歌曲缓存（自动）',
                  `${cache.audio.count} 首 · ${formatBytes(cache.audio.bytes)} / 上限 ${formatBytes(
                    cache.audio.limitBytes,
                    0,
                  )}`,
                  'audio',
                  '清空歌曲缓存（只删自动缓存）？',
                  '只删除播放时自动缓存的音频；手动下载的歌曲、歌词、封面和曲库列表都会保留。',
                  <div className="cache-usage" aria-hidden="true">
                    <span style={{ width: `${audioPercent}%` }} />
                  </div>,
                )}
                <div className="cache-limit-row">
                  <div className="cache-limit-info">
                    <span className="cache-limit-title">自动缓存上限</span>
                    <span className="cache-limit-desc">
                      默认 120 MB，可设 10–4096 MB；超出后按最旧优先淘汰。当前播放中的缓存与手动下载不受影响。
                    </span>
                  </div>
                  <div className="cache-limit-actions">
                    <input
                      className="cache-limit-input"
                      type="number"
                      inputMode="numeric"
                      min={10}
                      max={4096}
                      step={10}
                      aria-label="自动缓存上限（MB）"
                      value={cacheLimitInput}
                      onChange={(event) => setCacheLimitInput(event.target.value.replace(/[^\d]/g, '').slice(0, 4))}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') void applyCacheLimit();
                      }}
                    />
                    <span className="cache-limit-unit">MB</span>
                    <button
                      className="btn btn-glass btn-small"
                      disabled={cacheLimitSaving}
                      onClick={() => void applyCacheLimit()}
                    >
                      {cacheLimitSaving ? <LoaderCircle size={14} className="spin" /> : null}
                      保存
                    </button>
                  </div>
                </div>
                {cacheRow(
                  <HardDrive size={18} />,
                  '手动下载',
                  `${cache.download.count} 首 · ${formatBytes(cache.download.bytes)}`,
                  'downloads',
                  '清空下载缓存（只删手动下载）？',
                  '会删除所有手动下载的歌曲文件并取消正在进行的下载任务；已保存的设备歌词与偏移、本机扫描音乐、自动缓存、封面和曲库列表都会保留。',
                )}
                {cacheRow(
                  <FileText size={18} />,
                  '诊断日志',
                  formatBytes(cache.logs.bytes),
                  'logs',
                  '清空诊断日志（只删日志）？',
                  '只删除本机诊断日志，其它数据和缓存都不动。',
                )}
                {cacheRow(
                  <Globe size={18} />,
                  '网页缓存',
                  formatBytes(cache.web.bytes),
                  'web',
                  '清理网页缓存？',
                  '只清理 Chromium 的 HTTP 缓存，不会退出天翼云盘登录。',
                )}
                <div className="storage-path-row">
                  <div className="storage-path-text">
                    <span className="storage-path-label">下载目录</span>
                    <span className="storage-path-value" title={cache.downloadDir}>
                      {cache.downloadDir}
                    </span>
                  </div>
                  <div className="storage-path-actions">
                    <button
                      className="btn btn-glass btn-small"
                      disabled={storageBusy !== null}
                      onClick={() => void chooseDownloadDir()}
                    >
                      {storageBusy === 'download' ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <FolderOpen size={14} />
                      )}
                      更改…
                    </button>
                    <button className="btn btn-glass btn-small" onClick={onOpenDownloadDir}>
                      打开
                    </button>
                    {settings.downloadDir && (
                      <button
                        className="btn btn-ghost btn-small"
                        disabled={storageBusy !== null}
                        onClick={() => void resetDownloadDir()}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                </div>
                <div className="storage-path-row">
                  <div className="storage-path-text">
                    <span className="storage-path-label">缓存目录（封面 / 歌词 / 自动缓存）</span>
                    <span className="storage-path-value" title={cache.cacheDir}>
                      {cache.cacheDir}
                    </span>
                  </div>
                  <div className="storage-path-actions">
                    <button
                      className="btn btn-glass btn-small"
                      disabled={storageBusy !== null}
                      onClick={() => void chooseCacheDir()}
                    >
                      {storageBusy === 'cache' ? (
                        <LoaderCircle size={14} className="spin" />
                      ) : (
                        <FolderOpen size={14} />
                      )}
                      更改…
                    </button>
                    {settings.cacheDir && (
                      <button
                        className="btn btn-ghost btn-small"
                        disabled={storageBusy !== null}
                        onClick={() => void resetCacheDir()}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="cache-loading">缓存统计读取失败。</div>
            )}
          </section>

          <section className="settings-card glass">
            <div className="settings-card-head">
              <div>
                <h2>诊断</h2>
                <p>排查播放、取链、扫描等问题时会写入本机日志，不上传。</p>
              </div>
              <FileText size={20} className="settings-card-icon" />
            </div>
            <SwitchRow
              title="诊断日志"
              desc="记录播放、直链解析、下载和扫描等关键事件。关掉后不再新增记录，已记录的内容仍可单独清理。"
              checked={settings.diag}
              onChange={(checked) => void onUpdateSettings({ diag: checked })}
            />
            <SwitchRow
              title="详细日志（扫描/列表逐步记录）"
              desc="记录每一页扫描的耗时和新增歌曲数；排查扫描卡顿时打开它。"
              checked={settings.diagVerbose}
              onChange={(checked) => void onUpdateSettings({ diagVerbose: checked })}
            />
            <div className="settings-inline-actions">
              <button className="btn btn-glass btn-small" onClick={onOpenDataDir}>
                <FolderOpen size={14} />
                打开数据文件夹
              </button>
              <span className="settings-path" title={cache?.dataDir || info?.dataDir || ''}>
                {cache?.dataDir || info?.dataDir || ''}
              </span>
            </div>
          </section>

          <section className="settings-card glass about-card">
            <div className="about-top">
              <div className="about-logo">
                <img src="./icon.png" alt="" draggable={false} />
              </div>
              <div className="about-text">
                <h2>云音乐 <span className="about-badge">电脑版</span></h2>
                <div className="about-meta">
                  版本 {info?.version || '2.2.0'} · {info?.platform === 'win32' ? 'Windows' : info?.platform} ·{' '}
                  {info?.arch}
                </div>
                <div className="about-meta">作者：栖叶 · 原创作品，转载请注明原作者</div>
                <div className="about-meta">免费工具 · 无广告 / 无会员 · 不接受商业合作</div>
              </div>
            </div>
            <UpdateChecker info={info} pushToast={pushToast} onOpenTerms={() => setLegalOpen(true)} />
          </section>

        </div>
      </div>
      <LegalNoticeModal open={legalOpen} onClose={() => setLegalOpen(false)} />
    </section>
  );
}
