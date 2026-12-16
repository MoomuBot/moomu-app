import { Card } from '@/components/motion/card';
import { PageLoader } from '@/app/ui/PageLoader';
// One alert or overlay, full window: the canvas on the left playing it, and
// everything about it on the right. Changes save as they're made.
import { useMemo, useRef, useState } from 'react';
import { ArrowLeft, CloudCheck, CloudUpload, Maximize, RotateCcw, Undo2, Upload } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { MorphSelect as Select, MorphSelectContent as SelectContent, MorphSelectItem as SelectItem, MorphSelectTrigger as SelectTrigger, MorphSelectValue as SelectValue } from '@/components/motion/select-morph';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { Tooltip } from '@/components/motion/tooltip';
import { A, go } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { PreviewPlatforms } from './PreviewPlatforms';
import { BrowserSteps, Choice, Slide } from '../kit';
import { CodeEditor } from './CodeEditor';
import { useLinkFor, useOverlays } from './data';
import { Fields, splitFields } from './Fields';
import { ImportDialog } from './ImportDialog';
import { type Media, MediaPick, useMedia } from './Media';
import {
  type Code, codeOf, EVENTS, type EventSetting, freeName, isAlert, isMoomus, MAX_ITEMS, newId,
  onStream, type Overlay, pinnedAlert, previewSource, soundFor, type Sound, type SoundOn, TESTS, withValues,
} from './model';
import { type Backdrop, Stage, type StageHandle } from './Stage';
import './studio.css';

const OVERLAY_EVENTS = [
  { kind: 'follow', name: 'Follow' },
  { kind: 'subscriber', name: 'Sub or membership' },
  { kind: 'cheer', name: 'Bits, Kicks or Jewels' },
  { kind: 'raid', name: 'Raid' },
  { kind: 'chat', name: 'Chat message' },
  ...EVENTS.filter(e => !['follow', 'subscriber', 'cheer', 'raid'].includes(e.kind)),
  { kind: 'giftedSub', name: 'Gift recipient' },
  { kind: 'redemption', name: 'Redemption' },
];

type Tab = 'events' | 'design' | 'code' | 'source';

