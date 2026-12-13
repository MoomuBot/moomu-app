// The Alerts and Overlays pages: the list on one side, the picked one playing
// big on the other, and what to do with it under the preview.
import { marked } from '@/app/brand/platforms';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Pause, Play, Plus, SkipForward, Upload, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { BouncyAccordion } from '@/components/motion/bouncy-accordion';
import { CopyButton } from '@/components/motion/copy-button';
import { DeleteButton } from '@/components/motion/delete-button';
import { go, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { type AlertQueue, useLive } from '../live';
import { Loading, Page } from '../page';
import { useLinkFor, useOverlays } from './data';
import { ImportDialog } from './ImportDialog';
import { useMedia } from './Media';
import {
  type Code, codeOf, describe, EVENTS, freeName, isAlert, MAX_ITEMS, NEW_ALERT, NEW_OVERLAY, newId, onStream, type Overlay, pinnedAlert,
} from './model';
import { Stage, type StageHandle } from './Stage';

export function Library({ alerts }: { alerts: boolean }) {
  const store = useOverlays();
  const { can } = useChannel();
  const showToast = useToast();
  const query = useQuery();
  const [importing, setImporting] = useState(false);
  const base = alerts ? '/app/alerts' : '/app/overlays';

  const add = (code: Code) => {
    const list = store.list ?? [];
    if (list.length >= MAX_ITEMS) {
      showToast({ title: `You have ${MAX_ITEMS} already`, description: 'Delete one you don’t use to make room.', status: 'error' });
      return;
    }
    const o: Overlay = { id: newId(), name: freeName(list, code.name), code: { ...code, alerts, values: { ...code.values } }, sounds: [] };
    store.change((l) => [...l, o], { now: true });
    go(`${base}/${o.id}`);
  };

  return (
    <Page
      title={alerts ? 'alerts' : 'overlays'}
      lead={alerts
        ? 'What plays on stream when someone follows, subs, cheers or raids. One alert shows at a time, from one OBS source.'
        : 'Anything else on stream: chat, goals, your own HTML. Each overlay is its own OBS source.'}
      actions={can.edit && (
        <>
          <Button variant="secondary" className="min-h-11" onClick={() => setImporting(true)}>
            <Upload className="size-4" aria-hidden /> Bring in from StreamElements
          </Button>
          <Button variant="primary" className="min-h-11" onClick={() => add(alerts ? NEW_ALERT : NEW_OVERLAY)}>
            <Plus className="size-4" aria-hidden /> {alerts ? 'New alert' : 'New overlay'}
          </Button>
        </>
      )}
    >
      {alerts && <QueueBar />}
      <Loading data={store.list && store.kinds ? store.list : undefined} error={store.error} retry={store.reload}>
        {(list) => <Shelf list={list} alerts={alerts} picked={query.get('id')} base={base} />}
      </Loading>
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
      <div className="flex flex-col items-start gap-2 rounded-2xl bg-muted p-8">
        <h2 className="text-xl font-bold tracking-[-0.02em]">No overlays yet</h2>
        <p className="max-w-[52ch] text-sm leading-6 text-muted-foreground">
          Start one with New overlay, or bring in a StreamElements widget you already use. Chat is one of moomu’s.
        </p>
      </div>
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
    showToast({ title: `Made ${o.name}`, description: 'It’s your own code now, so the Code tab is yours to change.' });
  };

  const remove = () => {
    const name = current.name;
    const was = store.list ?? [];
    store.change((l) => l.filter((o) => o.id !== current.id), { now: true });
    go(base, { replace: true });
    showToast({ title: `Deleted ${name}`, action: { label: 'Undo', onClick: () => store.change(() => was, { now: true }) } });
  };

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
      <nav aria-label={alerts ? 'Your alerts' : 'Your overlays'}>
        <ul className="flex flex-col gap-1">
          {items.map((o) => {
            const on = o.id === current.id;
            return (
              <li key={o.id}>
                <button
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
                      <span className="shrink-0 text-xs font-semibold text-brand-ink">On stream</span>
                    )}
                  </span>
                  <span className="text-sm text-muted-foreground">{describe(o, o.id === pinned?.id)}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="mt-4 px-4 text-sm text-muted-foreground">{list.length} of {MAX_ITEMS} used, alerts and overlays together.</p>
      </nav>

      <div className="flex min-w-0 flex-col gap-6">
        <Preview o={current} alerts={alerts} media={media} />

        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <h2 className="truncate text-2xl font-extrabold tracking-[-0.02em]">{current.name}</h2>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              {isLive ? 'This is the alert your OBS source plays.' : alerts ? 'Saved, but not the one on stream.' : 'Shows wherever its OBS source is.'}
            </p>
          </div>
          {can.edit && (
            <div className="flex flex-wrap gap-2">
              {alerts && !isLive && (
                <Button variant="secondary" className="min-h-11" onClick={() => {
                  store.showOnStream(current.id);
                  showToast({ title: `${current.name} plays on stream now`, description: 'Your OBS source switches over by itself.' });
                }}>
                  Show on stream
                </Button>
              )}
              <Button variant="secondary" className="min-h-11" onClick={copy}>
                <Copy className="size-4" aria-hidden /> Make a copy
              </Button>
              {!isPinned && (
                <DeleteButton onDelete={remove} labels={{ delete: 'Delete', confirm: `Delete ${current.name}?` }} className="min-h-11" />
              )}
              <Button variant="primary" className="min-h-11" onClick={() => go(`${base}/${current.id}`)}>Edit</Button>
            </div>
          )}
        </div>

        {link && <Setup link={link} alerts={alerts} />}
      </div>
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
  const [playing, setPlaying] = useState(true);
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const playKind = (kind: string) => {
    const k = kinds?.find((x) => x.kind === kind);
    stage.current?.play(kind, {
      durationMs: Math.min(k?.durationMs ?? 5000, 7000),
      imageUrl: media.url(k?.image),
      soundUrl: media.url(k?.sound),
      volume: k?.volume,
      ...(k && !k.showMessage ? { message: undefined } : {}),
    });
  };
  const playNext = () => {
    const e = order[next.current++ % order.length];
    playKind(e.kind);
  };
  const MIX = ['chat', 'follow', 'chat', 'subscriber', 'chat', 'cheer', 'chat', 'raid'];
  const playEvent = () => stage.current?.play(MIX[next.current++ % MIX.length]);

  // Start again from the first event when the picked design changes.
  useEffect(() => {
    next.current = 0;
    window.clearTimeout(timer.current);
  }, [o.id]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // Overlays get a live event every few seconds, so chat and lists move.
  useEffect(() => {
    if (alerts || !playing || reduce) return;
    const t = window.setInterval(playEvent, 2500);
    return () => window.clearInterval(t);
  });

  return (
    <div className="flex flex-col gap-2">
      <Stage
        ref={stage}
        title={`Preview of ${o.name}`}
        code={code}
        values={values}
        onLoaded={() => {
          if (alerts) {
            if (playing && !reduce) playNext();
          } else if (o.builtin === 'chat') {
            // moomu chat has its own sample conversation.
            stage.current?.press('testChat');
          } else {
            playEvent();
          }
        }}
        onDone={() => {
          if (!alerts || !playing || reduce) return;
          timer.current = window.setTimeout(playNext, 900);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        {alerts ? (
          <>
            <span className="mr-2 text-sm text-muted-foreground">Play</span>
            {order.map((e) => (
              <Button key={e.kind} variant="ghost" size="sm" className="min-h-11" onClick={() => { setPlaying(false); window.clearTimeout(timer.current); playKind(e.kind); }}>
                {e.name}
              </Button>
            ))}
          </>
        ) : (
          <Button variant="ghost" size="sm" className="min-h-11" onClick={() => setPlaying((p) => !p)}>
            {playing && !reduce ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
            {playing && !reduce ? 'Pause the made-up events' : 'Play made-up events'}
          </Button>
        )}
      </div>
    </div>
  );
}

/** Adding the link to OBS, folded away once it's in. */
function Setup({ link, alerts }: { link: string; alerts: boolean }) {
  const store = useOverlays();
  const { can } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const steps = (
    <div className="flex flex-col gap-4 pb-2">
      <ol className="flex list-decimal flex-col gap-2 pl-6 text-sm leading-6">
        <li>Copy the link. It works without signing in, so keep it to yourself.</li>
        <li>In OBS, add a Browser source to your scene and paste the link as its URL.</li>
        <li>Set the width to 1920 and the height to 1080, then stretch it over the whole canvas.</li>
        {alerts && <li>Every alert uses this one source. Show on stream picks which design it plays.</li>}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-xl bg-muted px-4 py-2 text-sm" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
          {link.replace(/token=[^&]+/, 'token=…')}
        </code>
        <CopyButton value={link} showLabel labels={{ copy: 'Copy link', copied: 'Copied' }} className="min-h-11" />
      </div>
      {can.own && (
        <p className="text-sm leading-6 text-muted-foreground">
          Someone saw your link?{' '}
          <button
            type="button"
            disabled={busy}
            className="font-semibold text-foreground underline underline-offset-4 disabled:opacity-60"
            onClick={async () => {
              setBusy(true);
              try {
                await store.rotate();
                showToast({ title: 'New links made', description: 'The old ones stop working. Paste the new ones into OBS.' });
              } catch (x) {
                showToast({ title: 'Couldn’t make new links', description: (x as Error).message, status: 'error' });
              } finally {
                setBusy(false);
              }
            }}
          >
            Make new links
          </button>{' '}
          and every old one stops working, for alerts and overlays alike.
        </p>
      )}
    </div>
  );
  return (
    <BouncyAccordion items={[{ id: 'obs', title: marked('Add it to OBS'), description: steps }]} collapsible defaultValue={null} />
  );
}

/** Pause, mute or skip what's playing on stream, for everyone watching. */
function QueueBar() {
  const { queue, setQueue } = useLive();
  const { api, can } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (!queue) return null;

  const act = async (what: 'pause' | 'resume' | 'mute' | 'unmute' | 'skip', done: string) => {
    setBusy(what);
    try {
      setQueue(await api.post<AlertQueue>(`alerts/${what}`));
      showToast({ title: done });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const waiting = queue.queued;
  const where = queue.overlaysConnected;
  const line = where === 0
    ? 'Your alert source isn’t open in OBS, so alerts wait until it is.'
    : queue.paused
      ? `Alerts are paused${waiting ? `, ${waiting} waiting` : ''}.`
      : queue.playing !== null
        ? `One alert on screen${waiting ? `, ${waiting} waiting` : ''}.`
        : 'Nothing playing. New alerts show as they come in.';

  return (
    <div className="flex flex-col gap-4 rounded-2xl bg-muted px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <p className="text-sm leading-6" role="status">
        {line}
        {queue.muted && ' Sounds are off.'}
      </p>
      {can.moderate && (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" className="min-h-11" disabled={!!busy}
            onClick={() => act(queue.paused ? 'resume' : 'pause', queue.paused ? 'Alerts are playing again' : 'Alerts paused. New ones wait.')}>
            {queue.paused ? <Play className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}
            {queue.paused ? 'Resume' : 'Pause'}
          </Button>
          <Button variant="secondary" size="sm" className="min-h-11" disabled={!!busy}
            onClick={() => act(queue.muted ? 'unmute' : 'mute', queue.muted ? 'Alert sounds are back on' : 'Alert sounds are off')}>
            {queue.muted ? <Volume2 className="size-4" aria-hidden /> : <VolumeX className="size-4" aria-hidden />}
            {queue.muted ? 'Sound on' : 'Mute'}
          </Button>
          <Button variant="secondary" size="sm" className="min-h-11" disabled={!!busy || queue.playing === null}
            onClick={() => act('skip', 'Skipped the alert on screen')}>
            <SkipForward className="size-4" aria-hidden /> Skip
          </Button>
        </div>
      )}
    </div>
  );
}

