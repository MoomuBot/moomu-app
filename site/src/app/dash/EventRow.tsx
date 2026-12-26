import { Tooltip } from '@/components/motion/tooltip';
import { Button } from '@/components/motion/button/base';
// One stream event as a line: the time, who did what, their words, and a
// button to play its alert again.
import { Coins, Radio, RotateCcw } from 'lucide-react';
import { Mark, isBrand } from '@/app/brand/platforms';
import { time } from './format';
import { eventSources, PLATFORMS, PLAYABLE, say } from './events';
import type { StreamEvent } from './live';

export function EventRow({ e, fresh, onReplay }: { e: StreamEvent; fresh?: boolean; onReplay?: (e: StreamEvent) => void }) {
  const s = say(e);
  const at = Date.parse(e.createdAt);
  const canReplay = onReplay && PLAYABLE.has(e.kind);
  const sources = eventSources(e);
  const source = sources.map(p => PLATFORMS[p] ?? p).join(', ');
  return (
    <li className="event-line" data-fresh={fresh || undefined}>
      <Tooltip content={source}><span className="event-source" data-multi={sources.length > 1 || undefined}>
        {sources.map(p => p === 'stripe' ? <Coins key={p} className="text-success"/> : isBrand(p) ? <Mark key={p} brand={p}/> : <Radio key={p}/>)}
        <span className="sr-only">{source}</span>
      </span></Tooltip>
      <div className="event-copy">
        <p><strong>{s.who}</strong> {s.did}</p>
        {s.message && <p>{s.message}</p>}
        {!!s.facts.length && <small>{s.facts.join(' · ')}</small>}
      </div>
      <time dateTime={e.createdAt}>{time(at)}</time>
      {canReplay && <Tooltip content="Replay alert on stream"><Button variant="plain" type="button" onClick={() => onReplay(e)}
        aria-label={`Play the alert for ${s.who} again`}><RotateCcw/></Button></Tooltip>}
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
