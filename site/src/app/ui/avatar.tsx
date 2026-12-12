import { useState } from 'react';
import { cn } from '@/lib/utils';

/** A round picture, or the name's first letter when there is none or it fails to load. */
export function Avatar({ src, name, size = 32, className }: { src?: string; name: string; size?: number; className?: string }) {
  const [broken, setBroken] = useState(false);
  const style = { width: size, height: size };
  if (!src || broken) {
    return (
      <span
        aria-hidden
        style={{ ...style, fontSize: Math.round(size * 0.45) }}
        className={cn('grid shrink-0 place-items-center rounded-full bg-blue font-bold text-white', className)}
      >
        {(name.trim()[0] ?? '?').toUpperCase()}
      </span>
    );
  }
  return <img src={src} alt="" style={style} onError={() => setBroken(true)} className={cn('shrink-0 rounded-full object-cover', className)} />;
}
