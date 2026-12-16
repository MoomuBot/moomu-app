import { Tooltip } from '@/components/motion/tooltip';
import { Input } from '@/components/motion/input';
import { Button } from '@/components/motion/button/base';
import { StatefulButton } from '@/components/motion/button/stateful';
import { PageLoader } from '@/app/ui/PageLoader';
// Personal sign-ins and per-creator balances. None of these reads or links
// should require a streaming channel, even for a viewer on somebody's team.
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronDown, Gamepad2, Gift, LogOut, Search, X } from 'lucide-react';
import { call, PLATFORM, Problem, signOut, type Identity, type Me, type Platform } from '@/app/api';
import { Wordmark } from '@/app/brand/logo';
import { Mark } from '@/app/brand/platforms';
import { A, go, usePath, useQuery } from '@/app/router';
import { Footer } from '@/app/ui/footer';
import './viewer.css';

const providers: Platform[] = ['kick', 'twitch', 'youtube'];
const number = new Intl.NumberFormat();
const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const profileName = (p: Identity) => p.displayName || p.login || PLATFORM[p.platform as Platform];

interface ChannelPoints {
  login: string;
  name: string;
  avatar: string;
  pointsName: string;
  balance: number;
  earned: number;
  rank: number | null;
  games: boolean;
  rewards: boolean;
  entries: { delta: number; reason: string; at: number }[];
}

interface Overview { channels: ChannelPoints[]; partial: boolean }

export function ViewerShell({ me, children }: { me: Me; children: ReactNode }) {
  const path = usePath();
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);

  async function leave() {
    setLeaving(true);
    setFailed(false);
    try {
      await signOut();
      location.replace('/');
    } catch {
      setLeaving(false);
      setFailed(true);
    }
  }

  return <div className="viewer-page dark">
    <a className="viewer-skip sr-only focus:not-sr-only" href="#viewer-content">Skip to content</a>
    <header className="viewer-bar">
      <div className="viewer-wrap">
        <A className="viewer-brand" href="/" aria-label="Moomu home"><Wordmark /></A>
        <nav aria-label="Viewer account">
          <A href="/viewer" aria-current={path === '/viewer' ? 'page' : undefined}>My points</A>
          <A href="/viewer/security" aria-current={path === '/viewer/security' ? 'page' : undefined}>Security</A>
        </nav>
        <div className="viewer-user">
          {me.channels.length > 0 && <A href="/app">Dashboard <ArrowUpRight size={15} /></A>}
          <StatefulButton variant="plain" state={leaving ? 'loading' : 'idle'} loadingText={'Signing out…'} type="button" disabled={leaving} onClick={leave}>
            <LogOut size={15} />{'Sign out'}
          </StatefulButton>
        </div>
      </div>
    </header>
    <main className="viewer-wrap" id="viewer-content">
      {failed && <p className="viewer-message" role="alert">Couldn’t sign out. Check your connection and try again.</p>}
      {children}
    </main>
    <Footer />
  </div>;
}

function platformName(value: string | null) {
  return providers.find(p => p === value);
}

function issue(why: string, source?: Platform) {
  const name = source ? PLATFORM[source] : 'That platform';
  switch (why) {
    case 'denied': return 'You cancelled the request. Nothing changed.';
    case 'expired': return 'This request expired or was already used. Start again from this page.';
    case 'recent': return 'Sign in again to confirm this is your account.';
    case 'off': return name + ' is unavailable right now. Please try again later.';
    case 'nochannel': return 'Choose a Google account with a YouTube channel so Moomu can identify you in chat.';
    case 'yt_quota': return 'YouTube’s daily request limit has been reached. Please try again after midnight Pacific.';
    case 'yt_rate': return 'YouTube has paused requests for a moment. Try again in a few minutes.';
    case 'scopes': return name + ' didn’t grant the requested permissions. Review them and try again.';
    case 'claimed': return 'That profile belongs to another Moomu account. Sign in with it to use that account, or choose a different profile here.';
    case 'different': return 'Choose the same profile you linked to Moomu when you approve creator permissions.';
    case 'connected': return 'This platform is already linked. Refresh your profiles before trying again.';
    case 'offline': return 'Couldn’t reach Moomu. Check your connection and try again.';
    default: return 'Couldn’t connect your account. Try again in a moment.';
  }
}

