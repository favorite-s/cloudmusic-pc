/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
/**
 * 本地 Web Audio 音效链：10 段均衡器 + 环境混响 + 3D 环绕 + 播放倍速/音调补偿。
 * 只使用本机音频输出（不联网）；设置保存在 localStorage；没有音效时也走同一条链，避免切歌时重建。
 */

export type EqPresetId =
  | 'flat'
  | 'pop'
  | 'dance'
  | 'rock'
  | 'classical'
  | 'vocal'
  | 'slow'
  | 'electronic'
  | 'bass'
  | 'soft'
  | 'custom';

export type ReverbPresetId = 'off' | 'telephone' | 'room' | 'hall' | 'church' | 'cinema' | 'restaurant' | 'bathroom';
export type VisualizerStyle = 'bars' | 'mirror' | 'wave';

export interface AudioFxState {
  eqPreset: EqPresetId;
  eq: number[];
  reverb: ReverbPresetId;
  dryGain: number; // 0..1.5
  wetGain: number; // 0..1
  surround: boolean;
  surroundSpeed: number; // 0.2..2.0 Hz
  surroundDepth: number; // 0..0.9
  speed: number; // 0.5..2
  preservePitch: boolean;
  visualizer: boolean;
  visualizerStyle: VisualizerStyle;
}

export const EQ_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const FLAT_BANDS = EQ_FREQS.map(() => 0);

export const EQ_PRESETS: { id: EqPresetId; label: string; bands: number[] }[] = [
  { id: 'flat', label: '平直', bands: FLAT_BANDS },
  { id: 'pop', label: '流行', bands: [1, 2, 2, 1, 0, -1, 0, 2, 3, 2] },
  { id: 'dance', label: '舞曲', bands: [4, 5, 4, 2, 0, -1, -2, 0, 2, 2] },
  { id: 'rock', label: '摇滚', bands: [4, 3, 2, 0, -1, -2, 0, 2, 3, 4] },
  { id: 'classical', label: '古典', bands: [3, 2, 1, 0, 0, 0, -1, 1, 2, 3] },
  { id: 'vocal', label: '人声', bands: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1] },
  { id: 'slow', label: '慢歌', bands: [2, 1, 0, 0, 0, 1, 2, 2, 1, 0] },
  { id: 'electronic', label: '电子乐', bands: [4, 4, 3, 1, 0, -1, 0, 2, 3, 4] },
  { id: 'bass', label: '重低音', bands: [6, 6, 5, 3, 1, 0, 0, 0, 0, 0] },
  { id: 'soft', label: '柔和', bands: [1, 1, 2, 2, 1, 0, -1, -1, -2, -2] },
];

export const REVERB_PRESETS: {
  id: ReverbPresetId;
  label: string;
  seconds: number;
  decay: number;
  brightness: number;
}[] = [
  { id: 'off', label: '关闭混响', seconds: 0, decay: 2, brightness: 0.5 },
  { id: 'telephone', label: '电话', seconds: 0.18, decay: 5, brightness: 0.12 },
  { id: 'room', label: '室内', seconds: 0.7, decay: 3.2, brightness: 0.55 },
  { id: 'hall', label: '大厅', seconds: 2.2, decay: 2.6, brightness: 0.55 },
  { id: 'church', label: '教堂', seconds: 3.6, decay: 2.2, brightness: 0.45 },
  { id: 'cinema', label: '电影院', seconds: 2.6, decay: 2.9, brightness: 0.4 },
  { id: 'restaurant', label: '餐厅', seconds: 1.1, decay: 3.6, brightness: 0.5 },
  { id: 'bathroom', label: '卫生间', seconds: 1.5, decay: 3.2, brightness: 0.75 },
];

const STORAGE_KEY = 'cloudmusic.audioFx.v1';
const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));
const round1 = (value: number) => Math.round(value * 10) / 10;
const round2 = (value: number) => Math.round(value * 100) / 100;

function defaultState(): AudioFxState {
  return {
    eqPreset: 'flat',
    eq: [...FLAT_BANDS],
    reverb: 'off',
    dryGain: 1,
    wetGain: 0.28,
    surround: false,
    surroundSpeed: 0.6,
    surroundDepth: 0.35,
    speed: 1,
    preservePitch: true,
    visualizer: false,
    visualizerStyle: 'bars',
  };
}

