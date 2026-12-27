/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import {
  BarChart3,
  ChevronRight,
  CircleCheck,
  Cloud,
  CloudOff,
  Heart,
  HardDrive,
  History,
  ListMusic,
  LoaderCircle,
  Monitor,
  Moon,
  Music2,
  Settings as SettingsIcon,
  Sun,
  Trash2,
} from 'lucide-react';
import type { AppInfo, AuthStatus, Settings, Song, TabKey } from '../types';
import { displayInfo } from '../../shared/naming.js';
import { CoverImage } from './CoverImage';

interface SidebarProps {
  tab: TabKey;
  screen: 'library' | 'player' | 'settings' | 'deleted' | 'leaderboard';
  localCount: number;
  favCount: number;
  recentCount: number;
  localMusicCount: number;
  downloadedCount: number;
  deletedCount: number;
  info: AppInfo | null;
  settings: Settings;
  auth: AuthStatus & { checking?: boolean };
  currentSong: Song | null;
  isPlaying: boolean;
  coverSrc: (songId: string) => string;
  onSelectTab: (tab: TabKey) => void;
  onOpenPlayer: () => void;
  onOpenSettings: () => void;
  onOpenDeleted: () => void;
  onOpenLeaderboard: () => void;
  onOpenPlaylists: () => void;
  onOpenLogin: () => void;
  onCycleTheme: () => void;
}

const THEME_LABEL: Record<string, string> = {
  dark: '深色模式',
  light: '浅色模式',
  system: '跟随系统',
};

export function Sidebar({
  tab,
  screen,
  localCount,
  favCount,
  recentCount,
  localMusicCount,
  downloadedCount,
  deletedCount,
  settings,
  auth,
  currentSong,
  isPlaying,
  coverSrc,
  onSelectTab,
  onOpenPlayer,
  onOpenSettings,
  onOpenDeleted,
  onOpenLeaderboard,
  onOpenPlaylists,
  onOpenLogin,
  onCycleTheme,
}: SidebarProps) {
  const currentInfo = currentSong ? displayInfo(currentSong, settings.organize) : null;
  const ThemeIcon =
    settings.theme === 'light' ? Sun : settings.theme === 'system' ? Monitor : Moon;
  return (
    <aside className="sidebar">
      <div className="sidebar-scroll">
        <div className="sidebar-label">音乐库</div>
        <nav className="sidebar-nav">
          <button
            className={`side-item ${screen === 'leaderboard' ? 'active' : ''}`}
            onClick={onOpenLeaderboard}
          >
            <BarChart3 size={18} />
            <span>排行榜</span>
            <span className="side-count">精选</span>
          </button>
          <button
            className={`side-item ${screen === 'library' && tab === 'local' ? 'active' : ''}`}
            onClick={() => onSelectTab('local')}
          >
            <ListMusic size={18} />
            <span>云盘音乐</span>
            <span className="side-count">{localCount}</span>
          </button>
          <button
            className={`side-item ${screen === 'library' && tab === 'favorites' ? 'active' : ''}`}
            onClick={() => onSelectTab('favorites')}
          >
            <Heart size={18} />
            <span>我喜欢的</span>
            <span className="side-count">{favCount}</span>
          </button>
          <button
            className={`side-item ${screen === 'library' && tab === 'recent' ? 'active' : ''}`}
            onClick={() => onSelectTab('recent')}
          >
            <History size={18} />
            <span>最近播放</span>
            <span className="side-count">{recentCount}</span>
          </button>
          <button
            className={`side-item ${screen === 'library' && tab === 'localmusic' ? 'active' : ''}`}
            onClick={() => onSelectTab('localmusic')}
          >
            <HardDrive size={18} />
            <span>本地音乐</span>
            <span className="side-count">{localMusicCount}</span>
          </button>
          <button
            className={`side-item ${screen === 'library' && tab === 'downloaded' ? 'active' : ''}`}
            onClick={() => onSelectTab('downloaded')}
          >
            <CircleCheck size={18} />
            <span>已下载</span>
            <span className="side-count">{downloadedCount}</span>
          </button>
          <button
            className={`side-item ${screen === 'deleted' ? 'active' : ''}`}
            onClick={onOpenDeleted}
          >
            <Trash2 size={18} />
            <span>已删除</span>
            <span className="side-count">{deletedCount}</span>
          </button>
          <button className="side-item" onClick={onOpenPlaylists}>
            <ListMusic size={18} />
            <span>我的歌单</span>
            <span className="side-count">自建</span>
          </button>
        </nav>

        <div className="sidebar-label side-now-label">正在播放</div>
        {currentSong ? (
          <button className="side-now" onClick={onOpenPlayer} title="打开正在播放">
            <CoverImage
              className="side-now-cover"
              src={coverSrc(currentSong.id)}
              alt={currentInfo?.displayTitle || ''}
            />
            <div className="side-now-text">
              <div className="side-now-title">{currentInfo?.displayTitle}</div>
              <div className="side-now-sub">
                {isPlaying ? '正在播放' : '已暂停'} · {currentInfo?.displayArtist}
              </div>
            </div>
            <ChevronRight size={16} className="side-now-arrow" />
          </button>
        ) : (
          <div className="side-now side-now-empty">
            <div className="side-now-cover cover-fallback">
              <Music2 size={20} />
            </div>
            <div className="side-now-text">
              <div className="side-now-title">还没有歌曲</div>
              <div className="side-now-sub">从列表里点一首开始</div>
            </div>
          </div>
        )}
      </div>

      <div className="sidebar-footer">
        <button
          className={`side-item ${screen === 'settings' ? 'active' : ''}`}
          onClick={onOpenSettings}
        >
          <SettingsIcon size={18} />
          <span>设置</span>
        </button>
        <button className="side-item" onClick={onCycleTheme} title="切换外观">
          <ThemeIcon size={18} />
          <span>{THEME_LABEL[settings.theme]}</span>
        </button>
        <button className="side-account" onClick={onOpenLogin} title={`${auth.provider === 'mcloud' ? '移动云盘' : '天翼云盘'}账号（设置）`}>
          <span className="side-account-icon">
            {auth.checking ? (
              <LoaderCircle size={17} className="spin" />
            ) : auth.loggedIn ? (
              <Cloud size={17} />
            ) : (
              <CloudOff size={17} />
            )}
          </span>
          <span className="side-account-text">
            <strong>{auth.provider === 'mcloud' ? '移动云盘' : '天翼云盘'}</strong>
            <small>
              {auth.checking
                ? '正在检查登录…'
                : auth.loggedIn
                  ? (auth.account || '已登录')
                  : auth.offline
                    ? '网络不可用'
                    : '未登录，点击登录'}
            </small>
          </span>
          <span className={`status-dot ${auth.loggedIn ? 'online' : ''}`} />
        </button>
      </div>
    </aside>
  );
}
