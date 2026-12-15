import { useEffect } from 'react';
import { ArrowRight, ArrowUpRight, Bell, ListChecks, Layers, MessageSquare, Pencil, Radio, Settings2 } from 'lucide-react';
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
  const setup = can.own && loaded && !events.length && !!checks.view && !checks.view.hasActivity && !setupComplete(channel.key);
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
      <div className="desk-cover">
        {profile && cover !== 'plain' && <img key={image} src={image} alt="" onError={e => { e.currentTarget.hidden = true; }}/>}
        <div>
          {live && <p className="on-air">Live now</p>}
          <h1>{name}</h1>
          {channel.profile ? <A href={url} target="_blank" rel="noreferrer">View channel <ArrowUpRight/></A>
            : can.own && <A href="/app/settings?section=profile">Check public address <ArrowRight/></A>}
        </div>
        <div className="desk-links">
          {linked?.map(p => <A key={p.platform} href={'/app/platforms?connect=' + p.platform}
            title={PLATFORM[p.platform] + ' · ' + (p.login || p.name)}>
            <Mark brand={p.platform}/>{PLATFORM[p.platform]}
          </A>)}
          <A href="/app/platforms" aria-label="Manage connections" title="Manage connections">
            <Settings2/>{!linked?.length && 'Connections'}
          </A>
          {can.own && <A href="/app/settings?section=cover" aria-label="Edit channel cover" title="Edit channel cover"><Pencil/></A>}
        </div>
      </div>
      {issue && <A className="desk-issue" href={issue.url}><strong>{issue.title}</strong>{issue.detail}<ArrowRight/></A>}
      <div className="desk-layout">
        <section>
          <div className="desk-heading"><h2>{setup ? 'Set up your stream' : 'Recent activity'}</h2>
            {!setup && <A href="/app/activity">View all <ArrowRight/></A>}
          </div>
          {!loaded && <p role="status">Loading events…</p>}
          {loaded && !connected && <p role="status">Reconnecting to live activity…</p>}
          {setup ? <div className="start-tools">
            <A href="/app/setup"><Settings2/><div>Start the setup guide<p>Connect your channels, bring over existing commands and check your alert source.</p></div><ArrowRight/></A>
            <A href="/app/setup?step=alerts"><Bell/><div>Connect alerts<p>Add the alert source to OBS or Meld Studio.</p></div><ArrowRight/></A>
            <A href="/app/setup?step=chat"><MessageSquare/><div>Try a chat command<p>Test a reply without sending anything to viewers.</p></div><ArrowRight/></A>
          </div> : loaded && !events.length ? <p>New stream events will appear here.</p> : [...days].map(([day, rows]) => (
            <div key={day}>
              <h3 className="event-day">{day}</h3>
              <ol>{rows.map(e => <EventRow key={e.seq} e={e} fresh={e.seq > freshFrom} onReplay={can.moderate ? replay : undefined}/>)}</ol>
            </div>
          ))}
        </section>
        <aside>
          {(!issue || queue?.paused || queue?.muted || !!queue?.overlaysConnected) && <Playback compact/>}
          {!!waiting.length && <section>
            <div className="desk-heading"><h2>Reward queue</h2><A href="/app/activity?tab=rewards">Review {waiting.length === 200 ? '200+' : waiting.length} <ArrowRight/></A></div>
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