export function Editor({ id, alerts }: { id: string; alerts: boolean }) {
  const store = useOverlays();
  const back = alerts ? '/app/alerts' : '/app/overlays';
  const o = store.list?.find((x) => x.id === id);

  if (store.error && !store.list) return (
    <Shell back={back} alerts={alerts}>
      <Notice tone="error">{store.error}</Notice>
      <Button variant="secondary" className="mt-3 min-h-11" onClick={store.reload}>Try again</Button>
    </Shell>
  );
  if (!store.list || !store.kinds) return <Shell back={back} alerts={alerts}><PageLoader label="Loading editor"/></Shell>;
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
  const { can, channel } = useChannel();
  const showToast = useToast();
  const media = useMedia();
  const stage = useRef<StageHandle>(null);
  const [tab, setTab] = useState<Tab>('design');
  const [backdrop, setBackdrop] = useState<Backdrop>('studio');
  const [preferred, setPreferred] = useState(() => channel.key.split(':')[0]);
  const [sample, setSample] = useState(o.builtin === 'chat' ? 'chat' : preferred === 'youtube' ? 'subscriber' : 'follow');
  const [defaults, setDefaults] = useState(false);
  const [hold, setHold] = useState(true);
  const [sound, setSound] = useState(false);
  const [importing, setImporting] = useState(false);
  const [nameDraft, setNameDraft] = useState<{ id: string; value: string }>();
  const code = useMemo(() => codeOf(o), [o]);
  const { design, audio, error } = useMemo(() => splitFields(code.fields), [code.fields]);
  const hasAudio = Object.keys(audio).length > 0;
  const hasSound = hasAudio || o.sounds.some(r => r.media) || (alerts && store.kinds?.some(k => k.sound));
  const live = alerts && onStream(store.list ?? [])?.id === o.id;
  const pinned = alerts && pinnedAlert(store.list ?? [])?.id === o.id;
  const editable = can.edit;

  const update = (fn: (x: Overlay) => Overlay, now = false) => editable && store.change((l) => l.map((x) => (x.id === o.id ? fn(x) : x)), { now });
  const setCode = (patch: Partial<Code>) => {
    update((x) => ({ ...x, code: { ...codeOf(x), ...patch } }));
  };

  const play = (kind: string, keep = hold, source = preferred) => {
    const k = alerts ? store.kinds?.find(x => x.kind === kind) : undefined;
    const cue = soundFor(o.sounds, kind, alerts);
    stage.current?.stop();
    stage.current?.play(kind, {
      durationMs: keep ? 600_000 : k?.durationMs ?? 5000,
      imageUrl: media.url(k?.image),
      soundUrl: media.url(k?.sound || cue?.media),
      volume: k?.sound ? k.volume : cue && cue.volume * 100,
      ...(k && !k.showMessage ? { message: undefined } : {}),
    }, previewSource(kind, source));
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

  const fieldProps = {
    values: code.values, media,
    onChange: (patch: Record<string, unknown>) => update(x => withValues(x, patch)),
    onPress: (f: string) => stage.current?.press(f),
  };
  const choose = (kind: string) => {
    setDefaults(kind === 'any');
    const event = kind === 'any' ? OVERLAY_EVENTS.find(e => !o.sounds.some(r => r.on === e.kind))?.kind : kind;
    if (event) { setSample(event); play(event); }
  };
  const tabs: { id: Tab; label: string }[] = [
    { id: 'design', label: 'Design' },
    { id: 'events', label: 'Events' },
    { id: 'code', label: 'Code' },
    { id: 'source', label: 'Setup' },
  ];

  return (
    <div className="studio flex min-h-dvh flex-col bg-background lg:h-dvh">
      <header className="sticky top-0 z-20 flex min-h-16 flex-wrap items-center gap-2 bg-background/90 px-4 py-2 backdrop-blur sm:px-6">
        <A href={`${back}?id=${encodeURIComponent(o.id)}`} aria-label={`All ${alerts ? 'alerts' : 'overlays'}`} className="grid size-11 place-items-center rounded-xl hover:bg-muted">
          <ArrowLeft className="size-5" aria-hidden />
        </A>
        <Input classNames={{root:"contents",field:"contents",input:"min-h-11 min-w-40 flex-1 rounded-xl bg-transparent px-2 text-base font-semibold tracking-[-0.02em] outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:hover:bg-transparent sm:max-w-sm"}}
          value={nameDraft?.id === o.id ? nameDraft.value : o.name}
          maxLength={40}
          disabled={!editable || pinned}
          aria-label="Name"
          onChange={value => {
            // The server trims names. Keep trailing spaces until the next
            // word is typed and never send an empty intermediate name.
            setNameDraft({ id: o.id, value });
            const name = value.trim();
            if (name && name !== o.name) update(x => ({ ...x, name }));
          }}
          onBlur={e => {
            setNameDraft(undefined);
            if (!e.target.value.trim()) update(x => ({ ...x, name: alerts ? 'Alert' : 'Overlay' }), true);
          }}
        />
        {editable && <SaveState />}
        <div className="ml-auto flex flex-wrap gap-2">
          {editable && (
            <Button variant="ghost" size="sm" className="min-h-11" disabled={!store.canUndo(o.id) || (alerts && tab === 'events' && !hasAudio)} onClick={() => store.undo(o.id)}>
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
          <Stage ref={stage} title={`Preview of ${o.name}`} code={code} deferCode={tab === 'code'} values={code.values} backdrop={backdrop} sound={!!hasSound && sound}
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
                value={sample} onChange={choose} />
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
              <PreviewPlatforms kind={sample} preferred={preferred} choose={source => {
                setPreferred(source);
                play(sample, hold, source);
              }} />
              {alerts && <Switch checked={hold} onCheckedChange={(v) => { setHold(v); play(sample, v); }} label="Hold preview" />}
              {hasSound && <Switch checked={sound} onCheckedChange={setSound} label="Listen on replay" />}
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

          {tab === 'design' && <Fields fields={design} error={error} {...fieldProps} />}
          {tab === 'events' && <>
            {alerts
              ? <Events media={media} sample={sample} choose={choose} active={live}
                  fallback={soundFor(o.sounds, sample, true) ? 'Design sound' : hasAudio ? 'Widget default' : 'None'} />
              : <OverlayEvents sounds={o.sounds} media={media} sample={defaults ? 'any' : sample} choose={choose} hasAudio={hasAudio}
                  onChange={(sounds, now) => update(x => ({ ...x, sounds }), now)} />}
            {hasAudio && <details className="widget-audio">
              <summary>Widget audio</summary>
              <p className="mb-4 text-sm text-muted-foreground">These settings belong to this widget. An event sound takes priority.</p>
              <fieldset disabled={!editable} className="min-w-0"><Fields fields={audio} {...fieldProps} /></fieldset>
            </details>}
          </>}
          {tab === 'code' && (isMoomus(o) ? (
            <div className="flex flex-col gap-4">
              <Card size="compact" variant="muted" className="flex flex-col items-start gap-2 p-4">
                <p className="text-sm leading-6">This is moomu’s design, and it gets better on its own. To change the code, start a copy of your own.</p>
                {editable && <Button variant="secondary" className="min-h-11" onClick={startFrom}>Start a copy from this code</Button>}
              </Card>
              <CodeEditor code={code} onChange={() => {}} readOnly />
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {editable && (
                <Button variant="ghost" size="sm" className="min-h-11 self-start" onClick={() => setImporting(true)}>
                  <Upload className="size-4" aria-hidden /> Replace with a StreamElements widget
                </Button>
              )}
              <CodeEditor key={o.id} code={code} onChange={setCode} readOnly={!editable} />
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
  const { status, saveError, retry } = useOverlays();
  const label = status === 'saving' ? 'Saving changes' : 'Changes saved automatically';
  return <div className="grid h-11 w-16 shrink-0 place-items-center whitespace-nowrap">
    {status === 'error' ? (
      <Tooltip content={saveError || 'Changes didn’t save'}>
        <Button variant="ghost" size="sm" className="h-11 w-full text-danger" onClick={retry}
          aria-label={`Retry saving. ${saveError ?? ''}`}>Retry</Button>
      </Tooltip>
    ) : (
      <Tooltip content={label}>
        <span className="grid size-11 place-items-center text-muted-foreground">
          {status === 'saving' ? <CloudUpload aria-hidden className="size-4"/> : <CloudCheck aria-hidden className="size-4"/>}
        </span>
      </Tooltip>
    )}
    <span className="sr-only" role="status">{status === 'error' ? `Not saved. ${saveError}` : label}</span>
  </div>;
}

/** How each event plays. Shared by every alert design. */
function Events({ media, sample, choose, active, fallback }: {
  media: Media; sample: string; choose: (kind: string) => void; active: boolean; fallback: string;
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
          return k && <Button variant="plain" key={e.kind} type="button" aria-pressed={sample === e.kind} onClick={() => choose(e.kind)}>
            {e.name}<small>{summary(k, e.unit)}</small>
          </Button>;
        })}
      </div>
      {setting && event && <Kind key={sample} fallback={fallback} k={setting} unit={event.unit} message={!!event.message} media={media}
        disabled={!can.edit} set={(patch, now) => can.edit && setKind({ ...setting, ...patch }, { now })} />}
      {can.edit && setting?.enabled && test && (active
        ? <StreamTest key={sample} test={test} ready={status === 'saved'} />
        : <p className="text-sm text-muted-foreground">Switch to this design to test it on stream.</p>)}
    </div>
  );
}

function StreamTest({ test, ready }: { test: typeof TESTS[number]; ready: boolean }) {
  const { api } = useChannel();
  const showToast = useToast();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (busy || !ready) return;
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
        <Button variant="primary" disabled={busy || !ready} onClick={send}>Send to stream</Button>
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

function Kind({ k, unit, message, media, disabled, set, fallback }: {
  k: EventSetting; unit?: string; fallback: string; message: boolean; media: Media; disabled: boolean;
  set: (patch: Partial<EventSetting>, now?: boolean) => void;
}) {
  const [minimum, setMinimum] = useState<string>();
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
              max={1_000_000}
              step="any"
              value={minimum ?? String(k.minAmount)}
              disabled={disabled}
              onChange={v => {
                setMinimum(v);
                if (v && Number.isFinite(Number(v))) set({ minAmount: Math.max(0, Number(v)) });
              }}
              onBlur={e => {
                setMinimum(undefined);
                if (!e.target.value && !e.target.validity.badInput) set({ minAmount: 0 });
              }}
              classNames={{ input: 'min-h-11' }}
            />
          )}
          <div className="flex flex-col gap-2">
            <Slide value={Math.round(k.durationMs / 1000)} min={2} max={20} disabled={disabled} className="sm:w-full"
              onCommit={(s) => set({ durationMs: s * 1000 })} label="Time on screen" unit=" seconds" />
          </div>
          {message && <Switch checked={k.showMessage} onCheckedChange={(v) => set({ showMessage: v }, true)} label="Show the viewer’s message" disabled={disabled} />}
          <EventSound media={media} file={k.sound} volume={k.volume} disabled={disabled} empty={fallback}
            select={sound => set({ sound }, true)} adjust={volume => set({ volume })} />
          <MediaPick media={media} kind="image" disabled={disabled} label="Picture or video" value={k.image} onChange={(v) => set({ image: v }, true)} />
        </>
      )}
    </div>
  );
}

