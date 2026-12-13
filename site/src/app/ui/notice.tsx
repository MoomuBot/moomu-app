import { marked } from '@/app/brand/platforms';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** A line of feedback inside a form. Errors are announced to screen readers. */
export function Notice({ tone = 'info', children, className }: { tone?: 'info' | 'error'; children: ReactNode; className?: string }) {
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={cn(
        'rounded-2xl px-4 py-3 text-sm leading-6',
        tone === 'error' ? 'bg-danger/10 text-danger' : 'bg-muted text-foreground',
        className,
      )}
    >
      {marked(children)}
    </p>
  );
}