/** Only carry a return link to a channel page through provider consent. */
function returnTo(value: string | null) {
  const back = value?.replace(/%40/gi, '@') || '';
  return /^\/(?:[sc]\/@?[\w.-]{1,30}|@?[\w.-]{1,30}\/(?:games|leaderboard|commands|songs|schedule)|@[\w.-]{1,30})$/.test(back)
    && !back.split('/').some(part => part === '..' || part === '.') ? back : '';
}

function handle(value: string) {
  const match = /^@?([\w.-]{1,30})$/.exec(value.trim());
  return match && !['.', '..'].includes(match[1]) ? '@' + match[1].toLowerCase() : '';
}

function home(channel: string, back: string) {
  const params = new URLSearchParams();
  if (channel) params.set('channel', channel);
  if (back) params.set('back', back);
  return params.size ? '/viewer?' + params : '/viewer';
}

interface Selection { platform: Platform; profile: Identity }

function UnlinkProfile({ me, next, platform, profile, close }: Selection & { me: Me; next: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = PLATFORM[platform];
  const name = profileName(profile);
  const handle = profile.login === profile.id ? profile.id : '@' + profile.login.replace(/^@/, '');
  const remaining = providers.filter(p => me.identities.some(i => i.platform === p && i !== profile));
  const signIns = remaining.map(p => PLATFORM[p]).join(' or ');

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function unlink() {
    if (busy) return;
    setBusy(true);
    try {
      const reply = await call<{ unlinked: boolean }>('POST', '/auth/viewer/' + platform + '/unlink', {
        accountId: me.accountId, id: profile.id,
      });
      if (reply?.unlinked) {
        // Reload the browser session, team roles and balances together.
        location.replace(next + (next.includes('?') ? '&' : '?') + 'unlinked=' + platform);
        return;
      }
      setError('failed');
    } catch (e) {
      const why = e instanceof Problem && (e.body as { why?: string } | null)?.why;
      setError(e instanceof Problem && e.status === 401 ? 'recent' : why || 'failed');
    }
    setBusy(false);
  }

  const messages: Record<string, string> = {
    recent: 'Sign in with the ' + signIns + ' profile you’re keeping, then choose Unlink again within 10 minutes.',
    last: 'You need one streaming profile to stay linked. Link another platform first.',
    owner: 'This profile owns your Moomu channel and must stay linked.',
    creator: 'This profile also connects your stream. To remove it, disconnect it in Platforms first, then return here.',
    changed: 'Your linked profiles have changed. Refresh them before trying again.',
  };
  return <dialog ref={dialog} className="viewer-unlink" aria-labelledby={title}
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}
    onClick={e => { if (e.target === e.currentTarget && !busy) close(); }}>
    <div>
      <h2 id={title}>Unlink {label}?</h2>
      <div className="viewer-unlink-profile">
        <Mark brand={platform} className="size-6" />
        <div><strong><bdi>{name}</bdi></strong>
          {profile.login && handle !== name && <bdi>{handle}</bdi>}
        </div>
      </div>
      {error ? <p role="alert">{messages[error] || 'We couldn’t confirm whether the profile was unlinked. Refresh your profiles to check.'}</p> : <>
        <p>This profile will lose access to your Moomu account. Its remaining points stay with it and leave your shared balances.</p>
        {me.channels.some(c => c.role !== 'owner') && <p>Team access granted to this profile stays with it too.</p>}
        <p>You’ll stay signed in here. Moomu will sign you out of all other browsers and connected apps.</p>
      </>}
      <div className="viewer-unlink-actions">
        <Button variant="plain" type="button" disabled={busy} onClick={close}>{error ? 'Close' : 'Cancel'}</Button>
        {!error ? <StatefulButton variant="plain" state={busy ? 'loading' : 'idle'} loadingText={'Unlinking…'} type="button" className="viewer-confirm" disabled={busy} onClick={unlink}>
          {'Unlink ' + label}
        </StatefulButton> : error === 'recent' ? <A href={'/signin?again=1&next=' + encodeURIComponent(next)}>Sign in again</A> :
          error === 'creator' ? <A href={'/app/platforms?connect=' + platform}>Open Platforms</A> :
          <Button variant="plain" type="button" onClick={() => location.replace(next)}>Refresh profiles</Button>}
      </div>
    </div>
  </dialog>;
}

