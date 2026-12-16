import { memo, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { AvailabilityScheduler, type WeekAvailability } from '@/components/motion/availability-scheduler';
import { toMinutes, toValue, WEEKDAYS } from '@/components/motion/availability-scheduler/types';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { StatefulButton, type ButtonState } from '@/components/motion/button/stateful';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/motion/card';
import {
  Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger,
} from '@/components/motion/combobox';
import { Switch } from '@/components/motion/switch';
import { channelAddress, Problem } from '@/app/api';
import { StreamAgenda } from '@/app/schedule/StreamAgenda';
import { localZone, overlap, zoneName, type Slot, type WeeklySchedule } from '@/app/schedule/times';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { useView } from '../kit';
import { Loading, Page } from '../page';

interface SavedSchedule extends WeeklySchedule {
  revision: number;
  published: boolean;
}

function makeWeek(slots: Slot[]) {
  const week = {} as WeekAvailability;
  WEEKDAYS.forEach(({ key }, day) => {
    const ranges = slots.filter(s => s.day === day).map(s => ({
      id: key + '-' + s.start, start: toValue(s.start), end: toValue(s.end),
    }));
    week[key] = { enabled: ranges.length > 0, ranges };
  });
  return week;
}

function entries(week: WeekAvailability): Slot[] {
  return WEEKDAYS.flatMap(({ key }, day) => week[key].enabled
    ? week[key].ranges.map(r => ({ day, start: toMinutes(r.start), end: toMinutes(r.end) }))
    : []).sort((a, b) => a.day - b.day || a.start - b.start);
}

const TimeZone = memo(function TimeZone({ zone, select }: { zone: string; select: (value: string) => void }) {
  const zones = useMemo(() => {
    const names = Intl.supportedValuesOf?.('timeZone') ?? [];
    return [...new Set([localZone(), 'UTC', ...names, zone])];
  }, [zone]);
  return <Combobox value={zone} onValueChange={select}>
    <ComboboxTrigger>
      <ComboboxInput aria-label="Stream time zone" placeholder="Search for a city" spellCheck={false} />
    </ComboboxTrigger>
    <ComboboxContent className="bg-card">
      <ComboboxList ariaLabel="Stream time zone">
        {zones.map(value => <ComboboxItem key={value} value={value} textValue={zoneName(value)}
          keywords={[value, zoneName(value)]}>{zoneName(value)}</ComboboxItem>)}
        <ComboboxEmpty>No matching time zone. Try another nearby city.</ComboboxEmpty>
      </ComboboxList>
    </ComboboxContent>
  </Combobox>;
});

export function Schedule() {
  const { can, channel } = useChannel();
  if (!can.own) return <Page title="Schedule"><Notice>Only {channel.name} can edit the stream schedule.</Notice></Page>;
  return <OwnerSchedule key={channel.key}/>;
}

function OwnerSchedule() {
  const { channel } = useChannel();
  const view = useView<SavedSchedule>('schedule');
  const address = channelAddress(channel);
  // Keep the loading indicator centered while both the module and the
  // owner's schedule arrive. Mount the heading and editor together.
  return <Loading data={view.view} error={view.error} retry={view.reload}>
    {saved => <Page title="Schedule" lead="Set your weekly stream times. Viewers see upcoming streams in their local time."
      actions={saved.published && address && <ButtonLink variant="secondary" href={'/' + address + '/schedule'}
        target="_blank" rel="noreferrer">View schedule <ArrowUpRight size={16}/></ButtonLink>}>
      <Editor initial={saved} update={view.set} />
    </Page>}
  </Loading>;
}

function Editor({ initial, update }: { initial: SavedSchedule; update: (s: SavedSchedule) => void }) {
  const { api } = useChannel();
  const [week, setWeek] = useState(() => makeWeek(initial.slots));
  const [timeZone, setZone] = useState(() => initial.timeZone || localZone());
  const [published, setPublished] = useState(initial.published);
  const [state, setState] = useState<ButtonState>('idle');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const draft = useMemo(() => ({ timeZone, slots: entries(week) }), [timeZone, week]);
  const empty = !draft.slots.length;
  const changed = published !== initial.published || timeZone !== (initial.timeZone || localZone())
    || JSON.stringify(initial.slots) !== JSON.stringify(draft.slots);
  const collision = overlap(draft.slots);
  const problem = collision !== undefined ? 'Times overlap on ' + WEEKDAYS[collision].label + '. Check streams that cross midnight.'
    : published && empty ? 'Add a stream or turn off public visibility before saving.' : '';
  const busy = state === 'loading';
  useEffect(() => {
    if (!changed) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changed]);
  useEffect(() => {
    if (state !== 'success') return;
    const timer = setTimeout(() => setState('idle'), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  function restore(schedule: SavedSchedule) {
    setWeek(makeWeek(schedule.slots));
    setZone(schedule.timeZone || localZone());
    setPublished(schedule.published);
    setError('');
    setState('idle');
    setConflict(false);
  }
  async function commit(reload = false) {
    if (busy || (!reload && (conflict || problem || !changed))) return;
    setState('loading');
    setError('');
    try {
      const saved = reload
        ? await api.get<SavedSchedule>('schedule')
        : await api.post<SavedSchedule>('schedule', { ...draft, published, revision: initial.revision });
      restore(saved);
      update(saved);
      if (!reload) setState('success');
    } catch (e) {
      if (e instanceof Problem && e.status === 409) setConflict(true);
      setError((e as Error).message);
      setState('error');
    }
  }
  const action = published ? initial.published ? 'Save changes' : 'Publish schedule'
    : initial.published ? 'Hide schedule' : 'Save privately';
  return <div className="@container">
    <div className="grid items-start gap-5 @min-[940px]:grid-cols-[minmax(0,1fr)_316px]">
      <Card className="min-w-0 gap-3 bg-card">
        <CardHeader className="max-sm:px-4">
          <CardTitle as="h2">Weekly streams</CardTitle>
            <CardDescription>{empty ? 'Turn on a day to add your first stream. Copy its hours to other days or add another time with the plus button.' : 'Select an earlier end time for an overnight stream. Use the copy icon to repeat hours on other days.'}</CardDescription>
        </CardHeader>
        <CardContent className="min-w-0 max-sm:px-4">
          <fieldset disabled={busy} inert={busy} className="min-w-0">
            <legend className="sr-only">Weekly streams</legend>
            <AvailabilityScheduler className="max-w-none" value={week} onChange={setWeek} step={15} maxRanges={4} overnight
              labels={{ unavailable: 'Off', toggleDay: 'Stream on {day}', addTime: 'Add stream', addRange: 'Add stream on {day}', remove: 'Remove stream' }} />
          </fieldset>
          {problem && <Notice tone="error">{problem}</Notice>}
        </CardContent>
      </Card>
      <div className="grid min-w-0 gap-5">
        <Card className="min-w-0 bg-card" size="compact">
          <CardHeader>
            <CardTitle as="h2">Time zone</CardTitle>
            <CardDescription>Weekly hours stay with this time zone when clocks change.</CardDescription>
          </CardHeader>
          <CardContent className="relative z-10 min-w-0" inert={busy}>
            <TimeZone zone={timeZone} select={setZone}/>
          </CardContent>
          <CardHeader>
            <CardTitle>Show on channel</CardTitle>
            <CardDescription>{published ? 'Anyone can see the times and time zone once published.'
              : initial.published ? 'Save to hide the schedule from viewers and keep your hours.'
              : 'Only you can see a private schedule.'}</CardDescription>
            <CardAction>
              <Switch checked={published} disabled={busy} onCheckedChange={setPublished} ariaLabel="Show schedule on channel"/>
            </CardAction>
          </CardHeader>
          {error && <CardContent><Notice tone="error">{error}</Notice></CardContent>}
          <CardFooter className="flex-wrap">
            {conflict ? <Button onClick={() => void commit(true)} disabled={busy}>Discard edits and reload</Button> : <>
              <StatefulButton disabled={!changed || !!problem} state={state === 'success' && changed ? 'idle' : state} onClick={() => void commit()}
                loadingText="Saving" successText={initial.published ? 'Published' : 'Saved privately'}>{action}</StatefulButton>
              {changed && <Button variant="ghost" onClick={() => restore(initial)} disabled={busy}>Discard</Button>}
            </>}
          </CardFooter>
        </Card>
        {!empty && !problem && <StreamAgenda schedule={draft}/>}
      </div>
    </div>
  </div>;
}
