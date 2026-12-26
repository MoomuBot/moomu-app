import { PageLoader } from '@/app/ui/PageLoader';
// /app and everything under it.
import { type ComponentType, lazy, Suspense, useEffect } from 'react';
import type { Me, ProfileUpdate } from '@/app/api';
import { go, useQuery } from '@/app/router';
import { ChannelProvider } from './channel';
import { Frame, NAV } from './Frame';
import { NotFoundGlitch } from '@/components/motion/not-found/glitch';
import { LiveProvider } from './live';
import { OverlaysProvider } from './overlays/data';
import { Home } from './pages/Home';

// Fetch code for the requested route in parallel with sign-in. A pointer or
// keyboard focus can warm the next page without requesting any channel data.
function route(load: () => Promise<{ default: ComponentType }>) {
  let pending: ReturnType<typeof load> | undefined;
  const fetchChunk = () => pending ??= load().catch(error => { pending = undefined; throw error; });
  return Object.assign(lazy(fetchChunk), { warm: () => { void fetchChunk().catch(() => {}); } });
}

const Overview = route(() => import('./pages/Overview').then(m => ({ default: m.Overview })));

const SiteStats = route(() => import('./pages/SiteStats').then(m => ({ default: m.SiteStats })));
const Checks = route(() => import('./pages/Checks').then(m => ({ default: m.StreamCheck })));
const Setup = route(() => import('./pages/Setup').then(m => ({ default: m.Setup })));
const Activity = route(() => import('./pages/Activity').then(m => ({ default: m.Activity })));
const Schedule = route(() => import('./pages/Schedule').then(m => ({ default: m.Schedule })));
const Alerts = route(() => import('./pages/Alerts').then(m => ({ default: m.Alerts })));
const Speech = route(() => import('./pages/Speech').then(m => ({ default: m.Speech })));
const Overlays = route(() => import('./pages/Alerts').then(m => ({ default: m.Overlays })));
const Marketplace = route(() => import('./overlays/Marketplace').then(m => ({ default: m.Marketplace })));
const PublicMarketplace = lazy(() => import('./overlays/Marketplace').then(m => ({ default: m.PublicMarketplace })));
const SellerStudio = lazy(() => import('./overlays/SellerStudio').then(m => ({ default: m.SellerStudio })));
const Editor = lazy(() => import('./overlays/Editor').then(m => ({ default: m.Editor })));
const Media = route(() => import('./pages/Media').then(m => ({ default: m.Media })));
const Songs = route(() => import('./pages/Songs').then(m => ({ default: m.Songs })));
const Commands = route(() => import('./commands/Commands').then(m => ({ default: m.Commands })));
const Announcements = route(() => import('./pages/Announcements').then(m => ({ default: m.Announcements })));
const Moderation = route(() => import('./pages/Moderation').then(m => ({ default: m.Moderation })));
const Points = route(() => import('./points/Points').then(m => ({ default: m.Points })));
const Redeems = route(() => import('./pages/Redeems').then(m => ({ default: m.Redeems })));
const Giveaways = route(() => import('./pages/Giveaways').then(m => ({ default: m.Giveaways })));
const Tips = route(() => import('./tips/Tips').then(m => ({ default: m.Tips })));
const Platforms = route(() => import('./pages/Platforms').then(m => ({ default: m.Platforms })));
const Discord = route(() => import('./pages/Discord').then(m => ({ default: m.Discord })));
const Settings = route(() => import('./settings/Settings').then(m => ({ default: m.Settings })));

