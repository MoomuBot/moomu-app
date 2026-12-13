// One stream event as a line: the time, who did what, their words, and a
// button to play its alert again.
import { RotateCcw } from 'lucide-react';
import { WithMarks } from '@/app/brand/platforms';
import { cn } from '@/lib/utils';
import { time } from './format';
import { PLAYABLE, say } from './events';
import type { StreamEvent } from './live';

export function EventRow({ e, fresh, onReplay }: { e: StreamEvent; fresh?: boolean; onReplay?: (e: StreamEvent) => void }) {
  const s = say(e);
  const at = Date.parse(e.createdAt);
  const canReplay = onReplay && PLAYABLE.has(e.kind);
  return (
    <li className="group relative grid grid-cols-[4.5rem_minmax(0,1fr)_auto] items-start gap-x-4 border-b border-border py-4 last:border-none">
      <time dateTime={e.createdAt} className="pt-0.5 text-sm tabular-nums text-muted-foreground">
        {time(at)}
      </time>
      <div className="min-w-0">
        <p className="text-base leading-6">
          {fresh && <span aria-hidden className="mr-2 inline-block size-2 -translate-y-0.5 rounded-full bg-blue" />}
          <span className="font-bold">{s.who}</span> {s.did}
        </p>
        {s.message && <p className="mt-1 break-words text-sm leading-6 text-foreground/80">{s.message}</p>}
        {s.facts.length > 0 && <p className="mt-1 flex flex-wrap items-center gap-x-1 text-sm text-muted-foreground">{s.facts.map((f, i) => <span key={i} className="inline-flex items-center gap-1">{i > 0 && <span aria-hidden>·</span>}<WithMarks text={f} /></span>)}</p>}
      </div>
      {canReplay ? (
        <button
          type="button"
          onClick={() => onReplay(e)}
          aria-label={`Play the alert for ${s.who} again`}
          className={cn(
            'inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold text-muted-foreground transition-colors',
            'hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
            '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100',
          )}
        >
          <RotateCcw aria-hidden className="size-4" />
          <span className="sr-only sm:not-sr-only">Play again</span>
        </button>
      ) : (
        <span />
      )}
    </li>
  );
}

/** "Today", "Yesterday", or the date. */
export function dayName(ms: number) {
  const d = new Date(ms);
  const now = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(now) - start(d)) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}
