import { useMemo } from 'react';
import { ReturnsCalendar, ReturnsCalendarGrid, ReturnsCalendarTooltip, useReturnsCalendar, type ActivityRow } from '@/components/charts/returns-calendar';
import { PriceTargetFan, type PriceTarget } from '@/components/charts/price-target-fan';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/motion/card';
import { cn } from '@/lib/utils';

type Day = { date: Date; count: number };
const DAY = 86_400_000;
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const YEAR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const fullDay = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const iso = (date: Date) => date.toISOString().slice(0, 10);
const sum = (values: number[]) => values.reduce((total, n) => total + n, 0);

function calendar(days: Day[]) {
  // Long reports keep the original year-by-month grid. For short ranges,
  // weeks expose which stream days generated the activity.
  const monthly = days.length > 90;
  const columns = monthly ? YEAR : WEEK;
  const groups = new Map<number, ActivityRow>();
  let peak = 0;
  for (const { date, count } of days) {
    const column = monthly ? date.getUTCMonth() : (date.getUTCDay() + 6) % 7;
    const key = monthly ? date.getUTCFullYear() : date.getTime() - column * DAY;
    let row = groups.get(key);
    if (!row) {
      row = {
        label: monthly ? String(key) : monthDay.format(key),
        counts: Array(columns.length).fill(0),
        periods: Array(columns.length).fill(null),
      };
      groups.set(key, row);
    }
    row.periods[column] ??= monthly ? YEAR[column] + ' ' + key : fullDay.format(date);
    row.counts[column] += count;
    peak = Math.max(peak, row.counts[column]);
  }
  return { rows: Array.from(groups.values()), columns, monthly, peak };
}

function project(days: Day[], allTime: boolean) {
  // Never use an unfinished day to estimate the pace. Include quiet days.
  const complete = days.slice(allTime ? -31 : 0, -1);
  const counts = complete.map(day => day.count);
  if (complete.length < 6 || counts.filter(n => n > 0).length < 2) return null;

  let current = 0;
  const history = complete.map(({ date, count }) => {
    current += count;
    return { date: iso(date), price: current };
  });
  const horizon = complete.length < 14 ? 7 : 30;
  const ordered = [...counts].sort((a, b) => a - b);
  const half = Math.floor(ordered.length / 2);
  const scenario = (key: string, sample: number[]): PriceTarget => {
    const rate = sum(sample) / sample.length;
    return { key, rate, price: current + Math.round(rate * horizon) };
  };
  const targets: [PriceTarget, PriceTarget, PriceTarget] = [
    scenario('Busier days', ordered.slice(-half)),
    scenario('Same pace', counts),
    scenario('Quieter days', ordered.slice(0, half)),
  ];
  const dates = {
    start: monthDay.format(complete[0].date),
    mid: monthDay.format(complete[Math.floor(complete.length / 2)].date),
    horizon: monthDay.format(complete.at(-1)!.date.getTime() + horizon * DAY),
  };
  return { horizon, history, current, targets, dates };
}

// Use the calendar's own span, including reverse selections, row totals and
// hover previews. Null cells around a partial week/month aren't quiet days.
function MessageSummary({ monthly }: { monthly: boolean }) {
  const { rows, width, span, rowSpan, clear } = useReturnsCalendar();
  const first = span?.lo ?? (rowSpan ? rowSpan.lo * width : 0);
  const last = span?.hi ?? ((rowSpan ? rowSpan.hi + 1 : rows.length) * width - 1);
  const cells = rows.flatMap(row => row.periods.map((label, column) => ({ label, column, count: row.counts[column] })))
    .slice(first, last + 1).filter(cell => cell.label);
  if (!cells.length) return null;
  const total = sum(cells.map(c => c.count));
  const best = cells.reduce((a, b) => a.count >= b.count ? a : b);
  const unit = monthly ? 'month' : 'day';
  const selected = !!(span || rowSpan);
  // A 90-day grid has room to compare like weekdays. Include quiet days
  // in each average, but distinguish them from dates outside the selection.
  const weekdays = !monthly && rows.length > 6 ? WEEK.map((day, column) => {
    const counts = cells.filter(c => c.column === column).map(c => c.count);
    return { day, mean: counts.length ? sum(counts) / counts.length : null };
  }) : [];
  const peak = Math.max(1, ...weekdays.map(w => w.mean ?? 0));
  return (
    <section aria-label="Message summary" className="min-w-0 space-y-3 text-sm tabular-nums">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h3 className="font-semibold">{selected ? 'Selection' : 'Full range'} · {cells.length} {unit}{cells.length !== 1 && 's'}</h3>
        {selected && <button type="button" className="font-medium text-brand-ink hover:underline" onClick={clear}>Clear selection</button>}
      </div>
      <dl className="space-y-2">
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted-foreground">Messages</dt><dd className="font-semibold">{total.toLocaleString()}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted-foreground">Average per {unit}</dt>
          <dd>{(total / cells.length).toLocaleString(undefined, { maximumFractionDigits: 1 })}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted-foreground">Busiest {unit}</dt>
          <dd className="text-right">{best.count ? <>{best.label} · <strong className="font-semibold text-brand-ink">{best.count.toLocaleString()}</strong></> : 'No messages'}</dd>
        </div>
      </dl>
      {!!weekdays.length && <div className="space-y-3 pt-5">
        <h3 className="font-semibold">Average messages by weekday</h3>
        {weekdays.map(({ day, mean }) => (
          <div key={day} className="flex items-center gap-3">
            <span className="w-8 text-muted-foreground">{day}</span>
            <div aria-hidden className="h-2 flex-1 overflow-hidden rounded-sm bg-muted">
              <div className="h-full rounded-sm bg-brand-ink/80" style={{ width: ((mean ?? 0) / peak * 100) + '%' }} />
            </div>
            <span className="min-w-14 text-right">{mean === null ? '–' : mean.toLocaleString(undefined, { maximumFractionDigits: 1 })}</span>
          </div>
        ))}
      </div>}
    </section>
  );
}

