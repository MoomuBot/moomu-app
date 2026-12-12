// Home: how the channel is doing, at a glance.
//
// "Hello" and the streamer's name, then a range (today, this week, this month,
// this year, all time or your own dates). A band while the channel is live.
// Six numbers that are also the chart's tabs: each one picks what the big
// chart below draws, day by day, with the stretch before as a dashed line.
// Under that the streams in the range, the people who showed up, when chat is
// busiest and the commands people use most.
//
// Everything comes from the channel's own log (workers/edge/src/stats.rs).
// Nothing here is estimated: what Moomu did not record shows as a dash.

import NumberFlow from '@number-flow/react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api, PLATFORM_NAMES, type Ranked, type Recap, type StatTotals, type Stats } from './api';
import { useChannel } from './channel';
import { niceMax, short, useWidth } from './charts';
import { FeedRow } from './feed';
import { Floating, Select } from './dropdown';
import { Link } from './router';
import { PageHead } from './pages';
import { Drawer, Icon, num, Seg, Skel } from './ui';

type Range = 'recent' | 'today' | 'week' | 'month' | 'year' | 'all' | 'custom';
type Metric = 'viewers' | 'follows' | 'subs' | 'bits' | 'tips' | 'chatters';

const RANGES: { id: Range; label: string; short: string }[] = [
  { id: 'recent', label: 'Last 30 days', short: '30 days' },
  { id: 'today', label: 'Today', short: 'Today' },
  { id: 'week', label: 'This week', short: 'Week' },
  { id: 'month', label: 'This month', short: 'Month' },
  { id: 'year', label: 'This year', short: 'Year' },
  { id: 'all', label: 'All time', short: 'All' },
];
const METRICS: { id: Metric; label: string; one: string; many: string; chart: string }[] = [
  { id: 'viewers', label: 'Average viewers', one: 'viewer', many: 'viewers', chart: 'Average viewers' },
  { id: 'follows', label: 'Followers', one: 'follower', many: 'followers', chart: 'New followers' },
  { id: 'subs', label: 'Subscribers', one: 'sub', many: 'subs', chart: 'New subs' },
  { id: 'bits', label: 'Bits', one: 'bit', many: 'bits', chart: 'Bits' },
  { id: 'tips', label: 'Tips', one: 'in tips', many: 'in tips', chart: 'Tips' },
  { id: 'chatters', label: 'Chatters', one: 'chatter', many: 'chatters', chart: 'Chatters' },
];

const DAY = 86_400_000;
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const daysBetween = (a: Date, b: Date) => Math.round((midnight(b).getTime() - midnight(a).getTime()) / DAY);
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const md = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const mdy = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fromIso = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const span = (a: Date, b: Date) => (daysBetween(a, b) === 0 ? md(a) : `${md(a)} to ${md(b)}`);
const monthKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`;

/** "2 h 14 min", "45 min". */
function length(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const h = Math.floor(m / 60);
  return h ? `${h} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
}
/** "36 h" for a total of stream time. */
const hours = (ms: number) => (ms >= 10 * 3_600_000 ? `${num(Math.round(ms / 3_600_000))} h` : length(ms));
const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

interface Plan {
  /** The request for the range itself. */
  days: number; end: number;
  /** A second request for what it is compared with, when that is not just the days before. */
  compare?: { days: number; end: number };
  /** The range in words, and what it is compared with. */
  label: string; vs: string | null;
  /** Today's numbers are the last day of a 7 day request, so the chart has a week to draw. */
  lastDayOnly?: boolean;
}

function plan(range: Range, custom: { from: string; to: string }): Plan {
  const today = midnight(new Date());
  if (range === 'recent') {
    return { days: 30, end: 0, compare: { days: 30, end: 30 },
      label: span(addDays(today, -29), today), vs: span(addDays(today, -59), addDays(today, -30)) };
  }
  if (range === 'today') {
    return { days: 7, end: 0, lastDayOnly: true, vs: 'yesterday', label: today.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) };
  }
  if (range === 'week') {
    const n = ((today.getDay() + 6) % 7) + 1; // Monday is day 1
    const a = addDays(today, -n + 1 - 7);
    return { days: n, end: 0, compare: { days: n, end: 7 }, label: span(addDays(today, -n + 1), today), vs: span(a, addDays(a, n - 1)) };
  }
  if (range === 'month') {
    const n = today.getDate();
    const lastLen = new Date(today.getFullYear(), today.getMonth(), 0).getDate();
    const m = Math.min(n, lastLen);
    const a = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const b = new Date(today.getFullYear(), today.getMonth() - 1, m);
    return { days: n, end: 0, compare: { days: m, end: daysBetween(b, today) }, label: span(new Date(today.getFullYear(), today.getMonth(), 1), today), vs: span(a, b) };
  }
  if (range === 'year') {
    const jan1 = new Date(today.getFullYear(), 0, 1);
    const n = daysBetween(jan1, today) + 1;
    const a = new Date(today.getFullYear() - 1, 0, 1);
    const b = new Date(today.getFullYear() - 1, today.getMonth(), Math.min(today.getDate(), new Date(today.getFullYear() - 1, today.getMonth() + 1, 0).getDate()));
    return { days: n, end: 0, compare: { days: daysBetween(a, b) + 1, end: daysBetween(b, today) }, label: `${span(jan1, today)}, ${today.getFullYear()}`, vs: `${span(a, b)}, ${a.getFullYear()}` };
  }
  if (range === 'all') return { days: 0, end: 0, vs: null, label: 'All time' };
  const from = fromIso(custom.from);
  const to = fromIso(custom.to);
  const n = daysBetween(from, to) + 1;
  return {
    days: n, end: Math.max(0, daysBetween(to, today)),
    label: from.getFullYear() === to.getFullYear() ? span(from, to) : `${mdy(from)} to ${mdy(to)}`,
    vs: n === 1 ? 'the day before' : `the ${num(n)} days before`,
  };
}

const ZERO: StatTotals = { follows: 0, subs: 0, gifted: 0, bits: 0, raids: 0, raiders: 0, tips: 0, redemptions: 0, chat: 0, chatters: 0 };
const countOf = (t: StatTotals, m: Exclude<Metric, 'viewers'>) => (m === 'subs' ? t.subs + t.gifted : t[m]);

