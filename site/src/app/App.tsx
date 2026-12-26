import { useTheme } from 'next-themes';
import { Button } from '@/components/motion/button/base';
import { PageLoader } from '@/app/ui/PageLoader';
import { Component, lazy, type ReactNode, Suspense, useCallback, useEffect, useState } from 'react';
import { me as fetchMe, type Me, type ProfileUpdate } from '@/app/api';
import { go, usePath } from '@/app/router';
import { useToast } from '@/app/toasts';
import type { ChannelTab } from '@/app/pages/channel/Channel';
import { Landing } from '@/app/pages/Landing';

const PublicMarketplace = lazy(() => import('./dash/overlays/Marketplace').then(m => ({ default: m.PublicMarketplace })));
const SellerIntro = lazy(() => import('./dash/overlays/SellerStudio').then(m => ({ default: m.SellerIntro })));
const Viewer = lazy(() => import('./pages/Viewer').then(m => ({ default: m.Viewer })));
const CreatorStart = lazy(() => import('./pages/Viewer').then(m => ({ default: m.CreatorStart })));
const ViewerSecurity = lazy(() => import('./pages/ViewerSecurity').then(m => ({ default: m.ViewerSecurity })));
const Dashboard = lazy(() => import('./dash/Dashboard').then(m => ({ default: m.Dashboard })));
const Channel = lazy(() => import('./pages/channel/Channel').then(m => ({ default: m.Channel })));
const ChatTop = lazy(() => import('./pages/channel/ChatStats').then(m => ({ default: m.ChatTop })));
const Device = lazy(() => import('./pages/Device').then(m => ({ default: m.Device })));
const Privacy = lazy(() => import('./pages/Legal').then(m => ({ default: m.Privacy })));
const Terms = lazy(() => import('./pages/Legal').then(m => ({ default: m.Terms })));
const NotFound = lazy(() => import('./pages/NotFound').then(m => ({ default: m.NotFound })));
const SignIn = lazy(() => import('./pages/SignIn').then(m => ({ default: m.SignIn })));
const Tip = lazy(() => import('./pages/Tip').then(m => ({ default: m.Tip })));

/** undefined while checking, null when signed out. */
export type Session = Me | null | undefined;

// A public channel name on any supported platform.
const NAME = '(@?[A-Za-z0-9_.-]{1,30})';
const STORE = new RegExp(`^/s/${NAME}/?$`);
const TIP = new RegExp(`^/tip/${NAME}/?$`);
const STATS = new RegExp(`^/c/${NAME}/?$`);
const CHANNEL = new RegExp(`^/${NAME}(?:/(leaderboard|commands|songs|games|schedule))?/?$`);
/** First path words the site uses itself, so they are never channel pages. */
const RESERVED = new Set(['app', 'viewer', 'signin', 'device', 'privacy', 'terms', 's', 'c', 'tip', 'overlay', 'overlay-frame', 'media', 'tts', 'auth', 'v1', 'assets', 'kokoro', 'health', 'fonts', 'brand']);

// An open tab can outlive a deployment. Offer a refresh if a requested
// module is gone, without automatically discarding work in another tab.
class PageBoundary extends Component<{ children: ReactNode; path: string }, { failed: string | null }> {
  state = { failed: null as string | null };
  static getDerivedStateFromError() { return { failed: location.pathname }; }
  componentDidUpdate(prev: { path: string }) {
    if (this.state.failed && this.props.path !== prev.path) this.setState({ failed: null });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <main role="alert" className="mx-auto flex min-h-dvh max-w-md flex-col items-start justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">This page couldn’t load.</h1>
      <p className="text-muted-foreground">Check your connection and refresh to get the latest version of Moomu.</p>
      <Button variant="plain" type="button" className="min-h-11 rounded-full bg-foreground px-5 text-background" onClick={() => location.reload()}>Refresh page</Button>
    </main>;
  }
}

// Begin the single session read before React resolves the first route chunk.
const initialSession = fetchMe().catch(() => null);

export function App() {
  const path = usePath();
  const { resolvedTheme } = useTheme();
  useEffect(() => {
    const background = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
    if (background) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
  }, [resolvedTheme]);
  const [me, setMe] = useState<Session>(undefined);
  const updateProfile = useCallback<ProfileUpdate>((key, profile) => setMe(value => value && ({
    ...value, channels: value.channels.map(c => c.key === key ? { ...c, profile } : c),
  })), []);
  const toast = useToast();

  useEffect(() => {
    void initialSession.then(setMe);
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

  return <PageBoundary path={path}><Suspense fallback={<PageLoader size="screen" label="Loading" />}>
    <CurrentPage path={path} me={me} updateProfile={updateProfile} />
  </Suspense></PageBoundary>;
}

function Forward({ to }: { to:string }) {
  useEffect(() => { go(to, { replace:true }); }, [to]);
  return <PageLoader size="screen" label="Opening your account" />;
}

function CurrentPage({ path, me, updateProfile }: { path: string; me: Session; updateProfile: ProfileUpdate }) {
  path = path.replace(/%40/g, '@');
  const signedIn = !!me;
  if (path === '/app/platforms' && new URLSearchParams(location.search).get('from') === 'points') return <Forward to="/viewer" />;
  if (path === '/viewer' || path === '/viewer/' || path === '/viewer/start' || path === '/viewer/security') {
    if (me === undefined) return <PageLoader size="screen" label="Loading your account" />;
    if (!me) return <Forward to={'/signin?next='+encodeURIComponent(path.replace(/\/$/,'')+location.search)} />;
    if (path === '/viewer/start') return me.channels.some(c=>c.role==='owner') ? <Forward to="/app"/> : <CreatorStart me={me}/>;
    return path === '/viewer/security' ? <ViewerSecurity me={me}/> : <Viewer key={me.accountId} me={me}/>;
  }
  if (path === '/marketplace') return <PublicMarketplace signedIn={signedIn} />;
  if (path === '/marketplace/sell') return <SellerIntro signedIn={signedIn}/>;
  if (path === '/') return <Landing signedIn={signedIn} creator={!!me?.channels.length} />;
  if (path === '/signin') return <SignIn me={me} />;
  if (path === '/app' || path.startsWith('/app/')) return <Dashboard me={me} path={path} updateProfile={updateProfile} />;
  if (path === '/device') return <Device me={me} />;
  if (path === '/privacy') return <Privacy signedIn={signedIn} />;
  if (path === '/terms') return <Terms signedIn={signedIn} />;
  if (path === '/c' || path === '/c/') return <ChatTop signedIn={signedIn} />;
  let m = STATS.exec(path);
  if (m) return <Channel tab="stats" login={m[1].toLowerCase()} signedIn={signedIn} />;
  m = STORE.exec(path);
  if (m) return <Channel tab="store" login={m[1].toLowerCase()} signedIn={signedIn} />;
  m = TIP.exec(path);
  if (m) return <Tip login={m[1].toLowerCase()} />;
  m = CHANNEL.exec(path);
  if (m && !RESERVED.has(m[1].toLowerCase())) return <Channel login={m[1].toLowerCase()} tab={(m[2] || 'profile') as ChannelTab} signedIn={signedIn} />;
  return <NotFound />;
}
