// What's playing on the channel and what's queued, refreshed every 10 seconds.
import { clock, songLink, usePosition } from '@/app/dash/pages/Songs';
import { Card, Empty, Failed, Missing, Waiting, ready } from './shared';
import { usePage, usePages } from './pages';

interface Song { title: string; author: string; track?: string; videoId: string; durationS: number; by: string }
export interface Songs { enabled: boolean; who: string; current: Song | null; queue: Song[]; playing: boolean; positionMs: number; at: number }

const WHO: Record<string, string> = { everyone: 'Anyone', followers: 'Followers', subscriber: 'Subscribers', vip: 'VIPs', moderator: 'Moderators' };

export function Songs({ name }: { name: string }) {
  const [data, retry] = usePage(usePages().songs, 10_000);
  if (data === null) return <Waiting label="Loading the songs" />;
  if (data === 'failed') return <Failed what="the song queue" retry={retry}/>;
  if (!ready(data)) return <Missing title="No songs" lead="This channel isn’t taking song requests right now." />;
  if (!data.enabled) return <Empty>{name} isn’t taking song requests right now.</Empty>;

  return (
    <div className="flex flex-col gap-6">
      <Playing s={data} />
      <Card title="Up next" lead={`${WHO[data.who] ?? 'Viewers'} can add a song with !sr and a song name.`}>
        {data.queue.length ? (
          <ol className="flex flex-col divide-y divide-border">
            {data.queue.map((s, i) => (
              <li key={`${i}-${s.videoId || s.track}`} className="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-4 py-2">
                <span className="text-right font-semibold tabular-nums text-brand-ink">{i + 1}</span>
                <div className="min-w-0">
                  <a href={songLink(s)} target="_blank" rel="noreferrer" className="block truncate font-semibold hover:underline">{s.title}</a>
                  <p className="truncate text-sm text-muted-foreground">{[s.author, s.by && `from ${s.by}`].filter(Boolean).join(' · ')}</p>
                </div>
                <span className="font-mono text-sm tabular-nums text-muted-foreground">{clock(s.durationS)}</span>
              </li>
            ))}
          </ol>
        ) : <Empty>The queue is empty.</Empty>}
      </Card>
    </div>
  );
}

function Playing({ s }: { s: Songs }) {
  const pos = usePosition(s.positionMs, s.at, s.playing);
  const c = s.current;
  if (!c) return <Empty>Nothing’s playing.</Empty>;
  const total = c.durationS * 1000;
  const shown = Math.min(pos, total || pos);
  return (
    <section className="flex flex-col gap-4 song-now rounded-xl bg-card p-(--panel-inset)">
      <p className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">{s.playing ? 'Playing now' : 'Paused'}</p>
      <div className="flex items-center gap-4">
        <i className="vinyl" aria-hidden="true"/>
        <div className="min-w-0">
          <a href={songLink(c)} target="_blank" rel="noreferrer" className="block text-2xl font-semibold tracking-tight text-balance hover:underline sm:text-3xl">{c.title}</a>
          <p className="mt-1 text-muted-foreground">{[c.author, c.by && `from ${c.by}`].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      <div className="flex items-center gap-4 font-mono text-sm tabular-nums">
        <span>{clock(shown / 1000)}</span>
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Song progress" aria-valuemin={0} aria-valuemax={total || 1} aria-valuenow={shown}>
          <div className="h-full rounded-full bg-primary" style={{ width: total ? `${(shown / total) * 100}%` : '0%' }} />
        </div>
        <span>{total ? clock(total / 1000) : '-'}</span>
      </div>
    </section>
  );
}
