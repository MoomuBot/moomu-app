import { Tooltip } from '@/components/motion/tooltip';
import { StatefulButton } from '@/components/motion/button/stateful';
import { useState, type ReactNode } from 'react';
import { ArrowRight, Bell, Link2, MessagesSquare, RefreshCw } from 'lucide-react';
import { PLATFORM, type Platform } from '@/app/api';
import { Mark } from '@/app/brand/platforms';
import { A } from '@/app/router';
import { Button } from '@/components/motion/button/base';
import { useChannel } from '../channel';
import type { Checks, ConnectionCheck } from '../checks';
import { Choice, useView } from '../kit';
import { Loading, Page } from '../page';
import './checks.css';

const sources = { ...PLATFORM, moomu: 'Moomu', stripe: 'Stripe', tiktok: 'TikTok' };
const kinds = { command: 'Command', timer: 'Timer', announcement: 'Announcement', connection: 'Connection', alert: 'Alert' };
const actions = { played: 'Played', queued: 'Queued', sent: 'Sent', failed: 'Failed', skipped: 'Skipped', recovered: 'Restored' };
interface RecordEntry {
  id: number;
  platform: keyof typeof sources;
  kind: keyof typeof kinds;
  at: number;
  label: string;
  detail: string;
  status: keyof typeof actions;
}
const states = { connected: 'Linked', off: 'Off', attention: 'Check access', paused: 'Waiting', relink: 'Access expired', unavailable: 'Unavailable' };
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');
const needsHelp = (c: ConnectionCheck) => c.enabled && c.state !== 'connected';

export function StreamCheck() {
  const snapshot = useView<Checks>('checks', 30_000);
  const history = useView<{ entries: RecordEntry[] }>('diagnostics', 30_000);
  const [refreshing, setRefreshing] = useState(false);
  async function refresh() {
    setRefreshing(true);
    try { await Promise.all([snapshot.reload(), history.reload()]); }
    finally { setRefreshing(false); }
  }
  return <Page title="Stream check" lead="Check your setup and trace recent alerts and chat replies."
    actions={<StatefulButton state={refreshing ? 'loading' : 'idle'} loadingText={'Checking…'} variant="secondary" disabled={refreshing} onClick={refresh}>
      <RefreshCw className={refreshing ? 'motion-safe:animate-spin' : ''} size={15}/>{'Refresh'}
    </StatefulButton>}>
    <div className="stream-check">
      <Loading data={snapshot.view} error={snapshot.error} retry={snapshot.reload}>
        {data => <>
          <div className="check-heading">
            <h2>Stream setup</h2>
            <span role="status">{snapshot.error ? 'Couldn’t refresh. Last checked ' : 'Last checked '}{clock(data.at)}</span>
          </div>
          <SetupStatus data={data}/>
        </>}
      </Loading>
      <section aria-label="Delivery history">
        <Loading data={history.view} error={history.error} retry={history.reload}>
          {data => <History entries={data.entries} stale={!!history.error}/>}
        </Loading>
      </section>
    </div>
  </Page>;
}

function CheckRow({icon,title,summary,detail,issue,href,action}: {
  icon: ReactNode; title: ReactNode; summary: string; detail: ReactNode; issue?: boolean; href: string; action: string;
}) {
  const link = <>{action}<ArrowRight size={14}/></>;
  return <li className="check-row" data-issue={issue || undefined}>
    <div className="check-name">{icon}<strong>{title}</strong></div>
    <div className="check-summary"><strong>{summary}</strong><p>{detail}</p></div>
    <A href={href}>{link}</A>
  </li>;
}