const PAGES: Record<string, ComponentType & { warm?: () => void }> = {
  '/app': Home,
  '/app/checks': Checks,
  '/app/site-stats': SiteStats,
  '/app/setup': Setup,
  '/app/analytics': Overview,
  '/app/activity': Activity,
  '/app/schedule': Schedule,
  '/app/alerts': Alerts,
  '/app/tts': Speech,
  '/app/overlays': Overlays,
  '/app/marketplace': Marketplace,
  '/app/media': Media,
  '/app/songs': Songs,
  '/app/commands': Commands,
  '/app/announcements': Announcements,
  '/app/moderation': Moderation,
  '/app/points': Points,
  '/app/redeems': Redeems,
  '/app/giveaways': Giveaways,
  '/app/tips': Tips,
  '/app/platforms': Platforms,
  '/app/discord': Discord,
  '/app/settings': Settings,
};

function warm(path: string) {
  PAGES[path]?.warm?.();
}

/** Old addresses that still arrive from bookmarks and the desktop apps. */
const MOVED: Record<string, string> = {
  '/app/stats': '/app/analytics',
  '/app/home': '/app',
  '/app/alerts/style': '/app/alerts',
  '/app/overlay': '/app/overlays',
  '/app/bot': '/app/commands',
  '/app/chat-alerts': '/app/announcements',
  '/app/loyalty': '/app/points',
  '/app/store': '/app/points',
};

export function Dashboard({ me, path, updateProfile }: { me: Me | null | undefined; path: string; updateProfile: ProfileUpdate }) {
  useEffect(() => { if (me === undefined) warm(path); }, [me, path]);
  const tab = useQuery().get('tab');
  const oldSpeech = path === '/app/redeems' && tab === 'speech';
  useEffect(() => {
    if (me === null) go(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
    else if (me && !me.channels.length && path !== '/app/marketplace' && path !== '/app/marketplace/sell') {
      go(path === '/app' || path === '/app/' ? '/viewer' : '/viewer/start', { replace: true });
    }
    else if (MOVED[path]) go(MOVED[path], { replace: true });
    else if (oldSpeech) {
      const query = new URLSearchParams(location.search);
      query.delete('tab');
      go('/app/tts' + (query.size ? '?' + query.toString() : ''), { replace: true });
    }
    // The one-tap link from chat replies is the server's own page.
    else if (path === '/app/reconnect') location.replace(location.pathname + location.search);
  }, [me, path, oldSpeech]);

  if (!me) {
    return <PageLoader label="Loading your dashboard" size="screen"/>;
  }

  if (path === '/app/marketplace/sell') return <SellerStudio key={me.accountId}/>;
  if (me.channels.length === 0 && path === '/app/marketplace') return <PublicMarketplace signedIn standalone/>;
  if (me.channels.length === 0) return <PageLoader label="Opening your account" size="screen"/>;

  const nav = NAV.find((p) => p.path === path);
  const hidden = nav?.operatorOnly && me.operator !== true;
  const View = hidden ? undefined : oldSpeech ? Speech : PAGES[path];
  // One alert or overlay opens full window, outside the frame.
  const editing = path.match(/^\/app\/(alerts|overlays)\/([A-Za-z0-9-]{1,40})$/);
  return (
    <ChannelProvider me={me} updateProfile={updateProfile}>
      <LiveProvider active={path === '/app/songs' ? 'songs' : ['/app', '/app/activity', '/app/alerts', '/app/redeems'].includes(path)}>
        <OverlaysProvider active={/^\/app\/(alerts|overlays|marketplace)(\/|$)/.test(path)}>
          {editing ? (
            <Editor id={editing[2]} alerts={editing[1] === 'alerts'} />
          ) : (
            <Frame warm={warm} path={path} title={hidden ? 'Dashboard' : nav?.label ?? (path === '/app/settings' ? 'Settings' : 'Dashboard')}>
              <Suspense fallback={<div className="grid min-h-48 place-items-center"><PageLoader label="Loading page" /></div>}>
                {View ? <View /> : <NotFoundGlitch title="Page not found" homeHref="/app" homeLabel="Open dashboard" browseHref="/app/settings" browseLabel="Settings" />}
              </Suspense>
            </Frame>
          )}
        </OverlaysProvider>
      </LiveProvider>
    </ChannelProvider>
  );
}
