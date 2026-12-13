// /app: how the channel is doing over a chosen range.
import { useMemo, useState } from 'react';
import { LineChart } from '@/components/charts/line-chart';
import { NumberTicker } from '@/components/motion/number-ticker';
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
  const { channel, me, api } = useChannel();
  const [range, setRange] = useState<string>(() => localStorage.getItem(SAVED) ?? '30');
  const days = RANGES.find((r) => r.id === range)?.days ?? 30;
  const tz = new Date().getTimezoneOffset();

  const stats = useLoad(() => api.get<Stats>(`stats?days=${days}&end=0&tz=${tz}`), [channel.key, days]);
  const live = useLoad(() => api.get<{ live: Recap | null }>('streams'), [channel.key]);
  const currency = useLoad(() => api.get<{ settings: { currency?: string } }>('tips').then((t) => t.settings.currency || 'USD').catch(() => 'USD'), [channel.key]);

  const pick = (id: string) => {
    setRange(id);
    localStorage.setItem(SAVED, id);
  };

  const first = (me.identities[0]?.displayName || channel.name || channel.login).split(' ')[0];

  return (
    <Page title={`hi, ${first}.`} lead="How your channel has been doing. Numbers cover every platform you've linked.">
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
        {(s) => <Body s={s} currency={currency.data ?? 'USD'} compare={days !== 0} />}
      </Loading>
    </Page>
  );
}

function OnAir({ recap }: { recap: Recap }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-3xl bg-blue px-6 py-4 text-white">
      <span className="text-sm font-bold uppercase tracking-[0.12em]">Live now</span>
      <span className="text-sm">since {time(recap.startedAt)}</span>
      <span className="text-sm">{recap.chatters.toLocaleString()} chatting</span>
      {recap.peakViewers != null && <span className="text-sm">peak {recap.peakViewers.toLocaleString()} watching</span>}
    </div>
  );
}

function Body({ s, currency, compare }: { s: Stats; currency: string; compare: boolean }) {
  const money = useMemo(() => new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 0 }), [currency]);
  const numbers = [
    { label: 'New followers', now: s.totals.follows, was: s.previous.follows },
    { label: 'Subs and gifts', now: s.totals.subs + s.totals.gifted, was: s.previous.subs + s.previous.gifted },
    { label: 'Bits', now: s.totals.bits, was: s.previous.bits },
    { label: 'Tips', now: s.totals.tips, was: s.previous.tips, money: true },
    { label: 'Chatters', now: s.totals.chatters, was: s.previous.chatters },
    { label: 'Raids', now: s.totals.raids, was: s.previous.raids },
  ];

  const categories = s.series.map((d) => shortDate(d.start));
  const series = [
    { id: 'now', name: 'Chat messages', color: 'var(--color-brand-ink)', values: s.series.map((d) => d.chat) },
    ...(compare ? [{ id: 'before', name: 'The period before', color: 'var(--color-muted-foreground)', values: s.previousSeries.map((d) => d.chat) }] : []),
  ];

  return (
    <>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-8 rounded-3xl bg-muted p-6 sm:grid-cols-3 lg:grid-cols-6">
        {numbers.map((n) => (
          <div key={n.label} className="flex flex-col gap-1">
            <dt className="text-sm text-muted-foreground">{n.label}</dt>
            <dd className="text-3xl font-extrabold tracking-[-0.03em]">
              {n.money ? money.format(n.now) : <NumberTicker value={n.now} />}
            </dd>
            {compare && <Change now={n.now} was={n.was} />}
          </div>
        ))}
      </dl>

      {s.series.length > 1 && (
        <Section title="Chat" lead={`${s.totals.chat.toLocaleString()} messages from ${s.totals.chatters.toLocaleString()} people, ${s.newChatters.toLocaleString()} of them new.`}>
          <LineChart series={series} categories={categories} variant="area" label="Chat messages per day" formatValue={(v) => Math.round(v).toLocaleString()} />
        </Section>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-2">
        <Section title="Top of chat">
          <Tabs defaultValue="chatters" variant="underline">
            <TabsList aria-label="Ranking">
              <TabsTrigger value="chatters" className="min-h-11">Chatters</TabsTrigger>
              <TabsTrigger value="cheerers" className="min-h-11">Cheers</TabsTrigger>
              <TabsTrigger value="gifters" className="min-h-11">Gifts</TabsTrigger>
              <TabsTrigger value="raiders" className="min-h-11">Raids</TabsTrigger>
            </TabsList>
            <TabsContent value="chatters"><Ranks list={s.topChatters} unit="messages" /></TabsContent>
            <TabsContent value="cheerers"><Ranks list={s.topCheerers} unit="bits" /></TabsContent>
            <TabsContent value="gifters"><Ranks list={s.topGifters} unit="gifted subs" /></TabsContent>
            <TabsContent value="raiders"><Ranks list={s.topRaiders} unit="viewers brought" /></TabsContent>
          </Tabs>
        </Section>

        <Section title="Streams">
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
                    {r.follows.toLocaleString()} follows · {r.chatters.toLocaleString()} chatters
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
  if (now === was) return <span className="text-sm text-muted-foreground">same as before</span>;
  if (was === 0) return <span className="text-sm text-success">new this time</span>;
  const pct = Math.round(((now - was) / was) * 100);
  return (
    <span className={cn('text-sm', pct >= 0 ? 'text-success' : 'text-muted-foreground')}>
      {pct >= 0 ? 'up' : 'down'} {Math.abs(pct)}% on before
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