function Connection({ item }: { item: ConnectionCheck }) {
  const { channel, can } = useChannel();
  const { platform, action, state, detail, retryAt } = item;
  const renew = can.own && action === 'relink';
  const grant = renew && platform === 'twitch' && state === 'attention';
  const name = item.name || item.login;
  return <CheckRow icon={<Mark brand={platform}/>} title={PLATFORM[platform]} issue={needsHelp(item)}
    summary={name ? states[state] + ' · ' + name : states[state]}
    detail={<>{!can.own && action === 'relink' ? 'Ask the owner to renew access.' : detail}
      {!!retryAt && <> Next retry window opens <time dateTime={new Date(retryAt).toISOString()}>{new Date(retryAt).toLocaleString([], { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' })}</time>.</>}</>}
    action={renew ? 'Reconnect' : can.own ? 'Manage' : 'View'}
    href={grant ? '/app/reconnect?channel=' + encodeURIComponent(channel.key) : '/app/platforms?connect=' + platform}/>;
}

function SetupStatus({ data }: { data: Checks }) {
  const { alerts, bot, connections } = data;
  const { can } = useChannel();
  const sound = alerts.muted ? 'Sound is muted.' : '';
  const waiting = alerts.queued ? count(alerts.queued, 'alert') + ' waiting.' : '';
  const source = alerts.connected ? count(alerts.connected, 'source') + ' connected' : 'No source connected';
  const active = alerts.enabled > 0 || alerts.queued > 0;
  const details = !active ? 'No alert types are enabled.' : [
    waiting, sound, !alerts.connected && 'Open the scene with your alert source in OBS or Meld Studio.',
    alerts.paused && 'Resume playback in Activity.',
    alerts.connected && 'Check visibility and audio in your scene.',
  ].filter(Boolean).join(' ');
  const timers = bot.timerPlatforms.flatMap(p => p.timers
    .filter(t => t.waiting === 'chat' || t.waiting === 'quiet')
    .map(t => ({ ...t, platform: p.platform })));
  return <ul>
    {[...connections].sort((a,b) => Number(needsHelp(b)) - Number(needsHelp(a)) || a.platform.localeCompare(b.platform))
      .map(item => <Connection key={item.platform} item={item}/>)}
    {!connections.length && <CheckRow icon={<Link2/>} title="Connections" summary="No channel linked"
      detail="Choose where Moomu should listen for stream events." issue href="/app/platforms" action={can.own ? 'Connect' : 'View'}/>}
    <CheckRow icon={<Bell/>} title="Alerts" issue={active && (!alerts.connected || alerts.paused || alerts.muted)}
      summary={!active ? 'Off' : alerts.paused ? 'Paused · ' + source : source}
      detail={details} href={active && !alerts.connected ? '/app/setup?step=alerts' : active && (alerts.paused || alerts.muted) ? '/app/activity' : '/app/alerts'}
      action={active && !alerts.connected ? 'Set up source' : active && (alerts.paused || alerts.muted) ? 'Playback' : 'View alerts'}/>
    <CheckRow icon={<MessagesSquare/>} title="Chat bot"
      summary={bot.enabled ? 'Enabled' : 'Off'}
      detail={bot.enabled ? count(bot.commands, 'custom command') + ' and ' + count(bot.timers, 'timer') + ' enabled.' : 'Commands and timers won’t post while the bot is off.'}
      href="/app/commands" action="View bot"/>
    {timers.length > 0 && <CheckRow icon={<MessagesSquare/>} title="Timers" summary="Waiting for chat"
      detail={timers.length === 1 ? PLATFORM[timers[0].platform] + (timers[0].linesNeeded ? ' needs ' + count(timers[0].linesNeeded, 'more message') + ' before this timer can post.' : ' is quiet. The timer will wait for chat to resume.')
        : 'Waiting separately in ' + [...new Set(timers.map(t => PLATFORM[t.platform]))].join(', ') + '. See each timer for the remaining message count.'}
      href="/app/commands?tab=timers" action="View timers"/>}
  </ul>;
}

function History({ entries, stale }: { entries: RecordEntry[]; stale: boolean }) {
  const [platform, setPlatform] = useState('all');
  const [status, setStatus] = useState('all');
  const visible = entries.filter(row => (platform === 'all' || row.platform === platform) && (status === 'all' || row.status === status));
  const options = [...new Set(entries.map(e => e.platform).concat(platform === 'all' ? [] : [platform as RecordEntry['platform']]))].sort();
  return <>
    <div className="check-heading">
      <div><h2>Delivery history</h2>
        <p>{stale ? 'History couldn’t refresh. Showing the last results.' : 'Up to 100 recent actions from the last seven days.'}</p>
      </div>
      {(entries.length > 0 || platform !== 'all' || status !== 'all') && <div className="check-filters">
        <Choice<string> className="w-40 max-w-full" label="Source" value={platform} onChange={setPlatform} options={[{value:'all',label:'All sources'}, ...options.map(v => ({value:v,label:sources[v]}))]}/>
        <Choice<string> className="w-40 max-w-full" label="Result" value={status} onChange={setStatus} options={[{value:'all',label:'All results'}, ...Object.entries(actions).map(([value,label]) => ({value,label}))]}/>
      </div>}
    </div>
    {!visible.length ? <div className="check-empty">
      {status !== 'all' || platform !== 'all' ? <>No actions match these filters. <Button variant="plain" className="underline" onClick={() => { setPlatform('all'); setStatus('all'); }}>Clear filters</Button></>
        : 'Once Moomu handles an alert, command or timer, its result will appear here.'}
    </div> : <ol>{visible.map(e => {
      const date = new Date(e.at);
      const branded = e.platform !== 'moomu' && e.platform !== 'tiktok';
      return <li key={e.id} className="check-entry">
        <Tooltip content={date.toLocaleString()}><time dateTime={date.toISOString()}>{clock(e.at)}
          <span>{date.toLocaleDateString([], { month:'short', day:'numeric' })}</span>
        </time></Tooltip>
        <div className="check-origin">
          {branded && <Mark brand={e.platform as Platform | 'stripe'}/>}{sources[e.platform]}
        </div>
        <div className="check-text">
          <strong>{e.label}</strong> <span>{kinds[e.kind]}</span>
          <p>{e.detail}</p>
        </div>
        <strong className="check-result" data-result={e.status}>{actions[e.status]}</strong>
      </li>;
    })}</ol>}
  </>;
}
