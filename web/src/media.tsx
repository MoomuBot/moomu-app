// The Viewer media page: YouTube videos viewers ask for, and sound or video
// clips they play with points or a tip. Both show on the media overlay
// (`&widget=media`), its own Browser Source, one video at a time with clips
// over it. The rules match crates/moomu-core/src/viewer_media.rs, and the
// server side is workers/edge/src/viewer_media.rs.

import { TaskPanel, TaskViews } from './TaskViews';
import { useCallback, useEffect, useState } from 'react';
import { api, type Builtin, type BotView, type BuiltinSetting, type MediaClip, type MediaItem, type MediaSettings, type MediaView, type SongWho, type UserLevel } from './api';
import { useChannel } from './channel';
import { Select } from './dropdown';
import { MediaPick, Range, useMedia } from './mediaPick';
import { NumberField } from './moderation';
import { PageHead } from './pages';
import { SONG_WHO } from './songs';
import { ArmedButton, errorText, Icon, Row, Sect, SkelCard, Switch, useToast } from './ui';

const LENGTHS = [30, 60, 120, 180, 300, 600, 900];
const COOLDOWNS = [0, 10, 30, 60, 120, 300, 600];
const CMD_WHO: { id: UserLevel; label: string }[] = [
  { id: 'everyone', label: 'Everyone' },
  { id: 'subscriber', label: 'Subscribers and up' },
  { id: 'vip', label: 'VIPs and up' },
  { id: 'moderator', label: 'Moderators' },
  { id: 'broadcaster', label: 'Only you' },
];
const ORDER: UserLevel[] = ['everyone', 'subscriber', 'vip', 'moderator', 'broadcaster'];

type Run = (p: Promise<MediaView>, done?: string) => Promise<boolean>;

const youtube = (id: string) => `https://youtu.be/${id}`;
const lengthLabel = (n: number) => (n < 60 ? `${n} seconds` : n === 60 ? '1 minute' : `${Math.round(n / 60)} minutes`);
const paidText = (i: MediaItem, pointsName: string) =>
  i.paid.type === 'points' ? `${i.paid.points.toLocaleString()} ${pointsName}` : i.paid.type === 'tip' ? `tipped ${i.paid.amount}` : null;

export function MediaPage() {
  const ch = useChannel();
  const toast = useToast();
  const [view, setView] = useState<MediaView | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    api.viewerMedia(ch.key).then((v) => { setView(v); setFailed(false); }).catch(() => setFailed(true));
  }, [ch.key]);

  useEffect(() => {
    setView(null);
    load();
    // Requests arrive from chat and tips, and videos end by themselves.
    const t = setInterval(() => { if (!document.hidden) load(); }, 5_000);
    return () => clearInterval(t);
  }, [load]);

  const run: Run = async (p, done) => {
    try {
      setView(await p);
      if (done) toast(done);
      return true;
    } catch (x) {
      toast(errorText(x), true);
      return false;
    }
  };
  const save = (s: MediaSettings, done = 'Saved') => run(api.saveViewerMedia(ch.key, s), done);

  return (
    <div className="page vm-page">
      <PageHead title="Viewer media" />
      {failed && !view && <div className="notice danger" role="alert">Could not load viewer media. Refresh to try again.</div>}
      {!view && !failed && <SkelCard rows={4} />}
      {view && (
        <div className="stack">
          <TaskViews label="Viewer media">
            <TaskPanel id="videos" label="Queue">
              <OnStream view={view} onRun={run} />
              <Videos view={view} onRun={run} onSave={save} />
            </TaskPanel>
            <TaskPanel id="clips" label="Clips">
              <Clips view={view} onRun={run} onSave={save} />
            </TaskPanel>
            <TaskPanel id="rules" label="Playback rules">
              <VideoRules view={view} onSave={save} />
            </TaskPanel>
            <TaskPanel id="commands" label="Commands">
              <MediaCommands />
            </TaskPanel>
            <TaskPanel id="history" label="History">
              {view.history.length ? <Played view={view} /> : <p className="empty">Played videos and clips appear here.</p>}
            </TaskPanel>
          </TaskViews>
        </div>
      )}
    </div>
  );
}

