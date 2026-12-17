import { useUnsavedChanges } from '../unsaved';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type Ref } from 'react';
import { ArrowUpRight, Plus, X } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import type { ButtonState } from '@/components/motion/button/stateful';
import { Card } from '@/components/motion/card';
import { Checkbox } from '@/components/motion/checkbox';
import {
  Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList, ComboboxTrigger,
} from '@/components/motion/combobox';
import { channelAddress, Problem } from '@/app/api';
import { DAYS, daysName, findClash, newRepeat, toRepeats, toSlots, type Repeat } from '@/app/schedule/repeats';
import { EndTime, StartTime, timeName } from '@/app/schedule/TimeField';
import { localZone, zoneName, type WeeklySchedule } from '@/app/schedule/times';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { Setting, Settings, ToggleSetting, useView } from '../kit';
import { Loading, Page } from '../page';
import { RequestSave } from './requestDraft';
import './schedule.css';

interface SavedSchedule extends WeeklySchedule {
  revision: number;
  published: boolean;
}

const EVERY_DAY = DAYS.map((_, day) => day);

const TimeZone = memo(function TimeZone({ zone, select }: { zone: string; select: (value: string) => void }) {
  // There are hundreds of zones. Load them just before the list opens to keep the page quick.
  const [visited, setVisited] = useState(false);
  const zones = useMemo(() => visited
    ? [...new Set([localZone(), 'UTC', ...Intl.supportedValuesOf?.('timeZone') ?? [], zone])]
    : [zone], [visited, zone]);
  return <div className="w-72" onPointerEnter={() => setVisited(true)}>
    <Combobox value={zone} onValueChange={select} onOpenChange={() => setVisited(true)}
      filter={(value, query) => zoneName(value).toLowerCase().includes(query.trim().toLowerCase())}>
      <ComboboxTrigger>
        <ComboboxInput aria-label="Stream time zone" placeholder="Search for a city" spellCheck={false} />
      </ComboboxTrigger>
      <ComboboxContent>
        <ComboboxList key={String(visited)} ariaLabel="Stream time zone">
          {zones.map(value => <ComboboxItem key={value} value={value} textValue={zoneName(value)}>{zoneName(value)}</ComboboxItem>)}
          <ComboboxEmpty>No matching time zone. Try another nearby city.</ComboboxEmpty>
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  </div>;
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
      <Editor saved={saved} run={view.run} />
    </Page>}
  </Loading>;
}

