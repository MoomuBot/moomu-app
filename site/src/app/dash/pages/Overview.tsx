// /app/analytics: how the channel is doing over a chosen range.
import { useState } from 'react';
import { LineChart } from '@/components/charts/line-chart';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { useLoad } from '../load';
import { Loading, Page, Section } from '../page';
import { duration, longDate, shortDate, time } from '../format';

interface Totals {
  follows: number; subs: number; gifted: number; bits: number; raids: number; raiders: number;
  tips: number; redemptions: number; chat: number; chatters: number;
}
interface Ranked { name: string; amount: number }
interface Recap {
  startedAt: number; endedAt: number | null;
  follows: number; subs: number; gifted: number; bits: number; raids: number; raiders: number;
  tips: number; redemptions: number; chatLines: number; chatters: number;
  peakViewers?: number | null; avgViewers?: number | null; source?: string;
}
interface Stats {
  days: number; from: number;
  series: (Totals & { start: number })[];
  previousSeries: (Totals & { start: number })[];
  totals: Totals; previous: Totals;
  topChatters: Ranked[]; topCheerers: Ranked[]; topGifters: Ranked[]; topRaiders: Ranked[];
  streams: Recap[];
  newChatters: number;
}

const RANGES = [
  { id: '7', label: '7 days', days: 7 },
  { id: '30', label: '30 days', days: 30 },
  { id: '90', label: '90 days', days: 90 },
  { id: '0', label: 'All time', days: 0 },
] as const;

const SAVED = 'moomu.overview.range';