/** Viewer samples summed by local day (or month). */
interface ViewerCell { sum: number; n: number; peak: number }
function viewerCells(samples: { at: number; viewers: number }[], monthly: boolean): Map<string, ViewerCell> {
  const map = new Map<string, ViewerCell>();
  for (const s of samples) {
    const d = new Date(s.at);
    const k = monthly ? monthKey(d) : isoDay(d);
    const c = map.get(k) ?? { sum: 0, n: 0, peak: 0 };
    c.sum += s.viewers; c.n += 1; c.peak = Math.max(c.peak, s.viewers);
    map.set(k, c);
  }
  return map;
}
function viewerSummary(samples: { at: number; viewers: number }[]): { avg: number | null; peak: number | null } {
  if (!samples.length) return { avg: null, peak: null };
  let sum = 0, peak = 0;
  for (const s of samples) { sum += s.viewers; peak = Math.max(peak, s.viewers); }
  return { avg: Math.round(sum / samples.length), peak };
}

const SAVED = 'moomu.homeRange';
const SAVED_METRIC = 'moomu.homeMetric';
function saved<T extends string>(key: string, ok: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return ok.includes(v as T) ? (v as T) : fallback;
  } catch { return fallback; }
}
function store(key: string, v: string) {
  try { localStorage.setItem(key, v); } catch { /* private window: this visit only */ }
}

