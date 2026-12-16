import { StatefulButton } from '@/components/motion/button/stateful';
// /app/media: YouTube videos viewers ask for, and short clips they play with
// points or a tip. Both play on the media overlay, its own browser source.
// Server side: workers/edge/src/viewer_media.rs.
import { useEffect, useState } from 'react';
import { Pause, Play, Plus, SkipForward, X } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { InlineSlider } from '@/components/motion/range-slider-inline';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { A, go, usePath, useQuery } from '@/app/router';
import { Mark } from '@/app/brand/platforms';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { ago } from '../format';
import { Choice, FOLLOW_RULE, money, NumberBox, BrowserLink, Setting, Settings, seconds, ToggleSetting, useView, WHO, type Who } from '../kit';
import { MediaPick, useMedia } from '../overlays/Media';
import { Loading, Page, Section } from '../page';

interface VideoRules { enabled: boolean; who: Who; points: number; tip: number; maxSeconds: number; maxQueue: number; perViewer: number; approve: boolean }
interface MediaClip { name: string; file: string; points: number; tip: number; enabled: boolean }
interface ClipRules { enabled: boolean; who: Who; cooldownS: number; list: MediaClip[] }
interface MediaSettings { videos: VideoRules; clips: ClipRules; volume: number; liveOnly: boolean }
type Paid = { type: 'free' } | { type: 'points'; points: number } | { type: 'tip'; amount: string };
interface MediaItem { id: string; lane: 'video' | 'clip'; source: string; title: string; author: string; by: string; byId: string; byLogin: string; paid: Paid; held: boolean; at: number }
interface MediaView {
  settings: MediaSettings; queue: MediaItem[]; playing: { item: MediaItem; started: number; deadline: number }[];
  paused: boolean; history: MediaItem[]; overlays: number; pointsOn: boolean; pointsName: string; currency: string;
}

const LENGTHS = [30, 60, 120, 180, 300, 600, 900];
const COOLDOWNS = [0, 10, 30, 60, 120, 300, 600];
const TABS = [
  { id: 'queue', label: 'Queue' },
  { id: 'clips', label: 'Clips' },
  { id: 'rules', label: 'Rules' },
  { id: 'history', label: 'Played' },
] as const;
type Tab = (typeof TABS)[number]['id'];

const youtube = (id: string) => `https://youtu.be/${id}`;
const withOwn = (list: number[], v: number) => (list.includes(v) ? list : [...list, v].sort((a, b) => a - b));
const paid = (i: MediaItem, pointsName: string) =>
  i.paid.type === 'points' ? `${i.paid.points.toLocaleString()} ${pointsName}` : i.paid.type === 'tip' ? `tipped ${i.paid.amount}` : null;

