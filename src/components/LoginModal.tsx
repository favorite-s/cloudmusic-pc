/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useState } from 'react';
import { Cloud, ExternalLink, LoaderCircle } from 'lucide-react';
import { api } from '../api';
import type { AuthStatus } from '../types';
import { Modal } from './Modal';

interface LoginModalProps {
  open: boolean;
  auth: AuthStatus & { checking?: boolean };
  onClose: () => void;
  onLoggedIn: () => void;
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
}

export function LoginModal({ open, auth, onClose, onLoggedIn, pushToast }: LoginModalProps) {
  const [busyWindow, setBusyWindow] = useState(false);
  const [busyCookie, setBusyCookie] = useState(false);
  const [cookieText, setCookieText] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setError('');
    }
  }, [open]);

  const handleWindowLogin = async () => {
    setBusyWindow(true);
    setError('');
    try {
      const ok = await api.auth.login();
      if (ok) {
        pushToast('success', '登录成功', '已连接天翼云盘');
        onLoggedIn();
        onClose();
      } else {
        setError('登录窗口已关闭。可以重试，或者改用 Cookie 登录。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '登录窗口打开失败');
    } finally {
      setBusyWindow(false);
    }
  };

  const handleCookieLogin = async () => {
    if (!cookieText.trim()) {
      setError('先粘贴 Cookie 再导入。');
      return;
    }
    setBusyCookie(true);
    setError('');
    try {
      const result = await api.auth.importCookies(cookieText);
      if (result.ok) {
        setCookieText('');
        pushToast('success', 'Cookie 登录成功', '已连接天翼云盘');
        onLoggedIn();
        onClose();
      } else {
        setError(result.error || 'Cookie 校验失败');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '导入失败');
    } finally {
      setBusyCookie(false);
    }
  };

  const busy = busyWindow || busyCookie;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title="登录天翼云盘"
      subtitle="登录后即可扫描曲库、在线播放与下载。"
      className="login-modal"
      closeOnBackdrop={!busy}
    >
      <div className="login-hero">
        <div className="login-hero-icon">
          <Cloud size={26} />
        </div>
        <div>
          <div className="login-hero-title">
            {auth.loggedIn ? '当前已经登录' : '连接你的天翼云盘'}
          </div>
          <div className="login-hero-sub">
            推荐使用登录窗口，登录成功会自动关闭并回到云音乐。
          </div>
        </div>
      </div>

      <button
        className="btn btn-primary login-main-button"
        onClick={() => void handleWindowLogin()}
        disabled={busy}
      >
        {busyWindow ? <LoaderCircle size={17} className="spin" /> : <ExternalLink size={17} />}
        {busyWindow ? '请在弹出的窗口中完成登录…' : '打开天翼云盘登录窗口'}
      </button>
      <p className="login-hint">
        登录窗口打开的是云盘电脑版网页，支持扫码、短信或密码登录。登录态只保存在本机。
      </p>

      <div className="login-divider">
        <span>或者用 Cookie 登录</span>
      </div>

      <label className="login-field-label" htmlFor="login-cookie">
        Cookie（可选）
      </label>
      <textarea
        id="login-cookie"
        className="text-input login-cookie-input"
        rows={4}
        value={cookieText}
        spellCheck={false}
        placeholder="COOKIE_LOGIN_USER=...; JSESSIONID=..."
        onChange={(event) => setCookieText(event.target.value)}
        disabled={busy}
      />
      <p className="login-cookie-hint">
        在浏览器登录 cloud.189.cn 后，打开开发者工具 → Network → 任意 cloud.189.cn 请求 →
        Request Headers 里的 Cookie 整行复制。必须包含 COOKIE_LOGIN_USER 和 JSESSIONID；也可以是
        Electron/浏览器导出的 Cookie JSON。
      </p>
      <div className="login-cookie-actions">
        <button
          className="btn btn-glass"
          onClick={() => void handleCookieLogin()}
          disabled={busy || !cookieText.trim()}
        >
          {busyCookie ? <LoaderCircle size={16} className="spin" /> : <Cloud size={16} />}
          导入并校验 Cookie
        </button>
        <button className="btn btn-ghost" onClick={onClose} disabled={busy}>
          关闭
        </button>
      </div>
      {error && <div className="login-error">{error}</div>}
    </Modal>
  );
}
