/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2,
  FileText,
  FileUp,
  LoaderCircle,
  Pencil,
  Plus,
  Radio,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import type { ConfirmOptions, OnlineConfig, OnlineSource, OnlineTestResult, OnlineSourceType } from '../types';
import { OnlineSearchIcon } from './OnlineSearchIcon';
import { Modal } from './Modal';
import { ThemedSelect } from './ThemedSelect';

interface OnlineSourceSettingsProps {
  pushToast: (kind: 'info' | 'success' | 'error', title: string, message?: string) => void;
  askConfirm: (options: ConfirmOptions) => Promise<boolean>;
}

interface SourceDraft {
  id: string;
  name: string;
  type: OnlineSourceType;
  baseUrl: string;
  token: string;
  gdSource: string;
  enabled: boolean;
}

const EMPTY_DRAFT: SourceDraft = {
  id: '',
  name: '',
  type: 'flac',
  baseUrl: '',
  token: '',
  gdSource: 'netease',
  enabled: true,
};

const QUALITY_OPTIONS: { value: 0 | 1 | 2; label: string; hint: string }[] = [
  { value: 0, label: '无损优先', hint: 'FLAC / 高码率优先，失败自动降级' },
  { value: 1, label: '320K 优先', hint: '优先 320K，其次无损 / 128K' },
  { value: 2, label: '小体积优先', hint: '优先 128K，省流量' },
];

const CONNECTION_TYPE_OPTIONS = [
  { value: 'flac', label: '小蜗聚合 / flac 兼容接口', hint: 'search / getUrl 协议 · 无需 Token' },
  { value: 'gd', label: 'GD 兼容 API', hint: 'search / url / pic · 可选子源与 Bearer Token' },
  { value: 'lx', label: 'LX Music 自定义音源脚本', hint: '远程 / 本地 .js 或 .txt 脚本合集' },
];

function typeLabel(type: OnlineSourceType): string {
    if (type === 'flac') return '小蜗聚合 / flac 兼容接口';
  if (type === 'lx') return 'LX Music 自定义音源脚本';
  return 'GD 兼容 API';
}

function defaultName(type: OnlineSourceType): string {
    if (type === 'flac') return '小蜗聚合兼容';
  if (type === 'lx') return 'LX 音乐音源';
  return 'GD 兼容接口';
}

function sourceToDraft(source: OnlineSource): SourceDraft {
  return {
    id: source.id || '',
    name: source.name || '',
    type: source.type === 'flac' ? 'flac' : source.type === 'lx' ? 'lx' : 'gd',
    baseUrl: source.baseUrl || '',
    token: source.token || '',
    gdSource: source.gdSource || 'netease',
    enabled: source.enabled !== false,
  };
}

