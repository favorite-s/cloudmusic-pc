/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface ThemedSelectOption {
  value: string;
  label: string;
  hint?: string;
}

interface ThemedSelectProps {
  value: string;
  options: ThemedSelectOption[];
  onChange: (value: string) => void;
  ariaLabel?: string;
  disabled?: boolean;
}

/**
 * 应用主题内的自定义下拉选择器：不使用系统原生 option 弹层，
 * 因此浅色/深色、高 DPI 下都由本应用 CSS 变量控制背景、选中态与文字对比度。
 */
export function ThemedSelect({ value, options, onChange, ariaLabel, disabled = false }: ThemedSelectProps) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(() => Math.max(0, options.findIndex((item) => item.value === value)));
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(null);
  const listId = useId();
  const selectedIndex = Math.max(0, options.findIndex((item) => item.value === value));
  const selected = options[selectedIndex] || options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const onWindowChange = () => setOpen(false);
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('resize', onWindowChange);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('resize', onWindowChange);
    };
  }, [open]);

  // 菜单通过 Portal 挂到 body，使用 fixed 坐标；不会被弹窗内部的滚动容器裁剪。
  useLayoutEffect(() => {
    if (!open) {
      setPosition(null);
      return;
    }
    const update = () => {
      const rect = buttonRef.current?.getBoundingClientRect();
      if (!rect) return;
      const estimatedHeight = Math.max(56, options.length * 56 + 16);
      const below = rect.bottom + 6;
      const above = rect.top - estimatedHeight - 6;
      const viewportHeight = window.innerHeight || 800;
      const top = below + estimatedHeight <= viewportHeight - 8 || above < 8
        ? Math.min(below, Math.max(8, viewportHeight - estimatedHeight - 8))
        : above;
      setPosition({ left: Math.round(rect.left), top: Math.round(top), width: Math.round(rect.width) });
    };
    update();
    document.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      document.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open, options.length]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(selectedIndex);
    // 仅在下拉打开或外部值变化时同步高亮；selectedIndex 派生自 options/value。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, value]);

  const commit = (index: number) => {
    const item = options[Math.max(0, Math.min(options.length - 1, index))];
    if (item) onChange(item.value);
    setOpen(false);
    buttonRef.current?.focus();
  };

  const openAtSelected = () => {
    if (disabled) return;
    setActiveIndex(selectedIndex);
    setOpen(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
        event.preventDefault();
        openAtSelected();
      }
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % options.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + options.length) % options.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      commit(activeIndex);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  };

  return (
    <div className={`themed-select ${open ? 'open' : ''} ${disabled ? 'disabled' : ''}`} ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className="themed-select-trigger"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        aria-activedescendant={open ? `${listId}-option-${activeIndex}` : undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openAtSelected())}
        onKeyDown={onKeyDown}
      >
        <span className="themed-select-value">
          <span className="themed-select-label">{selected?.label}</span>
          {selected?.hint && <span className="themed-select-trigger-hint">{selected.hint}</span>}
        </span>
        <ChevronDown size={17} className="themed-select-chevron" aria-hidden="true" />
      </button>
      {open && position && createPortal(
        <div
          ref={menuRef}
          className="themed-select-menu themed-select-menu-portal"
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          style={{ position: 'fixed', left: position.left, top: position.top, width: position.width, right: 'auto' }}
        >
          {options.map((item, index) => {
            const active = index === activeIndex;
            const checked = item.value === value;
            return (
              <button
                key={item.value}
                id={`${listId}-option-${index}`}
                type="button"
                role="option"
                aria-selected={checked}
                tabIndex={-1}
                className={`themed-select-option ${active ? 'active' : ''} ${checked ? 'selected' : ''}`}
                onMouseEnter={() => setActiveIndex(index)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => commit(index)}
              >
                <span className="themed-select-check" aria-hidden="true">{checked && <Check size={15} strokeWidth={2.6} />}</span>
                <span className="themed-select-option-text">
                  <span className="themed-select-option-label">{item.label}</span>
                  {item.hint && <span className="themed-select-option-hint">{item.hint}</span>}
                </span>
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}
