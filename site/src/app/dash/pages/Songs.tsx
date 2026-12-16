import { Card } from '@/components/motion/card';
import { StatefulButton } from '@/components/motion/button/stateful';
// /app/songs: songs viewers ask for with !sr, played through the streamer's
// Spotify queue. Server side: workers/edge/src/songs.rs.
import { useEffect, useState } from 'react';
import { Plus, Search, SkipForward, X } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { Mark } from '@/app/brand/platforms';
import { A, go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { useLive } from '../live';
import { Choice, FOLLOW_RULE, NumberBox, Setting, Settings, ToggleSetting, useView, WHO, type Who } from '../kit';
import { Loading, Page, Section } from '../page';
import { RequestSave, useRequestDraft } from './requestDraft';

interface SongSettings { enabled: boolean; service: 'spotify' | 'youtube' | 'soundcloud'; who: Who; maxQueue: number; maxPerUser: number; maxDurationS: number; liveOnly: boolean; voteskipVotes: number }
interface Song { id: number; track: string; videoId: string; title: string; author: string; durationS: number; by: string; byId: string; at: number; removed?: boolean }
interface NowPlaying { track: string; title: string; author: string; durationMs: number; positionMs: number; playing: boolean; requestId: number | null; at: number }
export interface SongsView {
  settings: SongSettings; now: NowPlaying | null; playing: Song | null; requests: Song[]; skipping: number; history: Song[];
  spotify: { ready: boolean; name: string | null; needsPremium: boolean; needsReconnect: boolean };
  banned: { track: string; title: string; author: string }[];
}

const LENGTHS = [180, 300, 420, 600, 900, 1200, 1800, 3600];
const TABS = [{ id: 'queue', label: 'Queue' }, { id: 'rules', label: 'Rules' }, { id: 'history', label: 'Played' }] as const;
type Tab = (typeof TABS)[number]['id'];
type V = ReturnType<typeof useView<SongsView>>;

/** Songs queued before Spotify played from YouTube. */
export const songLink = (s: { track?: string; videoId: string }) => (s.track ? `https://open.spotify.com/track/${s.track}` : `https://youtu.be/${s.videoId}`);

export function clock(secs: number) {
  const s = Math.max(0, Math.floor(secs));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

/** Where the song is now, moving on between reports while it plays. */
export function usePosition(positionMs: number, at: number, playing: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!playing) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [playing]);
  return playing ? positionMs + Math.max(0, now - at) : positionMs;
}