function Accounts({ me, create = false, next }: { me: Me; create?: boolean; next: string }) {
  const q = useQuery();
  const [pending, setPending] = useState<Platform>();
  const [selected, select] = useState<Selection>();
  const [error, setError] = useState('');
  const linked = platformName(q.get('linked'));
  const unlinked = platformName(q.get('unlinked'));
  const why = q.get('why') || '';
  const confirmed = !create && linked && me.identities.find(i => i.platform === linked);
  const entries = providers.map(platform => ({
    platform, profiles: me.identities.filter(i => i.platform === platform),
  })).filter(row => !create || row.profiles.length);
  const only = entries.reduce((n, row) => n + row.profiles.length, 0) === 1;

  async function connect(platform: Platform) {
    if (pending) return;
    setPending(platform);
    setError('');
    try {
      const intent = create ? 'create' : 'link';
      const { url } = await call<{ url: string }>('POST', '/auth/viewer/' + platform + '/' + intent, { next });
      location.assign(url);
    } catch (e) {
      const body = e instanceof Problem ? e.body as { why?: string } | null : null;
      setError(e instanceof Problem && e.status === 401 ? 'recent' :
        (body?.why || (e instanceof Problem && e.status === 0 ? 'offline' : 'failed')));
      setPending(undefined);
    }
  }

  const problem = error || why;
  return <section aria-label={create ? 'Choose a linked account' : 'Linked accounts'}>
    {problem ? <p role="alert" className="viewer-message">
      {issue(problem, error ? undefined : platformName(q.get('platform')))}{' '}
      {(problem === 'recent' || problem === 'claimed') &&
        <A href={'/signin?again=1&next=' + encodeURIComponent(next)}>{problem === 'claimed' ? 'Switch account' : 'Sign in again'}</A>}
      {problem === 'connected' && <Button variant="plain" type="button" onClick={() => location.replace(next)}>Refresh profiles</Button>}
    </p> : confirmed ? <p role="status" className="viewer-message">
      {PLATFORM[linked]} linked as <bdi>{profileName(confirmed)}</bdi>.
    </p> : !create && unlinked && !me.identities.some(i => i.platform === unlinked) &&
      <p role="status" className="viewer-message">{PLATFORM[unlinked]} unlinked. Choose Link to use a different profile.</p>}
    {!entries.length ? <A href="/viewer" className="viewer-link">Link an account first <ArrowRight size={16} /></A> :
      <div className="viewer-profiles" aria-busy={!!pending}>
        {entries.map(({ platform, profiles }) => {
          const label = PLATFORM[platform];
          const opening = pending === platform;
          const handle = (identities: Identity[]) => <span className="viewer-handle">
            <strong>{label}</strong>
            {identities.map(i => <Tooltip key={i.id} content={profileName(i)}><bdi tabIndex={create ? undefined : 0}>{profileName(i)}</bdi></Tooltip>)}
          </span>;
          if (profiles.length && !create) return <div className="viewer-profile" key={platform}>
            <Mark brand={platform} className="size-6" />
            <div className="viewer-linked">
              {profiles.map(profile => {
                const owner = me.channels.some(c => c.role === 'owner' && c.key === platform + ':' + profile.id);
                return <div key={profile.id}>
                  {handle([profile])}
                  {owner ? <Tooltip content="This profile owns your Moomu channel"><span tabIndex={0}>Creator</span></Tooltip> :
                    only ? <><Check aria-hidden size={18} /><span className="sr-only">Linked</span></> :
                    <Button variant="plain" type="button" disabled={!!pending} aria-haspopup="dialog"
                      aria-label={'Unlink ' + label + ' profile ' + profileName(profile)}
                      onClick={() => select({ platform, profile })}>Unlink</Button>}
                </div>;
              })}
            </div>
          </div>;
          return <Button variant="plain" type="button" key={platform} className="viewer-profile" disabled={!!pending}
            aria-label={create ? 'Set up a channel with ' + label : 'Link ' + label} onClick={() => connect(platform)}>
            <Mark brand={platform} className="size-6" />
            {handle(profiles)}
            <span className="viewer-action">{opening ? 'Opening…' : create ? 'Continue' : 'Link'}
              {!opening && <ArrowUpRight size={16} />}</span>
          </Button>;
        })}
      </div>}
    {!create && <div className="viewer-hint">
      {only && !me.channels.some(c => c.role === 'owner') && 'To replace your only profile, link another platform first. '}
      {!me.identities.some(i => i.platform === 'youtube') && 'YouTube asks for read-only access to identify the channel you use in chat.'}
    </div>}
    {selected && <UnlinkProfile me={me} next={next} {...selected} close={() => select(undefined)} />}
  </section>;
}

