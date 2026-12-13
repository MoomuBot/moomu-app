// One stream event as a line: the time, who did what, their words, and a
// button to play its alert again.
import { RotateCcw } from 'lucide-react';
import { Mark, isBrand } from '@/app/brand/platforms';
import { Coins, Radio } from 'lucide-react';
import { time } from './format';
import { PLATFORMS, PLAYABLE, say } from './events';
import type { StreamEvent } from './live';

export function EventRow({ e, fresh, onReplay }: { e: StreamEvent; fresh?: boolean; onReplay?: (e: StreamEvent) => void }) {
  const s = say(e);
  const at = Date.parse(e.createdAt);
  const canReplay = onReplay && PLAYABLE.has(e.kind);
  const source = PLATFORMS[e.platform] ?? e.platform;
  const facts = s.facts.filter(f => f !== source);
  return (
    <li className="event-line" data-fresh={fresh || undefined}>
      <span className="event-source" title={source}>
        {e.platform === 'stripe' ? <Coins/> : isBrand(e.platform) ? <Mark brand={e.platform}/> : <Radio/>}
        <span className="sr-only">{source}</span>
      </span>
      <div className="event-copy">
        <p><strong>{s.who}</strong> {s.did}</p>
        {s.message && <p>{s.message}</p>}
        {!!facts.length && <small>{facts.join(' · ')}</small>}
      </div>
      <time dateTime={e.createdAt}>{time(at)}</time>
      {canReplay && <button type="button" onClick={() => onReplay(e)} title="Replay alert on stream"
        aria-label={`Play the alert for ${s.who} again`}><RotateCcw/></button>}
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
