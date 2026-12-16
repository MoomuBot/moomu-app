import { useMemo } from 'react';
import { ReturnsCalendar, type ActivityRow } from '@/components/charts/returns-calendar';
import { PriceTargetFan, type PriceTarget } from '@/components/charts/price-target-fan';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/motion/card';
import { cn } from '@/lib/utils';

type Day = { date: Date; count: number };
const DAY = 86_400_000;
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const YEAR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const fullDay = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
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

export function ActivityInsights<T extends { start: number }>({
  series, tz, allTime, metric,
}: {
  series: T[]; tz: number; allTime: boolean;
  metric: { label: string; read: (d: T) => number };
}) {
  const { board, projection } = useMemo(() => {
    // The API groups all days using the offset it received. Using the same
    // offset for every label prevents a DST boundary from merging two dates.
    const days = series.map(d => ({ date: new Date(d.start - tz * 60_000), count: metric.read(d) }));
    return { board: calendar(days), projection: project(days, allTime) };
  }, [series, tz, allTime, metric]);
  if (!board.peak) return null;
  const messages = metric.label === 'Chat messages';
  const unit = messages ? 'messages' : metric.label.toLowerCase();
  const title = messages ? 'Chat activity' : metric.label;
  const period = board.monthly ? 'month' : 'day';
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
              className="mx-auto w-full max-w-2xl"/>
          </CardContent>
          <CardFooter className="justify-end gap-1.5 text-xs tabular-nums text-muted-foreground">
            <span>0</span>
            {[0, 20, 35, 50, 65].map(level => (
              <span aria-hidden key={level} className="size-3 rounded-[3px]" style={{
                background: level ? `color-mix(in srgb,var(--primary) ${level}%,transparent)` : 'var(--muted)',
              }}/>
            ))}
            <span>{board.peak.toLocaleString()}</span>
          </CardFooter>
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
