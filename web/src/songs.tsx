// The Song requests page: where requests go, what Spotify plays, the requests
// waiting, and the rules and chat commands for them. !sr adds songs straight to
// the streamer's Spotify queue; the rules match crates/moomu-core/src/songs.rs.

import { ActionLink } from './actions';
import { Mosaic } from './Mosaic';
import { TaskPanel, TaskViews } from './TaskViews';
import { useCallback, useEffect, useState } from 'react';
import { api, type Builtin, type BotView, type BuiltinSetting, type BannedSong, type Song, type SongSettings, type SongsView, type SongWho, type UserLevel } from './api';
import { useChannel } from './channel';
import { Select } from './dropdown';
import { NumberField } from './moderation';
import { Card, PageHead } from './pages';
import { errorText, Icon, SkelCard, Switch, useToast } from './ui';

export const SONG_WHO: { id: SongWho; label: string }[] = [
  { id: 'everyone', label: 'Everyone' },
  { id: 'followers', label: 'Followers and up' },
  { id: 'subscriber', label: 'Subscribers and up' },
  { id: 'vip', label: 'VIPs and up' },
  { id: 'moderator', label: 'Moderators only' },
];
const CMD_WHO: { id: UserLevel; label: string }[] = [
  { id: 'everyone', label: 'Everyone' },
  { id: 'subscriber', label: 'Subscribers and up' },
  { id: 'vip', label: 'VIPs and up' },
  { id: 'moderator', label: 'Moderators' },
  { id: 'broadcaster', label: 'Only you' },
];
const ORDER: UserLevel[] = ['everyone', 'subscriber', 'vip', 'moderator', 'broadcaster'];
const LENGTHS = [180, 300, 420, 600, 900, 1200, 1800, 3600];
/** Where a song lives: Spotify, or YouTube for songs queued before Spotify. */
export function songLink(s: { track?: string; videoId: string }): string {
  return s.track ? `https://open.spotify.com/track/${s.track}` : `https://youtu.be/${s.videoId}`;
}

export function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** Where the song is now, moving on between reports while it plays. */
export function usePosition(positionMs: number, at: number, playing: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [playing]);
  return playing ? positionMs + Math.max(0, now - at) : positionMs;
}

export function SongsPage() {
  const ch = useChannel();
  const toast = useToast();
  const [view, setView] = useState<SongsView | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    api.songs(ch.key).then((v) => { setView(v); setFailed(false); }).catch(() => setFailed(true));
  }, [ch.key]);

  useEffect(() => {
    load();
    // Requests arrive from chat, and Spotify moves on by itself.
    const t = setInterval(() => { if (!document.hidden) load(); }, 5_000);
    return () => clearInterval(t);
  }, [load]);

  const run = async (p: Promise<SongsView>, done?: string) => {
    try {
      setView(await p);
      if (done) toast(done);
    } catch (x) {
      toast(errorText(x), true);
    }
  };

  const saveSettings = (s: SongSettings, done: string) => run(api.saveSongSettings(ch.key, s), done);

  return (
    <div className="page songs">
      <PageHead title="Song requests" desc="Viewers request tracks with !sr in chat.">
        {view && (
          <label className="sr-master">
            <span>{view.settings.enabled ? 'Taking requests' : 'Requests off'}</span>
            <Switch label="Song requests" on={view.settings.enabled} disabled={!ch.can.edit}
              onChange={(v) => void saveSettings({ ...view.settings, enabled: v }, v ? 'Song requests are on' : 'Song requests are off')} />
          </label>
        )}
      </PageHead>
      {failed && !view && <Card><div className="card-body"><p className="card-text">Could not load song requests. Refresh to try again.</p></div></Card>}
      {!view && !failed && <SkelCard rows={4} />}
      {view && (
        <TaskViews label="Song requests">
          <TaskPanel id="queue" label="Queue">
            <Service view={view} onSave={saveSettings} onRun={run} />
            {view.spotify.name && <NowPlaying view={view} onRun={run} />}
            {(view.spotify.name || view.requests.length > 0) && <Requests view={view} onRun={run} />}
          </TaskPanel>
          <TaskPanel id="rules" label="Rules">
            <Rules view={view} onSave={saveSettings} />
            {view.banned.length > 0 && <Banned list={view.banned} onRun={run} />}
          </TaskPanel>
          <TaskPanel id="commands" label="Commands">
            <SongCommands />
          </TaskPanel>
          <TaskPanel id="history" label="History">
            {view.history.length ? <History list={view.history} /> : <p className="empty">Songs appear here after they play.</p>}
          </TaskPanel>
        </TaskViews>
      )}
    </div>
  );
}

