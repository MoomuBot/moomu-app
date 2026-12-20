import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/motion/button/base';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/motion/card';
import { localZone, weeklyPattern, zoneName, type WeeklySchedule } from './times';

export type { WeeklySchedule };

export function StreamAgenda({ schedule }: { schedule: WeeklySchedule }) {
  const [now, setNow] = useState(Date.now);
  const [creatorTime, showCreatorTime] = useState(false);
  useEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  const userZone = localZone();
  const timeZone = creatorTime ? schedule.timeZone : userZone;
  const week = useMemo(() => {
    try { return weeklyPattern(schedule, now, timeZone); }
    catch { return null; } // Some older browsers lack newer IANA zones.
  }, [schedule, now, timeZone]);
  if (!week) return <p>Unable to read this schedule's time zone on this device.</p>;
  const events = (schedule.events ?? []).filter(event => event.startsAt > now).sort((a, b) => a.startsAt - b.startsAt);
  if (!week.length && !events.length) return <p>There are no upcoming events.</p>;
  const day = new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'long' });
  const time = new Intl.DateTimeFormat(undefined, { timeZone, hour: 'numeric', minute: '2-digit' });
  const date = new Intl.DateTimeFormat(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' });
  return <Card className="min-w-0 gap-4 border-transparent bg-card">
    <CardHeader className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <CardTitle as="h2">Stream schedule</CardTitle>
        <CardDescription className="mt-1">
          {creatorTime ? 'Channel time' : 'Your local time'} · {zoneName(timeZone)}
        </CardDescription>
      </div>
      {userZone !== schedule.timeZone &&
        <Button size="sm" variant="secondary" onClick={() => showCreatorTime(!creatorTime)}>
          {creatorTime ? 'Show my time' : 'Show channel time'}
        </Button>}
    </CardHeader>
    {!!events.length && <CardContent>
      <h3 className="mb-1 text-sm font-medium text-muted-foreground">Upcoming events</h3>
      <ol className="divide-y divide-border">
        {events.map(({ title, startsAt }, i) => (
          <li key={startsAt + '-' + i} className="flex flex-wrap items-baseline gap-x-8 gap-y-1 py-3 last:pb-0">
            <span className="min-w-36 max-w-full font-medium [overflow-wrap:anywhere]">{title}</span>
            <time className="tabular-nums text-muted-foreground" dateTime={new Date(startsAt).toISOString()}>{date.format(startsAt)}</time>
          </li>
        ))}
      </ol>
    </CardContent>}
    {!!week.length && <CardContent>
      <h3 className="mb-1 text-sm font-medium text-muted-foreground">Weekly schedule</h3>
      <ol className="divide-y divide-border">
        {week.map(streams => {
          const label = day.format(streams[0].start);
          return <li key={label} className="flex flex-wrap items-baseline gap-x-8 gap-y-1 py-3 last:pb-0">
            <span className="min-w-36 font-medium">{label}</span>
            <div className="grid gap-1 tabular-nums text-muted-foreground">
              {streams.map(({ start, end, startOnly, around }, i) => (
                <span key={start + '-' + i}>{around && 'Around '}{time.format(start)}
                  {!startOnly && <>{' – '}{day.format(end) !== label && day.format(end) + ' '}{time.format(end)}</>}
                </span>
              ))}
            </div>
          </li>;
        })}
      </ol>
    </CardContent>}
  </Card>;
}
