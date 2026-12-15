// /app and everything under it.
import { type ComponentType, lazy, Suspense, useEffect } from 'react';
import { Loader } from '@/components/motion/loader';
import type { Me, ProfileUpdate } from '@/app/api';
import { go } from '@/app/router';
import { WithMarks } from '@/app/brand/platforms';
import { ChannelProvider } from './channel';
import { Frame, NAV } from './Frame';
import { Page } from './page';
import { LiveProvider } from './live';
import { OverlaysProvider } from './overlays/data';
import { Home } from './pages/Home';
import { Overview } from './pages/Overview';

const Checks = lazy(() => import('./pages/Checks').then(m => ({ default: m.StreamCheck })));
const Setup = lazy(() => import('./pages/Setup').then(m => ({ default: m.Setup })));
const Activity = lazy(() => import('./pages/Activity').then(m => ({ default: m.Activity })));
const Alerts = lazy(() => import('./pages/Alerts').then(m => ({ default: m.Alerts })));
const Overlays = lazy(() => import('./pages/Alerts').then(m => ({ default: m.Overlays })));
const Marketplace = lazy(() => import('./overlays/Marketplace').then(m => ({ default: m.Marketplace })));
const PublicMarketplace = lazy(() => import('./overlays/Marketplace').then(m => ({ default: m.PublicMarketplace })));
const SellerStudio = lazy(() => import('./overlays/SellerStudio').then(m => ({ default: m.SellerStudio })));
const Editor = lazy(() => import('./overlays/Editor').then(m => ({ default: m.Editor })));
const Media = lazy(() => import('./pages/Media').then(m => ({ default: m.Media })));
const Songs = lazy(() => import('./pages/Songs').then(m => ({ default: m.Songs })));
const Commands = lazy(() => import('./commands/Commands').then(m => ({ default: m.Commands })));
const Announcements = lazy(() => import('./pages/Announcements').then(m => ({ default: m.Announcements })));
const Moderation = lazy(() => import('./pages/Moderation').then(m => ({ default: m.Moderation })));
const Points = lazy(() => import('./points/Points').then(m => ({ default: m.Points })));
const Redeems = lazy(() => import('./pages/Redeems').then(m => ({ default: m.Redeems })));
const Giveaways = lazy(() => import('./pages/Giveaways').then(m => ({ default: m.Giveaways })));
const Tips = lazy(() => import('./tips/Tips').then(m => ({ default: m.Tips })));
const Platforms = lazy(() => import('./pages/Platforms').then(m => ({ default: m.Platforms })));
const Discord = lazy(() => import('./pages/Discord').then(m => ({ default: m.Discord })));
const Settings = lazy(() => import('./settings/Settings').then(m => ({ default: m.Settings })));

const PAGES: Record<string, ComponentType> = {
  '/app': Home,
  '/app/checks': Checks,
  '/app/setup': Setup,
  '/app/analytics': Overview,
  '/app/activity': Activity,
  '/app/alerts': Alerts,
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
  useEffect(() => {
    if (me === null) go(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`, { replace: true });
    else if (MOVED[path]) go(MOVED[path], { replace: true });
    // The one-tap link from chat replies is the server's own page.
    else if (path === '/app/reconnect') location.replace(location.pathname + location.search);
  }, [me, path]);

  if (!me) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Loader variant="dots" label="Loading your dashboard" />
      </div>
    );
  }

  if (path === '/app/marketplace/sell') return <SellerStudio key={me.accountId}/>;
  if (me.channels.length === 0 && path === '/app/marketplace') return <PublicMarketplace signedIn standalone/>;
  if (me.channels.length === 0) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-4 px-4 sm:px-8">
        <h1 className="text-4xl font-extrabold tracking-[-0.03em]">no channel yet.</h1>
        <p className="text-base leading-7 text-muted-foreground">
          <WithMarks text="Sign in with Kick, Twitch or YouTube to set up your channel. To join another team, share your team ID from Settings → Team with the channel owner." />
        </p>
      </main>
    );
  }

  const nav = NAV.find((p) => p.path === path);
  const View = PAGES[path];
  // One alert or overlay opens full window, outside the frame.
  const editing = path.match(/^\/app\/(alerts|overlays)\/([A-Za-z0-9-]{1,40})$/);
  return (
    <ChannelProvider me={me} updateProfile={updateProfile}>
      <LiveProvider active={path === '/app/songs' ? 'songs' : ['/app', '/app/activity', '/app/alerts', '/app/redeems'].includes(path)}>
        <OverlaysProvider active={/^\/app\/(alerts|overlays|marketplace)(\/|$)/.test(path)}>
          {editing ? (
            <Editor id={editing[2]} alerts={editing[1] === 'alerts'} />
          ) : (
            <Frame path={path} title={nav?.label ?? (path === '/app/settings' ? 'Settings' : 'Dashboard')}>
              <Suspense fallback={<div className="grid min-h-48 place-items-center"><Loader variant="dots" label="Loading page" /></div>}>
                {View ? <View /> : <Page title="not found" lead="There’s no dashboard page at this address. Pick one from the menu.">{null}</Page>}
              </Suspense>
            </Frame>
          )}
        </OverlaysProvider>
      </LiveProvider>
    </ChannelProvider>
  );
}
