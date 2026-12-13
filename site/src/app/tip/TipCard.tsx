// The tip page's card: who's being tipped, their note, the amounts and the
// form. The public page (/{login}/tip) fills the form in; the dashboard draws
// the same card, inert, as its preview while the streamer changes the look.
import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface TipLook { avatar: string; banner: string; background: string; bgColor: string; bgTile: boolean; tileSize: number }

/** A tip in the channel's currency, without ".00". */
export function short(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount).replace(/\.00$/, '');
  } catch {
    return `${amount} ${currency}`;
  }
}

/** The page behind the card: a colour, and a picture filled or tiled. */
export function backdrop(look: { bgColor: string; bgTile: boolean; tileSize: number }, image?: string): CSSProperties {
  const s: CSSProperties = { backgroundColor: look.bgColor || undefined };
  if (image) {
    s.backgroundImage = `url("${image}")`;
    s.backgroundRepeat = look.bgTile ? 'repeat' : 'no-repeat';
    s.backgroundSize = look.bgTile ? `${look.tileSize * 0.75}px ${look.tileSize * 0.75}px` : 'cover';
    s.backgroundPosition = look.bgTile ? 'center top' : 'center';
  }
  return s;
}

export function TipCard({ name, avatar, banner, note, children, className }: {
  name: string; avatar?: string; banner?: string; note?: string; children: ReactNode; className?: string;
}) {
  return (
    <div className={cn('w-full max-w-[28rem] overflow-hidden rounded-3xl bg-background text-foreground', className)}>
      <div className={cn('aspect-[3/1] w-full bg-blue bg-cover bg-center', !banner && 'bg-[linear-gradient(135deg,#1129d3,#5d74ff)]')}
        style={banner ? { backgroundImage: `url("${banner}")` } : undefined} />
      <div className="flex flex-col gap-6 px-6 pb-6">
        <div className="-mt-8 flex items-end gap-4">
          <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-2xl bg-mist text-2xl font-bold text-brand-ink ring-4 ring-background">
            {avatar ? <img src={avatar} alt="" referrerPolicy="no-referrer" className="size-full object-cover" /> : (name || '?').charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0 pb-1">
            <p className="text-sm text-muted-foreground">Tip</p>
            <h1 className="truncate text-xl font-bold leading-tight">{name}</h1>
          </div>
        </div>
        {note && <p className="whitespace-pre-line text-base leading-6">{note}</p>}
        {children}
      </div>
    </div>
  );
}

/** The amount keys: suggested tips and Other. */
export function Amounts({ amounts, currency, value, onPick, disabled }: {
  amounts: number[]; currency: string; value: number | 'other' | null; onPick?: (v: number | 'other') => void; disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label="Amount" className="grid grid-cols-3 gap-2">
      {[...amounts.slice(0, 5), 'other' as const].map((a) => {
        const on = value === a;
        return (
          <button key={String(a)} type="button" role="radio" aria-checked={on} disabled={disabled} tabIndex={onPick ? undefined : -1}
            onClick={() => onPick?.(a)}
            className={cn('min-h-11 rounded-2xl text-base font-semibold tabular-nums transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
              on ? 'bg-foreground text-background' : 'bg-muted hover:bg-foreground/10')}>
            {a === 'other' ? 'Other' : short(a, currency)}
          </button>
        );
      })}
    </div>
  );
}
