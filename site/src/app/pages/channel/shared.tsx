import { Button } from '@/components/motion/button/base';
import { Card as Surface } from '@/components/motion/card';
import { PageLoader } from '@/app/ui/PageLoader';
// Loading states, ranked lists and section headings shared by viewer pages.
import { type ReactNode, useEffect, useState } from 'react';
import { Problem } from '@/app/api';
import { cn } from '@/lib/utils';

export type Load<T> = T | null | 'missing' | 'failed';
export const ready = <T,>(d: Load<T>): d is T => d !== null && d !== 'missing' && d !== 'failed';
export const num = (n: number) => n.toLocaleString();

export function useLoad<T>(run: () => Promise<T>, deps: unknown[]): Load<T> {
  const [data, setData] = useState<Load<T>>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    run().then((d) => live && setData(d), (x) => live && setData(x instanceof Problem && x.status === 404 ? 'missing' : 'failed'));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return data;
}

export function Waiting({ label }: { label: string }) {
  return <div className="channel-wait"><PageLoader label={label}/></div>;
}

export function Failed({ what, retry }: { what: string; retry: () => void }) {
  return <div className="flex flex-wrap items-center gap-x-5 gap-y-2 py-4" role="alert">
    <p>Couldn’t load {what}.</p>
    <Button variant="plain" className="min-h-11 font-semibold underline underline-offset-4" type="button" onClick={retry}>Try again</Button>
  </div>;
}

export function Missing({ title, lead }: { title: string; lead: string }) {
  return (
    <div className="flex max-w-xl flex-col gap-2 py-16">
      <h1 className="text-4xl font-semibold tracking-[-0.03em]">{title}</h1>
      <p className="text-base leading-7 text-muted-foreground">{lead}</p>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="channel-empty rounded-xl bg-card p-(--panel-inset) text-sm leading-6 text-muted-foreground">{children}</p>;
}

export interface RankRow { key: string; label: ReactNode; value: number; img?: string; mine?: boolean; rank?: number }

/** A ranked list: place, what, how many. */
export function Ranked({ rows, unit, className }: { rows: RankRow[]; unit: string; className?: string }) {
  return (
    <ol className={cn('channel-ranking flex flex-col', className)}>
      {rows.map((r, i) => {
        const place = r.rank ?? i + 1;
        return (
          <li key={r.key} className={cn('grid min-h-11 grid-cols-[2.5rem_minmax(0,1fr)_auto] items-center gap-3 rounded-lg px-2 py-2', r.mine && 'bg-muted')}>
            <span className={cn('text-right font-semibold tabular-nums', place <= 3 ? 'text-lg text-brand-ink' : 'text-sm text-muted-foreground')} aria-label={`Place ${place}`}>{place}</span>
            <span className="flex min-w-0 items-center gap-2">
              {r.img && <img src={r.img} alt="" loading="lazy" referrerPolicy="no-referrer" className="size-7 shrink-0 object-contain" />}
              <span className="truncate font-semibold">{r.label}</span>
            </span>
            <span className="text-right font-mono text-sm tabular-nums">{num(r.value)}<span className="sr-only"> {unit}</span></span>
          </li>
        );
      })}
    </ol>
  );
}

export function Card({ title, lead, actions, children, className }: { title: string; lead?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Surface className={cn('min-w-0 gap-4 rounded-xl bg-card p-(--panel-inset)', className)}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          {lead && <p className="mt-1 max-w-[56ch] text-sm leading-6 text-muted-foreground">{lead}</p>}
        </div>
        {actions}
      </div>
      {children}
    </Surface>
  );
}