export function Overview() {
  const { channel, api } = useChannel();
  const [range, setRange] = useState<string>(() => localStorage.getItem(SAVED) ?? '30');
  const days = RANGES.find((r) => r.id === range)?.days ?? 30;
  const tz = new Date().getTimezoneOffset();

  const stats = useLoad(() => api.get<Stats>(`stats?days=${days}&end=0&tz=${tz}`), [channel.key, days]);
  const live = useLoad(() => api.get<{ live: Recap | null }>('streams'), [channel.key]);

  const pick = (id: string) => {
    setRange(id);
    localStorage.setItem(SAVED, id);
  };


  return (
    <Page title="Analytics" lead="Activity across linked platforms.">
      <Tabs value={range} onValueChange={pick} variant="segment" className="self-start">
        <TabsList aria-label="Time range">
          {RANGES.map((r) => (
            <TabsTrigger key={r.id} value={r.id} className="min-h-11 px-4">
              {r.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {live.data?.live && <OnAir recap={live.data.live} />}

      <Loading data={stats.data} error={stats.error} retry={stats.reload}>
        {(s) => <Body s={s} compare={days !== 0} />}
      </Loading>
    </Page>
  );
}

function OnAir({ recap }: { recap: Recap }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg bg-background px-5 py-4">
      <span className="text-sm font-semibold">Live now</span>
      <span className="text-sm">since {time(recap.startedAt)}</span>
      <span className="text-sm">{recap.chatters.toLocaleString()} chatters this stream</span>
      {recap.peakViewers != null && <span className="text-sm">peak {recap.peakViewers.toLocaleString()} watching</span>}
    </div>
  );
}

function Body({ s, compare }: { s: Stats; compare: boolean }) {
  const numbers = [
    { label: 'New followers', now: s.totals.follows, was: s.previous.follows },
    { label: 'Subs, memberships & gifts', now: s.totals.subs + s.totals.gifted, was: s.previous.subs + s.previous.gifted },
    { label: 'Redemptions', now: s.totals.redemptions, was: s.previous.redemptions },
    { label: 'Chat messages', now: s.totals.chat, was: s.previous.chat },
    { label: 'Chatters', now: s.totals.chatters, was: s.previous.chatters },
    { label: 'Raids', now: s.totals.raids, was: s.previous.raids },
  ].filter(n => n.now > 0 || (compare && n.was > 0));
  const ranks = [
    { label: 'Chatters', list: s.topChatters, unit: 'messages' },
    { label: 'Gifts', list: s.topGifters, unit: 'gifts' },
    { label: 'Raids', list: s.topRaiders, unit: 'viewers brought' },
  ].filter(r => r.list.length);

  if (!numbers.length && !s.streams.length && !ranks.length) {
    return <p className="text-muted-foreground">No recorded chat, subscriptions, follows, redemptions, raids or streams in this range.</p>;
  }

  const categories = s.series.map((d) => shortDate(d.start));
  const series = [
    { id: 'now', name: 'Chat messages', color: 'var(--color-brand-ink)', values: s.series.map((d) => d.chat) },
    ...(compare && s.previous.chat > 0 ? [{ id: 'before', name: 'The period before', color: 'var(--color-muted-foreground)', values: s.previousSeries.map((d) => d.chat) }] : []),
  ];

  return (
    <>
      {!!numbers.length && <dl className="grid grid-cols-2 gap-6 py-4 sm:grid-cols-[repeat(auto-fit,minmax(135px,1fr))]">
        {numbers.map((n) => (
          <div key={n.label} className="flex flex-col gap-1">
            <dt className="text-sm text-muted-foreground">{n.label}</dt>
            <dd className="text-2xl tabular-nums font-semibold tracking-[-0.03em]">
              {n.now.toLocaleString()}
            </dd>
            {compare && <Change now={n.now} was={n.was} />}
          </div>
        ))}
      </dl>}

      {s.series.length > 1 && (s.totals.chat > 0 || (compare && s.previous.chat > 0)) && (
        <Section title="Daily chat messages" lead={s.newChatters > 0 ? `${s.newChatters.toLocaleString()} first-time chatters in this range.` : undefined}>
          <LineChart series={series} categories={categories} variant="area" label="Chat messages per day" formatValue={(v) => Math.round(v).toLocaleString()} />
        </Section>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-2">
        {ranks.length > 0 && <Section title="Community leaders">
          {ranks.length === 1 ? <Ranks list={ranks[0].list} unit={ranks[0].unit} /> : (
            <Tabs key={ranks.map(r => r.label).join()} defaultValue={ranks[0].label} variant="underline">
              <TabsList aria-label="Ranking">
                {ranks.map(r => <TabsTrigger key={r.label} value={r.label} className="min-h-11">{r.label}</TabsTrigger>)}
              </TabsList>
              {ranks.map(r => <TabsContent key={r.label} value={r.label}><Ranks list={r.list} unit={r.unit} /></TabsContent>)}
            </Tabs>
          )}
        </Section>}

        <Section title="Stream history">
          {s.streams.length === 0 ? (
            <p className="text-sm leading-6 text-muted-foreground">No streams in this range yet. They show here once you go live.</p>
          ) : (
            <ol className="flex flex-col">
              {s.streams.slice(0, 8).map((r) => (
                <li key={r.startedAt} className="flex items-baseline justify-between gap-4 border-b border-border py-3 last:border-none">
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{longDate(r.startedAt)}</span>
                    <span className="block text-sm text-muted-foreground">
                      {r.endedAt ? duration(r.endedAt - r.startedAt) : 'still live'}
                      {r.peakViewers != null ? ` · peak ${r.peakViewers.toLocaleString()}` : ''}
                    </span>
                  </span>
                  <span className="shrink-0 text-sm text-muted-foreground">
                    {r.follows > 0 ? `${r.follows.toLocaleString()} follows · ` : ''}{r.chatters.toLocaleString()} chatters
                  </span>
                </li>
              ))}
            </ol>
          )}
        </Section>
      </div>
    </>
  );
}

function Change({ now, was }: { now: number; was: number }) {
  if (!was || now === was) return null;
  const pct = Math.round(((now - was) / was) * 100);
  if (!pct) return null;
  return (
    <span className={cn('text-sm', pct >= 0 ? 'text-success' : 'text-muted-foreground')}>
      {pct >= 0 ? 'up' : 'down'} {Math.abs(pct)}% vs. prior period
    </span>
  );
}

function Ranks({ list, unit }: { list: Ranked[]; unit: string }) {
  if (!list.length) return <p className="py-4 text-sm leading-6 text-muted-foreground">Nobody yet in this range.</p>;
  return (
    <ol className="flex flex-col">
      {list.slice(0, 8).map((r, i) => (
        <li key={r.name} className="flex items-center gap-4 border-b border-border py-3 last:border-none">
          <span className="w-6 text-sm font-bold tabular-nums text-muted-foreground">{i + 1}</span>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{r.name}</span>
          <span className="text-sm tabular-nums text-muted-foreground">
            {r.amount.toLocaleString()} {unit}
          </span>
        </li>
      ))}
    </ol>
  );
}
