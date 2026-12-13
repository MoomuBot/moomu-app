import { ArrowRight, Bell, ExternalLink, Import, MessageSquare, Radio } from 'lucide-react';
import { Mark } from '@/app/brand/platforms';
import { A } from '@/app/router';
import { useChannel } from '../channel';
import { useLive } from '../live';
import { Page } from '../page';
import { useView } from '../kit';
import { EventRow, dayName } from '../EventRow';
import type { PlatformView } from './Platforms';

export function Home() {
  const { channel, can } = useChannel();
  const { queue, connected, loaded, events } = useLive();
  const platforms = useView<PlatformView[]>('platforms', 60_000);
  const linked = platforms.view?.filter(p => p.account && p.enabled).sort((a,b) => a.label.localeCompare(b.label));
  const relink = linked?.filter(p => p.account?.needsRelink);
  const recent = events.slice(0, 5);
  const groups = new Map<string, typeof recent>();
  for (const event of recent) {
    const day = dayName(Date.parse(event.createdAt));
    groups.set(day, [...(groups.get(day) ?? []), event]);
  }

  // A closed OBS scene is normal between streams. Surface a problem only
  // when the queue has work that can't play, or a link needs attention.
  const waiting = connected && queue && queue.queued > 0;
  const issue = relink?.length
    ? { title: 'Reconnect ' + relink.map(p => p.label).join(', '), detail: can.own ? 'Renew access to keep receiving channel events.' : 'Ask the channel owner to renew access.', url: '/app/platforms', action: 'Review connections' }
    : waiting && queue.paused
    ? { title: 'Alerts are paused', detail: `${queue.queued} waiting. Review the queue before resuming.`, url: '/app/alerts', action: 'Review alerts' }
    : waiting && !queue.overlaysConnected
    ? { title: 'Alerts are waiting', detail: 'Open the scene with your alert source in OBS to play the queue.', url: '/app/alerts', action: 'Review alerts' }
    : null;
  return (
    <Page title="Home">
      {issue && <div className="home-note" role="status">
        <div><h2>{issue.title}</h2><p>{issue.detail}</p></div>
        <A href={issue.url}>{issue.action}<ArrowRight size={16}/></A>
      </div>}
      <div className="home-layout">
        <section>
          <div className="flex justify-between"><h2>Recent activity</h2><A className="home-more" href="/app/activity">View all →</A></div>
          {loaded && !connected && <p role="status">Reconnecting to live activity…</p>}
          {recent.length ? [...groups].map(([day, rows]) => (
            <div key={day}>
              <h3 className="mt-3 text-xs text-muted-foreground">{day}</h3>
              <ol>{rows.map(e => <EventRow key={e.seq} e={e}/>)}</ol>
            </div>
          )) : <p className="text-muted-foreground">{!loaded ? 'Loading events…' : 'When someone follows, joins or tips, you’ll see it here.'}</p>}
        </section>
        <div>
          <section>
            <div className="flex justify-between"><h2>Connections</h2><A className="home-more" href="/app/platforms">Manage →</A></div>
            {linked?.length ? linked.map(p => (
              <A className="home-line" key={p.platform} href={'/app/platforms?connect=' + p.platform}>
                <Mark brand={p.platform}/>{p.label}<span>{p.account?.name || p.account?.login}</span>
              </A>
            )) : platforms.error ? <button onClick={platforms.reload}>Retry loading connections</button>
              : linked ? <A className="home-more" href="/app/platforms">{can.own ? 'Connect your first channel' : 'View available platforms'}</A> : 'Loading…'}
          </section>
          <section>
            <h2>Stream setup</h2>
            <A className="home-line" href="/app/alerts"><Bell/>Preview alerts<span><ArrowRight/></span></A>
            <A className="home-line" href="/app/commands"><MessageSquare/>Chat commands<span><ArrowRight/></span></A>
            {can.own && <A className="home-line" href="/app/settings?section=import"><Import/>Import from another bot<span><ArrowRight/></span></A>}
            <A className="home-line" href={'/'+encodeURIComponent(channel.login)}><ExternalLink/>Public channel page<span><ArrowRight/></span></A>
            <A className="home-line" href="/#desktop"><Radio/>Get Chat or Control<span><ArrowRight/></span></A>
          </section>
        </div>
      </div>
    </Page>
  );
}
