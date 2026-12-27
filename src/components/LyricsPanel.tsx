/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useCallback, useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { LoaderCircle, Quote } from 'lucide-react';
import type { ParsedLyric } from '../types';
import type { ActiveLyric } from '../utils';

interface LyricsPanelProps {
  parsed: ParsedLyric;
  loading: boolean;
  active: ActiveLyric;
  color: string;
  onSeekLine?: (ms: number) => void;
  onOpenSearch: () => void;
}

export function LyricsPanel({
  parsed,
  loading,
  active,
  color,
  onSeekLine,
  onOpenSearch,
}: LyricsPanelProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const lines = parsed.lines;
  const activeIndex = active.index;

  // 播放页的“歌词居中”以整个歌词卡片的中线为准（含卡片头部/调色/偏移工具条），
  // 而不是只以滚动视口居中：后者会让正在扫光的那一句显得偏低约两行。
  // 给滚动区动态补足上/下留白，保证第一句和最后一句也能滚到卡片中线。
  const layoutLyrics = useCallback(() => {
    const box = boxRef.current;
    if (!box) return null;
    const boxRect = box.getBoundingClientRect();
    let desiredCenter = boxRect.height / 2;
    const card = box.closest('.lyrics-card');
    if (card) {
      const cardRect = card.getBoundingClientRect();
      const cardCenter = cardRect.top + cardRect.height / 2 - boxRect.top;
      if (cardCenter > 40 && cardCenter < boxRect.height - 40) desiredCenter = cardCenter;
    }
    // 无论正式播放页还是歌词搜索候选预览，都按滚动视口的真实垂直中心留白。
    // 之前的实现只在 .lyrics-card 内设置 padding，候选卡只有固定小 padding，
    // 导致首句/末句永远滚不到正中间。取首行、当前行、末行的最大高度的一半作补偿，
    // 首行 active 或末行 active 时行中心也能落在视口中线。
    const heights: number[] = [];
    for (const selector of ['[data-line="0"]', `[data-line="${activeIndex}"]`, `[data-line="${Math.max(0, lines.length - 1)}"]`]) {
      const el = box.querySelector<HTMLElement>(selector);
      if (el) heights.push(el.getBoundingClientRect().height || el.offsetHeight || 0);
    }
    const halfLine = Math.max(12, Math.max(0, ...heights) / 2);
    const topPad = Math.max(22, Math.round(desiredCenter - halfLine));
    const bottomPad = Math.max(42, Math.round(box.clientHeight - desiredCenter - halfLine));
    box.style.setProperty('--lyric-pad-top', `${topPad}px`);
    box.style.setProperty('--lyric-pad-bottom', `${bottomPad}px`);
    return { box, desiredCenter };
  }, [activeIndex, lines.length]);

  const centerActive = useCallback(
    (behavior: ScrollBehavior = 'smooth') => {
      if (activeIndex < 0) return;
      const layout = layoutLyrics();
      if (!layout) return;
      const { box, desiredCenter } = layout;
      const el = box.querySelector<HTMLElement>(`[data-line="${activeIndex}"]`);
      if (!el) return;
      const boxRect = box.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const centerInContent = elRect.top - boxRect.top + box.scrollTop + elRect.height / 2;
      box.scrollTo({ top: Math.max(0, centerInContent - desiredCenter), behavior });
    },
    [activeIndex, layoutLyrics],
  );

  useEffect(() => {
    if (activeIndex < 0) return;
    const box = boxRef.current;
    if (!box) return;
    layoutLyrics();
    // 激活行的字号/行高不做过渡（否则整段歌词会在滚动期间继续变高变矮，造成回弹/抖一下）。
    // 布局在本次提交后已最终确定：只发起一次平滑滚动，不再二次校正。
    const frame = requestAnimationFrame(() => centerActive('smooth'));
    let lastWidth = box.clientWidth;
    let lastHeight = box.clientHeight;
    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => {
          // 只在滚动视口尺寸真的变化（窗口缩放等）时瞬时重新居中；
          // 忽略激活行切换带来的内容变化，也避免在平滑滚动中途再次改目标。
          const width = box.clientWidth;
          const height = box.clientHeight;
          if (Math.abs(width - lastWidth) < 1 && Math.abs(height - lastHeight) < 1) return;
          lastWidth = width;
          lastHeight = height;
          layoutLyrics();
          centerActive('auto');
        })
      : null;
    observer?.observe(box);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [activeIndex, lines.length, centerActive, layoutLyrics]);

  const lineElements = useMemo(
    () =>
      lines.map((line, index) => {
        const isActive = index === activeIndex;
        const isPast = activeIndex >= 0 && index < activeIndex;
        const className = isActive
          ? 'lyric-line active'
          : isPast
            ? 'lyric-line past'
            : 'lyric-line future';
        const style = {
          '--lyric-color': color,
          ...(isActive ? { '--lyric-progress': `${Math.round(active.progress * 1000) / 10}%` } : {}),
        } as CSSProperties;
        if (parsed.synced && onSeekLine) {
          return (
            <button
              key={`${line.ms}-${index}`}
              type="button"
              data-line={index}
              data-active={isActive ? 'true' : 'false'}
              className={className}
              style={style}
              onClick={() => onSeekLine(line.ms)}
              title="点击跳转到这一句"
            >
              {line.text}
            </button>
          );
        }
        return (
          <div
            key={`${line.ms}-${index}`}
            data-line={index}
            className={className}
            style={style}
          >
            {line.text}
          </div>
        );
      }),
    [lines, activeIndex, active.progress, color, parsed.synced, onSeekLine],
  );

  if (loading && lines.length === 0) {
    return (
      <div className="lyrics-state">
        <LoaderCircle size={26} className="spin" />
        <h3>正在匹配歌词…</h3>
          <p>依次尝试多个公开歌词源，并按时长挑选最合适的一版。</p>
      </div>
    );
  }

  if (lines.length === 0) {
    return (
      <div className="lyrics-state">
        <div className="lyrics-state-icon">
          <Quote size={26} />
        </div>
        <h3>这首歌还没有歌词</h3>
        <p>可以搜索多个歌词版本，也可以粘贴自己的 LRC 歌词。</p>
        <button className="btn btn-glass" onClick={onOpenSearch}>
          换歌词 / 自定义
        </button>
      </div>
    );
  }

  return (
    <div className="lyrics-scroll" ref={boxRef}>
      <div className="lyrics-lines">{lineElements}</div>
    </div>
  );
}