/** The overlay link, what plays on it now, and the controls for both lanes. */
function OnStream({ view, onRun }: { view: MediaView; onRun: Run }) {
  const ch = useChannel();
  const toast = useToast();
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    api.overlay(ch.key).then((r) => setUrl(r.url + '&widget=media')).catch(() => setUrl(null));
  }, [ch.key]);
  const copy = async () => {
    if (!url) return;
    try { await navigator.clipboard.writeText(url); toast('Media link copied. Paste it into a Browser Source in OBS.'); } catch { toast('Your browser blocked copying. Use Open and copy its address instead.', true); }
  };
  const can = ch.can.moderate;
  const video = view.playing.find((p) => p.item.lane === 'video');
  const clip = view.playing.find((p) => p.item.lane === 'clip');
  const status = view.overlays === 0
    ? 'Add a 1920 × 1080 Browser Source in OBS and enable "Control audio via OBS".'
    : `Open in ${view.overlays === 1 ? 'one place' : `${view.overlays} places`}. Nothing plays while it is closed.`;

  return (
    <Sect title="On stream" id="vm-on"
      action={can ? (
        view.paused
          ? <button className="btn sm primary" type="button" onClick={() => void onRun(api.viewerMediaAction(ch.key, 'resume'), 'Viewer media resumed')}><Icon id="play" />Resume</button>
          : <button className="btn sm" type="button" onClick={() => void onRun(api.viewerMediaAction(ch.key, 'pause'), 'Paused. Requests wait until you resume')}><Icon id="pause" />Pause</button>
      ) : undefined}
      foot="Keep the link private: anyone with it can see and hear what viewers play. A Stream Deck key can skip the video too.">
      <details className="source-setup" open={view.overlays === 0}>
        <summary>{view.overlays ? 'Overlay connected' : 'Set up in OBS'} <Icon id="chevron-down" /></summary>
        <Row title="Media overlay" desc={status}>
        <span className="rd-link-btns">
          <button className="btn sm" type="button" disabled={!url} onClick={() => void copy()}><Icon id="copy" />Copy link</button>
          {url && <a className="btn sm" href={url + '&debug'} target="_blank" rel="noopener noreferrer"><Icon id="external" />Open</a>}
        </span>
        </Row>
      </details>
      {view.paused && <Row title={<span className="rd-bad">Paused</span>} desc="Nothing new starts until you resume. What was playing stops where it is." />}
      <NowRow label="Video" icon="video" playing={video} pointsName={view.pointsName}
        empty={view.queue.some((i) => i.lane === 'video') && !view.overlays ? 'Videos wait for the overlay to open.' : 'No video playing.'}
        onSkip={can && video ? () => void onRun(api.viewerMediaAction(ch.key, 'skip'), 'Video skipped') : undefined} />
      <NowRow label="Clip" icon="vol" playing={clip} pointsName={view.pointsName} empty="No clip playing."
        onSkip={can && clip ? () => void onRun(api.viewerMediaAction(ch.key, 'skip-clip'), 'Clip stopped') : undefined} />
    </Sect>
  );
}

function NowRow({ label, icon, playing, pointsName, empty, onSkip }: {
  label: string; icon: string; playing?: MediaView['playing'][number]; pointsName: string; empty: string; onSkip?: () => void;
}) {
  const i = playing?.item;
  return (
    <div className="gr vm-now">
      <span className="tile" aria-hidden="true"><Icon id={icon} /></span>
      <div className="gr-main">
        <div className="t2">{label}</div>
        {i ? (
          <>
            {i.lane === 'video'
              ? <a className="t1 sr-title" href={youtube(i.source)} target="_blank" rel="noreferrer">{i.title}</a>
              : <div className="t1 sr-title">!sound {i.title}</div>}
            <div className="t2">{[`asked by ${i.by}`, paidText(i, pointsName)].filter(Boolean).join(' · ')}</div>
          </>
        ) : <div className="t1 vm-quiet">{empty}</div>}
      </div>
      {onSkip && <div className="gr-ctl"><button className="btn sm" type="button" onClick={onSkip}><Icon id="skip" />Skip</button></div>}
    </div>
  );
}