function exportDays(stats: Stats, todayOnly: boolean, currency: string) {
  const viewers = viewerCells(stats.viewers, false);
  const days = todayOnly ? stats.series.slice(-1) : stats.series;
  const rows = days.map(day => {
    const date = isoDay(new Date(day.start));
    const cell = viewers.get(date);
    return [date, cell ? Math.round(cell.sum / cell.n) : '', cell?.peak ?? '', day.follows,
      day.subs + day.gifted, day.bits, day.tips, day.chatters, day.chat].join(',');
  });
  const header = ['Date', 'Average viewers', 'Peak viewers', 'Followers', 'Subscriptions', 'Bits',
    'Tips ' + currency.replace(/[^A-Z]/g, ''), 'Chatters', 'Messages'].join(',');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([[header, ...rows].join('\r\n')], { type: 'text/csv' }));
  link.download = 'moomu-daily-' + isoDay(new Date()) + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function HomePage() {
  const ch = useChannel();
  const [range, setRange] = useState<Range>(() => saved(SAVED, RANGES.map((r) => r.id), 'recent'));
  const today = isoDay(new Date());
  const [custom, setCustom] = useState({ from: isoDay(addDays(new Date(), -13)), to: today });
  const [picking, setPicking] = useState(false);
  const dateBtn = useRef<HTMLButtonElement>(null);
  const closeDates = useCallback(() => setPicking(false), []);
  const [metric, setMetricState] = useState<Metric>(() => saved(SAVED_METRIC, METRICS.map((m) => m.id), 'viewers'));
  const setMetric = (m: Metric) => { setMetricState(m); store(SAVED_METRIC, m); };
  const [data, setData] = useState<{ key: string; stats: Stats; compare: Stats | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const [currency, setCurrency] = useState<string | null>(null);
  const p = useMemo(() => plan(range, custom), [range, custom]);
  const want = `${ch.key}:${range}:${p.days}:${p.end}`;

  useEffect(() => { if (range !== 'custom') store(SAVED, range); }, [range]);

  // The tip currency, for the Tips number. Asked once.
  useEffect(() => {
    let live = true;
    api.tips(ch.key).then((v) => live && setCurrency(v.settings.currency || 'USD')).catch(() => live && setCurrency('USD'));
    return () => { live = false; };
  }, [ch.key]);

  useEffect(() => {
    let live = true;
    setFailed(false);
    Promise.all([
      api.stats(ch.key, p.days, p.end),
      p.compare ? api.stats(ch.key, p.compare.days, p.compare.end) : Promise.resolve(null),
    ]).then(([stats, cmp]) => {
      if (live) setData({ key: want, stats, compare: cmp });
    }).catch(() => live && setFailed(true));
    return () => { live = false; };
  }, [ch.key, p, want]);

  const onAir = useLive(ch.key);
  const ready = data?.key === want && currency !== null ? data : null;
  const s = ready?.stats ?? null;
  const money = useCallback((n: number, whole = false) => new Intl.NumberFormat(undefined, {
    style: 'currency', currency: currency || 'USD', ...(whole ? { maximumFractionDigits: 0, minimumFractionDigits: 0 } : {}),
  }).format(n), [currency]);

  // The six numbers, and what each is compared with.
  const nums = useMemo(() => (s && ready ? numbers(s, ready.compare, p, range) : null), [s, ready, p, range]);
  const name = (ch.you || ch.name || '').trim();

  return (
    <div className="page home">
      <PageHead
        title={name ? `Welcome back, ${name}` : 'Overview'}
        desc={<>{p.label}{p.vs && <span className="home-vs">, compared with {p.vs}</span>}{ch.role !== 'owner' && <span className="home-vs"> on {ch.name}'s channel</span>}</>}
        big
      >
        <div className="home-range">
        <Select<Range> label="Date range" value={range} placeholder="Custom dates"
          options={RANGES.map(r => ({ value: r.id, label: r.label }))}
          onChange={(r) => { setRange(r); setPicking(false); }} />
        <div className="pop-wrap">
          <button ref={dateBtn} className="btn" type="button" aria-pressed={range === 'custom'} aria-expanded={picking} aria-label="Custom dates" onClick={() => setPicking(!picking)}>
            <Icon id="calendar" />
          </button>
          {picking && (
            <Floating anchor={dateBtn} onClose={closeDates}>
              <DatePop
                from={custom.from}
                to={custom.to}
                max={today}
                onApply={(from, to) => { setCustom({ from, to }); setRange('custom'); setPicking(false); }}
              />
            </Floating>
          )}
        </div>
        <button className="btn primary" type="button" disabled={!s?.series.length} onClick={() => s && exportDays(s, !!p.lastDayOnly, currency || 'USD')}>
          <Icon id="download" />Export CSV
        </button>
        </div>
      </PageHead>

      {failed && !ready && <div className="notice danger" role="alert">Moomu could not load your numbers. Refresh to try again.</div>}

      {ch.loaded && !ch.events.length && !s?.streams.length && s && range === 'recent' && ch.can.edit && (
        <section className="first-stream">
          <h2>Set up your stream</h2>
          <div className="page-actions">
            <Link className="btn" href="/app/platforms"><Icon id="link" />Check connections</Link>
            <Link className="btn" href="/app/alerts"><Icon id="bell" />Preview an alert</Link>
            <Link className="btn" href="/app/commands?new=1"><Icon id="plus" />Create a command</Link>
          </div>
        </section>
      )}
      {onAir && <LiveNow rec={onAir.rec} viewers={onAir.viewers} money={money} />}

      {onAir && ch.events.length > 0 && (
        <details className="live-events">
          <summary>Latest activity</summary>
          <ol className="feed">{ch.events.slice(0, 4).map(e => (
            <FeedRow key={e.seq} e={e} fresh={false} clock onReplay={ch.can.moderate ? ch.replay : undefined} />
          ))}</ol>
        </details>
      )}
      <Overview stats={s} compare={ready?.compare ?? null} nums={nums} plan={p} range={range} metric={metric} setMetric={setMetric} money={money} currency={currency || 'USD'} />

      <Streams stats={s} />
      <div className="home-split">
        <People stats={s} />
        <Commands stats={s} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- live now */

/** The stream that is on now, read again every minute while it lasts. */
function useLive(key: string) {
  const [state, setState] = useState<{ rec: Recap; viewers: Stats['viewers'] } | null>(null);
  useEffect(() => {
    let live = true;
    let timer = 0;
    const read = () => {
      if (document.hidden) { timer = window.setTimeout(read, 60_000); return; }
      api.stats(key, 1, 0).then((st) => {
        if (!live) return;
        const rec = st.streams.find((r) => r.endedAt === null) ?? null;
        setState(rec ? { rec, viewers: st.viewers.filter((v) => v.at >= rec.startedAt) } : null);
        if (rec) timer = window.setTimeout(read, 60_000);
      }).catch(() => { /* the band just stays as it was */ });
    };
    read();
    const back = () => { if (!document.hidden) { window.clearTimeout(timer); read(); } };
    document.addEventListener('visibilitychange', back);
    return () => { live = false; window.clearTimeout(timer); document.removeEventListener('visibilitychange', back); };
  }, [key]);
  return state;
}

function LiveNow({ rec, viewers, money }: { rec: Recap; viewers: Stats['viewers']; money(n: number): string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(t); }, []);
  const last = viewers[viewers.length - 1];
  const current = last && now - last.at < 15 * 60_000 ? last.viewers : null;
  const peak = rec.peakViewers ?? (viewers.length ? Math.max(...viewers.map((v) => v.viewers)) : null);
  // Live on more than one platform: each one's part of the count.
  const parts = current === null ? [] : (['twitch', 'kick', 'youtube'] as const)
    .filter((p) => last[p] !== undefined)
    .map((p) => `${PLATFORM_NAMES[p]} ${num(last[p] ?? 0)}`);
  const cells: { label: string; value: string; foot?: string }[] = [
    { label: 'Watching now', value: num(current), foot: parts.length > 1 ? parts.join(', ') : peak !== null ? `Peak ${num(peak)}` : undefined },
    { label: 'Chatters', value: num(rec.chatters), foot: `${num(rec.chatLines)} ${rec.chatLines === 1 ? 'message' : 'messages'}` },
    { label: 'New followers', value: num(rec.follows) },
    { label: 'New subs', value: num(rec.subs + rec.gifted), foot: rec.gifted ? `${num(rec.gifted)} gifted` : undefined },
    { label: 'Bits', value: num(rec.bits) },
    { label: 'Tips', value: money(rec.tips) },
  ];
  return (
    <section className="home-live" aria-label="Live now">
      <div className="home-live-head">
        <span className="home-live-tag">Live now</span>
        <span className="home-live-for">for {length(now - rec.startedAt)}, since {clock(rec.startedAt)}</span>
        <Link className="btn sm link home-live-link" href="/app/activity">Activity<Icon id="arrow" /></Link>
      </div>
      <dl className="home-live-cells">
        {cells.map((c) => (
          <div key={c.label}>
            <dt>{c.label}</dt>
            <dd>{c.value}</dd>
            {c.foot && <dd className="home-live-foot">{c.foot}</dd>}
          </div>
        ))}
      </dl>
    </section>
  );
}

/* ------------------------------------------------------------ the numbers */

interface Num { value: number | null; before: number | null; foot?: string }
type Nums = Record<Metric, Num>;

function numbers(s: Stats, compare: Stats | null, p: Plan, range: Range): Nums {
  let now: StatTotals;
  let before: StatTotals | null;
  let v: { avg: number | null; peak: number | null };
  let vb: number | null;
  if (p.lastDayOnly) {
    const last = s.series[s.series.length - 1];
    const prev = s.series[s.series.length - 2];
    now = last ?? ZERO;
    before = prev ?? ZERO;
    const start = last?.start ?? midnight(new Date()).getTime();
    v = viewerSummary(s.viewers.filter((x) => x.at >= start));
    vb = viewerSummary(s.viewers.filter((x) => x.at >= start - DAY && x.at < start)).avg;
  } else {
    now = s.totals;
    before = range === 'all' ? null : compare?.totals ?? s.previous;
    v = viewerSummary(s.viewers);
    vb = range === 'all' ? null : compare ? viewerSummary(compare.viewers).avg : s.before.avgViewers;
  }
  const b = (m: Exclude<Metric, 'viewers'>) => (before ? countOf(before, m) : null);
  return {
    viewers: { value: v.avg, before: vb, foot: v.peak !== null ? `Peak ${num(v.peak)}` : undefined },
    follows: { value: now.follows, before: b('follows') },
    subs: { value: now.subs + now.gifted, before: b('subs'), foot: now.gifted ? `${num(now.gifted)} gifted` : undefined },
    bits: { value: now.bits, before: b('bits') },
    tips: { value: now.tips, before: b('tips') },
    chatters: { value: now.chatters, before: b('chatters') },
  };
}

/** The change against the stretch before, in a few characters. */
function change(n: Num): { dir: 'up' | 'down' | 'same' | null; text: string } {
  if (n.value === null || n.before === null) return { dir: null, text: '' };
  if (!n.before) return n.value ? { dir: 'up', text: 'New' } : { dir: null, text: '' };
  const pct = Math.round(((n.value - n.before) / n.before) * 100);
  if (pct === 0) return { dir: 'same', text: 'Same' };
  return { dir: pct > 0 ? 'up' : 'down', text: `${num(Math.abs(pct))}%` };
}

interface Bucket { key: string; start: number; label: string; long: string; value: number | null; before: number | null; peak?: number }

/** Day buckets, or months for anything longer than about three months, with
 * the stretch before lined up bucket for bucket. */
function buckets(s: Stats, ghost: Stats['series'] | null, ghostViewers: Stats['viewers'] | null, metric: Metric): { list: Bucket[]; monthly: boolean } {
  const days = s.series;
  const monthly = days.length > 92;
  const groups: { key: string; start: number; label: string; long: string; totals: StatTotals }[] = [];
  const group = (list: Stats['series']) => {
    const out: typeof groups = [];
    for (const d of list) {
      const at = new Date(d.start);
      const key = monthly ? monthKey(at) : isoDay(at);
      let g = out[out.length - 1];
      if (!g || g.key !== key) {
        const m0 = monthly ? new Date(at.getFullYear(), at.getMonth(), 1) : at;
        g = {
          key, start: m0.getTime(), totals: { ...ZERO },
          label: monthly ? m0.toLocaleDateString(undefined, { month: 'short', ...(at.getMonth() === 0 ? { year: '2-digit' } : {}) }) : md(at),
          long: monthly ? m0.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) : at.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
        };
        out.push(g);
      }
      for (const k of Object.keys(g.totals) as (keyof StatTotals)[]) g.totals[k] += d[k];
    }
    return out;
  };
  groups.push(...group(days));
  const before = ghost ? group(ghost) : null;
  if (metric === 'viewers') {
    const cells = viewerCells(s.viewers, monthly);
    const old = ghostViewers && before ? viewerCells(ghostViewers, monthly) : null;
    return {
      monthly,
      list: groups.map((g, i) => {
        const c = cells.get(g.key);
        const o = old && before?.[i] ? old.get(before[i].key) : undefined;
        return { key: g.key, start: g.start, label: g.label, long: g.long, value: c ? Math.round(c.sum / c.n) : null, before: old ? (o ? Math.round(o.sum / o.n) : null) : null, peak: c?.peak };
      }),
    };
  }
  return {
    monthly,
    list: groups.map((g, i) => ({
      key: g.key, start: g.start, label: g.label, long: g.long,
      value: countOf(g.totals, metric), before: before?.[i] ? countOf(before[i].totals, metric) : null,
    })),
  };
}

function Overview({ stats, compare, nums, plan: p, range, metric, setMetric, money, currency }: {
  currency: string; stats: Stats | null; compare: Stats | null; nums: Nums | null; plan: Plan; range: Range; metric: Metric; setMetric(m: Metric): void; money(n: number, whole?: boolean): string;
}) {
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const [table, setTable] = useState(false);
  const m = METRICS.find((x) => x.id === metric)!;
  // The dashed line: the compare request's days, or the days just before.
  const ghost = range === 'all' ? null : compare?.series ?? stats?.previousSeries ?? null;
  const ghostViewers = range === 'all' || p.lastDayOnly ? null : compare?.viewers ?? null;
  const data = useMemo(() => (stats ? buckets(stats, ghost, ghostViewers, metric) : null), [stats, ghost, ghostViewers, metric]);
  const fmt = (v: number) => (metric === 'tips' ? money(v) : `${num(v)} ${v === 1 ? m.one : m.many}`);
  let best: Bucket | null = null;
  for (const b of data?.list ?? []) if (b.value && (!best || b.value > (best.value ?? 0))) best = b;
  const unit = data?.monthly ? 'month' : 'day';
  const title = `${metric === 'follows' ? 'Follower growth' : m.chart} per ${unit}${p.lastDayOnly ? ', last 7 days' : ''}`;
  const ghostLabel = p.lastDayOnly ? 'The 7 days before' : p.vs ? p.vs.charAt(0).toUpperCase() + p.vs.slice(1) : null;
  const hasGhost = !!ghostLabel && !!data?.list.some((b) => b.before !== null);

  const trends = useMemo(() => METRICS.map(({ id }) => {
    if (!stats) return [];
    const series = buckets(stats, null, null, id).list.slice(-9);
    const max = Math.max(...series.map(b => b.value ?? 0));
    return series.map(b => max ? Math.round((b.value ?? 0) / max * 5) : 0);
  }), [stats]);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const n = METRICS.length;
    const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    setMetric(METRICS[to].id);
    tabs.current[to]?.focus();
  };

  return (
    <section className="home-overview" aria-label="Overview">
      <div className="home-rail" role="tablist" aria-label="Chart shows">
        {METRICS.map((x, i) => {
          const n = nums?.[x.id];
          const c = n ? change(n) : null;
          const on = x.id === metric;
          return (
            <button
              key={x.id}
              ref={(el) => { tabs.current[i] = el; }}
              type="button"
              role="tab"
              id={`home-tab-${x.id}`}
              aria-selected={on}
              aria-controls="home-chart"
              tabIndex={on ? 0 : -1}
              className="home-tab"
              onClick={() => setMetric(x.id)}
              onKeyDown={(e) => onKey(e, i)}
            >
              <span className="home-tab-label"><Icon id={['eye', 'heart', 'star', 'ev-bits', 'tip', 'users'][i]} />{x.label}</span>
              <span className="metric-value">
              <span className="home-tab-num">
                {!n ? <Skel w={88} h={28} /> : n.value === null ? '-' : (
                  <NumberFlow
                    value={n.value}
                    format={x.id === 'tips'
                      ? { style: 'currency', currency, maximumFractionDigits: Number.isInteger(n.value) || n.value >= 1000 ? 0 : 2, minimumFractionDigits: Number.isInteger(n.value) || n.value >= 1000 ? 0 : 2 }
                      : n.value >= 100_000 ? { notation: 'compact', maximumFractionDigits: 1 } : undefined}
                  />
                )}
              </span>
              <span className="mini-trend" aria-hidden="true">{trends[i].map((height, j) => <i key={j} style={{ height: height * 5 }} />)}</span>
              </span>
              <span className="home-tab-foot">
                {!n ? <Skel w="60%" h={11} /> : (
                  <>
                    {c && c.dir && (
                      <span className={'home-delta ' + c.dir} title={p.vs ? `Compared with ${p.vs}` : undefined}>
                        {(c.dir === 'up' || c.dir === 'down') && c.text !== 'New' && <Icon id={c.dir === 'up' ? 'arrow-up' : 'arrow-down'} />}
                        <span className="sr-only">{c.dir === 'up' ? 'Up ' : c.dir === 'down' ? 'Down ' : ''}</span>{c.text}
                      </span>
                    )}
                    {n.foot && <span className="home-tab-note">{n.foot}</span>}
                  </>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="trend-pair">
      <div className="home-chart" id="home-chart" role="tabpanel" aria-labelledby={`home-tab-${metric}`}>
        <div className="home-chart-head">
          <div>
            <h2>{title}</h2>
            <p>{!data ? <Skel w={220} h={11} /> : best ? `Best ${unit}: ${best.long}, ${fmt(best.value ?? 0)}` : metric === 'viewers' ? 'No viewer counts in this range yet' : `No ${metric === 'tips' ? 'tips' : m.many} in this range yet`}</p>
          </div>
          <ul className="home-legend" aria-hidden="true">
            <li><i className="sw now" />{p.lastDayOnly ? 'Last 7 days' : p.label}</li>
            {hasGhost && <li><i className="sw before" />{ghostLabel}</li>}
          </ul>
        </div>
        {table && data ? (
          <div className="home-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">{data.monthly ? 'Month' : 'Day'}</th>
                  <th scope="col">{m.chart}</th>
                  {hasGhost && <th scope="col">{ghostLabel}</th>}
                </tr>
              </thead>
              <tbody>
                {[...data.list].reverse().map((b) => (
                  <tr key={b.key}>
                    <th scope="row">{b.long}</th>
                    <td>{b.value === null ? '-' : metric === 'tips' ? money(b.value) : num(b.value)}</td>
                    {hasGhost && <td>{b.before === null ? '-' : metric === 'tips' ? money(b.before) : num(b.before)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Chart list={data?.list ?? null} best={best} fmt={fmt} title={title} ghost={hasGhost ? ghostLabel : null} metric={metric} money={money} />
        )}
        <div className="home-chart-foot">
          <button className="btn sm link" type="button" disabled={!data} onClick={() => setTable(!table)} aria-pressed={table}>
            <Icon id={table ? 'chart' : 'table'} />{table ? 'Show as chart' : 'Show as table'}
          </button>
        </div>
      </div>
      <Heat stats={stats} />
      </div>
    </section>
  );
}

/** Bars for this stretch, a dashed line for the one before, and a card under
 * the pointer with both. */
function Chart({ list, best, fmt, title, ghost, metric, money }: {
  list: Bucket[] | null; best: Bucket | null; fmt(v: number): string; title: string; ghost: string | null; metric: Metric; money(n: number, whole?: boolean): string;
}) {
  const pattern = useId().replace(/:/g, '');
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const phone = width > 0 && width < 560;
  const h = phone ? 212 : 240;
  const pl = phone ? 32 : 44, pr = 4, pt = 16, pb = 28;
  const iw = Math.max(0, width - pl - pr), ih = h - pt - pb;

  if (!list || width === 0) {
    return <div ref={ref} className="home-plot" style={{ height: h }}>{list === null && width > 0 && <div className="bars-skel" style={{ top: pt, bottom: pb, left: pl }} />}</div>;
  }
  const max = Math.max(0, ...list.map((b) => Math.max(b.value ?? 0, ghost ? b.before ?? 0 : 0)));
  const empty = max === 0;
  const { top, step } = niceMax(max, 4);
  const n = list.length;
  const slot = iw / Math.max(1, n);
  // Subdivide wide day buckets, leaving a small gutter between days.
  const cell = slot / Math.max(1, Math.round(slot / 9));
  const gap = Math.min(2, slot * 0.22);
  const bw = Math.max(0, slot - gap);
  const row = ih / Math.round(ih / Math.max(5, cell));
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(iw / 72))));
  const y = (v: number) => pt + ih - (top ? (ih * v) / top : 0);
  const ticks: number[] = [];
  for (let t = 0; t <= top + 1e-9; t += step) { ticks.push(t); if (empty) break; }
  const tick = (t: number) => (metric === 'tips' && t > 0 ? money(t, true).replace(/\d[\d.,\s]*/, short(t)) : short(t));

  // The period before as a stepped dashed line, flat across each bar.
  let path = '';
  if (ghost) {
    list.forEach((b, i) => {
      if (b.before === null) return;
      const x0 = pl + i * slot + gap / 2, x1 = x0 + bw, yy = y(b.before);
      path += `${path && list[i - 1]?.before !== null ? 'L' : 'M'}${x0},${yy}H${x1}`;
    });
  }

  const shown = hover !== null ? list[hover] : null;
  const tipLeft = shown ? Math.min(Math.max(pl + hover! * slot + slot / 2 - 88, 0), width - 176) : 0;
  const tipTop = shown ? Math.max(0, y(Math.max(shown.value ?? 0, ghost ? shown.before ?? 0 : 0)) - 112) : 0;

  return (
    <div ref={ref} className="home-plot" style={{ height: h }} onMouseLeave={() => setHover(null)}
      tabIndex={empty ? undefined : 0} onBlur={() => setHover(null)}
      onKeyDown={e => {
        if (e.key === 'Escape') setHover(null);
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          setHover(i => i === null ? (e.key === 'ArrowRight' ? 0 : n - 1) :
            Math.min(n - 1, Math.max(0, i + (e.key === 'ArrowRight' ? 1 : -1))));
        }
      }}>
      <svg
        className="chart"
        style={{ width: '100%', height: h }}
        viewBox={`0 0 ${width} ${h}`}
        role="img"
        aria-label={`${title}. ${best ? `Highest ${best.long} with ${fmt(best.value ?? 0)}.` : 'Nothing yet.'} Use Show as table for every number.`}
      >
        <defs>
          <pattern id={pattern} patternUnits="userSpaceOnUse" x={pl} y={pt} width={cell} height={row}>
            <rect width={Math.max(0, cell - gap)} height={row - 1.6} rx={Math.min(1.25, cell / 5)} fill="white" />
          </pattern>
          <mask id={pattern + '-dots'}>
            <rect x={pl} y={pt} width={iw} height={ih} fill={`url(#${pattern})`} />
          </mask>
        </defs>
        <g className="grid">
          {ticks.map((t) => (
            <g key={t}>
              <text x={pl - 8} y={y(t) + 4} textAnchor="end">{tick(t)}</text>
            </g>
          ))}
        </g>
        {!empty && <g mask={`url(#${pattern}-dots)`}>
          <rect x={pl} y={pt} width={iw} height={ih} fill="var(--bar)" />
          {list.map((b, i) => {
            const v = b.value ?? 0;
            const height = Math.min(ih, Math.max(row, Math.round((pt + ih - y(v)) / row) * row));
            return v > 0 && <rect key={b.key} x={pl + i * slot} y={pt + ih - height} width={slot} height={height}
              fill={hover === i ? 'var(--accent-text)' : 'var(--ink)'} />;
          })}
        </g>}
        {path && <path d={path} className="ghost" />}
        {list.map((b, i) => (i % every === 0 ? (
          <text key={'l' + b.key} className="axis" x={pl + i * slot + slot / 2} y={h - 8} textAnchor={i === n - 1 ? 'end' : 'middle'}>{b.label}</text>
        ) : null))}
        {list.map((b, i) => (
          <rect key={'h' + b.key} className="hit" x={pl + i * slot} y={pt} width={slot} height={ih}
            onMouseEnter={() => setHover(i)} onTouchStart={() => setHover(i)} />
        ))}
      </svg>
      {empty && <p className="home-plot-empty">{metric === 'viewers' ? 'Viewer counts appear here once you stream with Moomu connected.' : 'Nothing to draw yet for these dates.'}</p>}
      {shown && (
        <div className="chart-tip home-tip" style={{ left: tipLeft, top: tipTop }} role="status">
          <div className="home-tip-when">{shown.long}</div>
          <div className="home-tip-row"><i className="sw now" /><b>{shown.value === null ? 'No samples' : fmt(shown.value)}</b></div>
          {metric === 'viewers' && shown.peak !== undefined && <div className="home-tip-row sub">Peak {num(shown.peak)}</div>}
          {ghost && shown.before !== null && <div className="home-tip-row"><i className="sw before" />{fmt(shown.before)}</div>}
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- streams */

/** Show only samples inside this broadcast. Empty intervals are unknown, not zero. */
function Review({ rec, viewers, onClose }: { rec: Recap; viewers: Stats['viewers']; onClose(): void }) {
  const end = rec.endedAt ?? Date.now();
  const duration = Math.max(1, end - rec.startedAt);
  const samples = viewers.filter(s => s.at >= rec.startedAt && s.at <= end);
  const peak = samples.reduce<Stats['viewers'][number] | null>((p, s) => !p || s.viewers > p.viewers ? s : p, null);
  const interval = Math.max(1, Math.ceil(duration / 36 / 60000)) * 60000;
  const groups = Array.from({ length: Math.ceil(duration / interval) }, () => [] as Stats['viewers']);
  for (const s of samples) groups[Math.min(groups.length - 1, Math.floor((s.at - rec.startedAt) / interval))].push(s);
  const list = groups.map((group, i) => {
    const start = rec.startedAt + i * interval;
    const v = viewerSummary(group);
    return { start, key: String(i), label: clock(start), long: clock(start) + ' – ' + clock(Math.min(end, start + interval)),
      value: v.avg, peak: v.peak ?? undefined, before: null };
  });
  const imported = rec.source === 'streamelements';
  return (
    <Drawer title="Stream review" icon="chart" onClose={onClose}>
      <section className="review">
        <h3>{mdy(new Date(rec.startedAt))}</h3>
        <p>{clock(rec.startedAt)} – {rec.endedAt ? clock(end) : 'Live now'} · {length(duration)}</p>
        <dl>
          <dt>Average viewers</dt><dd>{rec.avgViewers == null ? '—' : num(rec.avgViewers)}</dd>
          <dt>Peak viewers</dt><dd>{rec.peakViewers == null ? '—' : num(rec.peakViewers)}</dd>
        </dl>
        {peak && !imported ? <>
          <h3>Audience over time</h3>
          <p>{num(peak.viewers)} viewers at {clock(peak.at)}, the highest count recorded in this range.</p>
          <Chart list={list} title="Average viewers by interval" metric="viewers" best={null} ghost={null}
            fmt={n => num(n) + ' viewers'} money={num} />
          <p>Each column averages up to {interval / 60000} min. Blank intervals have no samples or zero viewers.</p>
          <details><summary>View exact counts</summary>
            <dl>{list.map(b => <div key={b.start}><dt>{b.long}</dt><dd>{b.value === null ? 'No samples' : num(b.value)}</dd></div>)}</dl>
          </details>
        </> : <p>No audience samples are available for this stream in the selected range.</p>}
        <h3>Community</h3>
        <dl>
          <dt>New followers</dt><dd>{num(rec.follows)}</dd>
          <dt>New subscriptions</dt><dd>{num(rec.subs + rec.gifted)}</dd>
          {!imported && <>
            <dt>Chatters</dt><dd>{num(rec.chatters)}</dd>
            <dt>Messages</dt><dd>{num(rec.chatLines)}</dd>
            {rec.topChatter && <><dt>Top chatter</dt><dd>{rec.topChatter.name} · {num(rec.topChatter.amount)}</dd></>}
          </>}
        </dl>
      </section>
    </Drawer>
  );
}

const SHOW_STREAMS = 6;

function Streams({ stats }: { stats: Stats | null }) {
  const [review, setReview] = useState<Recap | null>(null);
  const [all, setAll] = useState(false);
  const list = stats?.streams ?? null;
  const liveMs = list ? list.reduce((a, r) => a + ((r.endedAt ?? Date.now()) - r.startedAt), 0) : 0;
  // The stream to point out: most average viewers, or most new followers when no viewers were counted.
  let best: Recap | null = null;
  if (list && list.length > 1) {
    const score = (r: Recap) => (list.some((x) => x.avgViewers) ? r.avgViewers ?? -1 : r.follows);
    for (const r of list) if (!best || score(r) > score(best)) best = r;
    if (best && score(best) <= 0) best = null;
  }
  const [sort, setSort] = useState<'recent' | 'viewers' | 'follows' | 'subs'>('recent');
  const ranked = [...(list ?? [])];
  if (sort !== 'recent') {
    const score = (r: Recap) => sort === 'viewers' ? r.avgViewers ?? -1 : sort === 'subs' ? r.subs + r.gifted : r.follows;
    ranked.sort((a, b) => score(b) - score(a));
  }
  const rows = all ? ranked : ranked.slice(0, SHOW_STREAMS);
  const dash = (v: number | null | undefined) => (v === null || v === undefined ? '-' : num(v));

  return (
    <section className="home-block home-streams" aria-labelledby="home-streams-title">
      <div className="home-block-head">
        <div className="stream-sort">
          <h2 id="home-streams-title">{sort === 'recent' ? 'Recent streams' : 'Top streams'}</h2>
          {list && list.length > 1 && <Select<typeof sort> className="sm" label="Sort streams" value={sort} onChange={setSort}
            options={[{ value: 'recent', label: 'Newest first' }, { value: 'viewers', label: 'Avg. viewers' },
              { value: 'follows', label: 'New followers' }, { value: 'subs', label: 'New subs' }]} />}
        </div>
        <p>{!list ? <Skel w={160} h={11} /> : list.length ? `${num(list.length)} ${list.length === 1 ? 'stream' : 'streams'}, ${hours(liveMs)} live` : 'None in this range'}</p>
      </div>
      {review && stats && <Review rec={review} viewers={stats.viewers} onClose={() => setReview(null)} />}
      {!list ? (
        <div className="home-skel-rows">{[0, 1, 2, 3].map((i) => <Skel key={i} w="100%" h={20} />)}</div>
      ) : !list.length ? (
        <p className="home-empty">When you go live, each stream shows up here with its viewers, new followers and subs.</p>
      ) : (
        <>
          <div className="home-table-wrap">
            <table className="data-table home-table">
              <thead>
                <tr>
                  <th scope="col">Stream</th>
                  <th scope="col" className="n opt">Length</th>
                  <th scope="col" className="n">Avg viewers</th>
                  <th scope="col" className="n opt">Peak</th>
                  <th scope="col" className="n">Followers</th>
                  <th scope="col" className="n opt">Subs</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const start = new Date(r.startedAt);
                  return (
                    <tr key={r.startedAt} className={r === best ? 'best' : undefined}>
                      <th scope="row">
                        <button className="review-link" aria-label={`Review stream on ${mdy(start)} at ${clock(r.startedAt)}`} onClick={() => setReview(r)}>
                          <span className="home-when">{start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                          <span className="home-at">{clock(r.startedAt)}</span><Icon id="chevron" />
                        </button>
                        {r.endedAt === null && <span className="home-tag live">Live</span>}
                        {r === best && <span className="home-tag">Best</span>}
                      </th>
                      <td className="n opt">{length((r.endedAt ?? Date.now()) - r.startedAt)}</td>
                      <td className="n">{dash(r.avgViewers)}</td>
                      <td className="n opt">{dash(r.peakViewers)}</td>
                      <td className="n">{num(r.follows)}</td>
                      <td className="n opt">{num(r.subs + r.gifted)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {list.length > SHOW_STREAMS && (
            <button className="btn sm link home-more" type="button" aria-expanded={all} onClick={() => setAll(!all)}>
              <Icon id={all ? 'chevron-up' : 'chevron-down'} />{all ? 'Show fewer' : `Show all ${num(list.length)} streams`}
            </button>
          )}
        </>
      )}
    </section>
  );
}

/* --------------------------------------------------------------- people */

type Who = 'chatters' | 'bits' | 'gifts' | 'raids';
const WHO: { id: Who; label: string; empty: string; unit(n: number): string }[] = [
  { id: 'chatters', label: 'Chatters', empty: 'Nobody has chatted in this range yet.', unit: (n) => `${num(n)} ${n === 1 ? 'message' : 'messages'}` },
  { id: 'bits', label: 'Bits', empty: 'Nobody has cheered in this range yet.', unit: (n) => `${num(n)} ${n === 1 ? 'bit' : 'bits'}` },
  { id: 'gifts', label: 'Gifted subs', empty: 'Nobody has gifted subs in this range yet.', unit: (n) => `${num(n)} gifted` },
  { id: 'raids', label: 'Raids', empty: 'Nobody has raided in this range yet.', unit: (n) => `${num(n)} ${n === 1 ? 'raider' : 'raiders'}` },
];

function People({ stats }: { stats: Stats | null }) {
  const [who, setWho] = useState<Who>('chatters');
  const w = WHO.find((x) => x.id === who)!;
  const list: Ranked[] | null = stats ? { chatters: stats.topChatters, bits: stats.topCheerers, gifts: stats.topGifters, raids: stats.topRaiders }[who] : null;
  const t = stats?.totals;
  const blurb = !stats || !t ? null
    : t.chatters ? `${num(t.chatters)} ${t.chatters === 1 ? 'person' : 'people'} chatted, ${num(stats.newChatters)} for the first time`
      : 'No chat in this range yet';
  return (
    <section className="home-block home-people" aria-labelledby="home-people-title">
      <div className="home-block-head">
        <h2 id="home-people-title">Community</h2>
        <p>{blurb ?? <Skel w={200} h={11} />}</p>
      </div>
      <Seg<Who> small label="Who to show" options={WHO.map((x) => ({ id: x.id, label: x.label }))} value={who} onChange={setWho} />
      <Ranks list={list} empty={w.empty} unit={w.unit} n={5} />
    </section>
  );
}

/** A short ranked list: name, amount and a thin bar against the first. */
function Ranks({ list, empty, unit, n }: { list: Ranked[] | null; empty: string; unit(n: number): string; n: number }) {
  if (!list) return <div className="home-skel-rows">{Array.from({ length: n }, (_, i) => <Skel key={i} w="100%" h={20} />)}</div>;
  if (!list.length) return <p className="home-empty">{empty}</p>;
  const top = list[0].amount || 1;
  return (
    <ol className="home-ranks">
      {list.slice(0, n).map((r, i) => (
        <li key={r.name + i} className={i === 0 ? 'first' : undefined}>
          <span className="home-rank-name">{r.name}</span>
          <span className="home-rank-num">{unit(r.amount)}</span>
          <span className="home-rank-bar" aria-hidden="true"><i style={{ width: `${Math.max(2, (r.amount / top) * 100)}%` }} /></span>
        </li>
      ))}
    </ol>
  );
}

/* ----------------------------------------------------------------- heat */

/** Mondays first unless the browser's week starts on Sunday. */
function weekOrder(): number[] {
  let first = 1;
  try {
    const info = (new Intl.Locale(navigator.language) as Intl.Locale & { weekInfo?: { firstDay: number }; getWeekInfo?(): { firstDay: number } });
    const wi = info.getWeekInfo?.() ?? info.weekInfo;
    if (wi) first = wi.firstDay % 7;
  } catch { /* older browsers: Monday */ }
  return Array.from({ length: 7 }, (_, i) => (first + i) % 7);
}
const WEEKDAY = (d: number, style: 'short' | 'long') => new Date(2026, 0, 4 + d).toLocaleDateString(undefined, { weekday: style }); // Jan 4 2026 is a Sunday
const HOUR_NAME = (h: number) => new Date(2026, 0, 4, h).toLocaleTimeString(undefined, { hour: 'numeric' });

function Heat({ stats }: { stats: Stats | null }) {
  const order = useMemo(weekOrder, []);
  const grid = stats?.heatmap ?? null;
  let max = 0, peak: [number, number] | null = null;
  for (let d = 0; d < 7; d++) for (let h = 0; h < 24; h++) {
    const v = grid?.[d]?.[h] ?? 0;
    if (v > max) { max = v; peak = [d, h]; }
  }
  const level = (v: number) => (!v || !max ? 0 : Math.min(5, Math.ceil((v / max) * 5)));
  const blurb = !grid ? null : peak ? `Busiest on ${WEEKDAY(peak[0], 'long')}s around ${HOUR_NAME(peak[1])}` : 'No chat in this range yet';
  return (
    <section className="home-block home-heat" aria-labelledby="home-heat-title">
      <div className="home-block-head">
        <h2 id="home-heat-title">Chat activity</h2>
        <p>{blurb ?? <Skel w={200} h={11} />}</p>
      </div>
      {!grid ? <div className="home-heat-skel"><Skel w="100%" h={168} /></div> : !max ? (
        <p className="home-empty">Chat activity lands here by day and hour, so you can see when your community is around.</p>
      ) : (
        <div className="heat" role="img" aria-label={`Chat messages by weekday and hour. ${blurb}.`}>
          {order.map((d) => (
            <div className="heat-row" key={d}>
              <span className="heat-day">{WEEKDAY(d, 'short')}</span>
              {grid[d].map((v, h) => <i key={h} className={'heat-cell l' + level(v)} title={`${WEEKDAY(d, 'long')} ${HOUR_NAME(h)}: ${num(v)} ${v === 1 ? 'message' : 'messages'}`} />)}
            </div>
          ))}
          <div className="heat-row heat-hours" aria-hidden="true">
            <span className="heat-day" />
            {Array.from({ length: 24 }, (_, h) => <span key={h}>{h % 6 === 0 ? HOUR_NAME(h) : ''}</span>)}
          </div>
          <div className="heat-key" aria-hidden="true"><span>Fewer</span>{[1, 2, 3, 4, 5].map((l) => <i key={l} className={'heat-cell l' + l} />)}<span>More</span></div>
        </div>
      )}
    </section>
  );
}

function Commands({ stats }: { stats: Stats | null }) {
  const list = stats?.commands ?? null;
  return (
    <section className="home-block home-commands" aria-labelledby="home-commands-title">
      <div className="home-block-head">
        <h2 id="home-commands-title">Top commands</h2>
        <p>{!list ? <Skel w={140} h={11} /> : list.length ? 'What chat types most' : 'None used in this range'}</p>
      </div>
      <Ranks list={list} empty="Commands people use in chat show up here." unit={(n) => `${num(n)} ${n === 1 ? 'time' : 'times'}`} n={6} />
    </section>
  );
}

/* ------------------------------------------------------------ dates */

/** From and to dates for a custom range. */
function DatePop({ from, to, max, onApply }: { from: string; to: string; max: string; onApply(from: string, to: string): void }) {
  const [a, setA] = useState(from);
  const [b, setB] = useState(to);
  const okay = a && b && a <= b && b <= max && daysBetween(fromIso(a), fromIso(b)) < 3660;
  return (
    <form className="pop date-pop" onSubmit={(e) => { e.preventDefault(); if (okay) onApply(a, b); }}>
      <label className="field">From<input className="input" type="date" value={a} max={b || max} onChange={(e) => setA(e.target.value)} required /></label>
      <label className="field">To<input className="input" type="date" value={b} min={a} max={max} onChange={(e) => setB(e.target.value)} required /></label>
      <button className="btn primary" type="submit" disabled={!okay}>Show these dates</button>
    </form>
  );
}
