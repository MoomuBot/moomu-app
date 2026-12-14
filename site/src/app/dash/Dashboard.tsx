// /app and everything under it.
import { type ComponentType, useEffect } from 'react';
import { Loader } from '@/components/motion/loader';
import type { Me } from '@/app/api';
import { go } from '@/app/router';
import { WithMarks } from '@/app/brand/platforms';
import { ChannelProvider } from './channel';
import { Frame, NAV } from './Frame';
import { Page } from './page';
import { LiveProvider } from './live';
import { Activity } from './pages/Activity';
import { Alerts, Overlays } from './pages/Alerts';
import { OverlaysProvider } from './overlays/data';
import { Marketplace, PublicMarketplace } from './overlays/Marketplace';
import { SellerStudio } from './overlays/SellerStudio';
import { Editor } from './overlays/Editor';
import { Media } from './pages/Media';
import { Songs } from './pages/Songs';
import { Commands } from './commands/Commands';
import { Announcements } from './pages/Announcements';
import { Home } from './pages/Home';
import { Overview } from './pages/Overview';
import { Moderation } from './pages/Moderation';
import { Points } from './points/Points';
import { Redeems } from './pages/Redeems';
import { Giveaways } from './pages/Giveaways';
import { Tips } from './tips/Tips';
import { Platforms } from './pages/Platforms';
import { Discord } from './pages/Discord';
import { Settings } from './settings/Settings';

const PAGES: Record<string, ComponentType> = {
  '/app': Home,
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

export function Dashboard({ me, path }: { me: Me | null | undefined; path: string }) {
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
          <WithMarks text="This account isn't linked to a streaming channel. Link Kick, Twitch or YouTube from the sign-in page, or ask the channel owner to add you to their team." />
        </p>
      </main>
    );
  }

  const nav = NAV.find((p) => p.path === path);
  const View = PAGES[path];
  // One alert or overlay opens full window, outside the frame.
  const editing = path.match(/^\/app\/(alerts|overlays)\/([A-Za-z0-9-]{1,40})$/);
  return (
    <ChannelProvider me={me}>
      <LiveProvider>
        <OverlaysProvider active={/^\/app\/(alerts|overlays|marketplace)(\/|$)/.test(path)}>
          {editing ? (
            <Editor id={editing[2]} alerts={editing[1] === 'alerts'} />
          ) : (
            <Frame path={path} title={nav?.label ?? (path === '/app/settings' ? 'Settings' : 'Dashboard')}>
              {View ? <View /> : <Page title="not found" lead="There’s no dashboard page at this address. Pick one from the menu.">{null}</Page>}
            </Frame>
          )}
        </OverlaysProvider>
      </LiveProvider>
    </ChannelProvider>
  );
}