function EventSound({ media, file, volume, disabled, empty, select, adjust }: {
  media: Media; file?: string; volume: number; disabled: boolean; empty: string;
  select: (file?: string) => void; adjust: (volume: number) => void;
}) {
  return <>
    <MediaPick media={media} kind="sound" label="Sound" value={file} disabled={disabled} empty={empty} onChange={select} />
    {file && <div className="flex flex-col gap-2">
      <Slide value={volume} min={0} max={100} step={5} disabled={disabled} className="sm:w-full"
        onCommit={adjust} label="Volume" unit="%" />
    </div>}
  </>;
}

function OverlayEvents({ sounds, media, sample, choose, hasAudio, onChange }: {
  sounds: Sound[]; media: Media; sample: string; choose: (kind: string) => void; hasAudio: boolean;
  onChange: (sounds: Sound[], now?: boolean) => void;
}) {
  const { can } = useChannel();
  const on = sample as SoundOn;
  const rule = sounds.find(r => r.on === on);
  const full = !rule && sounds.length >= 12;
  const fallback = on !== 'any' && sounds.some(r => r.on === 'any') ? 'Overlay default' : hasAudio ? 'Widget default' : 'None';
  const select = (file?: string) => {
    const others = sounds.filter(r => r.on !== on);
    onChange(file ? [...others, { on, media: file, volume: rule?.volume ?? 0.8 }] : others, true);
  };
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">Sounds play on this overlay only. An event sound replaces the default for that event.</p>
      <div className="event-picker overlay-events" role="group" aria-label="Event to customize">
        {[{ kind: 'any', name: 'Default' }, ...OVERLAY_EVENTS].map(e => {
          const match = sounds.find(r => r.on === e.kind);
          return <Button variant="plain" key={e.kind} type="button" aria-pressed={on === e.kind} onClick={() => choose(e.kind)}>
            {e.name}{match && <small>{Math.round(match.volume * 100)}%</small>}
          </Button>;
        })}
      </div>
      <EventSound key={on} media={media} file={rule?.media} volume={Math.round((rule?.volume ?? 0.8) * 100)}
        disabled={!can.edit || full} empty={fallback} select={select}
        adjust={v => onChange(sounds.map(r => r === rule ? { ...r, volume: v / 100 } : r))} />
      {full && <p className="text-sm text-muted-foreground">Remove a sound to make room for another. Each overlay can have 12.</p>}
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
