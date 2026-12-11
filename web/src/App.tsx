// Top level routing. "/" is the public landing page. "/app/..." is the
// dashboard, which needs a Moomu session: without one it sends you to the
// landing page. "/signin" lets you sign in with Kick, Twitch or YouTube.

import { useEffect, useLayoutEffect, useState } from 'react';
import { api, ApiError, PLATFORM_NAMES, type Me, type SignInPlatform } from './api';
import { ChannelProvider } from './channel';
import { ChannelPage, ChatStatsHome, ChatStatsPage, type ChannelTab } from './channelPage';
import { DevicePage } from './device';
import { Landing } from './Landing';
import { navigate, usePath } from './router';
import { Shell } from './Shell';
import { SignInPage } from './signin';
import { PrivacyPage, TermsPage } from './site';
import { PublicStorePage } from './store';
import { PublicTipPage } from './tips';
import { setArea, type Area } from './theme';
import { Logo, PageSkel, Skel } from './ui';

/** What went wrong signing in, in plain words. `p` is the platform's name. */
const SIGNIN_ERRORS: Record<string, (p: string) => string> = {
  denied: (p) => `You cancelled on ${p}, so nothing changed. Sign in when you are ready.`,
  expired: () => 'That sign in took too long or was opened twice. Try again.',
  scopes: (p) => `${p} did not give Moomu every permission it needs. Try again and allow all of them.`,
  failed: (p) => `${p} did not finish the sign in. Try again in a minute.`,
  off: (p) => `Signing in with ${p} is not available right now. Try another platform.`,
  nochannel: () => 'That Google account has no YouTube channel. Sign in again and pick the account that owns your channel.',
};

function signinError(reason: string, from: string | null): string {
  const name = PLATFORM_NAMES[from as SignInPlatform] ?? 'The platform';
  return (SIGNIN_ERRORS[reason] ?? SIGNIN_ERRORS.failed)(name);
}

/** First path words the site uses itself, so they are never channel pages. */
const RESERVED = new Set(['app', 'signin', 'device', 'privacy', 'terms', 's', 'c', 'tip', 'overlay', 'overlay-frame', 'media', 'tts', 'auth', 'v1', 'assets', 'kokoro', 'health']);

export function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const reason = params.get('signin');
    // A failed sign in comes back to the sign in page, so trying again is one tap.
    if (reason) setError(signinError(reason, params.get('from')));
    if (params.has('deleted')) setNotice('Your Moomu account and everything in it were deleted.');
    if (reason) navigate('/signin', true);
    else if (params.has('deleted')) history.replaceState(null, '', location.pathname);
    api.me()
      .then((m) => setMe(m.channels.length ? m : null))
      .catch((x) => {
        setMe(null);
        if (!(x instanceof ApiError && x.status === 401)) setError('Moomu could not be reached. Refresh to try again.');
      });
  }, []);

  const inApp = path === '/app' || path.startsWith('/app/');
  const signin = path === '/signin' || path === '/signin/';

  // Signed in already: the sign in page has nothing to offer, so open the
  // dashboard. Not when Settings sent you to sign in again before a change.
  useEffect(() => {
    if (signin && me && !new URLSearchParams(location.search).has('again')) navigate('/app', true);
  }, [signin, me]);

  useEffect(() => {
    if (inApp && me === null) navigate('/', true);
  }, [inApp, me]);

  useEffect(() => {
    if (path === '/') document.title = 'Moomu: alerts, overlays and activity for Kick, Twitch and YouTube';
  }, [inApp, path]);

  const area = areaOf(path);
  // Before paint, so a page never shows in the other theme for a frame.
  useLayoutEffect(() => setArea(area), [area]);

  if (path === '/device') return <DevicePage me={me} />;
  if (signin) return <SignInPage me={me} error={error} />;
  if (path === '/privacy') return <PrivacyPage signedIn={!!me} />;
  if (path === '/terms') return <TermsPage signedIn={!!me} />;
  const store = STORE.exec(path);
  if (store) return <PublicStorePage login={store[1].toLowerCase()} signedIn={!!me} />;
  const tip = TIP.exec(path);
  if (tip) return <PublicTipPage login={tip[1].toLowerCase()} signedIn={!!me} />;
  if (path === '/c' || path === '/c/') return <ChatStatsHome signedIn={!!me} />;
  const stats = STATS.exec(path);
  if (stats) return <ChatStatsPage login={stats[1].toLowerCase()} signedIn={!!me} />;
  const channel = CHANNEL.exec(path);
  if (channel && !RESERVED.has(channel[1].toLowerCase())) {
    return <ChannelPage login={channel[1].toLowerCase()} tab={(channel[2] || 'profile') as ChannelTab} signedIn={!!me} />;
  }
  if (inApp) {
    if (!me) return <BootSkeleton numbers={path === '/app' || path.startsWith('/app/stats')} />;
    return (
      <ChannelProvider me={me} onSignedOut={() => { setMe(null); navigate('/', true); }}>
        <Shell path={path} />
      </ChannelProvider>
    );
  }
  return <Landing signedIn={!!me} error={error} notice={notice} notFound={path !== '/'} />;
}

// Channel names: a Twitch login, or the name a Kick or YouTube channel goes by
// (which can hold dots and dashes, and runs a little longer).
const STORE = /^\/s\/([A-Za-z0-9_.-]{1,30})\/?$/;
const TIP = /^\/tip\/([A-Za-z0-9_.-]{1,30})\/?$/;
const STATS = /^\/c\/([A-Za-z0-9_.-]{1,30})\/?$/;
const CHANNEL = /^\/([A-Za-z0-9_.-]{1,30})(?:\/(leaderboard|commands|songs|games))?\/?$/;

/** Which part of Moomu a path shows: the dashboard, a website page, the tip
 * page, or the landing page (which the not found page is too). index.html does the same
 * before the page paints. */
function areaOf(path: string): Area {
  if (path === '/app' || path.startsWith('/app/')) return 'app';
  if (path === '/device' || path === '/signin' || path === '/signin/' || path === '/privacy' || path === '/terms' || path === '/c' || path === '/c/') return 'site';
  if (TIP.test(path)) return 'tip';
  if (STORE.test(path) || STATS.test(path)) return 'site';
  const channel = CHANNEL.exec(path);
  if (channel && !RESERVED.has(channel[1].toLowerCase())) return 'site';
  return 'landing';
}

/** The dashboard's frame in gray while your account loads, so the real one
 * appears in place instead of replacing a loading line. */
function BootSkeleton({ numbers }: { numbers: boolean }) {
  return (
    <div className="shell boot" role="status" aria-label="Loading your channel">
      <aside className="side" aria-hidden="true">
        <div className="side-top"><span className="side-brand"><Logo small /></span></div>
        <div className="side-nav">{Array.from({ length: 10 }, (_, i) => <Skel key={i} />)}</div>
      </aside>
      <div className="frame">
        <header className="topbar"><span className="side-brand top-brand"><Logo small /></span></header>
        <main className="main">
          <PageSkel kpis={numbers} />
        </main>
      </div>
    </div>
  );
}
