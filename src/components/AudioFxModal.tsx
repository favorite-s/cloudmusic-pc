/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Modal } from './Modal';
import {
  EQ_FREQS,
  EQ_PRESETS,
  REVERB_PRESETS,
  applyEqPreset,
  getFxState,
  resetFx,
  subscribeFx,
  updateFx,
  type AudioFxState,
} from '../audioFx';

function freqLabel(freq: number): string {
  return freq >= 1000 ? `${freq / 1000}k` : String(freq);
}

export function useAudioFxState(): AudioFxState {
  const [fx, setFx] = useState<AudioFxState>(() => getFxState());
  useEffect(() => subscribeFx(setFx), []);
  return fx;
}

export function AudioFxModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const fx = useAudioFxState();
  const [presetName, setPresetName] = useState('');
  const [savedPresets, setSavedPresets] = useState<Array<{ id: string; name: string; eq: number[] }>>(() => {
    try {
      const raw = window.localStorage.getItem('cloudmusic.audioFx.eqPresets.v1');
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((item) => item && item.name && Array.isArray(item.eq) && item.eq.length === 10) : [];
    } catch {
      return [];
    }
  });
  const savePresets = (next: Array<{ id: string; name: string; eq: number[] }>) => {
    setSavedPresets(next);
    try {
      window.localStorage.setItem('cloudmusic.audioFx.eqPresets.v1', JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  const saveCurrentPreset = () => {
    const name = presetName.trim() || `自定义 ${savedPresets.length + 1}`;
    const next = [
      ...savedPresets.filter((item) => item.name !== name),
      { id: `eq-${Date.now()}`, name: name.slice(0, 20), eq: [...fx.eq] },
    ].slice(-12);
    savePresets(next);
    setPresetName('');
  };
  return (
    <Modal open={open} onClose={onClose} title="音效 · 均衡器 / 混响 / 3D 环绕" className="audio-fx-modal">
      <div className="fx-panel">
        <section className="fx-section">
          <div className="fx-section-head">
            <div>
              <strong>均衡器</strong>
              <span>10 段均衡；改动任一滑块后自动变为“自定义”</span>
            </div>
            <button type="button" className="btn btn-glass btn-small" onClick={() => resetFx()}>
              <RotateCcw size={13} /> 重置全部音效
            </button>
          </div>
          <div className="fx-presets">
            {EQ_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`fx-chip ${fx.eqPreset === preset.id ? 'active' : ''}`}
                onClick={() => applyEqPreset(preset.id)}
              >
                {preset.label}
              </button>
            ))}
            {fx.eqPreset === 'custom' && <span className="fx-chip active">自定义</span>}
          </div>
          {savedPresets.length > 0 && (
            <div className="fx-presets fx-saved-presets">
              <span className="fx-saved-label">我的预设</span>
              {savedPresets.map((preset) => (
                <span key={preset.id} className="fx-saved-chip">
                  <button
                    type="button"
                    className="fx-chip"
                    title="应用这个自定义均衡预设"
                    onClick={() => updateFx({ eq: [...preset.eq], eqPreset: 'custom' })}
                  >
                    {preset.name}
                  </button>
                  <button
                    type="button"
                    className="fx-saved-del"
                    title="删除这个预设"
                    onClick={() => savePresets(savedPresets.filter((item) => item.id !== preset.id))}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="fx-save-row">
            <input
              type="text"
              value={presetName}
              maxLength={20}
              placeholder="给当前均衡起个名字（如：人声增强）"
              onChange={(event) => setPresetName(event.target.value)}
            />
            <button type="button" className="btn btn-glass btn-small" onClick={saveCurrentPreset}>
              保存为我的预设
            </button>
          </div>
          <div className="fx-eq-grid">
            {EQ_FREQS.map((freq, index) => (
              <label key={freq} className="fx-band">
                <span className="fx-band-value">{fx.eq[index] > 0 ? `+${fx.eq[index]}` : fx.eq[index]} dB</span>
                <input
                  type="range"
                  min={-12}
                  max={12}
                  step={1}
                  value={fx.eq[index]}
                  aria-label={`${freq}Hz 均衡`}
                  onChange={(event) => {
                    const next = [...fx.eq];
                    next[index] = Number(event.target.value);
                    updateFx({ eq: next, eqPreset: 'custom' });
                  }}
                />
                <span className="fx-band-freq">{freqLabel(freq)}</span>
              </label>
            ))}
          </div>
        </section>

        <section className="fx-section">
          <div className="fx-section-head">
            <div>
              <strong>环境混响</strong>
              <span>本机合成混响尾音，不上传、不下载音频资源</span>
            </div>
          </div>
          <div className="fx-presets">
            {REVERB_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={`fx-chip ${fx.reverb === preset.id ? 'active' : ''}`}
                onClick={() => updateFx({ reverb: preset.id })}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div className="fx-sliders">
            <label>
              <span>原始音频增益</span>
              <input
                type="range"
                min={0}
                max={150}
                step={5}
                value={Math.round(fx.dryGain * 100)}
                disabled={fx.reverb === 'off'}
                onChange={(event) => updateFx({ dryGain: Number(event.target.value) / 100 })}
              />
              <output>{Math.round(fx.dryGain * 100)}%</output>
            </label>
            <label>
              <span>环境音效增益</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={Math.round(fx.wetGain * 100)}
                disabled={fx.reverb === 'off'}
                onChange={(event) => updateFx({ wetGain: Number(event.target.value) / 100 })}
              />
              <output>{Math.round(fx.wetGain * 100)}%</output>
            </label>
          </div>
        </section>

        <section className="fx-section">
          <div className="fx-section-head">
            <div>
              <strong>3D 立体环绕（建议戴耳机）</strong>
              <span>左右声像缓慢摆动；关闭时保持原声场</span>
            </div>
            <label className="fx-check">
              <input
                type="checkbox"
                checked={fx.surround}
                onChange={(event) => updateFx({ surround: event.target.checked })}
              />
              <span>启用</span>
            </label>
          </div>
          <div className="fx-sliders">
            <label>
              <span>环绕速度</span>
              <input
                type="range"
                min={20}
                max={200}
                step={5}
                value={Math.round(fx.surroundSpeed * 100)}
                disabled={!fx.surround}
                onChange={(event) => updateFx({ surroundSpeed: Number(event.target.value) / 100 })}
              />
              <output>{fx.surroundSpeed.toFixed(2)} Hz</output>
            </label>
            <label>
              <span>环绕深度</span>
              <input
                type="range"
                min={0}
                max={90}
                step={5}
                value={Math.round(fx.surroundDepth * 100)}
                disabled={!fx.surround}
                onChange={(event) => updateFx({ surroundDepth: Number(event.target.value) / 100 })}
              />
              <output>{Math.round(fx.surroundDepth * 100)}%</output>
            </label>
          </div>
        </section>

        <section className="fx-section">
          <div className="fx-section-head">
            <div>
              <strong>音频可视化样式</strong>
              <span>显示在整张歌词页背景；切换立即生效</span>
            </div>
          </div>
          <div className="fx-presets">
            {(
              [
                ['bars', '柱状频谱'],
                ['mirror', '镜像频谱'],
                ['wave', '波形曲线'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`fx-chip ${fx.visualizerStyle === id ? 'active' : ''}`}
                onClick={() => updateFx({ visualizerStyle: id })}
              >
                {label}
              </button>
            ))}
          </div>
        </section>

        <p className="fx-footnote">
          音效仅在本机实时处理；设置会记住，换歌 / 重启后仍生效（不影响下载文件与上传音频）。
          倍速与「音调补偿」请用播放条上的倍速图标单独设置。
        </p>
      </div>
    </Modal>
  );
}