/** Where requests go, and the Spotify sign in that takes them. */
function Service({ view, onSave, onRun }: { view: SongsView; onSave(s: SongSettings, done: string): void; onRun(p: Promise<SongsView>, done?: string): void }) {
  const ch = useChannel();
  const current = view.settings.service ?? 'spotify';
  return (
    <div className="sr-svc">
      {current === 'spotify' ? <SpotifyLinkRow view={view} onRun={onRun} /> :
        <button type="button" className="btn" disabled={!ch.can.edit}
          onClick={() => onSave({ ...view.settings, service: 'spotify' }, 'Requests go to Spotify')}>
          Send requests to Spotify
        </button>}
    </div>
  );
}

function SpotifyLinkRow({ view, onRun }: { view: SongsView; onRun(p: Promise<SongsView>, done?: string): void }) {
  const ch = useChannel();
  const toast = useToast();
  const sp = view.spotify;
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const u = new URL(location.href);
    const r = u.searchParams.get('spotify');
    if (!r) return;
    if (r === 'connected') toast('Spotify connected');
    else toast(r === 'expired' ? 'That Spotify sign in took too long. Try again.' : 'Spotify did not connect. Try again.', true);
    u.searchParams.delete('spotify');
    history.replaceState(null, '', u.pathname + u.search);
  }, [toast]);

  const connect = async () => {
    setBusy(true);
    try {
      location.href = (await api.spotifyConnect(ch.key)).url;
    } catch (x) {
      toast(errorText(x), true);
      setBusy(false);
    }
  };
  const connectBtn = (label: string, primary: boolean) => sp.ready && ch.can.own ? (
    <button className={'btn sm' + (primary ? ' primary' : '')} type="button" disabled={busy} onClick={() => void connect()}>
      {busy ? 'Opening Spotify' : label}
    </button>
  ) : null;


  if (!sp.name) {
    return (
      <section className="start-panel">
        <Mosaic shape="track" />
        <h2>Play requests through Spotify</h2>
        <p>{!sp.ready ? 'Spotify connections are currently unavailable.' : ch.can.own
          ? 'Connect Spotify Premium, then start playback on your streaming device. Accepted requests join your queue.'
          : 'The channel owner needs to connect Spotify Premium.'}</p>
        {connectBtn('Connect Spotify', true)}
        <ActionLink href="/app/songs?tab=rules">Set request limits</ActionLink>
      </section>
    );
  }
  if (!sp.ready) return <p className="notice">Spotify connections are currently unavailable.</p>;
  return (
    <>
      {sp.needsPremium && (
        <div className="notice warn">
          <span>Spotify turned the last request away because {sp.name} is not on Spotify Premium. Spotify only lets apps add to the queue for Premium accounts.</span>
        </div>
      )}
      {sp.needsReconnect && (
        <div className="notice">
          <span>Connect Spotify again so !songlike can save songs to your Liked Songs.</span>
          {connectBtn('Connect again', false)}
        </div>
      )}
      <div className="notice">
        <span>Requests go to the Spotify queue of {sp.name}. Keep Spotify playing on your streaming PC.</span>
        {ch.can.own && <button className="btn sm" type="button" onClick={() => onRun(api.spotifyDisconnect(ch.key), 'Spotify disconnected')}>Disconnect</button>}
      </div>
    </>
  );
}