export function ActivityInsights<T extends { start: number }>({
  series, tz, allTime, metric,
}: {
  series: T[]; tz: number; allTime: boolean;
  metric: { label: string; read: (d: T) => number };
}) {
  const messages = metric.label === 'Chat messages';
  const { board, projection } = useMemo(() => {
    // The API groups all days using the offset it received. Using the same
    // offset for every label prevents a DST boundary from merging two dates.
    const days = series.map(d => ({ date: new Date(d.start - tz * 60_000), count: metric.read(d) }));
    return { board: calendar(days), projection: messages ? null : project(days, allTime) };
  }, [series, tz, allTime, metric, messages]);
  if (!board.peak) return null;
  const unit = messages ? 'messages' : metric.label.toLowerCase();
  const title = messages ? 'Chat activity' : metric.label;
  const period = board.monthly ? 'month' : 'day';
  const scale = <div className="flex items-center justify-end gap-1.5 text-xs tabular-nums text-muted-foreground">
    <span>0</span>
    {[0, 20, 35, 50, 65].map(level => (
      <span aria-hidden key={level} className="size-3 rounded-[3px]" style={{
        background: level ? `color-mix(in srgb,var(--activity-fill) ${level}%,transparent)` : 'var(--muted)',
      }}/>
    ))}
    <span>{board.peak.toLocaleString()}</span>
  </div>;
  return (
    <div className="@container">
      <div className={cn('grid min-w-0 gap-4', projection && '@min-[49rem]:grid-cols-2')}>
        <Card variant="muted" className="min-w-0 gap-5 bg-card">
          <CardHeader>
            <CardTitle as="h2">{title}</CardTitle>
            <CardDescription>Each cell shows {unit} per {period}. Select two {period}s to total the range.</CardDescription>
          </CardHeader>
          <CardContent className="my-auto min-w-0">
            <ReturnsCalendar rows={board.rows} columns={board.columns} labels={{ unit, cell: '{period}, {value} ' + unit, row: '{period}, {value} ' + unit + ' in total' }}
              className={messages ? 'grid w-full items-center gap-6 @min-[52rem]:grid-cols-[minmax(0,1fr)_20rem] @min-[52rem]:gap-10' : 'mx-auto w-full max-w-2xl'}>
              {messages ? <>
                <div className="min-w-0 space-y-3">
                  <ReturnsCalendarGrid><ReturnsCalendarTooltip /></ReturnsCalendarGrid>
                  {scale}
                </div>
                <MessageSummary monthly={board.monthly} />
              </> : undefined}
            </ReturnsCalendar>
          </CardContent>
          {!messages && <CardFooter className="justify-end">{scale}</CardFooter>}
        </Card>

        {projection && (
          <Card variant="muted" className="min-w-0 gap-5 bg-card">
            <CardHeader>
              <CardTitle as="h2">{metric.label} · next {projection.horizon} days</CardTitle>
              <CardDescription>Projected growth at the average daily pace of the last {projection.history.length} complete days.</CardDescription>
            </CardHeader>
            <CardContent className="my-auto min-w-0">
              <PriceTargetFan label={metric.label + ' projection'} history={projection.history} current={projection.current}
                dates={projection.dates} targets={projection.targets} className="mx-auto w-full max-w-xl"/>
            </CardContent>
            <CardFooter className="text-xs leading-5 text-muted-foreground">
              {projection.targets[0].price !== projection.targets[2].price
                ? 'The solid line tracks the running total. The outer paths use the averages for the busier and quieter halves of those days.'
                : 'The chart adds the projected activity to the running total through yesterday.'}
            </CardFooter>
          </Card>
        )}
      </div>
    </div>
  );
}
