import { useEffect, useState } from 'react';
import { me as fetchMe, type Me } from '@/app/api';
import { go, usePath } from '@/app/router';
import { useToast } from '@/app/toasts';
import { PublicMarketplace } from '@/app/dash/overlays/Marketplace';
import { SellerIntro } from '@/app/dash/overlays/SellerStudio';
import { Dashboard } from '@/app/dash/Dashboard';
import { Channel, type ChannelTab } from '@/app/pages/channel/Channel';
import { ChatStatsPage, ChatTop } from '@/app/pages/channel/ChatStats';
import { Store } from '@/app/pages/channel/Store';
import { Device } from '@/app/pages/Device';
import { Landing } from '@/app/pages/Landing';
import { Privacy, Terms } from '@/app/pages/Legal';
import { NotFound } from '@/app/pages/NotFound';
import { SignIn } from '@/app/pages/SignIn';
import { Tip } from '@/app/pages/Tip';

/** undefined while checking, null when signed out. */
export type Session = Me | null | undefined;

// A channel name: a Twitch login, or the name a Kick or YouTube channel goes by.
const NAME = '([A-Za-z0-9_.-]{1,30})';
const STORE = new RegExp(`^/s/${NAME}/?$`);
const TIP = new RegExp(`^/tip/${NAME}/?$`);
const STATS = new RegExp(`^/c/${NAME}/?$`);
const CHANNEL = new RegExp(`^/${NAME}(?:/(leaderboard|commands|songs|games))?/?$`);
/** First path words the site uses itself, so they are never channel pages. */
const RESERVED = new Set(['app', 'signin', 'device', 'privacy', 'terms', 's', 'c', 'tip', 'overlay', 'overlay-frame', 'media', 'tts', 'auth', 'v1', 'assets', 'kokoro', 'health', 'fonts', 'brand']);

export function App() {
  const path = usePath();
  const [me, setMe] = useState<Session>(undefined);
  const toast = useToast();

  useEffect(() => {
    fetchMe().then(setMe, () => setMe(null));
    // Settings sends you here after deleting your account.
    if (new URLSearchParams(location.search).has('deleted')) {
      toast({ title: 'Your account is deleted', description: 'Your moomu account and everything in it are gone.', status: 'success' });
      history.replaceState(null, '', location.pathname);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A platform's sign-in can come back to any page with ?signin=<reason>.
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.has('signin') && path !== '/signin') go(`/signin${location.search}`, { replace: true });
  }, [path]);

  const signedIn = !!me;
  if (path === '/marketplace') return <PublicMarketplace signedIn={signedIn} />;
  if (path === '/marketplace/sell') return <SellerIntro signedIn={signedIn}/>;
  if (path === '/') return <Landing signedIn={signedIn} />;
  if (path === '/signin') return <SignIn me={me} />;
  if (path === '/app' || path.startsWith('/app/')) return <Dashboard me={me} path={path} />;
  if (path === '/device') return <Device me={me} />;
  if (path === '/privacy') return <Privacy signedIn={signedIn} />;
  if (path === '/terms') return <Terms signedIn={signedIn} />;
  if (path === '/c' || path === '/c/') return <ChatTop signedIn={signedIn} />;
  let m = STATS.exec(path);
  if (m) return <ChatStatsPage login={m[1].toLowerCase()} signedIn={signedIn} />;
  m = STORE.exec(path);
  if (m) return <Store login={m[1].toLowerCase()} signedIn={signedIn} />;
  m = TIP.exec(path);
  if (m) return <Tip login={m[1].toLowerCase()} />;
  m = CHANNEL.exec(path);
  if (m && !RESERVED.has(m[1].toLowerCase())) return <Channel login={m[1].toLowerCase()} tab={(m[2] || 'profile') as ChannelTab} signedIn={signedIn} />;
  return <NotFound />;
}