function loadState(): AudioFxState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const base = defaultState();
    const state: AudioFxState = {
      ...base,
      eqPreset: typeof parsed.eqPreset === 'string' ? parsed.eqPreset : base.eqPreset,
      eq: Array.isArray(parsed.eq) && parsed.eq.length === 10 ? parsed.eq.map((n: unknown) => clamp(Number(n) || 0, -12, 12)) : base.eq,
      reverb: typeof parsed.reverb === 'string' ? parsed.reverb : base.reverb,
      dryGain: clamp(Number(parsed.dryGain) || 1, 0, 1.5),
      wetGain: clamp(Number.isFinite(Number(parsed.wetGain)) ? Number(parsed.wetGain) : base.wetGain, 0, 1),
      surround: Boolean(parsed.surround),
      surroundSpeed: clamp(Number(parsed.surroundSpeed) || base.surroundSpeed, 0.2, 2),
      surroundDepth: clamp(Number(parsed.surroundDepth) || base.surroundDepth, 0, 0.9),
      speed: clamp(Number(parsed.speed) || 1, 0.5, 2),
      preservePitch: parsed.preservePitch !== false,
      visualizer: Boolean(parsed.visualizer),
      visualizerStyle: parsed.visualizerStyle === 'mirror' || parsed.visualizerStyle === 'wave' ? parsed.visualizerStyle : 'bars',
    };
    return state;
  } catch {
    return defaultState();
  }
}

let state: AudioFxState = typeof window === 'undefined' ? defaultState() : loadState();
const listeners = new Set<(next: AudioFxState) => void>();

function persist() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

function notify() {
  const snapshot = { ...state, eq: [...state.eq] };
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      /* ignore */
    }
  }
}

export function getFxState(): AudioFxState {
  return { ...state, eq: [...state.eq] };
}

export function subscribeFx(listener: (next: AudioFxState) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ---------------------------------------------------------------- Web Audio 引擎
let audioEl: HTMLAudioElement | null = null;
let ctx: AudioContext | null = null;
let sourceNode: MediaElementAudioSourceNode | null = null;
let eqNodes: BiquadFilterNode[] = [];
let dryNode: GainNode | null = null;
let wetNode: GainNode | null = null;
let convolver: ConvolverNode | null = null;
let sumNode: GainNode | null = null;
let pannerNode: StereoPannerNode | null = null;
let orbitOsc: OscillatorNode | null = null;
let orbitDepth: GainNode | null = null;
let analyserNode: AnalyserNode | null = null;
let currentReverb: ReverbPresetId = 'off';
let resumeBound = false;

function makeImpulse(context: AudioContext, preset: (typeof REVERB_PRESETS)[number]): AudioBuffer | null {
  if (preset.seconds <= 0) return null;
  const rate = context.sampleRate;
  const length = Math.max(1, Math.floor(rate * preset.seconds));
  const buffer = context.createBuffer(2, length, rate);
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel);
    let last = 0;
    for (let i = 0; i < length; i += 1) {
      const t = i / length;
      const white = Math.random() * 2 - 1;
      // 一阶低通决定混响明暗；指数衰减形成尾音。
      last += preset.brightness * (white - last);
      const envelope = Math.pow(1 - t, preset.decay) * (i < rate * 0.01 ? i / (rate * 0.01) : 1);
      data[i] = last * envelope;
    }
  }
  return buffer;
}

function applyGraphState() {
  applySpeed();
  if (!ctx) return;
  eqNodes.forEach((node, index) => {
    if (node && typeof node.gain.value === 'number') node.gain.value = state.eq[index] ?? 0;
  });
  if (dryNode) dryNode.gain.value = state.dryGain;
  if (wetNode) wetNode.gain.value = state.reverb === 'off' ? 0 : state.wetGain;
  if (convolver) {
    const preset = REVERB_PRESETS.find((item) => item.id === state.reverb) || REVERB_PRESETS[0];
    if (preset.id !== currentReverb) {
      currentReverb = preset.id;
      try {
        convolver.buffer = makeImpulse(ctx, preset);
      } catch {
        /* ignore */
      }
    }
  }
  if (pannerNode) pannerNode.pan.value = 0;
  if (orbitOsc && orbitDepth) {
    try {
      orbitOsc.frequency.value = state.surroundSpeed;
      orbitDepth.gain.value = state.surround ? state.surroundDepth : 0;
    } catch {
      /* ignore */
    }
  }
}

function applySpeed() {
  if (!audioEl) return;
  try {
    audioEl.playbackRate = clamp(state.speed, 0.5, 2);
    const anyAudio = audioEl as HTMLAudioElement & { webkitPreservesPitch?: boolean };
    audioEl.preservesPitch = state.preservePitch;
    anyAudio.webkitPreservesPitch = state.preservePitch;
  } catch {
    /* ignore */
  }
}