export function Songs() {
  const path = usePath();
  const asked = useQuery().get('tab');
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : 'queue';
  // Requests arrive from chat, and Spotify moves on by itself.
  const v = useView<SongsView>('songs', 5000);
  const { songs } = useLive();
  const { set } = v;
  useEffect(() => { if (songs) set(songs); }, [songs, set]);
  const { can } = useChannel();
  const draft = useRequestDraft(v.view?.settings, (_, patch) =>
    v.run(v.api.post<SongsView>('songs/changes', patch)));
  const s = draft.settings;

  return (
    <Page
      title="song requests"
      lead="Viewers ask for songs with !sr in chat, and they join your Spotify queue."
      actions={(
        <Switch className={s ? undefined : 'invisible'} checked={!!s?.enabled} disabled={!s || !can.edit} label="Song requests"
          onCheckedChange={(enabled) => draft.update({ enabled })} />
      )}
    >
      <SpotifyResult />
      <Loading data={v.view} error={v.error} retry={v.reload}>
        {(view) => (
          <div className="flex flex-col gap-8">
            <Tabs value={tab} onValueChange={(t) => go(t === 'queue' ? path : `${path}?tab=${t}`, { replace: true })} variant="underline" className="page-tabs">
              <TabsList aria-label="Part of song requests">
                {TABS.map((t) => (
                  <TabsTrigger key={t.id} value={t.id} className="min-h-11 px-4">
                    {t.label}
                    {t.id === 'queue' && view.requests.length > 0 && <span className="ml-2 tabular-nums">{view.requests.length}</span>}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {tab === 'queue' && <Queue view={view} v={v} />}
            {tab === 'rules' && s && <Rules view={view} v={v} s={s} set={draft.update} />}
            {tab === 'history' && <Played list={view.history} />}
            {can.edit && <RequestSave {...draft.controls} />}
          </div>
        )}
      </Loading>
    </Page>
  );
}

/** Spotify sends people back here with ?spotify=connected or a reason. */
function SpotifyResult() {
  const showToast = useToast();
  useEffect(() => {
    const u = new URL(location.href);
    const r = u.searchParams.get('spotify');
    if (!r) return;
    if (r === 'connected') showToast({ title: 'Spotify is connected', status: 'success' });
    else showToast({ title: 'Spotify didn’t connect', description: r === 'expired' ? 'The sign-in took too long. Try again.' : 'Try again.', status: 'error' });
    u.searchParams.delete('spotify');
    history.replaceState(null, '', u.pathname + u.search);
  }, [showToast]);
  return null;
}

function ConnectSpotify({ label, v, primary }: { label: string; v: V; primary?: boolean }) {
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  return (
    <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Opening Spotify'} variant={primary ? 'primary' : 'secondary'} className="min-h-11" disabled={busy} onClick={async () => {
      setBusy(true);
      try {
        location.href = (await v.api.post<{ url: string }>('songs/spotify/connect')).url;
      } catch (x) {
        showToast({ title: 'Spotify didn’t open', description: (x as Error).message, status: 'error' });
        setBusy(false);
      }
    }}>
      <Mark brand="spotify" className="size-5" />{label}
    </StatefulButton>
  );
}

function Queue({ view, v }: { view: SongsView; v: V }) {
  const { can } = useChannel();
  const sp = view.spotify;
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const q = view.requests;
  const total = q.reduce((n, s) => n + s.durationS, 0);

  if (view.settings.service !== 'spotify') {
    return (
      <div className="flex flex-col items-start gap-4">
        <p className="max-w-[56ch] text-base leading-7">Requests go somewhere other than Spotify on this channel, which moomu no longer plays from.</p>
        {can.edit && <Button variant="primary" className="min-h-11" onClick={() => void v.run(v.api.post<SongsView>('songs/changes', { service: 'spotify' }), 'Requests go to Spotify')}>Send requests to Spotify</Button>}
      </div>
    );
  }

  if (!sp.name) {
    return (
      <section className="flex flex-col items-start gap-4 rounded-3xl bg-card p-8">
        <div className="song-record"><Mark brand="spotify" className="size-7" /></div>
        <h2 className="text-2xl font-extrabold tracking-[-0.02em]">connect your Spotify.</h2>
        <p className="max-w-[52ch] text-base leading-7 text-muted-foreground">
          {!sp.ready
            ? 'Spotify can’t be connected right now.'
            : can.own
              ? 'Requests join your Spotify queue, so you need Spotify Premium and Spotify playing on your streaming computer.'
              : 'The channel owner needs to connect their Spotify Premium account.'}
        </p>
        {sp.ready && can.own && <ConnectSpotify label="Connect Spotify" v={v} primary />}
      </section>
    );
  }

  const add = async () => {
    setBusy(true);
    if (await v.run(v.api.post<SongsView>('songs/add', { query: query.trim() }), 'Added to your Spotify queue')) setQuery('');
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-8">
      {sp.needsPremium && <Notice tone="error">Spotify turned the last request away because {sp.name} isn’t on Spotify Premium. Spotify only lets apps add to the queue of Premium accounts.</Notice>}
      {sp.needsReconnect && (
        <Card size="compact" variant="muted" className="flex flex-row flex-wrap items-center justify-between gap-4 px-4 py-2">
          <p className="text-sm leading-6">Connect Spotify again so !songlike can save songs to your Liked Songs.</p>
          {can.own && <ConnectSpotify label="Connect again" v={v} />}
        </Card>
      )}

      <NowPlayingCard view={view} v={v} />

      <Section
        title="Requests"
        lead={[
          q.length ? `${q.length} song${q.length === 1 ? '' : 's'}, ${clock(total)} in all.` : 'Viewers add songs with !sr and a song name or a Spotify link.',
          view.skipping ? `${view.skipping === 1 ? 'One removed song is' : `${view.skipping} removed songs are`} still in Spotify’s queue and will be skipped when it gets there.` : '',
        ].filter(Boolean).join(' ')}
        actions={can.moderate && q.length > 0
          ? <DeleteButton onDelete={() => v.run(v.api.post<SongsView>('songs/clear'), 'Requests cleared')} showLabel labels={{ delete: 'Clear all', confirm: 'Clear every request?', deleted: 'Cleared' }} className="min-h-11" />
          : undefined}
      >
        {can.moderate && (
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); if (query.trim()) void add(); }}>
            <Input aria-label="Song name or Spotify link" placeholder="Song name or Spotify link" value={query} maxLength={200} onChange={setQuery}
              leftIcon={<Search className="size-4" aria-hidden />} className="min-w-0 flex-1 basis-64" classNames={{ input: 'min-h-11' }} />
            <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Adding'} type="submit" variant="secondary" className="min-h-11" disabled={busy || !query.trim()}>
              <Plus className="size-4" aria-hidden />{'Add song'}
            </StatefulButton>
          </form>
        )}
        {q.length > 0 && (
          <ol className="flex flex-col divide-y divide-border">
            {q.map((s, n) => (
              <li key={s.id} className="flex items-center gap-4 py-4">
                <span className="w-8 shrink-0 text-sm font-semibold tabular-nums text-muted-foreground" aria-hidden>{n + 1}</span>
                <div className="min-w-0 flex-1">
                  <a href={songLink(s)} target="_blank" rel="noreferrer" className="block truncate font-semibold hover:underline">{s.title}</a>
                  <p className="truncate text-sm text-muted-foreground">{[s.author, clock(s.durationS), `from ${s.by}`].filter(Boolean).join(' · ')}</p>
                </div>
                {can.moderate && (
                  <Button variant="ghost" size="icon" className="size-11" aria-label={`Remove ${s.title}`}
                    onClick={() => void v.run(v.api.post<SongsView>(`songs/${s.id}/remove`), 'Removed. moomu skips it when it comes up')}>
                    <X className="size-4" aria-hidden />
                  </Button>
                )}
              </li>
            ))}
          </ol>
        )}
      </Section>

      <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
        <p className="text-sm text-muted-foreground">Requests go to the Spotify queue of <span className="font-semibold text-foreground">{sp.name}</span>. Keep Spotify playing on your streaming computer.</p>
        {can.own && (
          <DeleteButton onDelete={() => v.run(v.api.post<SongsView>('songs/spotify/disconnect'), 'Spotify disconnected')} showLabel labels={{ delete: 'Disconnect', confirm: 'Disconnect Spotify?', deleted: 'Disconnected' }} className="min-h-11" />
        )}
      </div>
    </div>
  );
}