function Videos({ view, onRun, onSave }: { view: MediaView; onRun: Run; onSave(s: MediaSettings, done?: string): Promise<boolean> }) {
  const ch = useChannel();
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const s = view.settings;
  const v = s.videos;
  const ro = !ch.can.edit;
  const can = ch.can.moderate;
  const q = view.queue.filter((i) => i.lane === 'video');
  const set = (p: Partial<typeof v>, done?: string) => void onSave({ ...s, videos: { ...v, ...p } }, done);


  const add = async () => {
    setBusy(true);
    if (await onRun(api.addViewerVideo(ch.key, link.trim()), 'Video added')) setLink('');
    setBusy(false);
  };

  return (
    <>
      <Sect title="Video requests" id="vm-videos"
        desc={q.length ? `${q.length} waiting. Each plays up to ${lengthLabel(v.maxSeconds)}.` : undefined}
        action={<>
          {can && q.length > 0 && <ArmedButton className="sm" armedText="Clear all?" onConfirm={() => void onRun(api.viewerMediaAction(ch.key, 'clear'), 'Queue cleared. Points went back')}>Clear all</ArmedButton>}
          <label className="sr-master">
            <span>{v.enabled ? 'Taking videos' : 'Videos off'}</span>
            <Switch label="Video requests" on={v.enabled} disabled={ro} onChange={(on) => set({ enabled: on }, on ? 'Video requests are on' : 'Video requests are off')} />
          </label>
        </>}>
        {can && (
          <form className="sr-add vm-add" onSubmit={(e) => { e.preventDefault(); if (link.trim()) void add(); }}>
            <label className="search sr-add-field">
              <Icon id="youtube" /><span className="sr-only">Add a YouTube video</span>
              <input className="input" placeholder="YouTube link" value={link} maxLength={200} onChange={(e) => setLink(e.target.value)} />
            </label>
            <button className="btn" type="submit" disabled={busy || !link.trim()}><Icon id="plus" />{busy ? 'Adding' : 'Add'}</button>
          </form>
        )}
        {q.length === 0 && <div className="empty">No videos waiting. Viewers add them with !vr and a YouTube link.</div>}
        {q.map((i, n) => (
          <div className={'gr sr-row' + (i.held ? ' vm-held' : '')} key={i.id}>
            <span className="sr-num mono" aria-hidden="true">{n + 1}</span>
            <div className="gr-main">
              <a className="t1 sr-title" href={youtube(i.source)} target="_blank" rel="noreferrer">{i.title}</a>
              <div className="t2">{[i.author, paidText(i, view.pointsName), i.held ? 'waiting for a moderator' : null].filter(Boolean).join(' · ')}</div>
            </div>
            <span className="sr-by">{i.by}</span>
            {can && (
              <div className="gr-ctl">
                {i.held && <button className="btn sm primary" type="button" onClick={() => void onRun(api.viewerMediaItem(ch.key, i.id, 'approve'), 'Approved')}><Icon id="check" />Approve</button>}
                <button className="icon-btn" type="button" aria-label={`Remove ${i.title}, asked by ${i.by}`} title="Remove"
                  onClick={() => void onRun(api.viewerMediaItem(ch.key, i.id, 'remove'), i.paid.type === 'points' ? 'Removed. Their points went back' : 'Removed')}><Icon id="trash" /></button>
              </div>
            )}
          </div>
        ))}
      </Sect>

    </>
  );
}

