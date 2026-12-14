// One alert or overlay, full window: the canvas on the left playing it, and
// everything about it on the right. Changes save as they're made.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Maximize, Plus, RotateCcw, Undo2, Upload, X } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { RangeSlider } from '@/components/motion/range-slider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/motion/select';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { A, go } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { BrowserSteps, Choice } from '../kit';
import { ago } from '../format';
import { CodeEditor } from './CodeEditor';
import { useLinkFor, useOverlays } from './data';
import { Fields } from './Fields';
import { ImportDialog } from './ImportDialog';
import { type Media, MediaPick, useMedia } from './Media';
import {
  type Code, codeBytes, codeOf, EVENTS, type EventSetting, freeName, isAlert, isMoomus, MAX_CODE_BYTES, MAX_ITEMS, newId,
  onStream, type Overlay, pinnedAlert, type Sound, type SoundOn, TESTS, withValues,
} from './model';
import { type Backdrop, Stage, type StageHandle } from './Stage';

const OVERLAY_EVENTS = [
  { kind: 'follow', name: 'Follow' },
  { kind: 'subscriber', name: 'Sub' },
  { kind: 'cheer', name: 'Cheer' },
  { kind: 'raid', name: 'Raid' },
  { kind: 'chat', name: 'Chat message' },
  ...EVENTS.filter(e => !['follow', 'subscriber', 'cheer', 'raid'].includes(e.kind)),
  { kind: 'redemption', name: 'Redemption' },
];

type Tab = 'events' | 'design' | 'sounds' | 'code' | 'source';

export function Editor({ id, alerts }: { id: string; alerts: boolean }) {
  const store = useOverlays();
  const back = alerts ? '/app/alerts' : '/app/overlays';
  const o = store.list?.find((x) => x.id === id);

  if (store.error && !store.list) return <Shell back={back} alerts={alerts}><Notice tone="error">{store.error}</Notice></Shell>;
  if (!store.list || !store.kinds) return <Shell back={back} alerts={alerts}>{null}</Shell>;
  if (!o) {
    return (
      <Shell back={back} alerts={alerts}>
        <div className="mx-auto flex max-w-md flex-col items-start gap-4 py-16">
          <h1 className="text-2xl font-extrabold tracking-[-0.02em]">That one isn’t here</h1>
          <p className="text-sm leading-6 text-muted-foreground">It may have been deleted. Everything you still have is on the list.</p>
          <A href={back} className="font-semibold underline underline-offset-4">Back to {alerts ? 'alerts' : 'overlays'}</A>
        </div>
      </Shell>
    );
  }
  return <Workbench o={o} alerts={isAlert(o)} back={back} />;
}

function Shell({ back, alerts, children }: { back: string; alerts: boolean; children: React.ReactNode }) {
  return (
    <div className="min-h-dvh bg-background">
      <div className="flex h-16 items-center px-4">
        <A href={back} className="flex min-h-11 items-center gap-2 rounded-xl px-2 font-semibold hover:bg-muted">
          <ArrowLeft className="size-4" aria-hidden /> All {alerts ? 'alerts' : 'overlays'}
        </A>
      </div>
      <div className="px-4 sm:px-8">{children}</div>
    </div>
  );
}