function NowPlaying({ view, onRun }: { view: SongsView; onRun(p: Promise<SongsView>, done?: string): void }) {
  const ch = useChannel();
  const n = view.now;
  const req = n && n.requestId != null && view.playing?.id === n.requestId ? view.playing : null;
  const pos = usePosition(n?.positionMs ?? 0, n?.at ?? 0, !!n?.playing);
  const total = n?.durationMs ?? 0;
  const shown = Math.min(pos, total || pos);
  const pct = total ? Math.min(100, (shown / total) * 100) : 0;
  const link = n?.track ? `https://open.spotify.com/track/${n.track}` : null;

  return (
    <section className="sect" aria-labelledby="sr-now-title">
      <div className="sect-head"><div><h2 id="sr-now-title">Now playing</h2></div></div>
      <div className="card sr-now">
        {!n ? (
          <p className="empty"><Icon id="music" />{view.spotify.name ? 'Nothing is playing on Spotify.' : 'Connect Spotify to see what plays.'}</p>
        ) : (
          <>
            <div className="sr-now-row">
              <span className="tile" aria-hidden="true"><Icon id="music" /></span>
              <div className="sr-now-text">
                {link ? <a className="t1 sr-title" href={link} target="_blank" rel="noreferrer">{n.title}</a> : <div className="t1 sr-title">{n.title}</div>}
                <div className="t2">{[n.author, req ? `asked by ${req.by}` : 'from your Spotify', n.playing ? null : 'paused'].filter(Boolean).join(' · ')}</div>
              </div>
              {ch.can.moderate && (
                <div className="sr-ctl">
                  <button className="btn" type="button" onClick={() => onRun(api.skipSong(ch.key, n.requestId), 'Skipped')}>
                    <Icon id="skip" />Skip
                  </button>
                </div>
              )}
            </div>
            <div className="sr-time" aria-hidden={!total}>
              <span className="mono">{clock(shown / 1000)}</span>
              <span className="sr-bar"><span style={{ width: pct + '%' }} /></span>
              <span className="mono">{total ? clock(total / 1000) : '-'}</span>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function Requests({ view, onRun }: { view: SongsView; onRun(p: Promise<SongsView>, done?: string): void }) {
  const ch = useChannel();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const can = ch.can.moderate;
  const q = view.requests;
  const total = q.reduce((n, s) => n + s.durationS, 0);

  const add = async () => {
    setBusy(true);
    await onRun(api.addSong(ch.key, query), 'Added to your Spotify queue');
    setBusy(false);
    setQuery('');
  };

  const desc = [
    q.length ? `${q.length} song${q.length === 1 ? '' : 's'}, ${clock(total)} in all` : null,
    view.skipping ? `${view.skipping} removed song${view.skipping === 1 ? '' : 's'} will be skipped when Spotify reaches ${view.skipping === 1 ? 'it' : 'them'}` : null,
  ].filter(Boolean).join('. ') || undefined;

  return (
    <Card id="sr-queue" title="Requests" desc={desc}
      action={can && q.length > 0 ? <button className="btn sm" type="button" onClick={() => onRun(api.clearSongs(ch.key), 'Requests cleared')}>Clear all</button> : undefined}>
      {can && (
        <form className="sr-add" onSubmit={(e) => { e.preventDefault(); if (query.trim()) void add(); }}>
          <label className="search sr-add-field">
            <Icon id="search" /><span className="sr-only">Add a song</span>
            <input className="input" placeholder="Song name or Spotify link" value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <button className="btn" type="submit" disabled={busy || !query.trim()}><Icon id="plus" />{busy ? 'Adding' : 'Add'}</button>
        </form>
      )}
      <div className="grp">
        {q.length === 0 && <div className="empty">No requests waiting. Viewers add them with !sr and a song name or a Spotify link.</div>}
        {q.map((s, i) => (
          <div className="gr sr-row" key={s.id}>
            <span className="sr-num mono" aria-hidden="true">{i + 1}</span>
            <div className="gr-main">
              <a className="t1 sr-title" href={songLink(s)} target="_blank" rel="noreferrer">{s.title}</a>
              <div className="t2">{[s.author, clock(s.durationS)].filter(Boolean).join(' · ')}</div>
            </div>
            <span className="sr-by">{s.by}</span>
            {can && (
              <div className="gr-ctl">
                <button className="icon-btn" type="button" aria-label={`Remove ${s.title}, asked by ${s.by}`} title="Remove"
                  onClick={() => onRun(api.removeSong(ch.key, s.id), 'Removed. Moomu skips it when it comes up')}><Icon id="trash" /></button>
              </div>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

function Rules({ view, onSave }: { view: SongsView; onSave(s: SongSettings, done: string): void }) {
  const ch = useChannel();
  const s = view.settings;
  const ro = !ch.can.edit;
  const set = (p: Partial<SongSettings>) => onSave({ ...s, ...p }, 'Saved');
  const lengths = LENGTHS.includes(s.maxDurationS) ? LENGTHS : [...LENGTHS, s.maxDurationS].sort((a, b) => a - b);
  return (
    <Card id="sr-rules" title="Rules" desc="Moderators and you skip the per viewer limit.">
      <div className="grp">
        <div className="gr">
          <div className="gr-main"><div className="t1">Who can request</div><div className="t2">Followers needs the commands permission on the Commands page.</div></div>
          <div className="gr-ctl"><Select<SongWho> id="sr-who" value={s.who} disabled={ro} onChange={(v) => set({ who: v })} options={SONG_WHO.map((w) => ({ value: w.id, label: w.label }))} /></div>
        </div>
        <div className="gr">
          <div className="gr-main"><div className="t1">Longest song</div></div>
          <div className="gr-ctl"><Select<number> id="sr-len" value={s.maxDurationS} disabled={ro} onChange={(v) => set({ maxDurationS: v })} options={lengths.map((n) => ({ value: n, label: `${Math.round(n / 60)} minutes` }))} /></div>
        </div>
        <div className="gr">
          <div className="gr-main"><div className="t1">Songs in the queue</div><div className="t2">Requests wait for room once it is full.</div></div>
          <div className="gr-ctl"><NumberField label="Songs in the queue" value={s.maxQueue} min={1} max={200} onChange={(n) => set({ maxQueue: n })} /></div>
        </div>
        <div className="gr">
          <div className="gr-main"><div className="t1">Songs each viewer can have waiting</div></div>
          <div className="gr-ctl"><NumberField label="Songs each viewer can have waiting" value={s.maxPerUser} min={1} max={20} onChange={(n) => set({ maxPerUser: n })} /></div>
        </div>
        <div className="gr">
          <div className="gr-main"><div className="t1">Votes to skip</div><div className="t2">How many viewers !voteskip needs to skip the song playing.</div></div>
          <div className="gr-ctl"><NumberField label="Votes to skip" value={s.voteskipVotes ?? 3} min={1} max={50} onChange={(n) => set({ voteskipVotes: n })} /></div>
        </div>
        <div className="gr">
          <div className="gr-main"><div className="t1">Only while live</div><div className="t2">Viewers can't request songs while you are offline.</div></div>
          <div className="gr-ctl"><Switch label="Only while live" on={s.liveOnly} disabled={ro} onChange={(v) => set({ liveOnly: v })} /></div>
        </div>
      </div>
    </Card>
  );
}

/** The song commands, saved with the rest of the bot's settings. */
function SongCommands() {
  const ch = useChannel();
  const toast = useToast();
  const [view, setView] = useState<BotView | null>(null);
  useEffect(() => { api.bot(ch.key).then(setView).catch(() => setView(null)); }, [ch.key]);
  if (!view) return null;
  const list = view.builtins.filter((b) => b.group === 'music');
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
    <Card id="sr-cmds" title="Chat commands" desc={view.settings.enabled ? 'Who can use each one. !sr follows the Who can request rule too.' : 'These answer once the chat bot is on, on the Commands page.'}>
      <div className="grp">
        {list.length === 0 && <div className="empty">No song commands on this server yet.</div>}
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
                {b.name !== 'sr' && (
                  <Select<UserLevel> id={`sr-c-${b.name}`} value={s.level} disabled={!ch.can.edit} onChange={(v) => void setOne(b, { level: v })}
                    options={levels.map((l) => ({ value: l.id, label: l.label }))} />
                )}
                <Switch label={`!${b.name}`} on={s.enabled} disabled={!ch.can.edit} onChange={(v) => void setOne(b, { enabled: v })} />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function Banned({ list, onRun }: { list: BannedSong[]; onRun(p: Promise<SongsView>, done?: string): void }) {
  const ch = useChannel();
  return (
    <Card id="sr-banned" title="Banned songs" desc="Moderators ban songs with !bansong. These can't be requested.">
      <div className="grp">
        {list.map((b) => (
          <div className="gr" key={b.track}>
            <div className="gr-main">
              <a className="t1 sr-title" href={`https://open.spotify.com/track/${b.track}`} target="_blank" rel="noreferrer">{b.title}</a>
              {b.author && <div className="t2">{b.author}</div>}
            </div>
            {ch.can.moderate && (
              <div className="gr-ctl"><button className="btn sm" type="button" onClick={() => onRun(api.unbanSong(ch.key, b.track), `${b.title} can be requested again`)}>Unban</button></div>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

function History({ list }: { list: Song[] }) {
  return (
    <Card id="sr-history" title="Played">
      <div className="grp">
        {list.slice(0, 10).map((s) => (
          <div className="gr" key={s.id}>
            <div className="gr-main">
              <a className="t1 sr-title" href={songLink(s)} target="_blank" rel="noreferrer">{s.title}</a>
              <div className="t2">{s.by} · {clock(s.durationS)}</div>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