function VideoRules({ view, onSave }: { view: MediaView; onSave(s: MediaSettings, done?: string): Promise<boolean> }) {
  const ro = !useChannel().can.edit;
  const s = view.settings;
  const v = s.videos;
  const set = (p: Partial<typeof v>, done?: string) => void onSave({ ...s, videos: { ...v, ...p } }, done);
  const lengths = LENGTHS.includes(v.maxSeconds) ? LENGTHS : [...LENGTHS, v.maxSeconds].sort((a, b) => a - b);
  return (
    <>
      <Sect title="Video rules" id="vm-video-rules" foot="Moderators and you skip the cost and the per viewer limit. Tips always count, whoever sends them.">
        <Row title="Who can ask" desc="Followers needs the commands permission on the Commands page.">
          <Select<SongWho> id="vm-who" value={v.who} disabled={ro} onChange={(w) => set({ who: w })} options={SONG_WHO.map((w) => ({ value: w.id, label: w.label }))} />
        </Row>
        <Row title={`Cost in ${view.pointsName}`} desc={view.pointsOn ? 'Given back if the video is removed or can\'t play. 0 makes it free.' : 'Points are off, so videos are free in chat. Turn points on on the Points page.'}>
          <NumberField label={`Cost in ${view.pointsName}`} value={v.points} min={0} max={10_000_000} onChange={(n) => set({ points: n })} />
        </Row>
        <Row title="Tip that adds a video" desc={`In ${view.currency}. A tip this size or more can carry a YouTube link. 0 means tips can't.`}>
          <MoneyField label="Tip that adds a video" value={v.tip} disabled={ro} onChange={(n) => set({ tip: n })} />
        </Row>
        <Row title="Longest play" desc="Longer videos play this long, then the next one starts.">
          <Select<number> id="vm-len" value={v.maxSeconds} disabled={ro} onChange={(n) => set({ maxSeconds: n })} options={lengths.map((n) => ({ value: n, label: lengthLabel(n) }))} />
        </Row>
        <Row title="Videos in the queue">
          <NumberField label="Videos in the queue" value={v.maxQueue} min={1} max={50} onChange={(n) => set({ maxQueue: n })} />
        </Row>
        <Row title="Videos each viewer can have waiting">
          <NumberField label="Videos each viewer can have waiting" value={v.perViewer} min={1} max={v.maxQueue} onChange={(n) => set({ perViewer: n })} />
        </Row>
        <Row title="Approve each video first" desc="Videos wait here until a moderator approves them. Yours and your moderators' never wait.">
          <Switch label="Approve each video first" on={v.approve} disabled={ro} onChange={(on) => set({ approve: on })} />
        </Row>
        <Row title="Only while live" desc="Viewers can't ask for videos or play clips while you are offline. Applies to clips too.">
          <Switch label="Only while live" on={s.liveOnly} disabled={ro} onChange={(on) => void onSave({ ...s, liveOnly: on })} />
        </Row>
        <Row title="Volume" desc="Clips play at this volume. Videos drop to a third while a clip plays over them.">
          <Range label="Volume" value={s.volume} disabled={ro} onChange={(n) => void onSave({ ...s, volume: n })} />
        </Row>
      </Sect>
    </>
  );
}

/** A price in the streamer's currency, saved when the field is left. */
function MoneyField({ label, value, disabled, onChange }: { label: string; value: number; disabled?: boolean; onChange(n: number): void }) {
  const [text, setText] = useState(value ? String(value) : '0');
  useEffect(() => setText(value ? String(value) : '0'), [value]);
  const commit = () => {
    const n = Number(text.replace(',', '.'));
    const v = Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : value;
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <input className="input num-input" type="text" inputMode="decimal" aria-label={label} value={text} disabled={disabled}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
  );
}