function ensureContext(): AudioContext | null {
  try {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    return new Ctor();
  } catch {
    return null;
  }
}

export function attachAudio(audio: HTMLAudioElement | null) {
  if (!audio || audioEl === audio) return;
  audioEl = audio;
  if (!ctx) ctx = ensureContext();
  if (!ctx) return;
  try {
    sourceNode = ctx.createMediaElementSource(audio);
    eqNodes = EQ_FREQS.map((freq) => {
      const filter = ctx!.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = freq;
      filter.Q.value = 1.1;
      filter.gain.value = 0;
      return filter;
    });
    dryNode = ctx.createGain();
    wetNode = ctx.createGain();
    convolver = ctx.createConvolver();
    sumNode = ctx.createGain();
    pannerNode = ctx.createStereoPanner();
    orbitOsc = ctx.createOscillator();
    orbitDepth = ctx.createGain();
    analyserNode = ctx.createAnalyser();
    // 可视化用更高 FFT 分辨率（1024 频点），并给字节频谱固定动态范围，低频分段更准。
    analyserNode.fftSize = 2048;
    analyserNode.smoothingTimeConstant = 0.8;
    analyserNode.minDecibels = -90;
    analyserNode.maxDecibels = -12;

    let node: AudioNode = sourceNode;
    for (const filter of eqNodes) {
      node.connect(filter);
      node = filter;
    }
    // 干声：EQ 输出直接到总和；湿声：EQ 输出经卷积混响再进总和。
    node.connect(dryNode);
    dryNode.connect(sumNode);
    node.connect(convolver);
    convolver.connect(wetNode);
    wetNode.connect(sumNode);
    // 3D 环绕：LFO 驱动 StereoPanner 的左右声像；关闭时 depth=0。
    sumNode.connect(pannerNode);
    pannerNode.connect(analyserNode);
    analyserNode.connect(ctx.destination);
    orbitOsc.type = 'sine';
    orbitOsc.frequency.value = state.surroundSpeed;
    orbitDepth.gain.value = 0;
    orbitOsc.connect(orbitDepth);
    orbitDepth.connect(pannerNode.pan);
    orbitOsc.start();

    if (!resumeBound) {
      resumeBound = true;
      const resume = () => {
        try {
          void ctx?.resume();
        } catch {
          /* ignore */
        }
      };
      window.addEventListener('pointerdown', resume, { capture: true });
      window.addEventListener('keydown', resume, { capture: true });
    }
    applyGraphState();
  } catch (err) {
    // 某些环境下 Web Audio 不可用：退化为原始 <audio> 播放，不影响基本播放。
    try {
      console.warn('[audioFx] Web Audio 初始化失败，已退化为原始播放', err);
    } catch {
      /* ignore */
    }
    ctx = null;
    sourceNode = null;
    eqNodes = [];
  }
}

export function getAnalyser(): AnalyserNode | null {
  return analyserNode;
}

export function resumeAudioContext() {
  try {
    void ctx?.resume();
  } catch {
    /* ignore */
  }
}

export function updateFx(patch: Partial<AudioFxState>) {
  const next: AudioFxState = { ...state, ...patch, eq: patch.eq ? [...patch.eq] : [...state.eq] };
  if (patch.eqPreset === 'custom') {
    /* 保留下一项 */
  }
  next.eq = next.eq.map((n) => clamp(Number(n) || 0, -12, 12));
  next.dryGain = clamp(Number(next.dryGain) || 0, 0, 1.5);
  next.wetGain = clamp(Number.isFinite(Number(next.wetGain)) ? Number(next.wetGain) : 0, 0, 1);
  next.speed = clamp(Number(next.speed) || 1, 0.5, 2);
  next.surroundSpeed = clamp(Number(next.surroundSpeed) || 0.6, 0.2, 2);
  next.surroundDepth = clamp(Number(next.surroundDepth) || 0.35, 0, 0.9);
  state = next;
  persist();
  applyGraphState();
  notify();
}

export function applyEqPreset(id: EqPresetId) {
  if (id === 'custom') {
    updateFx({ eqPreset: 'custom' });
    return;
  }
  const preset = EQ_PRESETS.find((item) => item.id === id);
  if (!preset) return;
  updateFx({ eqPreset: preset.id, eq: [...preset.bands] });
}

export function resetFx() {
  const next = defaultState();
  state = next;
  persist();
  applyGraphState();
  notify();
}

export function resetSpeed() {
  updateFx({ speed: 1, preservePitch: true });
}

export function formatSpeed(rate: number): string {
  return `${Number(rate).toFixed(2)}x`;
}

export { round1 };
