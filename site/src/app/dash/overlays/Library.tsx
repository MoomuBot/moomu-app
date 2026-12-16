import { Card } from '@/components/motion/card';
// The Alerts and Overlays pages: the list on one side, the picked one playing
// big on the other, and what to do with it under the preview.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Pause, Play, Plus, RotateCcw, Upload } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { DeleteButton } from '@/components/motion/delete-button';
import { go, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { PreviewPlatforms } from './PreviewPlatforms';
import { Playback } from '../Playback';
import { BrowserSteps, Choice } from '../kit';
import { Loading, Page } from '../page';
import { useLinkFor, useOverlays } from './data';
import { ImportDialog } from './ImportDialog';
import { useMedia } from './Media';
import {
  type Code, codeOf, describe, EVENTS, freeName, isAlert, MAX_ITEMS, newId, onStream, type Overlay, pinnedAlert, previewSource, previewSources,
} from './model';
import { Stage, type StageHandle, type Backdrop } from './Stage';

import { StarterDialog } from './StarterDialog';
import './studio.css';

export function Library({ alerts }: { alerts: boolean }) {
  const store = useOverlays();
  const { can } = useChannel();
  const showToast = useToast();
  const query = useQuery();
  const [choosing, setChoosing] = useState(false);
  const [importing, setImporting] = useState(false);
  const base = alerts ? '/app/alerts' : '/app/overlays';

  const add = (code: Code, builtin?: Overlay['builtin']) => {
    const list = store.list ?? [];
    if (list.length >= MAX_ITEMS) {
      showToast({ title: `You have ${MAX_ITEMS} already`, description: 'Delete one you don’t use to make room.', status: 'error' });
      return;
    }
    const o: Overlay = { id: newId(), name: freeName(list, code.name), sounds: [],
      ...(builtin ? { builtin, values: { ...code.values } } : { code: { ...code, alerts, values: { ...code.values } } }) };
    store.change((l) => [...l, o], { now: true });
    go(`${base}/${o.id}`);
  };

  return (
    <Page
      title={alerts ? 'alerts' : 'overlays'}
      actions={can.edit && (
        <div className="design-links">
          <ButtonLink variant="ghost" href={alerts ? '/app/tts?tab=sources' : '/app/tts'}>{alerts ? 'Text to speech' : 'TTS source'}</ButtonLink>
          <ButtonLink variant="ghost" href={'/app/marketplace?type=' + (alerts ? 'alert' : 'overlay')}>Marketplace</ButtonLink>
          <Button variant="secondary" onClick={() => setImporting(true)}>
            <Upload className="size-4" aria-hidden /> Import widget
          </Button>
          <Button variant="primary" disabled={!store.list} onClick={() => setChoosing(true)}>
            <Plus className="size-4" aria-hidden /> {alerts ? 'New alert' : 'New overlay'}
          </Button>
        </div>
      )}
    >
      {store.status === 'error' && (
        <div className="flex flex-wrap items-center gap-3">
          <Notice tone="error">Changes haven’t saved. {store.saveError}</Notice>
          <Button variant="secondary" onClick={store.retry}>Try again</Button>
        </div>
      )}
      <Loading data={store.list && store.kinds ? store.list : undefined} error={store.error} retry={store.reload}>
        {(list) => <Shelf list={list} alerts={alerts} picked={query.get('id')} base={base} />}
      </Loading>
      {choosing && <StarterDialog alerts={alerts} onClose={() => setChoosing(false)}
        onPick={({ code, builtin }) => { setChoosing(false); add(code, builtin); }} />}
      <ImportDialog open={importing} alerts={alerts} onClose={() => setImporting(false)} onPick={add} />
    </Page>
  );
}

function Shelf({ list, alerts, picked, base }: { list: Overlay[]; alerts: boolean; picked: string | null; base: string }) {
  const store = useOverlays();
  const { can } = useChannel();
  const showToast = useToast();
  const linkFor = useLinkFor();
  const media = useMedia();
  const pinned = alerts ? pinnedAlert(list) : undefined;
  const live = alerts ? onStream(list) : undefined;

  const items = useMemo(() => {
    const mine = list.filter((o) => isAlert(o) === alerts);
    // moomu's own alert stays first; the rest keep their order.
    return pinned ? [pinned, ...mine.filter((o) => o.id !== pinned.id)] : mine;
  }, [list, alerts, pinned]);
  const current = items.find((o) => o.id === picked) ?? (alerts ? live : undefined) ?? items[0];

  if (!current) {
    return (
      <Card variant="muted" className="flex flex-col items-start gap-2 p-8">
        <h2 className="text-xl font-bold tracking-[-0.02em]">No overlays yet</h2>
        <p className="max-w-[52ch] text-sm leading-6 text-muted-foreground">
          Start one with New overlay, or bring in a StreamElements widget you already use.
        </p>
      </Card>
    );
  }

  const pick = (id: string) => go(`${base}?id=${encodeURIComponent(id)}`, { replace: true });
  const link = linkFor(current, alerts);
  const isPinned = current.id === pinned?.id;
  const isLive = alerts && current.id === live?.id;

  const copy = () => {
    const c = codeOf(current);
    const list2 = store.list ?? [];
    if (list2.length >= MAX_ITEMS) {
      showToast({ title: `You have ${MAX_ITEMS} already`, description: 'Delete one you don’t use to make room.', status: 'error' });
      return;
    }
    const o: Overlay = { ...current, id: newId(), name: freeName(list2, `${current.name} copy`), builtin: undefined, active: false, values: undefined, code: { ...c, alerts, values: { ...c.values } } };
    store.change((l) => [...l, o], { now: true });
    pick(o.id);
    showToast({ title: `Made ${o.name}`, description: 'Open Edit to customize the copy.' });
  };

  const remove = () => {
    const name = current.name;
    store.change((l) => l.filter((o) => o.id !== current.id), { now: true });
    go(base, { replace: true });
    showToast({ title: `Deleted ${name}`, action: { label: 'Undo', onClick: () => store.change(items => {
      if (items.some(item => item.id === current.id) || items.length >= MAX_ITEMS) return items;
      return [...items, { ...current, active: false, name: freeName(items, current.name) }];
    }, { now: true }) } });
  };

  return (
    <div className="design-room">
      {items.length > 1 && <Choice className="w-full lg:hidden" label="Select design" value={current.id} onChange={pick}
        options={items.map(o => ({value: o.id, label: o.name + (o.id === live?.id ? ' (Active)' : '')}))} />}
      <section className="design-stage">
        <div className="design-head">
          <div className="min-w-0">
            <h2 className="truncate text-2xl font-extrabold tracking-[-0.02em]">{current.name}</h2>
            {alerts && !isLive && <p className="mt-1 text-sm text-muted-foreground">{live?.name} is active. Switching keeps the same browser source.</p>}
          </div>
          {can.edit && (
            <div className="design-actions">
              {alerts && !isLive && (
                <Button variant="secondary" onClick={() => {
                  store.showOnStream(current.id);
                  showToast({ title: `Switching to ${current.name}`, description: 'Keep the same browser source.' });
                }}>
                  Use for alerts
                </Button>
              )}
              <div className="design-edit">
                <Button variant="secondary" onClick={copy}>
                  <Copy className="size-4" aria-hidden /> Duplicate
                </Button>
                {!isPinned && (
                  <DeleteButton key={current.id} compact onDelete={remove} labels={{ delete: `Delete ${current.name}`, confirm: `Delete ${current.name}?` }} />
                )}
                <Button variant="primary" onClick={() => go(`${base}/${current.id}`)}>Edit</Button>
              </div>
            </div>
          )}
        </div>

        <Preview key={current.id} o={current} alerts={alerts} media={media} />
        {alerts && <Playback/>}
      </section>
      <aside className="design-tools">
        <h2>{alerts ? 'Alert designs' : 'Your overlays'}</h2>
        <nav aria-label={alerts ? 'Your alerts' : 'Your overlays'}>
          <ul className="flex flex-col gap-1">
            {items.map((o) => {
              const on = o.id === current.id;
              return (
                <li key={o.id}>
                  <Button variant="plain"
                    type="button"
                    onClick={() => pick(o.id)}
                    aria-current={on ? 'true' : undefined}
                    className={cn(
                      'flex min-h-11 w-full flex-col items-start rounded-xl px-4 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      on ? 'bg-muted' : 'hover:bg-muted/60',
                    )}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="truncate font-semibold">{o.name}</span>
                      {alerts && o.id === live?.id && (
                        <span className="shrink-0 text-xs font-semibold text-brand-ink">Active</span>
                      )}
                    </span>
                    <span className="text-sm text-muted-foreground">{describe(o, o.id === pinned?.id)}</span>
                  </Button>
                </li>
              );
            })}
          </ul>
          {list.length >= MAX_ITEMS - 3 && <p className="mt-4 px-4 text-sm text-muted-foreground">{MAX_ITEMS - list.length} slots left for alerts and overlays.</p>}
        </nav>
        {link && <Setup link={link} alerts={alerts} height={(live ?? current).resolution ?? 1080}/>}
      </aside>
    </div>
  );
}

/** The picked design, playing. Alerts cycle through the events that are on. */
function Preview({ o, alerts, media }: { o: Overlay; alerts: boolean; media: ReturnType<typeof useMedia> }) {
  const { kinds } = useOverlays();
  const stage = useRef<StageHandle>(null);
  const code = useMemo(() => codeOf(o), [o]);
  const values = code.values;
  const order = useMemo(() => {
    const on = EVENTS.filter((e) => kinds?.find((k) => k.kind === e.kind)?.enabled ?? true);
    return on.length ? on : EVENTS;
  }, [kinds]);
  const next = useRef(0);
  const timer = useRef(0);

  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const [playing, setPlaying] = useState(!reduce);
  const [backdrop, setBackdrop] = useState<Backdrop>('studio');
  const { channel } = useChannel();
  const [preferred, setPreferred] = useState(() => channel.key.split(':')[0]);
  const first = order.findIndex(e => previewSources(e.kind).some(p => p === preferred));
  const [sample, setSample] = useState(order[Math.max(0, first)].kind);
  const playKind = (kind: typeof sample, cycling = false, source = preferred) => {
    setSample(kind);
    stage.current?.stop();
    const k = kinds?.find((x) => x.kind === kind);
    stage.current?.play(kind, {
      durationMs: cycling ? Math.min(k?.durationMs ?? 5000, 7000) : 600_000,
      imageUrl: media.url(k?.image),
      soundUrl: media.url(k?.sound),
      volume: k?.volume,
      ...(k && !k.showMessage ? { message: undefined } : {}),
    }, previewSource(kind, source));
  };
  const playNext = () => {
    const e = order[(Math.max(0, first) + next.current++) % order.length];
    playKind(e.kind, true);
  };
  const MIX = ['chat', 'follow', 'chat', 'subscriber', 'chat', 'cheer', 'chat', 'raid'];
  const playEvent = () => {
    const i = next.current++;
    const kind = MIX[i % MIX.length];
    const sources = previewSources(kind);
    stage.current?.play(kind, undefined, sources[i % sources.length]);
  };

  // Start again from the first event when the picked design changes.
  useEffect(() => {
    next.current = 0;
    window.clearTimeout(timer.current);
  }, [o.id]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Overlays get a live event every few seconds, so chat and lists move.
  useEffect(() => {
    if (alerts || !playing) return;
    const t = window.setInterval(playEvent, 2500);
    return () => window.clearInterval(t);
  });

  return (
    <div className="design-preview" data-alerts={alerts}>
      <Stage backdrop={backdrop}
        ref={stage}
        title={`Preview of ${o.name}`}
        code={code}
        values={values}
        onLoaded={() => {
          if (alerts) {
            if (playing && !reduce) playNext();
            else playKind(sample);
          } else if (o.builtin === 'chat') {
            // moomu chat has its own sample conversation.
            stage.current?.press('testChat');
          } else {
            playEvent();
          }
        }}
        onDone={() => {
          if (!alerts || !playing) return;
          timer.current = window.setTimeout(playNext, 900);
        }}
      />
      <div className="preview-controls" role="group" aria-label="Local preview">
        <span className="preview-source">
          Local preview
          {alerts && <PreviewPlatforms kind={sample} preferred={preferred} choose={source => {
            window.clearTimeout(timer.current);
            setPlaying(false);
            setPreferred(source);
            playKind(sample, false, source);
          }} />}
        </span>
        {alerts && <Choice className="preview-event" label="Preview event" value={sample} options={EVENTS.map(e=>({value:e.kind,label:e.name}))}
          onChange={kind => { setPlaying(false); window.clearTimeout(timer.current); playKind(kind); }}/>}
        {alerts && <Button variant="secondary" className="preview-replay" onClick={() => {
          window.clearTimeout(timer.current);
          setPlaying(false);
          playKind(sample);
        }}><RotateCcw className="size-4" aria-hidden /> Replay</Button>}
        <Button variant="secondary" className="preview-cycle" type="button" aria-pressed={playing} onClick={() => {
          window.clearTimeout(timer.current);
          if (playing && alerts) playKind(sample);
          else if (playing) stage.current?.stop();
          else if (alerts) playNext();
          else playEvent();
          setPlaying(!playing);
        }}>{playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}{playing ? 'Stop cycle' : 'Start cycle'}</Button>
        <Choice<Backdrop> className="preview-backdrop" label="Preview background" value={backdrop} onChange={setBackdrop}
          options={[{value:'studio',label:'Studio'},{value:'dark',label:'Dark'},{value:'light',label:'Light'},{value:'checks',label:'Transparent'}]}/>
      </div>
    </div>
  );
}

/** Adding the browser source, folded away once it's in. */
function Setup({ link, alerts, height }: { link: string; alerts: boolean; height: number }) {
  const store = useOverlays();
  const { can } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const steps = (
    <div className="flex flex-col gap-4 pb-2">
      <ol className="flex list-decimal flex-col gap-2 pl-6 text-sm leading-6">
        <BrowserSteps height={height}/>
        {alerts && <li>Every alert uses this one source. Choose “Use for alerts” to switch designs.</li>}
      </ol>

      {can.own && (
        <p className="text-sm leading-6 text-muted-foreground">
          {confirm ? 'All existing alert and overlay links will stop working. ' : ''}
          <Button variant="plain"
            type="button"
            disabled={busy}
            className="font-semibold text-foreground underline underline-offset-4 disabled:opacity-60"
            onClick={async () => {
              if (!confirm) { setConfirm(true); return; }
              setConfirm(false);
              setBusy(true);
              try {
                await store.rotate();
                showToast({ title: 'New links made', description: 'Replace the old URLs in your scenes.' });
              } catch (x) {
                showToast({ title: 'Couldn’t make new links', description: (x as Error).message, status: 'error' });
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirm ? 'Replace all links' : 'Reset private links'}
          </Button>
          {confirm && <Button variant="plain" className="ml-3" type="button" onClick={() => setConfirm(false)}>Cancel</Button>}
        </p>
      )}
    </div>
  );
  return (
    <section className="obs-source">
      <h2>OBS &amp; Meld Studio</h2>
      <p>{alerts ? 'All alert designs share one browser source.' : 'This link is for the selected overlay.'}</p>
      <CopyButton value={link} showLabel labels={{copy:'Copy browser source', copied:'Copied'}}/>
      <details className="source-setup" onToggle={e => { if (!e.currentTarget.open) setConfirm(false); }}>
        <summary>Setup instructions</summary>
        {steps}
      </details>
    </section>
  );
}