function Clips({ view, onRun, onSave }: { view: MediaView; onRun: Run; onSave(s: MediaSettings, done?: string): Promise<boolean> }) {
  const ch = useChannel();
  const { media, upload, remove } = useMedia();
  const s = view.settings;
  const c = s.clips;
  const ro = !ch.can.edit;
  const set = (p: Partial<typeof c>, done?: string) => onSave({ ...s, clips: { ...c, ...p } }, done);
  const setClip = (at: number, patch: Partial<MediaClip>, done?: string) => set({ list: c.list.map((x, j) => (j === at ? { ...x, ...patch } : x)) }, done);
  const [adding, setAdding] = useState(false);
  const cooldowns = COOLDOWNS.includes(c.cooldownS) ? COOLDOWNS : [...COOLDOWNS, c.cooldownS].sort((a, b) => a - b);
  // Deleting a file takes away every clip that plays it, on the server too.
  const del = async (id: string) => {
    if (await remove(id)) await onRun(api.viewerMedia(ch.key));
  };

  return (
    <Sect title="Clips" id="vm-clips"
      desc="Short sounds or videos viewers play with !sound and a name, such as !sound airhorn. They play over a video, up to a minute each."
      action={<label className="sr-master">
        <span>{c.enabled ? 'Clips on' : 'Clips off'}</span>
        <Switch label="Clips" on={c.enabled} disabled={ro} onChange={(on) => void set({ enabled: on }, on ? 'Clips are on' : 'Clips are off')} />
      </label>}
      foot="Cost 0 makes a clip free in chat. A tip price of 0 means tips can't play it. Up to 5 clips wait their turn, one plays at a time.">
      <Row title="Who can play clips">
        <Select<SongWho> id="vm-clip-who" value={c.who} disabled={ro} onChange={(w) => void set({ who: w })} options={SONG_WHO.map((w) => ({ value: w.id, label: w.label }))} />
      </Row>
      <Row title="Time between clips" desc="For everyone. Your moderators and you skip it.">
        <Select<number> id="vm-clip-cd" value={c.cooldownS} disabled={ro} onChange={(n) => void set({ cooldownS: n })}
          options={cooldowns.map((n) => ({ value: n, label: n === 0 ? 'None' : lengthLabel(n) }))} />
      </Row>
      {c.list.map((clip, i) => (
        <ClipRow key={i + ':' + clip.name} clip={clip} files={media} pointsName={view.pointsName} currency={view.currency} disabled={ro}
          onChange={(p) => void setClip(i, p)} onUpload={upload} onDelete={del}
          onTest={() => void onRun(api.viewerMediaItem(ch.key, clip.name, 'test'), view.overlays ? `Playing !sound ${clip.name}` : 'Sent. Open the media overlay to see and hear it')}
          onRemove={() => void set({ list: c.list.filter((_, j) => j !== i) }, `Removed !sound ${clip.name}`)} />
      ))}
      {!ro && (
        adding
          ? <NewClip files={media} taken={c.list.map((x) => x.name)} onUpload={upload} onDelete={del} onCancel={() => setAdding(false)}
            onAdd={async (clip) => { if (await set({ list: [...c.list, clip] }, `Added !sound ${clip.name}`)) setAdding(false); }} />
          : <div className="gr"><button className="btn sm" type="button" disabled={c.list.length >= 40} onClick={() => setAdding(true)}><Icon id="plus" />Add a clip</button></div>
      )}
    </Sect>
  );
}

function ClipRow({ clip, files, pointsName, currency, disabled, onChange, onUpload, onDelete, onTest, onRemove }: {
  clip: MediaClip; files: ReturnType<typeof useMedia>['media']; pointsName: string; currency: string; disabled: boolean;
  onChange(p: Partial<MediaClip>): void; onUpload: ReturnType<typeof useMedia>['upload']; onDelete(id: string): Promise<unknown>;
  onTest(): void; onRemove(): void;
}) {
  const ch = useChannel();
  return (
    <div className={'gr vm-clip' + (clip.enabled ? '' : ' off')}>
      <div className="gr-main">
        <div className="t1"><span className="mono">!sound {clip.name}</span></div>
        <div className="vm-clip-fields">
          <MediaPick what="clip" id={`vm-file-${clip.name}`} value={clip.file} files={files} volume={100} disabled={disabled}
            onPick={(f) => { if (f) onChange({ file: f }); }} onUpload={onUpload} onDelete={onDelete} />
          <label className="vm-price"><span>{pointsName}</span>
            <NumberField label={`!sound ${clip.name} cost in ${pointsName}`} value={clip.points} min={0} max={10_000_000} onChange={(n) => onChange({ points: n })} />
          </label>
          <label className="vm-price"><span>Tip, {currency}</span>
            <MoneyField label={`Tip that plays !sound ${clip.name}`} value={clip.tip} disabled={disabled} onChange={(n) => onChange({ tip: n })} />
          </label>
        </div>
      </div>
      <div className="gr-ctl">
        {ch.can.moderate && <button className="btn sm" type="button" onClick={onTest}><Icon id="play" />Test</button>}
        <Switch label={`!sound ${clip.name}`} on={clip.enabled} disabled={disabled} onChange={(on) => onChange({ enabled: on })} />
        {!disabled && <button className="icon-btn" type="button" aria-label={`Remove !sound ${clip.name}`} title="Remove" onClick={onRemove}><Icon id="trash" /></button>}
      </div>
    </div>
  );
}