function NowPlayingCard({ view, v }: { view: SongsView; v: V }) {
  const { can } = useChannel();
  const n = view.now;
  const req = n && n.requestId != null && view.playing?.id === n.requestId ? view.playing : null;
  const pos = usePosition(n?.positionMs ?? 0, n?.at ?? 0, !!n?.playing);
  const total = n?.durationMs ?? 0;
  const shown = Math.min(pos, total || pos);
  const pct = total ? Math.min(100, (shown / total) * 100) : 0;

  return (
    <section aria-label="Playing now" className="flex flex-col gap-4 rounded-3xl bg-card p-6">
      {!n ? (
        <p className="flex items-center gap-2 text-base text-muted-foreground"><Mark brand="spotify" />Nothing is playing on Spotify.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-4">
            <Mark brand="spotify" chip className="size-12" />
            <div className="min-w-0 flex-1 basis-48">
              {n.track
                ? <a href={`https://open.spotify.com/track/${n.track}`} target="_blank" rel="noreferrer" className="block truncate text-xl font-extrabold tracking-[-0.02em] hover:underline">{n.title}</a>
                : <p className="truncate text-xl font-extrabold tracking-[-0.02em]">{n.title}</p>}
              <p className="truncate text-sm text-muted-foreground">
                {[n.author, req ? `asked for by ${req.by}` : 'from your own Spotify', n.playing ? null : 'paused'].filter(Boolean).join(' · ')}
              </p>
            </div>
            {can.moderate && (
              <Button variant="secondary" className="min-h-11" onClick={() => void v.run(v.api.post<SongsView>('songs/skip', { id: n.requestId }), 'Skipped')}>
                <SkipForward className="size-4" aria-hidden />Skip
              </Button>
            )}
          </div>
          <div className="flex items-center gap-4 text-sm tabular-nums text-muted-foreground" aria-hidden={!total}>
            <span>{clock(shown / 1000)}</span>
            <span role="progressbar" aria-label="Track progress" aria-valuenow={Math.round(pct)} className="relative h-1 flex-1 overflow-hidden rounded-full bg-muted">
              <span className="absolute inset-y-0 left-0 rounded-full bg-brand-ink" style={{ width: `${pct}%` }} />
            </span>
            <span>{total ? clock(total / 1000) : '-'}</span>
          </div>
        </>
      )}
    </section>
  );
}

