import { useEffect } from 'react';
import { ArrowRight, ArrowUpRight, Bell, Import, Layers, MessageSquare, Pencil, Radio, Settings2 } from 'lucide-react';
import { call } from '@/app/api';
import { A } from '@/app/router';
import { Mark } from '@/app/brand/platforms';
import type { Profile } from '@/app/pages/channel/Channel';
import { useChannel } from '../channel';
import { useLive } from '../live';
import { useView } from '../kit';
import { useLoad } from '../load';
import { Playback, useReplay } from '../Playback';
import { EventRow, dayName } from '../EventRow';
import type { PlatformView } from './Platforms';
import type { Redemption } from './Activity';

export function Home() {
  const { channel, can } = useChannel();
  const { queue, connected, loaded, events, freshFrom } = useLive();
  const platforms = useView<PlatformView[]>('platforms', 60_000);
  const pending = useView<{ redemptions: Redemption[] }>('loyalty/redemptions?status=pending&limit=200', 20_000);
  const url = '/' + encodeURIComponent(channel.login);
  const { data: profile } = useLoad(() => call<Profile>('GET', '/v1/public' + url + '/profile'), [url]);
  const replay = useReplay();
  const linked = platforms.view?.filter(p => p.account && p.enabled).sort((a,b) => a.label.localeCompare(b.label));
  const relink = linked?.filter(p => p.account?.needsRelink);
  const waiting = pending.view?.redemptions.filter(r => r.status === 'pending') ?? [];
  const name = channel.name || channel.login;
  const live = linked?.some(p => p.account?.live);
  const cover = profile?.cover;
  const image = cover?.startsWith('/media/') ? cover : '/assets/dusk.webp';
  const setup = loaded && !events.length;
  const issue = relink?.length
    ? { title: 'Reconnect ' + relink.map(p => p.label).join(', '), detail: can.own ? 'Renew access to keep receiving events.' : 'Ask the channel owner to renew access.', url: '/app/platforms' }
    : connected && queue && queue.queued > 0 && !queue.overlaysConnected
    ? { title: 'Alerts are waiting', detail: 'Open the scene with your alert source in OBS.', url: '/app/alerts' }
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
          <A href={url} target="_blank" rel="noreferrer">View channel <ArrowUpRight/></A>
        </div>
        <div className="desk-links">
          {linked?.map(p => <A key={p.platform} href={'/app/platforms?connect=' + p.platform}
            title={p.label + ' · ' + (p.account?.login || p.account?.name)}>
            <Mark brand={p.platform}/>{p.label}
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
            {can.own && !linked?.length && <A href="/app/platforms"><Settings2/><div>Connect a channel<p>Choose where moomu receives events.</p></div><ArrowRight/></A>}
            <A href="/app/alerts"><Bell/><div>Preview an alert<p>Try a sample event and add the browser source to OBS.</p></div><ArrowRight/></A>
            <A href="/app/commands"><MessageSquare/><div>Set up a chat command<p>Give viewers a shortcut to your schedule or socials.</p></div><ArrowRight/></A>
            {can.own && <A href="/app/settings?section=import"><Import/><div>Import from another bot<p>Bring existing commands, timers or points with you.</p></div><ArrowRight/></A>}
          </div> : [...days].map(([day, rows]) => (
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
              <strong>{r.itemName}</strong><span>{r.name || r.login}</span>
            </A>)}
          </section>}
          <section className="desk-tools">
            <h2>Stream tools</h2>
            {!setup && <A href="/app/alerts"><Bell/>Alert designs<ArrowRight/></A>}
            <A href="/app/overlays"><Layers/>Overlays<ArrowRight/></A>
            {!setup && <A href="/app/commands"><MessageSquare/>Chat commands<ArrowRight/></A>}
            <A href="/#desktop"><Radio/>Get Chat or Control<ArrowUpRight/></A>
          </section>
        </aside>
      </div>
    </div>
  );
}