function NewClip({ files, taken, onUpload, onDelete, onAdd, onCancel }: {
  files: ReturnType<typeof useMedia>['media']; taken: string[]; onUpload: ReturnType<typeof useMedia>['upload']; onDelete(id: string): Promise<unknown>;
  onAdd(c: MediaClip): Promise<void>; onCancel(): void;
}) {
  const [name, setName] = useState('');
  const [file, setFile] = useState<string | undefined>();
  const clean = name.trim().toLowerCase().replace(/^!/, '');
  const bad = !clean ? null : !/^[a-z0-9_-]{1,20}$/.test(clean) ? 'Use letters, digits, - or _, up to 20.' : taken.includes(clean) ? 'Another clip has that name.' : null;
  const ready = !!clean && !bad && !!file;
  return (
    <form className="gr vm-new" onSubmit={(e) => { e.preventDefault(); if (ready) void onAdd({ name: clean, file: file!, points: 0, tip: 0, enabled: true }); }}>
      <div className="gr-main">
        <label className="t1" htmlFor="vm-new-name">New clip</label>
        <div className="vm-clip-fields">
          <span className="vm-word"><span className="mono faint">!sound</span>
            <input id="vm-new-name" className="input" placeholder="airhorn" value={name} maxLength={21} autoFocus onChange={(e) => setName(e.target.value)} />
          </span>
          <MediaPick what="clip" id="vm-new-file" value={file} files={files} volume={100} onPick={setFile} onUpload={onUpload} onDelete={onDelete} />
        </div>
        {bad && <div className="t2 rd-bad">{bad}</div>}
      </div>
      <div className="gr-ctl">
        <button className="btn sm" type="button" onClick={onCancel}>Cancel</button>
        <button className="btn sm primary" type="submit" disabled={!ready}>Add</button>
      </div>
    </form>
  );
}

/** The viewer media commands, saved with the rest of the bot's settings. */
function MediaCommands() {
  const ch = useChannel();
  const toast = useToast();
  const [view, setView] = useState<BotView | null>(null);
  useEffect(() => { api.bot(ch.key).then(setView).catch(() => setView(null)); }, [ch.key]);
  if (!view) return null;
  const list = view.builtins.filter((b) => b.group === 'media');
  const mine = (b: Builtin): BuiltinSetting => view.settings.builtins.find((x) => x.name === b.name) ?? { name: b.name, enabled: b.on, level: b.level, cooldown: b.cooldown };
  const setOne = async (b: Builtin, patch: Partial<BuiltinSetting>) => {
    const builtins = view.builtins.map((x) => (x.name === b.name ? { ...mine(x), ...patch } : mine(x)));
    try {
      setView(await api.saveBot(ch.key, { ...view.settings, builtins }));
      toast(`Saved !${b.name}`);
    } catch (x) {
      toast(errorText(x), true);
    }
  };
  return (
    <Sect title="Chat commands" id="vm-cmds" desc={view.settings.enabled ? 'Who can use each one. !vr and !sound follow the rules above too.' : 'These answer once the chat bot is on, on the Commands page.'}>
      {list.length === 0 && <div className="empty">No viewer media commands on this server yet.</div>}
      {list.map((b) => {
        const s = mine(b);
        const levels = CMD_WHO.filter((l) => ORDER.indexOf(l.id) >= ORDER.indexOf(b.min));
        return (
          <div className={'gr' + (s.enabled ? '' : ' off')} key={b.name}>
            <div className="gr-main">
              <div className="t1"><span className="mono">!{b.name}</span></div>
              <div className="t2">{b.about}{b.aliases.length ? `. Also ${b.aliases.map((a) => '!' + a).join(', ')}` : ''}</div>
            </div>
            <div className="gr-ctl">
              {b.name === 'skipvideo' && (
                <Select<UserLevel> id={`vm-c-${b.name}`} value={s.level} disabled={!ch.can.edit} onChange={(v) => void setOne(b, { level: v })}
                  options={levels.map((l) => ({ value: l.id, label: l.label }))} />
              )}
              <Switch label={`!${b.name}`} on={s.enabled} disabled={!ch.can.edit} onChange={(v) => void setOne(b, { enabled: v })} />
            </div>
          </div>
        );
      })}
    </Sect>
  );
}

function Played({ view }: { view: MediaView }) {
  return (
    <Sect title="Played" id="vm-history">
      {view.history.map((i) => (
        <Row key={i.id}
          title={i.lane === 'video' ? <a className="sr-title" href={youtube(i.source)} target="_blank" rel="noreferrer">{i.title}</a> : <span className="mono">!sound {i.title}</span>}
          desc={[i.by, paidText(i, view.pointsName)].filter(Boolean).join(' · ')} />
      ))}
    </Sect>
  );
}
