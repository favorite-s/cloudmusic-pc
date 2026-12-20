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
