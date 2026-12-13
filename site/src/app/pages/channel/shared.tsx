// Pieces the public channel pages share: loading, the channel's header, and
// ranked lists. Ranks are set large in blue in their own column, so the order
// reads before the names do; that column is these pages' one loud mark.
import { type ReactNode, useEffect, useState } from 'react';
import { Problem } from '@/app/api';
import { Loader } from '@/components/motion/loader';
import { Mark, isBrand } from '@/app/brand/platforms';
import { Avatar } from '@/app/ui/avatar';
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
  return <div className="grid min-h-48 place-items-center"><Loader variant="dots" label={label} /></div>;
}

export function Missing({ title, lead }: { title: string; lead: string }) {
  return (
    <div className="flex max-w-xl flex-col gap-2 py-16">
      <h1 className="text-4xl font-extrabold tracking-[-0.03em]">{title}</h1>
      <p className="text-base leading-7 text-muted-foreground">{lead}</p>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-3xl bg-card p-6 text-base leading-7 text-muted-foreground">{children}</p>;
}

/** The streamer's banner, picture and name, with the page's actions beside them. */
export function Hero({ name, avatar, banner, live, sub, children }: {
  name: string; avatar: string; banner: string; live?: boolean; sub?: ReactNode; children?: ReactNode;
}) {
  const art = banner.startsWith('https://') ? banner : '';
  return (
    <header className="overflow-hidden rounded-[2rem] bg-card">
      <div className={cn('h-32 sm:h-48', !art && 'bg-[linear-gradient(135deg,#1129d3,#6f86ff)]')}
        style={art ? { backgroundImage: `url("${art}")`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined} />
      <div className="flex flex-col gap-4 px-4 pb-6 sm:flex-row sm:items-end sm:justify-between sm:px-8">
        <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-end">
          <Avatar src={avatar} name={name} size={96} className="-mt-12 shrink-0 ring-8 ring-card" />
          <div className="min-w-0">
            <h1 className="truncate text-3xl font-extrabold tracking-[-0.03em] sm:text-4xl">{name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {live && <span className="inline-flex items-center gap-2 rounded-full bg-danger px-2 text-xs font-bold uppercase leading-6 tracking-wider text-background">Live</span>}
              {sub}
            </div>
          </div>
        </div>
        {children && <div className="flex flex-wrap gap-2">{children}</div>}
      </div>
    </header>
  );
}

/** Where to watch: one link per linked platform, with its logo. */
export function Watch({ platforms }: { platforms: { platform: string; label: string; url: string; live: boolean }[] }) {
  const list = platforms.filter((p) => p.url.startsWith('https://'));
  if (!list.length) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {list.map((p) => (
        <li key={p.platform}>
          <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center gap-2 rounded-full bg-mist px-4 text-sm font-semibold hover:bg-muted dark:bg-muted dark:hover:bg-border">
            {isBrand(p.platform) && <Mark brand={p.platform} className="size-4" />}
            {p.live ? `Live on ${p.label}` : `Watch on ${p.label}`}
          </a>
        </li>
      ))}
    </ul>
  );
}

export interface RankRow { key: string; label: ReactNode; value: number; img?: string; mine?: boolean; rank?: number }

/** A ranked list: place, what, how many. */
export function Ranked({ rows, unit, className }: { rows: RankRow[]; unit: string; className?: string }) {
  return (
    <ol className={cn('flex flex-col', className)}>
      {rows.map((r, i) => {
        const place = r.rank ?? i + 1;
        return (
          <li key={r.key} className={cn('grid grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-4 rounded-2xl px-2 py-2', r.mine && 'bg-mist dark:bg-muted')}>
            <span className={cn('text-right font-extrabold tabular-nums tracking-tight text-blue dark:text-brand-ink', place <= 3 ? 'text-3xl' : 'text-xl opacity-70')} aria-label={`Place ${place}`}>{place}</span>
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
    <section className={cn('flex flex-col gap-4 rounded-[2rem] bg-card p-4 sm:p-6', className)}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-xl font-bold tracking-tight">{title}</h2>
          {lead && <p className="mt-1 max-w-[56ch] text-sm leading-6 text-muted-foreground">{lead}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
