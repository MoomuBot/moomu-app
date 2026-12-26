import { Tooltip } from '@/components/motion/tooltip';
import { PageLoader } from '@/app/ui/PageLoader';
import { useEffect, useState } from 'react';
import { ArrowRight, Bell, ListChecks, Layers, MessageSquare, Pencil, Radio, Settings2 } from 'lucide-react';
import { call, channelAddress, PLATFORM } from '@/app/api';
import { A } from '@/app/router';
import { Mark, ViewerPlatform } from '@/app/brand/platforms';
import type { Profile } from '@/app/pages/channel/Channel';
import { useChannel } from '../channel';
import { useLive } from '../live';
import { useView } from '../kit';
import { useLoad } from '../load';
import { Playback, useReplay } from '../Playback';
import { EventRow, dayName } from '../EventRow';
import { setupComplete, type Checks } from '../checks';
import type { Redemption } from './Activity';

// History resolves before the live socket opens. Don't flash a disconnect
// warning during that initial handshake or a brief network handoff.
export function LiveStatus() {
  const { loaded, connected, queue } = useLive();
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (!loaded || connected) {
      setDelayed(false);
      return;
    }
    const timer = window.setTimeout(() => setDelayed(true), 1500);
    return () => window.clearTimeout(timer);
  }, [loaded, connected]);
  if (!loaded || connected || !delayed) return null;
  return <p role="status" className="text-sm text-muted-foreground">
    {queue ? 'Reconnecting to live events…' : 'Connecting to live events…'}
  </p>;
}

export function Home() {
  const { channel, can } = useChannel();
  const { queue, connected, loaded, events, freshFrom } = useLive();
  const checks = useView<Checks>('checks', 60_000);
  const pending = useView<{ redemptions: Redemption[] }>('loyalty/redemptions?status=pending&limit=200', 20_000);
  const url = '/' + channelAddress(channel);
  const { data: profile } = useLoad(() => url === '/' ? Promise.resolve(null) : call<Profile>('GET', '/v1/public' + url + '/profile'), [url]);
  const replay = useReplay();
  const linked = checks.view?.connections.filter(p => p.enabled).sort((a,b) => a.platform.localeCompare(b.platform));
  const problem = linked?.find(p => p.action === 'relink') ?? linked?.find(p => p.state !== 'connected');
  const waiting = pending.view?.redemptions.filter(r => r.status === 'pending') ?? [];
  const name = channel.name || channel.login;
  const live = linked?.some(p => p.live);
  const cover = profile?.cover;
  const image = cover?.startsWith('/media/') ? cover : '/assets/dusk.webp';
  const needsChecks = can.own && !events.length && !setupComplete(channel.key);
  const loading = !loaded || (needsChecks && !checks.view && !checks.error);
  const setup = needsChecks && loaded && checks.view?.hasActivity === false;
  const issue = !checks.error && problem
    ? { title: PLATFORM[problem.platform], detail: problem.detail, url: '/app/checks' }
    : connected && queue && queue.queued > 0 && !queue.overlaysConnected
    ? { title: 'Alerts are waiting', detail: 'Open the scene with your alert source.', url: '/app/alerts' }
    : null;
  const days = new Map<string, typeof events>();
  for (const e of events.slice(0, 7)) {
    const day = dayName(Date.parse(e.createdAt));
    days.set(day, [...(days.get(day) ?? []), e]);
  }
  useEffect(() => { document.title = name + ' · Home · moomu'; }, [name]);

  return (
    <div className="work-page desk">
      <header className="desk-profile">
        <div className="desk-identity">
          {profile && cover !== 'plain' && <div className="desk-cover">
            <img key={image} src={image} alt="" onError={e => { e.currentTarget.hidden = true; }}/>
          </div>}
          <div>
            <div className="desk-title">
              <h1>{name}</h1>
              {live && <span className="on-air">Live now</span>}
            </div>
            {channel.profile ? <A href={url} target="_blank" rel="noreferrer">moomu.live{url}</A>
              : can.own && <A href="/app/settings?section=profile">Check public address <ArrowRight/></A>}
          </div>
        </div>
        <div className="desk-links">
          {linked?.map(p => <Tooltip key={p.platform} content={PLATFORM[p.platform] + ' · ' + (p.login || p.name)}>
            <A href={'/app/platforms?connect=' + p.platform}>
              <Mark brand={p.platform}/><span>{PLATFORM[p.platform]}</span>
            </A>
          </Tooltip>)}
          <Tooltip content="Manage connections"><A href="/app/platforms" aria-label="Manage connections">
            <Settings2/>{(linked?.length === 0 || (!linked && checks.error)) && 'Connections'}
          </A></Tooltip>
          {can.own && <Tooltip content="Edit channel cover"><A href="/app/settings?section=cover" aria-label="Edit channel cover"><Pencil/></A></Tooltip>}
        </div>
      </header>
      {issue && <A className="desk-issue" href={issue.url}><strong>{issue.title}</strong>{issue.detail}<ArrowRight/></A>}
      <div className="desk-layout">
        <section className="desk-feed">
          <div className="desk-heading"><h2>{setup ? 'Set up your stream' : 'Recent activity'}</h2>
            {!setup && <A href="/app/activity">View all <ArrowRight/></A>}
          </div>
          <LiveStatus />
          {loading ? <PageLoader label="Loading recent activity" /> : setup ? <div className="start-tools">
            <A href="/app/setup"><Settings2/><div>Start the setup guide<p>Connect your channels, bring over existing commands and check your alert source.</p></div><ArrowRight/></A>
            <A href="/app/setup?step=alerts"><Bell/><div>Connect alerts<p>Add the alert source to OBS or Meld Studio.</p></div><ArrowRight/></A>
            <A href="/app/setup?step=chat"><MessageSquare/><div>Try a chat command<p>Test a reply without sending anything to viewers.</p></div><ArrowRight/></A>
          </div> : !events.length ? <p>New stream events will appear here.</p> : [...days].map(([day, rows]) => (
            <div className="event-group" key={day}>
              <h3 className="event-day">{day}</h3>
              <ol>{rows.map(e => <EventRow key={e.seq} e={e} fresh={e.seq > freshFrom} onReplay={can.moderate ? replay : undefined}/>)}</ol>
            </div>
          ))}
        </section>
        <aside>
          {(!issue || queue?.paused || queue?.muted || !!queue?.overlaysConnected) && <Playback compact/>}
          {!!waiting.length && <section>
            <div className="desk-heading"><h2>Reward queue</h2><A href="/app/activity?tab=rewards">Review <span className="desk-count">{waiting.length === 200 ? '200+' : waiting.length}</span> <ArrowRight/></A></div>
            {waiting.slice(0, 3).map(r => <A className="desk-reward" key={r.id} href="/app/activity?tab=rewards">
              <strong>{r.itemName}</strong><span><ViewerPlatform id={r.userId} /> {r.name || r.login}</span>
            </A>)}
          </section>}
          <section className="desk-tools">
            <h2>Stream tools</h2>
            <A href="/app/checks"><ListChecks/>Stream check<ArrowRight/></A>
            {!setup && <A href="/app/alerts"><Bell/>Alert designs<ArrowRight/></A>}
            <A href="/app/overlays"><Layers/>Overlays<ArrowRight/></A>
            {!setup && <A href="/app/commands"><MessageSquare/>Chat commands<ArrowRight/></A>}
            <A href="/app/settings?section=apps"><Radio/>Chat &amp; Control<ArrowRight/></A>
          </section>
        </aside>
      </div>
    </div>
  );
}
