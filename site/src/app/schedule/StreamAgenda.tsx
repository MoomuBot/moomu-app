import { useEffect, useMemo, useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/motion/card';
import { Tooltip } from '@/components/motion/tooltip';
import { localZone, upcoming, zoneName, type StreamTime, type WeeklySchedule } from './times';

export type { WeeklySchedule };
interface ChannelLink { name: string; url: string }

// A single occurrence so a downloaded reminder never invents future streams.
function downloadReminder(channel: ChannelLink, stream: StreamTime) {
  const stamp = (utc: number) => new Date(utc).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const title = channel.name.replace(/[\r\n]/g, ' ').replace(/[\\;,]/g, '\\$&');
  const contents = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Moomu//Stream schedule//EN',
    'BEGIN:VEVENT', 'UID:' + channel.url.slice(1) + '-' + stamp(stream.start) + '@moomu.live',
    'DTSTAMP:' + stamp(Date.now()), 'DTSTART:' + stamp(stream.start), ...(stream.startOnly ? [] : ['DTEND:' + stamp(stream.end)]),
    'SUMMARY:' + title + ' stream' + (stream.around ? ' (approximate start)' : ''), 'URL:' + location.origin + channel.url,
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([contents], { type: 'text/calendar;charset=utf-8' }));
  link.download = 'stream-' + stamp(stream.start) + '.ics';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

export function StreamAgenda({ schedule, channel }: { schedule: WeeklySchedule; channel?: ChannelLink }) {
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
  const streams = useMemo(() => {
    try { return upcoming(schedule, now); }
    catch { return null; } // Some older browsers lack newer IANA zones.
  }, [schedule, now]);
  if (!streams?.length) return streams ? null : <p>Unable to read this schedule’s time zone on this device.</p>;
  const userZone = localZone();
  const timeZone = creatorTime || !channel ? schedule.timeZone : userZone;
  const date = new Intl.DateTimeFormat(undefined, { timeZone, weekday: 'short', month: 'short', day: 'numeric' });
  const time = new Intl.DateTimeFormat(undefined, { timeZone, hour: 'numeric', minute: '2-digit' });
  const preview = !channel;
  return <Card className="min-w-0 gap-3 bg-card" size={preview ? 'compact' : 'default'}>
    <CardHeader className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <CardTitle as="h2">{preview ? 'Coming up' : 'Stream schedule'}</CardTitle>
        <CardDescription className="mt-1">
          {preview ? 'Preview' : creatorTime ? 'Channel time' : 'Your local time'} · {zoneName(timeZone)}
        </CardDescription>
      </div>
      {channel && userZone !== schedule.timeZone &&
        <Button size="sm" variant="secondary" onClick={() => showCreatorTime(!creatorTime)}>
          {creatorTime ? 'Show my time' : 'Show channel time'}
        </Button>}
    </CardHeader>
    <CardContent>
      <ol className="divide-y divide-border">
        {(preview ? streams.slice(0, 4) : streams).map(({ start, end, startOnly, around }) => {
          const label = date.format(start);
          const nextDay = date.format(end) !== label;
          return <li key={start + '-' + end} className="flex items-center gap-2 py-3 last:pb-0">
            <div className={preview ? 'grid gap-1' : 'flex min-w-0 flex-1 flex-wrap items-baseline gap-x-8 gap-y-1'}>
              <span className="min-w-36 font-medium">{label}</span>
              <span className="tabular-nums text-muted-foreground">
                {around && 'Around '}<time dateTime={new Date(start).toISOString()}>{time.format(start)}</time>
                {!startOnly && <>{' – '}
                <time dateTime={new Date(end).toISOString()}>{nextDay && date.format(end) + ', '}{time.format(end)}</time></>}
              </span>
            </div>
            {channel && <Tooltip content="Download calendar event">
              <Button variant="ghost" size="icon" className="size-10 shrink-0"
                aria-label={'Add ' + label + ' at ' + time.format(start) + ' to calendar'}
                onClick={() => downloadReminder(channel, { start, end, startOnly, around })}><CalendarPlus size={17}/></Button>
            </Tooltip>}
          </li>;
        })}
      </ol>
    </CardContent>
  </Card>;
}