export function Media() {
  const path = usePath();
  const asked = useQuery().get('tab');
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : 'queue';
  // Requests arrive from chat and tips, and videos end by themselves.
  const v = useView<MediaView>('viewer-media', 5000);

  return (
    <Page title="viewer media" lead="YouTube videos and short clips your viewers play on stream, with points, a tip or for free.">
      <Loading data={v.view} error={v.error} retry={v.reload}>
        {(view) => (
          <div className="flex flex-col gap-8">
            <Tabs value={tab} onValueChange={(t) => go(t === 'queue' ? path : `${path}?tab=${t}`, { replace: true })} variant="underline" className="page-tabs">
              <TabsList aria-label="Part of viewer media">
                {TABS.map((t) => (
                  <TabsTrigger key={t.id} value={t.id} className="min-h-11 px-4">
                    {t.label}
                    {t.id === 'queue' && view.queue.length > 0 && <span className="ml-2 tabular-nums">{view.queue.length}</span>}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {tab === 'queue' && <Queue view={view} v={v} />}
            {tab === 'clips' && <Clips view={view} v={v} />}
            {tab === 'rules' && <Rules view={view} v={v} />}
            {tab === 'history' && <Played view={view} />}
          </div>
        )}
      </Loading>
    </Page>
  );
}

type V = ReturnType<typeof useView<MediaView>>;

function save(v: V, s: MediaSettings, done = 'Saved') {
  return v.run(v.api.post<MediaView>('viewer-media', s), done);
}

function Queue({ view, v }: { view: MediaView; v: V }) {
  const { can } = useChannel();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const act = (what: string, done: string) => void v.run(v.api.post<MediaView>(`viewer-media/${what}`), done);
  const item = (id: string, what: string, done: string) => void v.run(v.api.post<MediaView>(`viewer-media/${encodeURIComponent(id)}/${what}`), done);
  const video = view.playing.find((p) => p.item.lane === 'video');
  const clip = view.playing.find((p) => p.item.lane === 'clip');
  const videos = view.queue.filter((i) => i.lane === 'video');
  const clips = view.queue.filter((i) => i.lane === 'clip');
  const s = view.settings;

  const add = async () => {
    setBusy(true);
    if (await v.run(v.api.post<MediaView>('viewer-media/add', { link: link.trim() }), 'Added to the queue')) setLink('');
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-8">
      <section aria-label="On stream now" className="flex flex-col gap-4 rounded-3xl bg-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm font-medium text-muted-foreground">
            {view.paused
              ? 'Paused. Nothing new starts until you resume.'
              : view.overlays === 0
                ? 'The media overlay isn’t connected, so nothing plays yet.'
                : `Playing in ${view.overlays === 1 ? 'one place' : `${view.overlays} places`}.`}
          </p>
          {can.moderate && (
            view.paused
              ? <Button variant="primary" className="min-h-11" onClick={() => act('resume', 'Resumed')}><Play className="size-4" aria-hidden />Resume</Button>
              : <Button variant="secondary" className="min-h-11" onClick={() => act('pause', 'Paused. Requests wait for you')}><Pause className="size-4" aria-hidden />Pause</Button>
          )}
        </div>
        <Now label="Video" playing={video?.item} pointsName={view.pointsName} empty="No video playing."
          onSkip={can.moderate && video ? () => act('skip', 'Video skipped') : undefined} />
        <Now label="Clip" playing={clip?.item} pointsName={view.pointsName} empty="No clip playing."
          onSkip={can.moderate && clip ? () => act('skip-clip', 'Clip stopped') : undefined} />
      </section>

      <BrowserLink widget="media" title={view.overlays ? 'Media overlay setup' : 'Add the media overlay to OBS or Meld Studio'} open={view.overlays === 0} />

      <Section
        title="Videos waiting"
        lead={s.videos.enabled
          ? `Viewers add them with !vr and a YouTube link. Each plays up to ${seconds(s.videos.maxSeconds)}.`
          : 'Video requests are off. Turn them on under Rules.'}
        actions={can.moderate && videos.length > 0
          ? <DeleteButton onDelete={() => v.run(v.api.post<MediaView>('viewer-media/clear'), 'Queue cleared. Points went back')} showLabel labels={{ delete: 'Clear all', confirm: 'Clear every video?', deleted: 'Cleared' }} className="min-h-11" />
          : undefined}
      >
        {can.moderate && (
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (link.trim()) void add(); }}>
            <Input aria-label="YouTube link" placeholder="Paste a YouTube link" leftIcon={<Mark brand="youtube" />} value={link} maxLength={200} onChange={setLink}
              className="min-w-0 flex-1 basis-64" classNames={{ input: 'min-h-11' }} />
            <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Adding'} type="submit" variant="secondary" className="min-h-11" disabled={busy || !link.trim()}>
              <Plus className="size-4" aria-hidden />{'Add video'}
            </StatefulButton>
          </form>
        )}
        {videos.length === 0
          ? <p className="text-sm text-muted-foreground">No videos waiting.</p>
          : (
            <ol className="flex flex-col divide-y divide-border">
              {videos.map((i, n) => (
                <li key={i.id} className="flex flex-wrap items-center gap-4 py-4">
                  <span className="w-8 shrink-0 text-sm font-semibold tabular-nums text-muted-foreground" aria-hidden>{n + 1}</span>
                  <div className="min-w-0 flex-1 basis-48">
                    <a href={youtube(i.source)} target="_blank" rel="noreferrer" className="block truncate font-semibold hover:underline">{i.title}</a>
                    <p className="truncate text-sm text-muted-foreground">
                      {[`from ${i.by}`, i.author, paid(i, view.pointsName)].filter(Boolean).join(' · ')}
                    </p>
                    {i.held && <p className="text-sm font-medium text-warning">Waiting for you or a moderator to approve it</p>}
                  </div>
                  {can.moderate && (
                    <div className="flex items-center gap-2">
                      {i.held && <Button variant="secondary" size="sm" className="min-h-11" onClick={() => item(i.id, 'approve', 'Approved')}>Approve</Button>}
                      <Button variant="ghost" size="icon" className="size-11" aria-label={`Remove ${i.title}`}
                        onClick={() => item(i.id, 'remove', i.paid.type === 'points' ? 'Removed. Their points went back' : 'Removed')}>
                        <X className="size-4" aria-hidden />
                      </Button>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          )}
      </Section>

      {clips.length > 0 && (
        <Section title="Clips waiting" lead="Clips play over the video one at a time.">
          <ul className="flex flex-col divide-y divide-border">
            {clips.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0">
                  <p className="font-semibold">!sound {i.title}</p>
                  <p className="text-sm text-muted-foreground">{[`from ${i.by}`, paid(i, view.pointsName)].filter(Boolean).join(' · ')}</p>
                </div>
                {can.moderate && (
                  <Button variant="ghost" size="icon" className="size-11" aria-label={`Remove !sound ${i.title}`} onClick={() => item(i.id, 'remove', 'Removed')}>
                    <X className="size-4" aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

function Now({ label, playing, pointsName, empty, onSkip }: { label: string; playing?: MediaItem; pointsName: string; empty: string; onSkip?: () => void }) {
  return (
    <div className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1 border-t border-border pt-4 sm:grid-cols-[4rem_1fr_auto]">
      <span className="col-span-full text-sm font-semibold text-muted-foreground sm:col-auto">{label}</span>
      <div className="min-w-0 flex-1">
        {playing ? (
          <>
            {playing.lane === 'video'
              ? <a href={youtube(playing.source)} target="_blank" rel="noreferrer" className="block line-clamp-2 text-base font-semibold hover:underline">{playing.title}</a>
              : <p className="truncate text-lg font-bold">!sound {playing.title}</p>}
            <p className="break-words text-sm text-muted-foreground">{[`from ${playing.by}`, paid(playing, pointsName)].filter(Boolean).join(' · ')}</p>
          </>
        ) : <p className="text-base text-muted-foreground">{empty}</p>}
      </div>
      {onSkip && (
        <Button variant="secondary" size="sm" className="min-h-11" onClick={onSkip}>
          <SkipForward className="size-4" aria-hidden />Skip
        </Button>
      )}
    </div>
  );
}

function Clips({ view, v }: { view: MediaView; v: V }) {
  const { can } = useChannel();
  const media = useMedia();
  const s = view.settings;
  const c = s.clips;
  const ro = !can.edit;
  const set = (p: Partial<ClipRules>, done?: string) => save(v, { ...s, clips: { ...c, ...p } }, done);
  const setClip = (at: number, p: Partial<MediaClip>) => void set({ list: c.list.map((x, j) => (j === at ? { ...x, ...p } : x)) });
  const [adding, setAdding] = useState(false);

  return (
    <div className="flex flex-col gap-8">
      <Settings>
        <ToggleSetting title="Clips" desc="Viewers play a clip with !sound and its name, like !sound airhorn. Each plays over the video for up to a minute."
          on={c.enabled} disabled={ro} onChange={(on) => void set({ enabled: on }, on ? 'Clips are on' : 'Clips are off')} />
        <Setting title="Who can play clips" desc={c.who === 'followers' ? FOLLOW_RULE + ' Tips can still play clips.' : 'Tips play clips whoever sends them.'}>
          <Choice label="Who can play clips" value={c.who} options={WHO} disabled={ro} onChange={(w) => void set({ who: w })} />
        </Setting>
        <Setting title="Wait between clips" desc="For everyone but you and your moderators.">
          <Choice label="Wait between clips" value={c.cooldownS} disabled={ro} onChange={(n) => void set({ cooldownS: n })}
            options={withOwn(COOLDOWNS, c.cooldownS).map((n) => ({ value: n, label: n === 0 ? 'No wait' : seconds(n) }))} />
        </Setting>
      </Settings>

      <Section title="Your clips" lead={`Set a cost in ${view.pointsName}, a tip price in ${view.currency}, or both. 0 points makes a clip free; a 0 tip means tips can’t play it.`}
        actions={!ro && !adding ? <Button variant="secondary" className="min-h-11" disabled={c.list.length >= 40} onClick={() => setAdding(true)}><Plus className="size-4" aria-hidden />Add a clip</Button> : undefined}>
        {adding && <NewClip media={media} taken={c.list.map((x) => x.name)} onCancel={() => setAdding(false)}
          onAdd={async (clip) => { if (await set({ list: [...c.list, clip] }, `Added !sound ${clip.name}`)) setAdding(false); }} />}
        {c.list.length === 0 && !adding && <p className="text-sm text-muted-foreground">No clips yet. Upload a short sound or video to start.</p>}
        <ul className="flex flex-col divide-y divide-border">
          {c.list.map((clip, i) => (
            <li key={`${i}:${clip.name}`} className="flex flex-col gap-4 py-4 lg:flex-row lg:items-end">
              <div className="flex min-w-0 items-center gap-4 lg:w-48 lg:self-center">
                <Switch checked={clip.enabled} disabled={ro} onCheckedChange={(on) => setClip(i, { enabled: on })} ariaLabel={`!sound ${clip.name} on or off`} />
                <span className="truncate font-semibold">!sound {clip.name}</span>
              </div>
              <div className="grid flex-1 grid-cols-2 gap-4 sm:grid-cols-[1fr_auto_auto]">
                <div className="col-span-2 sm:col-span-1"><MediaPick media={media} kind="any" label="File" value={clip.file} onChange={(f) => { if (f) setClip(i, { file: f }); }} /></div>
                <Labelled label={view.pointsName}>
                  <NumberBox label={`!sound ${clip.name} cost in ${view.pointsName}`} value={clip.points} max={10_000_000} disabled={ro} onCommit={(n) => setClip(i, { points: n })} />
                </Labelled>
                <Labelled label={`Tip, ${view.currency}`}>
                  <NumberBox label={`Tip that plays !sound ${clip.name}`} value={clip.tip} decimals={2} disabled={ro} onCommit={(n) => setClip(i, { tip: n })} />
                </Labelled>
              </div>
              <div className="flex items-center gap-2">
                {can.moderate && (
                  <Button variant="ghost" size="sm" className="min-h-11"
                    onClick={() => void v.run(v.api.post<MediaView>(`viewer-media/${encodeURIComponent(clip.name)}/test`), view.overlays ? `Playing !sound ${clip.name}` : 'Sent. Open the media overlay to see it')}>
                    <Play className="size-4" aria-hidden />Try it
                  </Button>
                )}
                {!ro && <DeleteButton onDelete={() => set({ list: c.list.filter((_, j) => j !== i) }, `Removed !sound ${clip.name}`)} labels={{ delete: 'Remove', confirm: `Remove !sound ${clip.name}?` }} className="min-h-11" />}
              </div>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function Labelled({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-sm font-semibold">{label}</span>
      {children}
    </div>
  );
}

function NewClip({ media, taken, onAdd, onCancel }: { media: ReturnType<typeof useMedia>; taken: string[]; onAdd: (c: MediaClip) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState('');
  const [file, setFile] = useState<string | undefined>();
  const clean = name.trim().toLowerCase().replace(/^!/, '');
  const bad = !clean ? undefined : !/^[a-z0-9_-]{1,20}$/.test(clean) ? 'Use letters, digits, - or _, up to 20.' : taken.includes(clean) ? 'Another clip already has that name.' : undefined;
  const ready = !!clean && !bad && !!file;
  return (
    <form className="flex flex-col gap-4 rounded-3xl bg-muted p-6" onSubmit={(e) => { e.preventDefault(); if (ready) void onAdd({ name: clean, file: file!, points: 0, tip: 0, enabled: true }); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label="Name viewers type after !sound" placeholder="airhorn" value={name} maxLength={21} onChange={setName} error={bad} autoFocus classNames={{ input: 'min-h-11' }} />
        <MediaPick media={media} kind="any" label="Sound or video" value={file} onChange={setFile} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" className="min-h-11" disabled={!ready}>Add clip</Button>
      </div>
    </form>
  );
}

function Rules({ view, v }: { view: MediaView; v: V }) {
  const ro = !useChannel().can.edit;
  const s = view.settings;
  const r = s.videos;
  const set = (p: Partial<VideoRules>, done?: string) => void save(v, { ...s, videos: { ...r, ...p } }, done);
  return (
    <div className="flex flex-col gap-8">
      <Settings>
        <ToggleSetting title="Video requests" desc="Viewers ask with !vr and a YouTube link, or with a link in a tip."
          on={r.enabled} disabled={ro} onChange={(on) => set({ enabled: on }, on ? 'Video requests are on' : 'Video requests are off')} />
        <Setting title="Who can ask" desc={r.who === 'followers' ? FOLLOW_RULE : 'You and your moderators can always ask.'}>
          <Choice label="Who can ask" value={r.who} options={WHO} disabled={ro} onChange={(w) => set({ who: w })} />
        </Setting>
        <Setting title={`Cost in ${view.pointsName}`}
          desc={view.pointsOn ? 'Given back if the video is removed or can’t play. 0 makes it free.' : <>Points are off, so videos are free in chat. You can turn them on in <A href="/app/points" className="font-semibold underline">Points</A>.</>}>
          <NumberBox label={`Video cost in ${view.pointsName}`} value={r.points} max={10_000_000} disabled={ro} onCommit={(n) => set({ points: n })} />
        </Setting>
        <Setting title="Tip that adds a video" desc={`A tip of at least ${r.tip ? money(r.tip, view.currency) : 'this much'} can carry a YouTube link. 0 means tips can’t add videos.`}>
          <NumberBox label="Tip that adds a video" value={r.tip} decimals={2} disabled={ro} suffix={view.currency} onCommit={(n) => set({ tip: n })} />
        </Setting>
        <Setting title="Longest a video plays" desc="Longer videos stop here and the next one starts.">
          <Choice label="Longest a video plays" value={r.maxSeconds} disabled={ro} onChange={(n) => set({ maxSeconds: n })}
            options={withOwn(LENGTHS, r.maxSeconds).map((n) => ({ value: n, label: seconds(n) }))} />
        </Setting>
        <Setting title="Videos in the queue">
          <NumberBox label="Videos in the queue" value={r.maxQueue} min={1} max={50} disabled={ro} onCommit={(n) => set({ maxQueue: n })} />
        </Setting>
        <Setting title="Videos one viewer can have waiting">
          <NumberBox label="Videos one viewer can have waiting" value={r.perViewer} min={1} max={r.maxQueue} disabled={ro} onCommit={(n) => set({ perViewer: n })} />
        </Setting>
        <ToggleSetting title="Approve each video first" desc="Videos wait in the queue until you or a moderator approves them. Yours never wait."
          on={r.approve} disabled={ro} onChange={(on) => set({ approve: on })} />
        <ToggleSetting title="Only while you’re live" desc="Covers clips too. Offline, viewers can’t add videos or play clips."
          on={s.liveOnly} disabled={ro} onChange={(on) => void save(v, { ...s, liveOnly: on })} />
        <Setting title="Volume" desc="Clips play at this volume. A video drops to a third while a clip plays over it.">
          <Volume value={s.volume} disabled={ro} onCommit={(n) => void save(v, { ...s, volume: n })} />
        </Setting>
      </Settings>
      <Notice>Who can use !vr, !sound and !skipvideo in chat is set with your other commands on <A href="/app/commands" className="font-semibold underline">Commands</A>.</Notice>
    </div>
  );
}

/** A slider that saves once it stops moving. */
function Volume({ value, disabled, onCommit }: { value: number; disabled?: boolean; onCommit: (n: number) => void }) {
  const [n, setN] = useState(value);
  useEffect(() => setN(value), [value]);
  useEffect(() => {
    if (n === value) return;
    const t = window.setTimeout(() => onCommit(n), 600);
    return () => window.clearTimeout(t);
  }, [n, value, onCommit]);
  return (
    <div className="w-56">
      <InlineSlider value={n} min={0} max={100} step={5} showTicks={false} disabled={disabled} onValueChange={setN} label="Volume" format={(x) => `${x}%`} />
    </div>
  );
}

function Played({ view }: { view: MediaView }) {
  if (view.history.length === 0) return <p className="text-sm text-muted-foreground">Videos and clips show up here once they’ve played.</p>;
  return (
    <ul className="flex flex-col divide-y divide-border">
      {view.history.map((i) => (
        <li key={i.id} className="flex items-center justify-between gap-4 py-4">
          <div className="min-w-0">
            {i.lane === 'video'
              ? <a href={youtube(i.source)} target="_blank" rel="noreferrer" className="block truncate font-semibold hover:underline">{i.title}</a>
              : <p className="truncate font-semibold">!sound {i.title}</p>}
            <p className="truncate text-sm text-muted-foreground">{[`from ${i.by}`, paid(i, view.pointsName)].filter(Boolean).join(' · ')}</p>
          </div>
          <span className="shrink-0 text-sm text-muted-foreground">{ago(i.at)}</span>
        </li>
      ))}
    </ul>
  );
}
