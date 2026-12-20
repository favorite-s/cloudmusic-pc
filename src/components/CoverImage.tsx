/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 本文件是「云盘音乐」原创项目的一部分。请保留此作者署名；转载或引用请注明原作者。
 */
import { useEffect, useState } from 'react';
import { Music2 } from 'lucide-react';

interface CoverImageProps {
  src?: string;
  alt: string;
  className?: string;
  eager?: boolean;
}

export function CoverImage({ src, alt, className, eager }: CoverImageProps) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  if (!src || failed) {
    return (
      <div className={`cover-fallback ${className || ''}`} aria-label={alt} role="img">
        <Music2 size={20} />
      </div>
    );
  }
  return (
    <img
      className={className || ''}
      src={src}
      alt={alt}
      loading={eager ? 'eager' : 'lazy'}
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}
