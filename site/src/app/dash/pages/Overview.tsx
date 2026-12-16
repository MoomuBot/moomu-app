// /app/analytics: how the channel is doing over a chosen range.
import { memo, useEffect, useMemo, useState } from 'react';
import { PLATFORM, type Platform } from '@/app/api';
import { Mark, Named } from '@/app/brand/platforms';
import { LineChart } from '@/components/charts/line-chart';
import { Button } from '@/components/motion/button/base';
import { PageLoader } from '@/app/ui/PageLoader';
import { Notice } from '@/app/ui/notice';
import { ActivityInsights } from './ActivityInsights';

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Page, Section } from '../page';
import { duration, longDate, shortDate, time } from '../format';

interface Totals {
  follows: number; subs: number; gifted: number; bits: number; raids: number; raiders: number;
  tips: number; redemptions: number; chat: number; chatters: number;
}
interface Ranked { name: string; amount: number; platform?: Platform }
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
  topChatters: Ranked[]; topGifters: Ranked[]; topRaiders: Ranked[];
  byPlatform: (Totals & { platform: Platform })[];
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
type ChannelAPI = ReturnType<typeof useChannel>['api'];
type Snapshot = { at: number; path: string; data: Stats };
const recent = new WeakMap<ChannelAPI, Map<number, Snapshot>>();
const requests = new WeakMap<ChannelAPI, Map<string, Promise<Stats>>>();

// A short return visit or range toggle reuses at most four snapshots for
// this workspace. A new channel, date or time zone always requests fresh data.
function query(api: ChannelAPI, days: number, tz: number) {
  const path = `stats?days=${days}&end=0&tz=${tz}&view=overview`;
  const hit = recent.get(api)?.get(days);
  const fresh = hit?.path === path && Date.now() - hit.at < 15_000 && new Date(hit.at).toDateString() === new Date().toDateString();
  return { api, path, days, tz, cached: fresh ? hit.data : undefined };
}

type Query = ReturnType<typeof query>;

function overview({ api, path, days }: Query) {
  const pending = requests.get(api) ?? new Map<string, Promise<Stats>>();
  const existing = pending.get(path);
  if (existing) return existing;
  const at = Date.now();
  const task = api.get<Stats>(path).then(data => {
    const cache = recent.get(api) ?? new Map<number, Snapshot>();
    cache.set(days, { at, path, data });
    recent.set(api, cache);
    return data;
  }).finally(() => pending.delete(path));
  pending.set(path, task);
  requests.set(api, pending);
  return task;
}