function Workbench({ o, alerts, back }: { o: Overlay; alerts: boolean; back: string }) {
  const store = useOverlays();
  const { can } = useChannel();
  const showToast = useToast();
  const media = useMedia();
  const stage = useRef<StageHandle>(null);
  const [tab, setTab] = useState<Tab>('design');
  const [backdrop, setBackdrop] = useState<Backdrop>('studio');
  const [sample, setSample] = useState(o.builtin === 'chat' ? 'chat' : 'follow');
  const [hold, setHold] = useState(true);
  const [sound, setSound] = useState(false);
  const samples = useRef<HTMLAudioElement[]>([]);
  useEffect(() => () => {
    for (const audio of samples.current) audio.pause();
    samples.current = [];
  }, [sound, o.id]);
  const [importing, setImporting] = useState(false);
  const code = useMemo(() => codeOf(o), [o]);
  const live = alerts && onStream(store.list ?? [])?.id === o.id;
  const pinned = alerts && pinnedAlert(store.list ?? [])?.id === o.id;
  const editable = can.edit;

  const update = (fn: (x: Overlay) => Overlay, now = false) => editable && store.change((l) => l.map((x) => (x.id === o.id ? fn(x) : x)), { now });
  const setCode = (patch: Partial<Code>) => {
    const next = { ...code, ...patch };
    if (codeBytes(next) > MAX_CODE_BYTES) return;
    update((x) => ({ ...x, code: next }));
  };

  const play = (kind: string, keep = hold) => {
    const k = store.kinds?.find((x) => x.kind === kind);
    stage.current?.stop();
    if (!alerts && sound) {
      for (const audio of samples.current) audio.pause();
      samples.current = [];
      for (const rule of o.sounds) {
        if (!rule.media || (rule.on !== 'any' && rule.on !== kind)) continue;
        const audio = new Audio(media.url(rule.media));
        audio.volume = Math.max(0, Math.min(1, rule.volume));
        samples.current.push(audio);
        void audio.play().catch(() => {});
      }
    }
    stage.current?.play(kind, {
      durationMs: keep ? 600_000 : k?.durationMs ?? 5000,
      imageUrl: media.url(k?.image),
      soundUrl: media.url(k?.sound),
      volume: k?.volume,
      ...(k && !k.showMessage ? { message: undefined } : {}),
    });
  };

  /** Copy moomu's code into a new one of the streamer's own, and open it. */
  const startFrom = () => {
    const list = store.list ?? [];
    if (list.length >= MAX_ITEMS) {
      showToast({ title: `You have ${MAX_ITEMS} already`, description: 'Delete one you don’t use to make room.', status: 'error' });
      return;
    }
    const n: Overlay = { id: newId(), name: freeName(list, `${o.name} code`), code: { ...code, alerts, values: { ...code.values } }, sounds: [...o.sounds] };
    store.change((l) => [...l, n], { now: true });
    go(`${back}/${n.id}`);
    setTab('code');
    showToast({ title: `Made ${n.name}`, description: `A copy with ${o.name}’s code, yours to change.` });
  };

  const tabs: { id: Tab; label: string }[] = [
    { id: 'design', label: 'Design' },
    ...(alerts ? [{ id: 'events' as const, label: 'Events' }] : []),
    ...(alerts ? [] : [{ id: 'sounds' as const, label: 'Sounds' }]),
    { id: 'code', label: 'Code' },
    { id: 'source', label: 'Setup' },
  ];

  return (
    <div className="studio flex min-h-dvh flex-col bg-background lg:h-dvh">
      <header className="sticky top-0 z-20 flex min-h-16 flex-wrap items-center gap-2 bg-background/90 px-4 py-2 backdrop-blur sm:px-6">
        <A href={`${back}?id=${encodeURIComponent(o.id)}`} aria-label={`All ${alerts ? 'alerts' : 'overlays'}`} className="grid size-11 place-items-center rounded-xl hover:bg-muted">
          <ArrowLeft className="size-5" aria-hidden />
        </A>
        <input
          value={o.name}
          maxLength={40}
          disabled={!editable || pinned}
          aria-label="Name"
          onChange={(e) => update((x) => ({ ...x, name: e.target.value }))}
          onBlur={(e) => { if (!e.target.value.trim()) update((x) => ({ ...x, name: alerts ? 'Alert' : 'Overlay' }), true); }}
          className="min-h-11 min-w-40 flex-1 rounded-xl bg-transparent px-2 text-base font-semibold tracking-[-0.02em] outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:hover:bg-transparent sm:max-w-sm"
        />
        <SaveState />
        <div className="ml-auto flex flex-wrap gap-2">
          {editable && (
            <Button variant="ghost" size="sm" className="min-h-11" disabled={!store.canUndo(o.id) || tab === 'events'} onClick={() => store.undo(o.id)}>
              <Undo2 className="size-4" aria-hidden /> Undo
            </Button>
          )}
          {alerts && editable && (live ? (
            <span className="flex min-h-11 items-center px-2 text-sm font-semibold text-brand-ink">Active design</span>
          ) : (
            <Button variant="primary" size="sm" className="min-h-11" onClick={() => {
              store.showOnStream(o.id);
              showToast({ title: `Switching to ${o.name}` });
            }}>
              Use for alerts
            </Button>
          ))}
        </div>
      </header>

      <div className="studio-body">
        <div className="studio-canvas">
          <div className="studio-screen">
          <Stage ref={stage} title={`Preview of ${o.name}`} code={code} values={code.values} backdrop={backdrop} sound={sound}
            onLoaded={() => {
              // Something on the canvas from the start, so the design shows.
              if (o.builtin === 'chat') stage.current?.press('testChat');
              else play(sample);
            }} />
          </div>
          <div className="studio-toolbar">
            <div className="preview-controls">
              <span>Local preview</span>
              <Choice label="Preview event" options={(alerts ? EVENTS : OVERLAY_EVENTS).map(e => ({ value: e.kind, label: e.name }))}
                value={sample} onChange={kind => { setSample(kind); play(kind); }} />
              <Button variant="ghost" size="sm" onClick={() => play(sample)}><RotateCcw className="size-4" /> Replay</Button>
              <Select value={backdrop} onValueChange={(v) => setBackdrop(v as Backdrop)} className="w-44">
                <SelectTrigger className="min-h-11" aria-label="Behind the preview"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="studio">Studio</SelectItem>
                  <SelectItem value="dark">Dark</SelectItem>
                  <SelectItem value="light">Light</SelectItem>
                  <SelectItem value="checks">Transparent</SelectItem>
                </SelectContent>
              </Select>
              {document.fullscreenEnabled && (
                <Button variant="ghost" size="icon" aria-label="Full screen preview" onClick={() => {
                  void document.querySelector('.studio-screen')?.requestFullscreen().catch(() =>
                    showToast({ title: 'Couldn’t open full screen', status: 'error' }));
                }}><Maximize className="size-4" /></Button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              {alerts && <Switch checked={hold} onCheckedChange={(v) => { setHold(v); play(sample, v); }} label="Hold preview" />}
              {(alerts || o.sounds.some(rule => rule.media)) && <Switch checked={sound} onCheckedChange={setSound} label="Preview audio" />}
              {o.builtin === 'chat' && (
                <Button variant="ghost" size="sm" className="min-h-11" onClick={() => stage.current?.press('testChat')}>Preview conversation</Button>
              )}
            </div>
          </div>
        </div>

        <aside className="flex min-w-0 flex-col gap-4 bg-card p-4 lg:overflow-y-auto lg:pb-8" aria-label="Settings">
          <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} variant="underline" className="page-tabs">
            <TabsList aria-label="What to change">
              {tabs.map((t) => <TabsTrigger key={t.id} value={t.id} className="min-h-11 px-4">{t.label}</TabsTrigger>)}
            </TabsList>
          </Tabs>

          {tab === 'events' && <Events media={media} sample={sample} choose={kind => { setSample(kind); play(kind); }} active={live} />}
          {tab === 'design' && (
            <Fields
              fields={code.fields}
              values={code.values}
              media={media}
              onChange={(patch) => editable && update((x) => withValues(x, patch))}
              onPress={(f) => stage.current?.press(f)}
            />
          )}
          {tab === 'sounds' && <Sounds sounds={o.sounds} media={media} onChange={(s) => update((x) => ({ ...x, sounds: s }), true)} />}
          {tab === 'code' && (isMoomus(o) ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col items-start gap-2 rounded-2xl bg-muted p-4">
                <p className="text-sm leading-6">This is moomu’s design, and it gets better on its own. To change the code, start a copy of your own.</p>
                {editable && <Button variant="secondary" className="min-h-11" onClick={startFrom}>Start a copy from this code</Button>}
              </div>
              <CodeEditor code={code} onChange={() => {}} readOnly />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {editable && (
                <Button variant="ghost" size="sm" className="min-h-11 self-start" onClick={() => setImporting(true)}>
                  <Upload className="size-4" aria-hidden /> Replace with a StreamElements widget
                </Button>
              )}
              <CodeEditor code={code} onChange={setCode} readOnly={!editable} />
            </div>
          ))}
          {tab === 'source' && <Source o={o} alerts={alerts} pinned={pinned} onReset={() => update((x) => ({ ...x, values: {} }), true)} />}
        </aside>
      </div>
      <ImportDialog
        open={importing}
        alerts={alerts}
        onClose={() => setImporting(false)}
        onPick={(c) => {
          update((x) => ({ ...x, code: { ...c, alerts } }), true);
          showToast({ title: `Brought in ${c.name}`, description: 'Undo puts the old code back.' });
        }}
      />
    </div>
  );
}