function Editor({ saved, run }: { saved: SavedSchedule; run: (request: Promise<SavedSchedule>) => Promise<boolean> }) {
  const { api } = useChannel();
  const [rows, setRows] = useState(() => toRepeats(saved.slots));
  const [timeZone, setZone] = useState(saved.timeZone || localZone());
  const [published, setPublished] = useState(saved.published);
  const [state, setState] = useState<ButtonState>('idle');
  const [conflict, setConflict] = useState(false);
  const [moves, setMoves] = useState(0);
  const addButton = useRef<HTMLButtonElement>(null);
  const blankDays = useRef<HTMLDivElement>(null);
  // After adding or removing a time, carry on from the empty row or the button below it.
  useEffect(() => {
    if (moves) (blankDays.current?.querySelector('button') ?? addButton.current)?.focus();
  }, [moves]);

  const draft = useMemo(() => ({ timeZone, published, slots: toSlots(rows) }), [timeZone, published, rows]);
  const dirty = published !== saved.published || timeZone !== (saved.timeZone || localZone())
    || JSON.stringify(draft.slots) !== JSON.stringify(saved.slots);
  useUnsavedChanges(dirty);
  useEffect(() => setState(old => old === 'loading' ? old : 'idle'), [draft]);
  const clash = useMemo(() => findClash(rows), [rows]);
  const blank = rows.find(row => !row.days.length);
  const blocked = conflict ? 'Changed in another tab. Discard your edits to load the latest.'
    : clash ? clash.message
    : blank && rows.length > 1 ? `Choose days for the ${timeName(blank.start)} stream.`
    : published && blank ? 'Choose a day to show your schedule.' : '';

  const change = useCallback((id: number, patch: Partial<Repeat>) =>
    setRows(old => old.map(row => row.id === id ? { ...row, ...patch } : row)), []);
  const remove = useCallback((id: number) => {
    setRows(old => old.length > 1 ? old.filter(row => row.id !== id) : [newRepeat()]);
    setMoves(n => n + 1);
  }, []);
  function add() {
    setRows([...rows, newRepeat(rows.at(-1))]);
    setMoves(n => n + 1);
  }

  async function save() {
    setState('loading');
    const request = api.post<SavedSchedule>('schedule', { ...draft, revision: saved.revision });
    request.catch(e => setConflict(e instanceof Problem && e.status === 409));
    setState(await run(request) ? 'success' : 'error');
  }
  async function discard() {
    let latest = saved;
    if (conflict) {
      const request = api.get<SavedSchedule>('schedule');
      if (!await run(request)) return;
      latest = await request;
    }
    setRows(toRepeats(latest.slots));
    setZone(latest.timeZone || localZone());
    setPublished(latest.published);
    setConflict(false);
    setState('idle');
  }

  return <>
    <Card className="isolate gap-0 py-0">
      <div className="stream-times">
        {rows.map(row => <StreamTime key={row.id} row={row} change={change} daysRef={row === blank ? blankDays : undefined}
          clashes={clash ? EVERY_DAY.filter(day => clash.on(row.id, day)).join() : ''}
          remove={rows.length > 1 || row.days.length ? remove : undefined}/>)}
        <div>
          <Button ref={addButton} variant="ghost" className="-ml-3.5" disabled={!!blank} onClick={add}>
            <Plus size={16}/>Add another time</Button>
        </div>
      </div>
    </Card>
    <Settings className="isolate">
      <Setting title="Time zone" desc="Weekly hours stay with this time zone when clocks change.">
        <TimeZone zone={timeZone} select={setZone}/>
      </Setting>
      <ToggleSetting title="Show on your channel" on={published} onChange={setPublished}
        desc={published ? 'Anyone can see your stream times and time zone.' : 'Only you can see your schedule.'}/>
    </Settings>
    <RequestSave dirty={dirty} state={conflict ? 'idle' : state} discard={() => void discard()} save={save} blocked={blocked}/>
  </>;
}

const StreamTime = memo(function StreamTime({ row, daysRef, clashes, change, remove }: {
  row: Repeat; daysRef?: Ref<HTMLDivElement>; clashes: string; change: (id: number, patch: Partial<Repeat>) => void; remove?: (id: number) => void;
}) {
  const { id, days, start, end, around } = row;
  const name = daysName(days);
  const all = days.length === DAYS.length;
  return <div role="group" aria-label={(name || 'New stream') + ' at ' + timeName(start)} className="stream-time">
    <p className={name ? undefined : 'text-muted-foreground'}>{name || 'Choose days'}</p>
    <div ref={daysRef} role="group" aria-label="Days" className="stream-days">
      {DAYS.map((day, i) => <Button key={day} variant="plain" aria-label={day} aria-pressed={days.includes(i)}
        data-clash={clashes.includes(String(i))}
        onClick={() => change(id, { days: days.includes(i) ? days.filter(d => d !== i) : [...days, i] })}>{day.slice(0, 3)}</Button>)}
    </div>
    <Button variant="ghost" size="sm" className="stream-all text-muted-foreground" onClick={() => change(id, { days: all ? [] : EVERY_DAY })}>
      {all ? 'Clear' : 'Select all'}</Button>
    <div className="stream-hours">
      <Checkbox label="Around" checked={around} onCheckedChange={next => change(id, { around: next })}/>
      <div>
        <StartTime value={start} onChange={next => change(id, {
          start: next, end: end === null ? null : (next + end - start + 1440) % 1440,
        })}/>
        <span aria-hidden className="text-muted-foreground">–</span>
        <EndTime start={start} value={end} onChange={next => change(id, { end: next })}/>
      </div>
    </div>
    {remove && <Button variant="ghost" size="icon" className="stream-remove text-muted-foreground"
      aria-label={`Remove ${name || 'new stream'} at ${timeName(start)}`} onClick={() => remove(id)}><X size={16}/></Button>}
  </div>;
});