export function Overview() {
  const [range, setRange] = useState<string>(() => localStorage.getItem(SAVED) ?? '30');
  const days = RANGES.find((r) => r.id === range)?.days ?? 30;
  const tz = new Date().getTimezoneOffset();

  const pick = (id: string) => {
    setRange(id);
    localStorage.setItem(SAVED, id);
  };


  return (
    <Page title="Analytics" actions={
      <Tabs value={range} onValueChange={pick} variant="segment" className="time-range">
        <TabsList aria-label="Time range">
          {RANGES.map((r) => (
            <TabsTrigger key={r.id} value={r.id} className="min-h-11 px-4">
              {r.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    }>

      <Report days={days} tz={tz} />
    </Page>
  );
}

function Report({ days, tz }: { days: number; tz: number }) {
  const { api } = useChannel();
  const [attempt, retry] = useState(0);
  const request = useMemo(() => query(api, days, tz), [api, days, tz, attempt]);
  const [last, setLast] = useState<{ request: Query; data: Stats }>();
  const [failure, setFailure] = useState<{ request: Query; message: string }>();

  useEffect(() => {
    if (request.cached) {
      setLast({ request, data: request.cached });
      return;
    }
    let gone = false;
    overview(request).then(
      data => { if (!gone) setLast({ request, data }); },
      (e: Error) => { if (!gone) setFailure({ request, message: e.message }); },
    );
    return () => { gone = true; };
  }, [request]);

  if (failure?.request === request) return (
    <div className="flex flex-col items-start gap-3">
      <Notice tone="error">{failure.message}</Notice>
      <Button variant="secondary" onClick={() => retry(n => n + 1)}>Try again</Button>
    </div>
  );

  // Cache hits paint on the first render. While the new range loads, keep
  // the old chart geometry but prevent interacting with outdated figures.
  const view = request.cached ? { request, data: request.cached } : last;
  if (!view || view.request.api !== api) return <PageLoader label="Loading analytics" />;
  const pending = view.request !== request;
  const s = view.data;
  return (
    <div className="relative min-w-0">
      {pending && <div className="absolute inset-x-0 top-0 z-10"><PageLoader label="Updating analytics" /></div>}
      <div inert={pending} aria-busy={pending} className="flex min-w-0 flex-col gap-7 motion-safe:transition-opacity aria-busy:opacity-20">
        {s.streams[0]?.endedAt === null && <OnAir recap={s.streams[0]} />}
        <Body s={s} compare={view.request.days !== 0} tz={view.request.tz} />
      </div>
    </div>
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

const Body = memo(function Body({ s, compare, tz }: { s: Stats; compare: boolean; tz: number }) {
  const [metric, select] = useState('Chat messages');
  const categories = useMemo(() => s.series.map((d) => shortDate(d.start + 43_200_000)), [s.series]);
  const numbers = useMemo(() => [
    { label: 'Chat messages', read: (d: Totals) => d.chat },
    { label: 'Chatters', read: (d: Totals) => d.chatters },
    { label: 'New followers', read: (d: Totals) => d.follows },
    { label: 'Subs, memberships & gifts', read: (d: Totals) => d.subs + d.gifted },
    { label: 'Redemptions', read: (d: Totals) => d.redemptions },
    { label: 'Raids', read: (d: Totals) => d.raids },
  ].map(m => ({ ...m, now: m.read(s.totals), was: m.read(s.previous) }))
    .filter(n => n.now > 0 || (compare && n.was > 0)), [s, compare]);
  const active = numbers.find(m => m.label === metric) ?? numbers[0];
  // Unique people repeat across days. Only count additive events in the
  // calendar totals and projections, including when inspecting chatters.
  const insight = active?.label === 'Chatters' ? numbers.find(m => m.label === 'Chat messages') : active;
  const ranks = [
    { label: 'Chatters', list: s.topChatters, unit: 'messages' },
    { label: 'Gifts', list: s.topGifters, unit: 'gifts' },
    { label: 'Raids', list: s.topRaiders, unit: 'viewers brought' },
  ].filter(r => r.list.length);

  if (!numbers.length && !s.streams.length && !ranks.length) {
    return <p className="text-muted-foreground">No recorded chat, subscriptions, follows, redemptions, raids or streams in this range.</p>;
  }

  const breakdown = active ? (s.byPlatform ?? []).filter(p => active.read(p) > 0) : [];
  const other = active ? active.now - breakdown.reduce((sum, p) => sum + active.read(p), 0) : 0;
  const series = !active ? [] : [
    { id: 'now', name: active.label, color: 'var(--color-brand-ink)', values: s.series.map(active.read) },
    ...(compare && active.was > 0 ? [{ id: 'before', name: 'Previous period', color: 'var(--color-muted-foreground)', values: s.previousSeries.map(active.read) }] : []),
  ];

  return (
    <>
      {!!numbers.length && <div className="trend-metrics" role="group" aria-label="Daily trend">
        {numbers.map(n => (
          <Button variant="ghost" className="min-w-0 justify-stretch whitespace-normal text-foreground" key={n.label} type="button" aria-pressed={active === n} onClick={() => select(n.label)}>
            <span>{n.label}</span>
            <strong>{n.now.toLocaleString()}</strong>
            {compare && <Change now={n.now} was={n.was} />}
          </Button>
        ))}
      </div>}

      {active && (
        <Section title={active.label + ' per day'} lead={active.label.startsWith('Chat') && s.newChatters > 0 ? `${s.newChatters.toLocaleString()} first-time chatters in this range.` : undefined}>
          {breakdown.length > 0 && <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm tabular-nums sm:gap-x-6">
            {breakdown.map(p => <li className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2" key={p.platform}>
              <Named brand={p.platform} /><strong>{active.read(p).toLocaleString()}</strong>
            </li>)}
            {other > 0 && <li>Unattributed <strong>{other.toLocaleString()}</strong></li>}
          </ul>}
          {s.series.length > 1 && <LineChart key={active.label} series={series} categories={categories} variant="area" label={active.label + ' per day'} formatValue={(v) => Math.round(v).toLocaleString()} />}
        </Section>
      )}

      {insight && <ActivityInsights key={`${insight.label}:${s.from}:${s.days}`} series={s.series} tz={tz} allTime={!compare} metric={insight} />}

      <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-8", ranks.length > 0 && "lg:grid-cols-2")}>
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
});

function Change({ now, was }: { now: number; was: number }) {
  if (!was || now === was) return null;
  const pct = Math.round(((now - was) / was) * 100);
  if (!pct) return null;
  return (
    <span className={cn('text-xs', pct >= 0 ? 'text-success' : 'text-muted-foreground')}>
      {pct >= 0 ? 'up' : 'down'} {Math.abs(pct)}% <span className="sr-only">vs. prior period</span>
    </span>
  );
}

function Ranks({ list, unit }: { list: Ranked[]; unit: string }) {
  if (!list.length) return <p className="py-4 text-sm leading-6 text-muted-foreground">Nobody yet in this range.</p>;
  return (
    <ol className="flex flex-col">
      {list.slice(0, 8).map((r, i) => (
        <li key={`${r.platform}:${r.name}:${i}`} className="flex items-center gap-3 border-b border-border py-3 last:border-none">
          <span className="w-6 text-sm font-bold tabular-nums text-muted-foreground">{i + 1}</span>
          {r.platform && Object.hasOwn(PLATFORM, r.platform) && <Mark brand={r.platform} title={PLATFORM[r.platform]} />}
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{r.name}</span>
          <span className="text-sm tabular-nums text-muted-foreground">
            {r.amount.toLocaleString()} {unit}
          </span>
        </li>
      ))}
    </ol>
  );
}