function Rules({ view, v, s, set }: { view: SongsView; v: V; s: SongSettings; set: (p: Partial<SongSettings>) => void }) {
  const { can } = useChannel();
  const ro = !can.edit;
  return (
    <div className="flex flex-col gap-8">
      <Settings>
        <Setting title="Who can ask" desc={s.who === 'followers' ? FOLLOW_RULE : 'You and your moderators can always ask.'}>
          <Choice label="Who can ask" value={s.who} options={WHO} disabled={ro} onChange={(w) => set({ who: w })} />
        </Setting>
        <Setting title="Longest song" desc="Longer songs are turned away.">
          <Choice label="Longest song" value={s.maxDurationS} disabled={ro} onChange={(n) => set({ maxDurationS: n })}
            options={(LENGTHS.includes(s.maxDurationS) ? LENGTHS : [...LENGTHS, s.maxDurationS].sort((a, b) => a - b)).map((n) => ({ value: n, label: n >= 3600 ? `${n / 3600} hour` : `${Math.round(n / 60)} minutes` }))} />
        </Setting>
        <Setting title="Songs in the queue" desc="Once it’s full, new requests are turned away until a song plays.">
          <NumberBox draft label="Songs in the queue" value={s.maxQueue} min={1} max={200} disabled={ro} onCommit={(n) => set({ maxQueue: n })} />
        </Setting>
        <Setting title="Songs one viewer can have waiting" desc="You and your moderators have no limit.">
          <NumberBox draft label="Songs one viewer can have waiting" value={s.maxPerUser} min={1} max={20} disabled={ro} onCommit={(n) => set({ maxPerUser: n })} />
        </Setting>
        <Setting title="Votes to skip" desc="How many viewers !voteskip needs to skip the song that’s playing.">
          <NumberBox draft label="Votes to skip" value={s.voteskipVotes ?? 3} min={1} max={50} disabled={ro} onCommit={(n) => set({ voteskipVotes: n })} />
        </Setting>
        <ToggleSetting title="Only while you’re live" desc="Offline, viewers can’t ask for songs." on={s.liveOnly} disabled={ro} onChange={(on) => set({ liveOnly: on })} />
      </Settings>

      {view.banned.length > 0 && (
        <Section title="Banned songs" lead="Moderators ban a song with !bansong while it plays. Nobody can ask for these.">
          <ul className="flex flex-col divide-y divide-border">
            {view.banned.map((b) => (
              <li key={b.track} className="flex items-center justify-between gap-4 py-4">
                <div className="min-w-0">
                  <a href={`https://open.spotify.com/track/${b.track}`} target="_blank" rel="noreferrer" className="block truncate font-semibold hover:underline">{b.title}</a>
                  {b.author && <p className="truncate text-sm text-muted-foreground">{b.author}</p>}
                </div>
                {can.moderate && (
                  <Button variant="secondary" size="sm" className="min-h-11"
                    onClick={() => void v.run(v.api.post<SongsView>('songs/unban', { track: b.track }), `${b.title} can be asked for again`)}>Unban</Button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Notice>Who can use !sr, !skip, !voteskip and the other song commands is set with your other commands on <A href="/app/commands" className="font-semibold underline">Commands</A>.</Notice>
    </div>
  );
}

function Played({ list }: { list: Song[] }) {
  if (list.length === 0) return <p className="text-sm text-muted-foreground">Songs show up here once they’ve played.</p>;
  return (
    <ul className="flex flex-col divide-y divide-border">
      {list.slice(0, 20).map((s) => (
        <li key={s.id} className="flex items-center justify-between gap-4 py-4">
          <div className="min-w-0">
            <a href={songLink(s)} target="_blank" rel="noreferrer" className="block truncate font-semibold hover:underline">{s.title}</a>
            <p className="truncate text-sm text-muted-foreground">{[s.author, `from ${s.by}`].filter(Boolean).join(' · ')}</p>
          </div>
          <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{clock(s.durationS)}</span>
        </li>
      ))}
    </ul>
  );
}