function ChannelBalance({ channel: c }: { channel: ChannelPoints }) {
  const [expanded, setExpanded] = useState(false);
  const [broken, setBroken] = useState(false);
  const id = useId();
  const name = c.name || c.login;
  const base = '/' + c.login;
  return <li className="viewer-row">
    <div className="viewer-summary">
      <A className="viewer-creator" href={base}>
        {!broken && c.avatar.startsWith('https://') ?
          <img src={c.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} /> :
          <span className="viewer-initial" aria-hidden>{Array.from(name.replace(/^@/, ''))[0]?.toUpperCase()}</span>}
        <span className="viewer-handle"><strong><bdi>{name}</bdi></strong><span>{c.login}</span></span>
      </A>
      <div className="viewer-balance">
        <strong>{number.format(c.balance)} <bdi>{c.pointsName}</bdi></strong>
        <A href={base + '/leaderboard'}>{c.rank ? 'Rank #' + number.format(c.rank) : 'Leaderboard'}</A>
      </div>
      <div className="viewer-actions">
        {c.rewards && <A href={'/s' + base}><Gift size={16} />Rewards</A>}
        {c.games && <A href={base + '/games'}><Gamepad2 size={17} />Games</A>}
        <Button variant="plain" type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          History<span className="sr-only"> for {name}</span><ChevronDown size={16} />
        </Button>
      </div>
    </div>
    <div className="viewer-history" id={id} hidden={!expanded}>
      <div><h3>Recent activity</h3><span>{number.format(c.earned)} <bdi>{c.pointsName}</bdi> earned all time</span></div>
      {c.entries.length ? <ol>
        {c.entries.map((entry, i) => <li key={i}>
          <bdi>{entry.reason}</bdi>
          <time dateTime={new Date(entry.at).toISOString()}>{date.format(entry.at)}</time>
          <strong data-credit={entry.delta > 0}>{entry.delta > 0 ? '+' : ''}{number.format(entry.delta)}</strong>
        </li>)}
      </ol> : <p>No recent changes to this balance.</p>}
    </div>
  </li>;
}

function usePoints(channel: string, enabled: boolean) {
  const [revision, setRevision] = useState(0);
  const [answer, setAnswer] = useState<{ channel: string; data?: Overview; error?: number }>();
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const url = '/v1/viewer/points' + (channel ? '?channel=' + encodeURIComponent(channel) : '');
    call<Overview>('GET', url).then(
      data => { if (live) setAnswer({ channel, data }); },
      e => { if (live) setAnswer({ channel, error: e instanceof Problem ? e.status : 0 }); },
    );
    return () => { live = false; };
  }, [channel, enabled, revision]);
  const current = enabled && answer?.channel === channel ? answer : undefined;
  return {
    data: current?.data,
    error: current?.error,
    busy: enabled && !current,
    retry: () => { setAnswer(undefined); setRevision(n => n + 1); },
  };
}