function SaveState() {
  const { status, savedAt } = useOverlays();
  const text = status === 'saving' ? 'Saving…' : status === 'error' ? 'Not saved' : savedAt ? `Saved ${ago(savedAt)}` : 'All saved';
  return <span role="status" className={status === 'error' ? 'text-sm font-semibold text-danger' : 'text-sm text-muted-foreground'}>{text}</span>;
}

/** How each event plays. Shared by every alert design. */
function Events({ media, sample, choose, active }: {
  media: Media; sample: string; choose: (kind: string) => void; active: boolean;
}) {
  const { kinds, setKind, status } = useOverlays();
  const { can } = useChannel();
  const event = EVENTS.find(e => e.kind === sample);
  const setting = kinds?.find(k => k.kind === sample);
  const test = TESTS.find(t => t.kind === sample);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">Event settings apply to every alert design.</p>
      <div className="event-picker" role="group" aria-label="Event to customize">
        {EVENTS.map(e => {
          const k = kinds?.find(x => x.kind === e.kind);
          return k && <button key={e.kind} type="button" aria-pressed={sample === e.kind} onClick={() => choose(e.kind)}>
            {e.name}<small>{summary(k, e.unit)}</small>
          </button>;
        })}
      </div>
      {setting && event && <Kind key={sample} k={setting} unit={event.unit} message={!!event.message} media={media}
        disabled={!can.edit} set={(patch, now) => can.edit && setKind({ ...setting, ...patch }, { now })} />}
      {can.edit && setting?.enabled && test && (active
        ? status === 'saved' && <StreamTest key={sample} test={test} />
        : <p className="text-sm text-muted-foreground">Switch to this design to test it on stream.</p>)}
    </div>
  );
}

