/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */

/**
 * 在线音乐源图标：搜索放大镜 + 音符（取代原来的地球图标）。
 * 使用 currentColor 跟随主题强调色，不改变现有卡片 / 弹窗布局。
 */
export function OnlineSearchIcon({ size = 20, className = '' }: { size?: number; className?: string }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="10.4" cy="10.4" r="6.6" stroke="currentColor" strokeWidth="1.9" />
      <path d="M15.4 15.4 20.2 20.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path
        d="M8.7 13.1V7.8l4-0.9v5.3"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="7.75" cy="13.35" r="1.35" fill="currentColor" />
      <circle cx="11.75" cy="12.55" r="1.35" fill="currentColor" />
      <path d="M18.7 3.3c.2 1 .8 1.6 1.8 1.8-1 .2-1.6.8-1.8 1.8-.2-1-.8-1.6-1.8-1.8 1-.2 1.6-.8 1.8-1.8Z" fill="currentColor" />
    </svg>
  );
}
