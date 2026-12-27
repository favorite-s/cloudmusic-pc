/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useRef } from 'react';
import { getAnalyser, getFxState, resumeAudioContext } from '../audioFx';

const BANDS = 48;
const MIN_FREQ = 30;
const MAX_FREQ = 16000;

interface BandRange {
  b0: number;
  b1: number;
  tilt: number;
}

/** 按真实采样率把 30Hz–16kHz 划成对数频段（不是固定 0–255 均匀采样）。 */
function buildBands(bandCount: number, bins: number, sampleRate: number): BandRange[] {
  const nyquist = Math.max(1, sampleRate / 2);
  const fMin = MIN_FREQ;
  const fMax = Math.min(MAX_FREQ, nyquist * 0.92);
  const ratio = fMax / fMin;
  const out: BandRange[] = [];
  for (let i = 0; i < bandCount; i += 1) {
    const f0 = fMin * Math.pow(ratio, i / bandCount);
    const f1 = fMin * Math.pow(ratio, (i + 1) / bandCount);
    const center = Math.sqrt(f0 * f1);
    let b0 = Math.floor((f0 / nyquist) * bins);
    let b1 = Math.ceil((f1 / nyquist) * bins);
    b0 = Math.max(0, Math.min(bins - 1, b0));
    b1 = Math.max(b0 + 1, Math.min(bins, b1));
    // 高频能量天然偏低；做轻微高频补偿，避免 8–16kHz 永远是空柱（不改变时间对齐/频段位置）。
    const tilt = 1 + 0.16 * Math.max(0, Math.log2(center / 1000));
    out.push({ b0, b1, tilt });
  }
  return out;
}