function Portfolio({ channel, back }: { channel: string; back: string }) {
  const recent = usePoints('', true);
  const search = usePoints(channel, !!channel);
  const [query, setQuery] = useState(channel);
  const [invalid, setInvalid] = useState(false);
  const found = search.data?.channels[0];
  const rows = (recent.data?.channels ?? []).filter(c => c.login !== found?.login);

  useEffect(() => { setQuery(channel); setInvalid(false); }, [channel]);
  function find(e: FormEvent) {
    e.preventDefault();
    const value = handle(query);
    setInvalid(!value);
    if (value === channel && value) search.retry();
    else if (value) go(home(value, back));
  }
  function reset() {
    setQuery('');
    setInvalid(false);
    go(home('', back));
  }

  return <section className="viewer-points" aria-labelledby="viewer-channels">
    <div className="viewer-searchbar">
      <h2 id="viewer-channels">Channel balances</h2>
      <form role="search" onSubmit={find}>
        <Search size={17} aria-hidden />
        <Input classNames={{root:"contents",field:"contents"}} aria-label="Find a channel by handle" value={query} onChange={nextText => { setQuery(nextText); setInvalid(false); }}
          aria-invalid={invalid} placeholder="Find by @handle" maxLength={31} autoCapitalize="off" autoComplete="off" spellCheck={false} />
        {channel && <Button variant="plain" type="button" aria-label="Clear channel search" onClick={reset}><X size={17} /></Button>}
        <Button variant="plain" type="submit" aria-label="Find channel" disabled={!query.trim() || search.busy}><ArrowRight size={18} /></Button>
      </form>
    </div>
    <div className="viewer-lookup" role="status">
      {invalid ? 'Enter the creator’s Moomu @handle.' :
        search.busy ? 'Looking up ' + channel + '…' :
        search.error === 404 ? 'No Moomu channel found for ' + channel + '.' :
        search.data && !found && !search.data.partial ? <>No points found for your accounts on <A href={'/' + channel}>{channel}</A>.</> :
        found && <span className="sr-only">{found.login} has {number.format(found.balance)} {found.pointsName}.</span>}
    </div>
    {recent.error === 401 || search.error === 401 ? <p role="alert" className="viewer-message">
      Your session expired. <A href={'/signin?again=1&next=' + encodeURIComponent(home(channel, back))}>Sign in again</A>
    </p> : <>
      {((search.error !== undefined && search.error !== 404) || search.data?.partial) &&
        <p role="alert" className="viewer-message">Couldn’t check {channel}. <Button variant="plain" type="button" onClick={search.retry}>Try again</Button></p>}
      {(recent.error !== undefined || recent.data?.partial) &&
        <p role="alert" className="viewer-message">Some recent channels couldn’t load. <Button variant="plain" type="button" onClick={recent.retry}>Try again</Button></p>}
      {(found || rows.length > 0) && <ul>{found && <ChannelBalance key={found.login} channel={found} />}
        {rows.map(c => <ChannelBalance key={c.login} channel={c} />)}
      </ul>}
      {recent.busy && <PageLoader size="inline" label="Loading your points" />}
      {recent.data && !recent.data.partial && !channel && <p className="viewer-hint">
        {rows.length ? 'Looking for older points? Search by the creator’s Moomu @handle.' :
          'Earn points by watching and chatting in channels that use Moomu. Already earned some? Look up the creator’s @handle.'}
      </p>}
    </>}
  </section>;
}

export function Viewer({ me }: { me: Me }) {
  const q = useQuery();
  const channel = handle(q.get('channel') ?? '');
  const back = returnTo(q.get('back'));
  useEffect(() => { document.title = 'My points · moomu'; }, []);
  return <ViewerShell me={me}>
    {back && <A className="viewer-return" href={back}><ArrowLeft size={16} />
      Back to {back.endsWith('/games') ? 'games' : back.startsWith('/s/') ? 'rewards' : back.startsWith('/c/') ? 'chat stats' :
        back.endsWith('/commands') ? 'chat commands' : back.endsWith('/songs') ? 'song requests' :
        back.endsWith('/schedule') ? 'the schedule' : back.endsWith('/leaderboard') ? 'the leaderboard' : 'the channel'}
    </A>}
    <div className="viewer-intro">
      <img src="/assets/moomu-glass.webp" width="224" height="224" alt="" />
      <h1>Your points</h1>
      <p>{providers.every(provider => me.identities.some(i => i.platform === provider)) ?
        'Your linked accounts share one balance per channel.' :
        'Link the accounts you watch with to share one balance per channel.'}</p>
    </div>
    <Accounts me={me} next={home(channel, back)} />
    <Portfolio key={me.accountId} channel={channel} back={back} />
    {!me.channels.some(c => c.role === 'owner') &&
      <A href="/viewer/start" className="viewer-link viewer-start">Set up a creator channel <ArrowRight size={16} /></A>}
  </ViewerShell>;
}

export function CreatorStart({ me }: { me: Me }) {
  const owner = me.channels.some(c => c.role === 'owner');
  useEffect(() => { document.title = 'Set up a channel · moomu'; }, []);
  return <ViewerShell me={me}>
    <A href="/viewer" className="viewer-return"><ArrowLeft size={16} />Back to my points</A>
    <div className="viewer-activation">
      <div className="viewer-intro">
        <img src="/assets/moomu-glass.webp" width="240" height="240" alt="" />
        <h1>{owner ? 'Your channel is ready' : 'Set up a channel'}</h1>
        <p>{owner ? 'Manage your stream from your creator dashboard.' :
          'Choose a linked account to start streaming with Moomu. Your points in other channels stay with you.'}</p>
      </div>
      {owner ? <A href="/app" className="viewer-link">Open dashboard <ArrowRight size={16} /></A> :
        <>
          <Accounts me={me} next="/viewer/start" create />
          <p className="viewer-hint">Your platform will ask you to approve additional permissions for creator tools. You can keep using My points without setting up a channel.</p>
        </>}
    </div>
  </ViewerShell>;
}