function StreamTest({ test }: { test: typeof TESTS[number] }) {
  const { api } = useChannel();
  const showToast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (busy) return;
    setBusy(true);
    const { kind, name, amount, message } = test;
    try {
      const r = await api.post<{ alert: boolean }>('test-event', { kind, name, amount, message });
      showToast(r.alert
        ? { title: 'Test sent', description: 'Check your active scene. Look for Test in Activity.' }
        : { title: 'No alert played', description: 'The event is off or below its minimum.' });
    } catch (x) {
      showToast({ title: 'The test didn’t send', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  return confirm ? (
    <div className="flex flex-col gap-3 rounded-xl bg-muted p-4 text-sm">
      <p>Viewers can see and hear this {test.label.toLowerCase()} alert from {test.name}.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
        <Button variant="primary" disabled={busy} onClick={send}>Send to stream</Button>
      </div>
    </div>
  ) : <Button variant="secondary" onClick={() => setConfirm(true)}>Test on stream…</Button>;
}

function summary(k: EventSetting, unit?: string) {
  if (!k.enabled) return 'Off';
  const bits = [`${Math.round(k.durationMs / 1000)}s`];
  if (unit !== undefined && k.minAmount > 0) bits.unshift(unit ? `from ${k.minAmount.toLocaleString()} ${unit}` : `from ${k.minAmount.toLocaleString()}`);
  if (k.sound) bits.push('sound');
  return bits.join(', ');
}

function Kind({ k, unit, message, media, disabled, set }: {
  k: EventSetting; unit?: string; message: boolean; media: Media; disabled: boolean;
  set: (patch: Partial<EventSetting>, now?: boolean) => void;
}) {
  return (
    <div className="flex flex-col gap-4 pb-2">
      <Switch checked={k.enabled} onCheckedChange={(v) => set({ enabled: v }, true)} label="Show an alert" disabled={disabled} />
      {k.enabled && (
        <>
          {unit !== undefined && (
            <Input
              label={unit ? `Only from this many ${unit}` : 'Only from this amount'}
              type="number"
              inputMode="decimal"
              min={0}
              value={String(k.minAmount)}
              disabled={disabled}
              onChange={(v) => set({ minAmount: Math.max(0, Number(v) || 0) })}
              classNames={{ input: 'min-h-11' }}
            />
          )}
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-semibold">Time on screen</span>
              <span className="text-sm tabular-nums text-muted-foreground">{Math.round(k.durationMs / 1000)} seconds</span>
            </div>
            <RangeSlider value={Math.round(k.durationMs / 1000)} min={2} max={20} showTicks={false} disabled={disabled}
              onValueChange={(s) => set({ durationMs: s * 1000 })} aria-label="Time on screen" formatValueText={(s) => `${s} seconds`} />
          </div>
          {message && <Switch checked={k.showMessage} onCheckedChange={(v) => set({ showMessage: v }, true)} label="Show the viewer’s message" disabled={disabled} />}
          <MediaPick media={media} kind="sound" label="Sound" value={k.sound} onChange={(v) => set({ sound: v }, true)} />
          {k.sound && (
            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between">
                <span className="text-sm font-semibold">Volume</span>
                <span className="text-sm tabular-nums text-muted-foreground">{k.volume}%</span>
              </div>
              <RangeSlider value={k.volume} min={0} max={100} step={5} showTicks={false} disabled={disabled}
                onValueChange={(v) => set({ volume: v })} aria-label="Volume" formatValueText={(v) => `${v}%`} />
            </div>
          )}
          <MediaPick media={media} kind="image" label="Picture or video" value={k.image} onChange={(v) => set({ image: v }, true)} />
        </>
      )}
    </div>
  );
}

const SOUND_WHEN: { id: SoundOn; label: string }[] = [
  { id: 'follow', label: 'Someone follows' },
  { id: 'subscriber', label: 'Someone subs' },
  { id: 'communityGift', label: 'Subs are gifted' },
  { id: 'cheer', label: 'Bits, Kicks or Jewels' },
  { id: 'raid', label: 'A raid arrives' },
  { id: 'redemption', label: 'A reward is redeemed' },
  { id: 'chat', label: 'A chat message comes in' },
  { id: 'any', label: 'Anything happens' },
];

/** Sounds a non-alert overlay plays by itself, for the events picked. */
function Sounds({ sounds, media, onChange }: { sounds: Sound[]; media: Media; onChange: (s: Sound[]) => void }) {
  const at = (i: number, patch: Partial<Sound>) => onChange(sounds.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm leading-6 text-muted-foreground">Choose an event and a sound. Turn on Preview audio, then replay that event to listen.</p>
      {sounds.map((s, i) => (
        <div key={i} className="flex flex-col gap-4 rounded-2xl bg-muted p-4">
          <div className="flex items-end gap-2">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <span className="text-sm font-semibold">When</span>
              <Select value={s.on} onValueChange={(v) => at(i, { on: v as SoundOn })}>
                <SelectTrigger className="min-h-11" aria-label="When it plays"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {SOUND_WHEN.map((w) => <SelectItem key={w.id} value={w.id}>{w.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Button variant="ghost" size="icon" className="size-11" aria-label="Remove this sound" onClick={() => onChange(sounds.filter((_, j) => j !== i))}>
              <X className="size-4" aria-hidden />
            </Button>
          </div>
          <MediaPick media={media} kind="sound" label="Sound" value={s.media || undefined} onChange={(v) => at(i, { media: v ?? '' })} />
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <span className="text-sm font-semibold">Volume</span>
              <span className="text-sm tabular-nums text-muted-foreground">{Math.round(s.volume * 100)}%</span>
            </div>
            <RangeSlider value={Math.round(s.volume * 100)} min={0} max={100} step={5} showTicks={false}
              onValueChange={(v) => at(i, { volume: v / 100 })} aria-label="Volume" formatValueText={(v) => `${v}%`} />
          </div>
        </div>
      ))}
      {sounds.length < 12 && (
        <Button variant="secondary" className="min-h-11 self-start" onClick={() => onChange([...sounds, { on: 'chat', media: '', volume: 0.8 }])}>
          <Plus className="size-4" aria-hidden /> Add a sound
        </Button>
      )}
    </div>
  );
}

const SIZES = [
  { value: '720', label: '1280 by 720' },
  { value: '1080', label: '1920 by 1080' },
  { value: '1440', label: '2560 by 1440' },
  { value: '2160', label: '3840 by 2160' },
];

function Source({ o, alerts, pinned, onReset }: { o: Overlay; alerts: boolean; pinned: boolean; onReset: () => void }) {
  const store = useOverlays();
  const { can } = useChannel();
  const showToast = useToast();
  const linkFor = useLinkFor();
  const link = linkFor(o, alerts);
  const active = alerts ? onStream(store.list ?? []) : undefined;
  const size = String(o.resolution ?? 1080);
  const back = alerts ? '/app/alerts' : '/app/overlays';

  return (
    <div className="flex flex-col gap-6">
      {link && (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold">{alerts ? 'Browser source for the active alert' : 'Overlay link'}</span>
          {active && active.id !== o.id && <p className="text-sm text-muted-foreground">
            This link shows {active.name}. The size below applies when you switch to {o.name}.
          </p>}
          <CopyButton value={link} showLabel labels={{ copy: 'Copy browser source', copied: 'Copied' }} className="min-h-11" />
          <details className="text-sm leading-6 text-muted-foreground">
            <summary className="cursor-pointer">Set up in OBS or Meld Studio</summary>
            <ol className="mt-3 flex list-decimal flex-col gap-2 pl-5"><BrowserSteps height={active?.resolution ?? (active ? 1080 : Number(size))}/></ol>
          </details>
        </div>
      )}
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold">Browser source size</span>
        <Select disabled={!can.edit} value={size} onValueChange={(v) => store.change((l) => l.map((x) => (x.id === o.id ? { ...x, resolution: v === '1080' ? null : Number(v) } : x)), { now: true })}>
          <SelectTrigger className="min-h-11" aria-label="Browser source size"><SelectValue /></SelectTrigger>
          <SelectContent>{SIZES.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}</SelectContent>
        </Select>
        <p className="text-sm leading-6 text-muted-foreground">Match these dimensions in OBS or Meld Studio. The design scales to fit.</p>
      </div>
      {can.edit && isMoomus(o) && (
        <div className="flex flex-col items-start gap-2">
          <span className="text-sm font-semibold">Start over</span>
          <p className="text-sm leading-6 text-muted-foreground">Puts every Design setting back to how moomu made it.</p>
          <Button variant="secondary" className="min-h-11" onClick={() => { onReset(); showToast({ title: 'Back to moomu’s settings', description: 'Undo brings yours back.' }); }}>
            Reset the design
          </Button>
        </div>
      )}
      {can.edit && !pinned && (
        <div className="flex flex-col items-start gap-2">
          <span className="text-sm font-semibold">Delete</span>
          <p className="text-sm leading-6 text-muted-foreground">{alerts ? 'If it’s on stream, moomu’s own alert takes over.' : 'Its browser source goes blank.'}</p>
          <DeleteButton
            className="min-h-11"
            labels={{ delete: `Delete ${o.name}`, confirm: 'Delete it for good?' }}
            onDelete={() => {
              store.change((l) => l.filter((x) => x.id !== o.id), { now: true });
              go(back, { replace: true });
              showToast({ title: `Deleted ${o.name}` });
            }}
          />
        </div>
      )}
    </div>
  );
}