/** 音频可视化：读取 Web Audio AnalyserNode 的实时频谱/波形，不录屏、不上传。 */
export function AudioVisualizer({ height = '100%' }: { height?: number | string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;
    let raf = 0;
    let stopped = false;
    let frame = 0;
    let accent = '#4aa8ff';
    let soft = '#8b90a0';
    let freqData = new Uint8Array(0);
    let waveData = new Uint8Array(0);
    let bands: BandRange[] = [];
    let bandKey = '';
    const levels = new Float32Array(BANDS);
    // 若用户先开了可视化、后开始播放：尝试唤醒 AudioContext，避免读到静音。
    resumeAudioContext();

    const draw = () => {
      if (stopped) return;
      raf = window.requestAnimationFrame(draw);
      frame += 1;
      const analyser = getAnalyser();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
      const cHeight = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== width || canvas.height !== cHeight) {
        canvas.width = width;
        canvas.height = cHeight;
      }
      ctx2d.clearRect(0, 0, width, cHeight);
      if (frame === 1 || frame % 24 === 0) {
        const cs = getComputedStyle(canvas);
        accent = cs.getPropertyValue('--accent').trim() || accent;
        soft = cs.getPropertyValue('--sub').trim() || soft;
      }
      const gradient = ctx2d.createLinearGradient(0, cHeight, 0, 0);
      gradient.addColorStop(0, accent);
      gradient.addColorStop(1, '#8ee5ff');

      if (!analyser) {
        // Web Audio 不可用时不再画“假动画”；只留静态低柱，提示当前没有真实频谱。
        ctx2d.fillStyle = soft;
        ctx2d.globalAlpha = 0.3;
        for (let i = 0; i < BANDS; i += 1) {
          const h = cHeight * (0.03 + 0.02 * Math.abs(Math.sin(i * 0.47)));
          const gap = Math.max(1, width * 0.005);
          const barWidth = Math.max(1, (width - gap * (BANDS - 1)) / BANDS);
          ctx2d.fillRect(i * (barWidth + gap), cHeight - h, barWidth, h);
        }
        ctx2d.globalAlpha = 1;
        return;
      }

      const bins = analyser.frequencyBinCount;
      const fftSize = analyser.fftSize;
      const sampleRate = analyser.context.sampleRate || 44100;
      const key = `${bins}:${sampleRate}`;
      if (bandKey !== key) {
        bandKey = key;
        bands = buildBands(BANDS, bins, sampleRate);
      }
      if (freqData.length !== bins) freqData = new Uint8Array(bins);
      if (waveData.length !== fftSize) waveData = new Uint8Array(fftSize);
      // 频谱与波形都来自同一个真实 AnalyserNode（当前音频的 post-EQ 输出）。
      analyser.getByteFrequencyData(freqData);
      analyser.getByteTimeDomainData(waveData);

      const style = getFxState().visualizerStyle;
      const gap = Math.max(1, width * 0.005);
      const barWidth = Math.max(1, (width - gap * (BANDS - 1)) / BANDS);

      if (style === 'wave') {
        // 真实时域波形：逐采样读 getByteTimeDomainData，而不是用频谱假装波形。
        const points: Array<[number, number]> = [];
        const pointCount = 120;
        const centerY = cHeight * 0.55;
        const amplitude = cHeight * 0.38;
        for (let i = 0; i <= pointCount; i += 1) {
          const idx = Math.min(waveData.length - 1, Math.floor((i / pointCount) * (waveData.length - 1)));
          const sample = (waveData[idx] - 128) / 128;
          points.push([(i / pointCount) * width, centerY + sample * amplitude]);
        }
        const fillGradient = ctx2d.createLinearGradient(0, centerY - amplitude, 0, cHeight);
        fillGradient.addColorStop(0, 'rgba(142, 229, 255, 0.26)');
        fillGradient.addColorStop(1, 'rgba(142, 229, 255, 0)');
        ctx2d.beginPath();
        ctx2d.moveTo(0, centerY);
        for (const [x, y] of points) ctx2d.lineTo(x, y);
        ctx2d.lineTo(width, centerY);
        ctx2d.closePath();
        ctx2d.fillStyle = fillGradient;
        ctx2d.fill();
        // 居中零线，静音时能看出是真实波形而不是断裂。
        ctx2d.strokeStyle = soft;
        ctx2d.globalAlpha = 0.25;
        ctx2d.lineWidth = 1;
        ctx2d.beginPath();
        ctx2d.moveTo(0, centerY);
        ctx2d.lineTo(width, centerY);
        ctx2d.stroke();
        ctx2d.globalAlpha = 1;
        ctx2d.beginPath();
        points.forEach(([x, y], index) => (index === 0 ? ctx2d.moveTo(x, y) : ctx2d.lineTo(x, y)));
        ctx2d.strokeStyle = accent;
        ctx2d.lineWidth = Math.max(1.2, 2 * dpr);
        ctx2d.lineJoin = 'round';
        ctx2d.lineCap = 'round';
        ctx2d.stroke();
        return;
      }

      // 对数频段能量（取频段内平均，而非单点峰值）：更接近该频段的实际能量。
      for (let i = 0; i < BANDS; i += 1) {
        const band = bands[i];
        let sum = 0;
        for (let j = band.b0; j < band.b1; j += 1) sum += freqData[j] || 0;
        const avg = sum / Math.max(1, band.b1 - band.b0);
        // 减去约 1.5% 的底噪并做高频轻度补偿，0–255 仍是相对声压/能量。
        levels[i] = Math.max(0, Math.min(1, (avg * band.tilt - 4) / 251));
      }

      if (style === 'mirror') {
        const center = cHeight * 0.52;
        for (let i = 0; i < BANDS; i += 1) {
          const h = Math.max(1.5 * dpr, levels[i] * center * 0.92);
          const x = i * (barWidth + gap);
          ctx2d.globalAlpha = i % 2 === 0 ? 0.92 : 0.72;
          ctx2d.fillStyle = gradient;
          ctx2d.fillRect(x, center - h, barWidth, h * 2);
        }
        ctx2d.globalAlpha = 1;
        return;
      }

      ctx2d.fillStyle = gradient;
      for (let i = 0; i < BANDS; i += 1) {
        const h = Math.max(2 * dpr, levels[i] * cHeight * 0.94);
        const x = i * (barWidth + gap);
        ctx2d.globalAlpha = i % 2 === 0 ? 0.95 : 0.78;
        ctx2d.fillRect(x, cHeight - h, barWidth, h);
      }
      ctx2d.globalAlpha = 1;
    };

    draw();
    return () => {
      stopped = true;
      window.cancelAnimationFrame(raf);
    };
  }, [height]);

  return (
    <canvas
      className="np-visualizer"
      ref={canvasRef}
      style={{ height }}
      aria-label="音频可视化：实时频谱与波形"
    />
  );
}
