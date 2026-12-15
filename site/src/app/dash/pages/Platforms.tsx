// /app/platforms: link Kick, Twitch and YouTube to the channel, switch any of
// them off without unlinking, and see what works on each. None is the main
// one; the one the channel was made with stays linked while the account does.
import { useEffect, useState } from 'react';
import { Check, ExternalLink, Minus } from 'lucide-react';
import { Problem } from '@/app/api';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Switch } from '@/components/motion/switch';
import { BRANDS, Mark } from '@/app/brand/platforms';
import { A, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import type { Checks, ConnectionCheck } from '../checks';
import { useView } from '../kit';
import { Loading, Page, Section } from '../page';

type P = 'kick' | 'twitch' | 'youtube';
interface Caps { chatRead: boolean; chatSend: boolean; follows: boolean; subs: boolean; tips: boolean; raids: boolean; redemptions: boolean; moderation: boolean; liveStatus: boolean }
interface Account { id: string; login: string; name: string; avatar: string; url: string; linkedAt: number; live: boolean; followers?: number; needsRelink: boolean }
export interface PlatformView { platform: P; label: string; ready: boolean; capabilities: Caps; canEditTitle?: boolean; home?: boolean; account?: Account; enabled: boolean }

const ROWS: { key: keyof Caps; label: string }[] = [
  { key: 'chatRead', label: 'Chat in Activity and overlays' },
  { key: 'chatSend', label: 'Commands, timers and replies' },
  { key: 'moderation', label: 'Deleting and timing out' },
  { key: 'follows', label: 'Follow alerts' },
  { key: 'subs', label: 'Sub and membership alerts' },
  { key: 'tips', label: 'Bits, Kicks and Super Chats' },
  { key: 'raids', label: 'Raid alerts' },
  { key: 'redemptions', label: 'Channel point rewards' },
  { key: 'liveStatus', label: 'Knowing when you go live' },
];

const ABOUT: Record<P, string> = {
  kick: 'Use commands, timers and moderation in chat. Receive follows, subs, gifts, Kicks and channel point redemptions.',
  twitch: 'Use commands, timers and moderation in chat. Receive follows, subs, gifts, Bits, raids and channel point redemptions.',
  youtube: 'Use commands, timers and moderation in live chat. Receive memberships, gifts, Super Chats and Super Stickers. Replies use your channel.',
};

const FAIL: Record<string, string> = {
  off: 'can’t be linked right now.',
  token: 'didn’t finish signing in. Try again.',
  client: 'didn’t finish signing in. Try again in a moment.',
  redirect: 'didn’t finish signing in. Try again in a moment.',
  grant: 'sign-in expired or was already used. Link again.',
  profile: 'signed in, but moomu couldn’t read the account. Try again.',
  channel: 'didn’t link because the channel wasn’t found. Try again.',
  events: 'is linked, but its events didn’t start. Review the connection below.',
  signin: 'didn’t finish signing in. Try again.',
  scopes: 'didn’t give every permission moomu needs. Link again and allow all of them.',
  taken: 'account belongs to another Moomu channel. Sign in to that channel to manage its connection.',
  different: 'couldn’t reconnect. Choose the original account you used to create this channel.',
  yt_api_off: 'signed in, but YouTube isn’t answering moomu right now. Try again later.',
  yt_scope: 'signed in without letting moomu manage your YouTube. Link again and leave the YouTube box ticked on Google’s page.',
  yt_rate: 'is temporarily limiting requests. Wait a moment and try linking again.',
  yt_quota: 'couldn’t link because moomu reached its daily YouTube API limit. Try again after midnight Pacific.',
  yt_no_channel: 'signed in, but that Google account has no YouTube channel. Link again and pick the account that owns your channel.',
};

/** A viewer may also manage someone else’s channel. Link on their own dashboard. */
function PointsHelp() {
  const { can, me } = useChannel();
  if (!can.own) {
    const own = me.channels.find(channel => channel.role === 'owner');
    return own ? <>You’re viewing a team channel.{' '}
      <A className="font-medium text-brand-ink hover:underline" href={'/app/platforms?from=points&channel=' + encodeURIComponent(own.key)}>
        Open my connections
      </A> to link accounts for points.
    </> : <>Sign in to your own Moomu channel to link your accounts for points.</>;
  }
  return <>Use <strong>Link</strong> beside each platform you watch on and approve its permissions.
    This also connects your streaming account to your Moomu channel. Your linked accounts share one points balance for each channel you visit.</>;
}

export function Platforms() {
  const q = useQuery();
  const showToast = useToast();
  const v = useView<PlatformView[]>('platforms');
  const { view: checks, reload: reloadChecks, error: checksError } = useView<Checks>('checks');
  const ask = q.get('connect');
  const focus: P | null = ask === 'kick-edits' ? 'kick' : ask === 'kick' || ask === 'twitch' || ask === 'youtube' ? ask : null;
  const wantsEdits = ask === 'kick-edits';

  // Re-read local state when a pause expires. This does not call a provider
  // or retry a subscription, message or any other mutation.
  useEffect(() => {
    if (!checks || checksError) return;
    const until = Math.min(...checks.connections.map(c => c.retryAt ?? Infinity));
    if (!Number.isFinite(until)) return;
    const delay = Math.min(86_400_000, Math.max(1_000, until - checks.at + 250));
    const timer = window.setTimeout(() => void reloadChecks(), delay);
    return () => window.clearTimeout(timer);
  }, [checks, checksError, reloadChecks]);

  // The platform sends the streamer back here with how the link went.
  useEffect(() => {
    const r = q.get('link');
    if (!r) return;
    const p = q.get('platform') as P | null;
    const name = p && BRANDS[p] ? BRANDS[p].name : 'The account';
    if (r === 'done') showToast({ title: `${name} linked`, status: 'success' });
    else if (r === 'expired') showToast({ title: 'That sign-in took too long', description: 'Or it started in another browser. Try again.', status: 'error' });
    else showToast({ title: `${name} ${FAIL[q.get('why') ?? ''] ?? 'didn’t link. Try again.'}`, status: 'error' });
    history.replaceState(null, '', location.pathname);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (v.view && focus) document.getElementById(`pf-${focus}`)?.scrollIntoView({ block: 'center' });
  }, [v.view, focus]);

  return (
    <Page title="Connections" lead={q.get('from') === 'points' ? <PointsHelp /> : undefined}>
      <Loading data={v.view} error={v.error} retry={v.reload}>
        {(items) => {
          const view = [...items].sort((a,b) => a.label.localeCompare(b.label));
          return (
          <div className="flex flex-col gap-8">
            {checksError && <p role="status" className="text-sm">Couldn’t check connection details. <button type="button" className="underline underline-offset-4" onClick={() => void reloadChecks()}>Try again</button></p>}
            <ul className="flex flex-col gap-2">
              {view.map((p) => <Row key={p.platform} p={p} focus={focus === p.platform} wantsEdits={focus === p.platform && wantsEdits}
                check={checks?.connections.find(c => c.platform === p.platform)} reloadChecks={reloadChecks} setView={(n) => v.set(() => n)} />)}
            </ul>
            {view.some(p=>p.platform === 'twitch' && p.account && !p.account.needsRelink && p.enabled) && <EventRepair />}
            <details className="feature-guide"><summary>Compare platform features</summary><Matrix view={view}/></details>
          </div>
        ); }}
      </Loading>
    </Page>
  );
}

function Row({ p, focus, wantsEdits, check, reloadChecks, setView }: {
  p: PlatformView; focus: boolean; wantsEdits: boolean; check?: ConnectionCheck;
  reloadChecks: () => Promise<void>; setView: (v: PlatformView[]) => void;
}) {
  const { api, can, channel } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const a = p.account;
  const off = !!a && !p.enabled;
  const issue = a && !off && check?.enabled && check.state !== 'connected' ? check : undefined;
  const relink = !off && (!!a?.needsRelink || issue?.action === 'relink');
  const paused = issue?.state === 'paused' || issue?.state === 'unavailable';
  const canAllowEdits = p.platform === 'kick' && !!a && !relink && !paused && p.ready && !p.canEditTitle && !off;

  const link = async (edits = false) => {
    setBusy(edits ? 'edits' : 'link');
    try {
      location.href = (await api.post<{ url: string }>(`platforms/${p.platform}/link${edits ? '?edits=1' : ''}`)).url;
    } catch (x) {
      showToast({ title: `${p.label} didn’t open`, description: (x as Error).message, status: 'error' });
      setBusy(null);
    }
  };
  const run = async (what: 'refresh' | 'on' | 'off' | 'unlink', done: string) => {
    setBusy(what);
    try {
      setView(await api.post<PlatformView[]>(`platforms/${p.platform}/${what}`));
      showToast({ title: done, status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    } finally {
      // A failed refresh can still have learned that sign-in expired or
      // that the platform needs time before the next request.
      await reloadChecks();
      setBusy(null);
    }
  };

  const status = off ? `Switched off. moomu ignores ${p.label} and posts nothing there until you switch it back on.`
    : relink && !can.own ? 'Ask the owner to renew access.'
    : issue ? issue.detail
    : relink ? `Reconnect ${p.label} to restore access.`
    : wantsEdits && canAllowEdits ? 'Allow title edits so moomu Control can change your Kick title and category.'
    : focus && !a && p.ready ? `Link ${p.label} for Chat and Control.`
    : a ? (p.home && can.own ? 'You can disable this connection, but it cannot be unlinked.' : '')
    : !p.ready ? 'Connection unavailable.'
    : ABOUT[p.platform];

  return (
    <li id={`pf-${p.platform}`}
      className={cn('flex flex-col gap-4 rounded-3xl p-4 sm:flex-row sm:items-center', relink ? 'bg-danger/10' : focus ? 'bg-mist dark:bg-muted' : 'bg-card', off && 'opacity-80')}>
      <div className="flex min-w-0 flex-1 items-center gap-4">
        <Mark brand={p.platform} chip className="size-11 shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-baseline gap-x-2 font-semibold">
            {p.label}
            {a && (
              <a href={a.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 truncate text-sm font-normal underline-offset-4 hover:underline">
                {a.login ? `@${a.login}` : a.name}<ExternalLink className="size-3" aria-label="opens the channel" />
              </a>
            )}
          </p>
          {status && <p role={issue ? 'status' : undefined} className={cn('text-sm leading-5', relink ? 'text-danger' : 'opacity-75')}>
            {status}
            {!!issue?.retryAt && <> Try again after <time dateTime={new Date(issue.retryAt).toISOString()}>{new Date(issue.retryAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time>.</>}
          </p>}
        </div>
      </div>
      {can.own && (
        <div className="flex max-w-full flex-wrap items-center gap-2 sm:max-w-[56%] sm:justify-end">
          {canAllowEdits && <Button variant={wantsEdits ? 'primary' : 'secondary'} className="min-h-11" disabled={!!busy} onClick={() => void link(true)}>{busy === 'edits' ? 'Opening Kick' : 'Allow title edits'}</Button>}
          {a && !relink && !off && p.platform !== 'twitch' && <Button variant={issue?.action === 'refresh' ? 'secondary' : 'ghost'} className="min-h-11" disabled={!!busy || paused} aria-label={`Check ${p.label} again`} onClick={() => void run('refresh', `${p.label} is up to date`)}>{busy === 'refresh' ? 'Checking' : 'Check again'}</Button>}
          {relink && p.ready && (p.platform === 'twitch' && issue?.state === 'attention'
            ? <ButtonLink href={'/app/reconnect?channel=' + encodeURIComponent(channel.key)}>Renew permission</ButtonLink>
            : <Button variant="primary" className="min-h-11" disabled={!!busy} aria-label={`Link ${p.label} again`} onClick={() => void link()}>{busy === 'link' ? 'Opening' : 'Link again'}</Button>)}
          {a && !p.home && <Button variant="ghost" className="min-h-11" disabled={!!busy} aria-label={`Unlink ${p.label}`} onClick={() => void run('unlink', `${p.label} unlinked`)}>Unlink</Button>}
          {!a && p.ready && <Button variant={focus ? 'primary' : 'secondary'} className="min-h-11" disabled={!!busy} onClick={() => void link()}>{busy === 'link' ? `Opening ${p.label}` : `Link ${p.label}`}</Button>}
          {a && <Switch checked={p.enabled} disabled={!!busy} label={`Use ${p.label}`} onCheckedChange={(on) => void run(on ? 'on' : 'off', `${p.label} switched ${on ? 'on' : 'off'}`)} />}
        </div>
      )}
    </li>
  );
}

/** What works where, as each platform's API allows it. */
function Matrix({ view }: { view: PlatformView[] }) {
  return (
    <Section title="What works where" lead="A check marks features available in moomu.">
      <div className="overflow-x-auto rounded-3xl bg-card">
        <table className="w-full min-w-[28rem] border-collapse text-sm">
          <thead>
            <tr>
              <th scope="col" className="p-4 text-left font-medium"><span className="sr-only">Feature</span></th>
              {view.map((p) => (
                <th key={p.platform} scope="col" className="p-4 text-center font-semibold">
                  <span className="inline-flex items-center gap-2"><Mark brand={p.platform} className="size-4" />{p.label}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.key} className="border-t border-border">
                <th scope="row" className="p-4 text-left font-normal">{r.label}</th>
                {view.map((p) => (
                  <td key={p.platform} className="p-4 text-center">
                    {p.capabilities[r.key]
                      ? <Check className="inline size-5 text-foreground" aria-label="Yes" />
                      : <Minus className="inline size-5 text-muted-foreground" aria-label="No" />}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}


// Only surface a fault with a recovery action. An unavailable check says nothing
// about event delivery, so keep it distinct from a confirmed subscription gap.
interface EventStatus { linked?: boolean; features: { feature: string; on: boolean; problems: string[] }[] }
function EventRepair() {
  const { api, can } = useChannel();
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [unknown, setUnknown] = useState(false);
  const [renew, setRenew] = useState(false);
  const toast = useToast();
  function inspect(state: EventStatus) {
    const missing = state.features.filter(f=>!f.on);
    const problem = state.linked !== false && missing.length ? 'Some Twitch events may be missing from Activity. Restore delivery to receive new events.' : '';
    setIssue(problem);
    return problem;
  }
  useEffect(() => {
    let current=true;
    if (can.edit) api.get<EventStatus>('twitch').then(state=>{ if(current) inspect(state); },()=>{ if (current) { setUnknown(true); setIssue('Could not check Twitch event delivery.'); } });
    return ()=>{current=false;};
  }, [api,can.edit]);
  if (!can.edit || !issue) return null;
  async function repair() {
    setBusy(true);
    try {
      if (unknown) {
        inspect(await api.get<EventStatus>('twitch'));
        setUnknown(false);
        return;
      }
      if (!inspect(await api.post<EventStatus>('twitch/subscribe'))) toast({title:'Event subscriptions updated'});
    } catch (e) {
      if (e instanceof Problem && e.status===409 && (e.body as {needsSignIn?:boolean})?.needsSignIn) setRenew(true);
      else toast({title: unknown ? 'Could not check event delivery' : 'Could not restore event delivery',status:'error',description:(e as Error).message});
    } finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-3 text-sm" role="status">
    <p>{issue}</p>
    {renew ? can.own ? <ButtonLink href="/auth/twitch/start?next=/app/platforms">Reconnect Twitch</ButtonLink> : 'The owner needs to reconnect Twitch.' :
      <Button variant="secondary" disabled={busy} onClick={repair}>{busy ? 'Please wait…' : unknown ? 'Check again' : 'Restore event subscriptions'}</Button>}
  </div>;
}