export function OnlineSourceSettings({ pushToast, askConfirm }: OnlineSourceSettingsProps) {
  const [config, setConfig] = useState<OnlineConfig | null>(null);
  const [draft, setDraft] = useState<SourceDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [draftTesting, setDraftTesting] = useState(false);
  const [testResults, setTestResults] = useState<OnlineTestResult[]>([]);
  const [draftTestResult, setDraftTestResult] = useState<OnlineTestResult | null>(null);
  const [textImportOpen, setTextImportOpen] = useState(false);
  const [scriptName, setScriptName] = useState('');
  const [scriptText, setScriptText] = useState('');
  const [scriptSaving, setScriptSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void api.online
      .config()
      .then((next) => {
        if (!cancelled && next) setConfig(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = async (next: OnlineConfig, okTitle?: string): Promise<OnlineConfig | null> => {
    setBusy(true);
    try {
      const saved = await api.online.saveConfig(next);
      setConfig(saved);
      if (okTitle) pushToast('success', okTitle);
      return saved;
    } catch (err) {
      pushToast('error', '保存在线音乐源失败', err instanceof Error ? err.message : '');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const setEnabled = (enabled: boolean) => {
    if (!config || busy) return;
    void persist({ ...config, enabled }, enabled ? '已启用在线搜索' : '已关闭在线搜索');
  };

  const setQuality = (quality: 0 | 1 | 2) => {
    if (!config || busy || config.quality === quality) return;
    void persist({ ...config, quality }, '已保存默认音质');
  };

  const startAdd = () => {
    setDraftTestResult(null);
    setDraft({ ...EMPTY_DRAFT, type: 'flac' });
  };

  const openTextImport = () => {
    setScriptName('');
    setScriptText('');
    setTextImportOpen(true);
  };

  const buildImportedSources = (items: Array<{ name?: string; baseUrl: string }>, existing: OnlineSource[]): OnlineSource[] => {
    const names = new Set(existing.map((source) => source.name));
    const out: OnlineSource[] = [];
    for (const item of items) {
      if (!item || !item.baseUrl) continue;
      const base = String(item.name || '导入的在线音源').trim() || '导入的在线音源';
      let name = base;
      let n = 2;
      while (names.has(name)) { name = `${base} (${n})`; n += 1; }
      names.add(name);
      out.push({ id: '', name, type: 'lx', baseUrl: item.baseUrl, token: '', gdSource: '', enabled: true });
    }
    return out;
  };

  const importScriptText = async () => {
    if (!config || scriptSaving) return;
    const text = scriptText.trim();
    if (!text) {
      pushToast('info', '请先粘贴音乐源脚本文本');
      return;
    }
    if (new TextEncoder().encode(text).length > 4 * 1024 * 1024) {
      pushToast('error', '脚本文本过大', 'LX Music 脚本最大 4MB。');
      return;
    }
    setScriptSaving(true);
    try {
      const imported = await api.online.importScriptText({ name: scriptName.trim(), text });
      const addedSources = buildImportedSources(imported.sources || [], config.sources);
      if (addedSources.length === 0) throw new Error('文本里没有识别到可导入的音乐源');
      const saved = await persist({ ...config, enabled: true, sources: [...config.sources, ...addedSources] }, `已导入 ${addedSources.length} 个音乐源`);
      if (saved) {
        setTextImportOpen(false);
        setScriptName('');
        setScriptText('');
        setTestResults([]);
        pushToast('info', '导入完成', `本次添加 ${addedSources.length} 个音乐源：${addedSources.slice(0, 3).map((s) => s.name).join('、')}${addedSources.length > 3 ? ` 等` : ''}。可点“测试已启用连接”检查可用性。`);
      }
    } catch (err) {
      pushToast('error', '导入脚本文本失败', err instanceof Error ? err.message : '');
    } finally {
      setScriptSaving(false);
    }
  };

  const startEdit = (source: OnlineSource) => {
    setDraftTestResult(null);
    setDraft(sourceToDraft(source));
  };

  const toggleSource = (source: OnlineSource) => {
    if (!config || busy) return;
    const next = config.sources.map((item) =>
      item.id === source.id ? { ...item, enabled: !item.enabled } : item,
    );
    void persist({ ...config, sources: next }, source.enabled ? '已停用连接' : '已启用连接');
  };

  const removeSource = async (source: OnlineSource) => {
    if (!config || busy) return;
    const ok = await askConfirm({
      title: '删除这个在线源？',
      message: `会从本机设置中删除连接「${source.name || '未命名连接'}」，不会删除云盘里已经上传的歌曲，也不会影响收藏。`,
      confirmText: '删除连接',
      danger: true,
    });
    if (!ok) return;
    const next = config.sources.filter((item) => item.id !== source.id);
    if (draft && draft.id === source.id) setDraft(null);
    const saved = await persist({ ...config, sources: next }, '已删除在线连接');
    if (saved) setTestResults([]);
  };

  const validateDraft = (value: SourceDraft): string => {
    if (!value.baseUrl.trim()) return value.type === 'lx' ? '请填写 LX 脚本地址' : '请填写接口地址';
    if (
      !/^https?:\/\//i.test(value.baseUrl.trim()) &&
      !(value.type === 'lx' && /^file:\/\//i.test(value.baseUrl.trim())) &&
      !/^[^\s/]+\.[^\s/]+/.test(value.baseUrl.trim())
    ) {
      return value.type === 'lx' ? '脚本地址格式看起来不正确' : '接口地址格式看起来不正确';
    }
    if (value.type === 'gd' && !value.gdSource.trim()) return 'GD 兼容 API 需要填写子源 source（如 netease / joox）';
    return '';
  };

  const saveDraft = async () => {
    if (!config || !draft || busy) return;
    const invalid = validateDraft(draft);
    if (invalid) {
      pushToast('error', '连接信息不完整', invalid);
      return;
    }
    const source: OnlineSource = {
      id: draft.id,
      name: draft.name.trim() || defaultName(draft.type),
      type: draft.type,
      baseUrl: draft.baseUrl.trim(),
      token: draft.type === 'gd' ? draft.token.trim() : '',
      gdSource: draft.type === 'gd' ? draft.gdSource.trim() : '',
      enabled: draft.enabled !== false,
    };
    const nextSources = draft.id
      ? config.sources.map((item) => (item.id === draft.id ? source : item))
      : [...config.sources, source];
    const saved = await persist({ ...config, sources: nextSources }, draft.id ? '已保存连接修改' : '已添加在线连接');
    if (saved) {
      setDraft(null);
      setDraftTestResult(null);
      setTestResults([]);
    }
  };

  const importLocalScript = async () => {
    if (!draft || !config || importing) return;
    setImporting(true);
    try {
      const picked = await api.online.pickSourceFile();
      if (!picked) return;
      if (picked.batchSources && picked.batchSources.length > 0) {
        const addedSources = buildImportedSources(picked.batchSources, config.sources);
        if (addedSources.length === 0) throw new Error('文件里没有识别到可导入的音乐源');
        const saved = await persist({ ...config, enabled: true, sources: [...config.sources, ...addedSources] }, `已从 ${picked.fileName} 导入 ${addedSources.length} 个音乐源`);
        if (saved) {
          setDraft(null);
          setDraftTestResult(null);
          setTestResults([]);
          pushToast('info', '批量导入完成', `文件 ${picked.fileName} 中的 ${addedSources.length} 个音乐源已全部加入列表。`);
        }
        return;
      }
      setDraft({
        ...draft,
        type: 'lx',
        name: draft.name.trim() ? draft.name : picked.name,
        baseUrl: picked.baseUrl,
      });
      pushToast('info', '已选择本地音源脚本/文本', `${picked.fileName} · 保存后可点“测试连接”`);
    } catch (err) {
      pushToast('error', '导入本地脚本失败', err instanceof Error ? err.message : '');
    } finally {
      setImporting(false);
    }
  };

  const testAll = async () => {
    if (!config || testing) return;
    setTesting(true);
    setTestResults([]);
    try {
      const results = await api.online.test();
      setTestResults(results || []);
      if (!results || results.length === 0) pushToast('info', '没有可测试的连接', '请先添加并启用至少一个在线连接。');
    } catch (err) {
      pushToast('error', '连接测试失败', err instanceof Error ? err.message : '');
    } finally {
      setTesting(false);
    }
  };

  const testDraft = async () => {
    if (!draft || draftTesting) return;
    const invalid = validateDraft(draft);
    if (invalid) {
      pushToast('error', '连接信息不完整', invalid);
      return;
    }
    setDraftTesting(true);
    setDraftTestResult(null);
    try {
      const results = await api.online.test({
        id: draft.id || 'draft',
        name: draft.name.trim() || defaultName(draft.type),
        type: draft.type,
        baseUrl: draft.baseUrl.trim(),
        token: draft.type === 'gd' ? draft.token.trim() : '',
        gdSource: draft.type === 'gd' ? draft.gdSource.trim() : '',
        enabled: true,
      });
      setDraftTestResult(results?.[0] || { id: 'draft', name: draft.name || '连接', ok: false, message: '没有返回测试结果' });
    } catch (err) {
      setDraftTestResult({ id: 'draft', name: draft.name || '连接', ok: false, message: err instanceof Error ? err.message : '测试失败' });
    } finally {
      setDraftTesting(false);
    }
  };

  if (!config) {
    return (
      <section className="settings-card glass online-source-settings" id="settings-online-sources">
        <div className="settings-card-head">
          <div>
            <h2>在线音乐源</h2>
            <p>正在读取本机在线连接设置…</p>
          </div>
          <OnlineSearchIcon size={20} className="settings-card-icon" />
        </div>
      </section>
    );
  }

  const enabledCount = config.sources.filter((source) => source.enabled).length;
  return (
    <section className="settings-card glass online-source-settings" id="settings-online-sources">
      <div className="settings-card-head">
        <div>
          <h2>在线音乐源</h2>
          <p>
            自行添加兼容的在线音乐接口，在“在线搜索”里搜歌、试听，或下载校验后上传到你的天翼云盘 /云盘音乐。
            在线源只保存在本机，由你自行添加和管理。第三方接口的可用性、限速与版权请自行确认。
          </p>
        </div>
          <OnlineSearchIcon size={20} className="settings-card-icon" />
      </div>

      <button
        className={`switch-row ${config.enabled ? 'checked' : ''}`}
        role="switch"
        aria-checked={config.enabled}
        disabled={busy}
        onClick={() => setEnabled(!config.enabled)}
      >
        <span className="settings-row-icon">
          <Radio size={18} />
        </span>
        <span className="switch-row-text">
          <span className="switch-row-title">启用在线搜索</span>
          <span className="switch-row-desc">关闭后不请求任何在线源；已添加的连接仍保留在本机。</span>
        </span>
        <span className="switch-pill" aria-hidden="true">
          <span className="switch-thumb" />
        </span>
      </button>

      <div className="online-quality-row">
        <div className="online-quality-label">
          <span>默认音质</span>
          <span>取链时按此顺序尝试并自动降级</span>
        </div>
        <div className="online-quality-options" role="group" aria-label="默认音质">
          {QUALITY_OPTIONS.map((option) => (
            <button
              key={option.value}
              className={`btn btn-glass btn-small ${config.quality === option.value ? 'pressed' : ''}`}
              title={option.hint}
              disabled={busy}
              onClick={() => setQuality(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="online-source-head">
        <div>
          <strong>我的在线连接</strong>
          <span>
            {config.sources.length ? `共 ${config.sources.length} 个，启用 ${enabledCount} 个` : '还没有添加任何连接'}
          </span>
        </div>
        <div className="online-source-head-actions">
          <button className="btn btn-glass btn-small" disabled={busy} onClick={openTextImport}>
            <FileText size={14} />
            <span>导入脚本文本</span>
          </button>
          <button
            className="btn btn-glass btn-small"
            disabled={testing || enabledCount === 0}
            onClick={() => void testAll()}
          >
            {testing ? <LoaderCircle size={14} className="spin" /> : <CheckCircle2 size={14} />}
            <span>{testing ? '测试中…' : '测试已启用连接'}</span>
          </button>
          <button className="btn btn-primary btn-small" disabled={busy} onClick={startAdd}>
            <Plus size={14} />
            <span>添加在线连接</span>
          </button>
        </div>
      </div>

      {config.sources.length === 0 && !draft && (
        <div className="online-source-empty">
          还没有在线源。点击“添加在线连接”，自行选择兼容接口或 LX Music 自定义音源脚本并填写地址即可使用。
        </div>
      )}

      {config.sources.length > 0 && (
        <div className="online-source-list">
          {config.sources.map((source) => (
            <div key={source.id} className={`online-source-item ${source.enabled ? '' : 'disabled'}`}>
              <button
                className={`switch-pill online-source-switch ${source.enabled ? 'on' : ''}`}
                role="switch"
                aria-checked={source.enabled}
                aria-label={`${source.enabled ? '停用' : '启用'} ${source.name || '在线连接'}`}
                title={source.enabled ? '停用此连接' : '启用此连接'}
                disabled={busy}
                onClick={() => toggleSource(source)}
              >
                <span className="switch-thumb" />
              </button>
              <div className="online-source-info">
                <div className="online-source-name">
                  <span>{source.name || '未命名连接'}</span>
                  <span className="online-source-type">{typeLabel(source.type)}</span>
                  {!source.enabled && <span className="online-source-off">已停用</span>}
                </div>
                <div className="online-source-meta" title={source.baseUrl}>
                  {source.baseUrl}
                  {source.type === 'gd' && source.gdSource ? ` · source: ${source.gdSource}` : ''}
                  {source.token ? ' · Token 已保存' : ''}
                </div>
              </div>
              <div className="online-source-actions">
                <button className="btn btn-glass btn-small" onClick={() => startEdit(source)} title="编辑连接">
                  <Pencil size={13} />
                  <span>编辑</span>
                </button>
                <button
                  className="btn btn-glass btn-small btn-danger-soft"
                  disabled={busy}
                  onClick={() => void removeSource(source)}
                  title="删除连接"
                >
                  <Trash2 size={13} />
                  <span>删除</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {testResults.length > 0 && (
        <div className="online-test-results">
          {testResults.map((item) => (
            <div key={item.id} className={`online-test-row ${item.ok ? 'ok' : 'fail'}`}>
              {item.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
              <span>{item.name}：{item.message}</span>
            </div>
          ))}
        </div>
      )}

      {draft && createPortal(
        <Modal
          open
          onClose={() => { if (!busy) setDraft(null); }}
          title={draft.id ? '编辑在线连接' : '添加在线连接'}
          subtitle="选择连接类型并填写信息；保存后立即出现在在线连接列表。"
          className="online-source-modal"
          closeOnBackdrop={!busy}
        >
          <div className="online-source-form online-source-form-modal">
          <div className="online-form-grid">
            <div className="online-form-field">
              <span className="online-form-label">连接类型</span>
              <ThemedSelect
                value={draft.type}
                options={CONNECTION_TYPE_OPTIONS}
                ariaLabel="连接类型"
                onChange={(next) =>
                  setDraft({
                    ...draft,
                    type: next === 'flac' ? 'flac' : next === 'lx' ? 'lx' : 'gd',
                    gdSource: next === 'gd' ? draft.gdSource || 'netease' : draft.gdSource,
                  })
                }
              />
            </div>
            <label>
              <span>连接名称</span>
              <input
                value={draft.name}
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                placeholder={
                  draft.type === 'flac'
                      ? '例如：我的小蜗兼容源'
                    : draft.type === 'lx'
                      ? '例如：长青'
                      : '例如：我的 GD 兼容源'
                }
                maxLength={60}
              />
            </label>
            <label className="online-form-wide">
              <span>{draft.type === 'lx' ? '脚本地址' : '接口地址'}</span>
              <input
                value={draft.baseUrl}
                onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
                placeholder={
                  draft.type === 'lx'
                    ? '填写 LX Music 脚本地址（.js，http/https），或点下方“从本地 .js 导入”'
                    : '填写兼容接口地址（http/https）'
                }
                spellCheck={false}
              />
            </label>
            {draft.type === 'lx' && (
              <div className="online-import-row">
                <button type="button" className="btn btn-glass btn-small" disabled={importing} onClick={() => void importLocalScript()}>
                  {importing ? <LoaderCircle size={13} className="spin" /> : <FileUp size={13} />}
                  {importing ? '选择中…' : '从本地 .js / .txt 导入'}
                </button>
                <span>只读取本机脚本/文本，不上传；也可点上方“导入脚本文本”直接粘贴。请只导入可信来源的 LX Music 音源脚本。</span>
              </div>
            )}
            {draft.type === 'gd' && (
              <>
                <label>
                  <span>子源 source</span>
                  <input
                    value={draft.gdSource}
                    onChange={(event) => setDraft({ ...draft, gdSource: event.target.value })}
                    placeholder="netease / joox / 自定义"
                    spellCheck={false}
                  />
                </label>
                <label>
                  <span>Bearer Token（可选）</span>
                  <input
                    type="password"
                    value={draft.token}
                    onChange={(event) => setDraft({ ...draft, token: event.target.value })}
                    placeholder="只保存在本机，不会写入日志"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
              </>
            )}
          </div>
          <div className="online-form-hint">
            {draft.type === 'flac'
                ? '兼容小蜗聚合接口的 search / getUrl 协议；无需 Token。'
              : draft.type === 'lx'
                ? 'LX Music 自定义音源脚本（.js）：优先用第一个支持 search 的已启用 LX 源搜索，取链时按启用顺序回退所有支持该平台的 LX 源；只支持取链的脚本需搭配一个支持搜索的源（如飞长道）。脚本在本机以当前用户权限运行，请只添加可信来源。'
                : '兼容 GD 音乐台 API 的 search / url / pic 协议；同一接口地址可用不同 source 建多个连接。'}
            {' '}在线源由你自行配置；请遵守接口与版权要求，不要用于侵权传播。
          </div>
          {draftTestResult && (
            <div className={`online-test-row ${draftTestResult.ok ? 'ok' : 'fail'}`}>
              {draftTestResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
              <span>{draftTestResult.name}：{draftTestResult.message}</span>
            </div>
          )}
          <div className="online-source-form-actions">
            <button className="btn btn-glass" onClick={() => setDraft(null)} disabled={busy}>
              取消
            </button>
            <button className="btn btn-glass" onClick={() => void testDraft()} disabled={draftTesting || busy}>
              {draftTesting ? <LoaderCircle size={15} className="spin" /> : <CheckCircle2 size={15} />}
              <span>{draftTesting ? '测试中…' : '测试此连接'}</span>
            </button>
            <button className="btn btn-primary" onClick={() => void saveDraft()} disabled={busy}>
              {busy ? <LoaderCircle size={15} className="spin" /> : null}
              <span>保存连接</span>
            </button>
          </div>
          </div>
        </Modal>,
        document.body,
      )}
      {textImportOpen && createPortal(
        <Modal
          open
          onClose={() => { if (!scriptSaving) setTextImportOpen(false); }}
          title="导入脚本文本"
          subtitle="支持单个脚本或合集：可粘贴多个带 @name 的 LX 脚本、JSON 合集，或每行一个音乐源链接的文本；会逐个添加为独立在线连接。"
          className="online-source-modal script-import-modal"
          closeOnBackdrop={!scriptSaving}
        >
          <div className="script-import-form">
            <label>
              <span>连接名称（可选）</span>
              <input
                className="text-input"
                value={scriptName}
                onChange={(event) => setScriptName(event.target.value)}
                placeholder="例如：导入的 LX 音源"
                maxLength={60}
                spellCheck={false}
              />
            </label>
            <label>
              <span>脚本文本</span>
              <textarea
                className="text-input script-import-textarea"
                value={scriptText}
                onChange={(event) => setScriptText(event.target.value)}
                placeholder="粘贴音乐源脚本文本或合集（可含十几个音乐源）…"
                rows={11}
                spellCheck={false}
                autoFocus
              />
            </label>
            <div className="online-form-hint">
              单个脚本保存到本机 lx-imports；多个脚本按各脚本的 @name 分别保存，链接合集直接添加为在线源。文本不上传到云盘；脚本以当前用户权限运行，请只导入可信来源。上限 4MB。
            </div>
            <div className="online-source-form-actions">
              <button className="btn btn-glass" onClick={() => setTextImportOpen(false)} disabled={scriptSaving}>
                取消
              </button>
              <button className="btn btn-primary" onClick={() => void importScriptText()} disabled={scriptSaving || !scriptText.trim()}>
                {scriptSaving ? <LoaderCircle size={15} className="spin" /> : <FileText size={15} />}
                <span>{scriptSaving ? '正在保存…' : '导入并启用'}</span>
              </button>
            </div>
          </div>
        </Modal>,
        document.body,
      )}
    </section>
  );
}
