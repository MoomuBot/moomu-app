// The parts every dashboard page shares: its heading, and the states before
// its data arrives.
import { marked } from '@/app/brand/platforms';
import { type ReactNode, useEffect } from 'react';
import { Button } from '@/components/motion/button/base';
import { Loader } from '@/components/motion/loader';
import { Notice } from '@/app/ui/notice';

export function Page({ title, lead, actions, children }: { title: string; lead?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  useEffect(() => {
    document.title = `${title} · moomu`;
  }, [title]);
  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-4 pt-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-4xl font-extrabold leading-tight tracking-[-0.03em]">{title}</h1>
          {lead && <p className="mt-2 max-w-[60ch] text-base leading-7 text-muted-foreground">{marked(lead)}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>}
      </header>
      {children}
    </div>
  );
}

/** Shows a loader until `data` arrives, or the error with a retry. */
export function Loading<T>({ data, error, retry, children }: { data: T | undefined; error: string | null; retry: () => void; children: (d: T) => ReactNode }) {
  if (error && data === undefined) {
    return (
      <div className="flex flex-col items-start gap-4">
        <Notice tone="error">{error}</Notice>
        <Button variant="secondary" className="h-11" onClick={retry}>Try again</Button>
      </div>
    );
  }
  if (data === undefined) {
    return (
      <div className="grid min-h-64 place-items-center">
        <Loader variant="dots" label="Loading" />
      </div>
    );
  }
  return <>{children(data)}</>;
}

/** A titled block inside a page. */
export function Section({ title, lead, actions, children }: { title: string; lead?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-[-0.02em]">{marked(title)}</h2>
          {lead && <p className="mt-1 max-w-[60ch] text-sm leading-6 text-muted-foreground">{marked(lead)}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
