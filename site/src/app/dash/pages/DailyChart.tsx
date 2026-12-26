import { useLayoutEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { BarChart, useBarChart } from '@/components/charts/bar-chart';
import { labelStride } from '@/components/charts/xy/scale';
import { useElementWidth } from '@/components/charts/xy/use-width';
import './daily-chart.css';

const short = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const full = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const count = (n: number) => n.toLocaleString();

export function DailyChart<T extends { start: number }>({ label, days, previous, tz, read }: {
  label: string; days: T[]; previous?: T[]; tz: number; read: (day: T) => number;
}) {
  // The server buckets by a fixed offset. Local DST transitions shouldn't
  // duplicate or drop a date, even in reports spanning several years.
  const dates = days.map(d => d.start - tz * 60_000);
  const prior = previous?.map(d => d.start - tz * 60_000);
  const series = [{ id: 'current', name: 'This period', color: 'var(--brand-ink)', values: days.map(read) }];
  if (previous?.length === days.length) series.push({ id: 'prior', name: 'Previous period', color: 'var(--muted-foreground)', values: previous.map(read) });

  return (
    <BarChart label={label} categories={dates.map(full.format)} series={series} formatValue={count}
      labels={{ category: 'Date' }} className="daily-chart">
      <DailyPlot dates={dates} prior={prior} />
    </BarChart>
  );
}

function DailyPlot({ dates, prior }: { dates: number[]; prior?: number[] }) {
  const { label, domain, rows, hidden, toggle, visibleRows, formatTick } = useBarChart();
  const { ref, width } = useElementWidth<HTMLDivElement>();
  const [cursor, inspect] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const n = dates.length;
  const values = visibleRows[0].values;
  const best = useMemo(() => values.reduce<number>((i, v, j) => (v ?? 0) > (values[i] ?? 0) ? j : i, 0), [values]);
  const peak = values[best] ?? 0;
  const dateAt = (id: string, i: number) => id === 'prior' && prior ? prior[i] : dates[i];
  const percent = (v: number) => 100 * v / domain.max + '%';
  const step = Math.max(width / n, rows.length > 1 ? 8 : 6);
  const dayAt = (x: number) => Math.max(0, Math.min(n - 1, Math.floor(x / step)));
  const index = cursor ?? dayAt(offset + width - 1);
  const wide = step >= visibleRows.length * 65;
  const scrollable = step * n > width + 1;
  const axisDates = hidden.includes('current') && prior ? prior : dates;
  const labels = useMemo(() => {
    const showYear = n > 365;
    const stride = labelStride(n, n * step, showYear ? 112 : 72);
    const start = Math.floor(((n - 1) % stride) / 2);
    const padding = showYear ? 52 : 28;
    const ticks = [];
    for (let i = start; i < n; i += stride) {
      const left = Math.max(padding, Math.min(n * step - padding, (i + .5) * step));
      if (left - padding < offset || left + padding > offset + width) continue;
      ticks.push(<span key={i} className="daily-date" style={{ left }}>{(showYear ? full : short).format(axisDates[i])}</span>);
    }
    return ticks;
  }, [axisDates, step, n, offset, width]);

  // Keep daily values intact even for several years of history. Start at the
  // latest day, with the vertical scale fixed while the columns scroll.
  useLayoutEffect(() => {
    const plot = ref.current!;
    plot.scrollLeft = plot.scrollWidth;
    setOffset(plot.scrollLeft);
    inspect(null);
  }, [ref, width, n]);

  function go(i: number) {
    const day = Math.max(0, Math.min(n - 1, i));
    const plot = ref.current!;
    if (day * step < plot.scrollLeft) plot.scrollLeft = day * step;
    if ((day + 1) * step > plot.scrollLeft + width) plot.scrollLeft = (day + 1) * step - width;
    inspect(day);
  }

  // Scrubbing should only move the marker and readout, even on long reports.
  const bars = useMemo(() => dates.map((date, i) => (
    <div className="daily-bar" key={date} data-index={i}>
      {visibleRows.map(row => (
        <i key={row.id} className={'daily-' + row.id} style={{ height: percent(row.values[i] ?? 0) }}>
          {wide && <span>{(row.values[i] ?? 0) >= 10_000 ? formatTick(row.values[i]!) : count(row.values[i] ?? 0)}</span>}
        </i>
      ))}
    </div>
  )), [dates, visibleRows, domain.max, wide, formatTick]);

  return (
    <div className="daily-body" data-wide={wide}>
      <div className="daily-grid" aria-hidden>
        {domain.ticks.filter(Number.isInteger).map(tick => (
          <div key={tick} style={{ bottom: percent(tick) }}><span>{formatTick(tick)}</span></div>
        ))}
      </div>
      <div className="daily-scroll" ref={ref} role="slider" tabIndex={0} aria-label={label}
        aria-valuemin={1} aria-valuemax={n} aria-valuenow={index + 1}
        aria-valuetext={visibleRows.map(r => r.name + ', ' + full.format(dateAt(r.id, index)) + ', ' + count(r.values[index] ?? 0)).join('. ')}
        onScroll={e => setOffset(e.currentTarget.scrollLeft)}
        onFocus={e => { if (e.currentTarget.matches(':focus-visible')) go(index); }}
        onBlur={() => inspect(null)}
        onPointerLeave={e => { if (e.pointerType !== 'touch') inspect(null); }}
        onPointerCancel={() => inspect(null)}
        onKeyDown={e => {
          const keys: Record<string, number> = {
            ArrowLeft: index - 1, ArrowRight: index + 1, ArrowDown: index - 1, ArrowUp: index + 1,
            Home: 0, End: n - 1, PageDown: index - 7, PageUp: index + 7,
          };
          if (e.key === 'Escape') inspect(null);
          if (!Object.hasOwn(keys, e.key)) return;
          e.preventDefault();
          go(keys[e.key]);
        }}>
        <div className="daily-columns" style={{ width: step * n }} aria-hidden
          onPointerMove={e => {
            if (e.pointerType !== 'touch') inspect(dayAt(e.nativeEvent.offsetX));
          }}
          onClick={e => inspect(dayAt(e.nativeEvent.offsetX))}>
          {bars}
          {cursor != null && <div className="daily-cursor" style={{ left: cursor * step, width: step }} />}
          {labels}
        </div>
      </div>
      {scrollable && <div className="daily-pages">
        <button type="button" aria-label="Earlier days" disabled={offset < 1}
          onClick={() => ref.current?.scrollBy(-width, 0)}><ChevronLeft /></button>
        <span>{full.format(axisDates[dayAt(offset)])} – {full.format(axisDates[dayAt(offset + width - 1)])}</span>
        <button type="button" aria-label="Later days" disabled={offset + width >= n * step - 1}
          onClick={() => ref.current?.scrollBy(width, 0)}><ChevronRight /></button>
      </div>}
      <div className="daily-footer">
        {rows.length > 1 && <div className="daily-legend">
          {rows.map(row => (
            <button type="button" key={row.id} aria-pressed={!hidden.includes(row.id)}
              disabled={visibleRows.length === 1 && visibleRows[0] === row} onClick={() => toggle(row.id)}>
              <i className={'daily-' + row.id} />{row.name}
            </button>
          ))}
        </div>}
        <div className="daily-values" aria-hidden>
          {cursor === null ? peak > 0 && (
            <span>Peak <strong>{full.format(dateAt(visibleRows[0].id, best))}</strong> · <b>{count(peak)}</b></span>
          ) : visibleRows.map(row => (
            <span key={row.id}><i className={'daily-' + row.id} />{full.format(dateAt(row.id, cursor))}
              <strong>{count(row.values[cursor] ?? 0)}</strong>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
