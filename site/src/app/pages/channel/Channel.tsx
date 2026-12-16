// A streamer's public page at /{login}, with tabs for the leaderboard, the
// chat commands, the song queue and the points games. Each tab has its own
// address, so a link can open straight to it.
import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { A } from '@/app/router';
import { SiteFrame } from '@/app/ui/site';
import { ChannelCover, Community } from './Cover';
import { Footer } from '@/app/ui/footer';
import './channel.css';
import { Commands } from './Commands';
import { ChatStatsPage } from './ChatStats';
import { Leaderboard } from './Leaderboard';
import { StreamAgenda, type WeeklySchedule } from '@/app/schedule/StreamAgenda';
import { Failed, Missing, Waiting, ready } from './shared';
import { Songs } from './Songs';
import { Store } from './Store';
import { ChannelPages, channelPages, usePage, usePages } from './pages';

const games = () => import('./Games');
const Games = lazy(() => games().then(m => ({ default: m.Games })));
const idle = () => () => {};

export type ChannelTab = 'profile' | 'leaderboard' | 'commands' | 'songs' | 'games' | 'store' | 'stats' | 'schedule';

export interface Profile {
  login: string; name: string; avatar: string; banner: string; cover?: string; description: string;
  bot: boolean; points: boolean; tips: boolean; live: boolean; games?: boolean;
  schedule?: WeeklySchedule | null;
  platforms?: { platform: string; label: string; login: string; name: string; url: string; live: boolean }[];
}

const enc = (v: string) => encodeURIComponent(v).replace('%40', '@');

interface ChannelProps { login: string; tab: ChannelTab; signedIn: boolean }

export function Channel(props: ChannelProps) {
  return <ChannelVisit key={props.login} {...props}/>;
}

function ChannelVisit({ login, tab, signedIn }: ChannelProps) {
  const [pages] = useState(() => channelPages(login, tab));
  const [p, retry] = usePage(pages.profile, tab === 'schedule' ? 60_000 : undefined);

  useEffect(() => {
    if (ready(p) && (tab === 'stats' || tab === 'store')) return;
    document.title = ready(p) ? `${p.name} · moomu` : 'moomu';
  }, [p, tab]);

  useEffect(() => {
    if (tab === 'games') void games().catch(() => {});
  }, [tab]);

  return <ChannelPages.Provider value={pages}>
    {ready(p) ? <ChannelLayout p={p} tab={tab} signedIn={signedIn}/> :
      <SiteFrame signedIn={signedIn} wide>
        {p === null ? <Waiting label="Loading the channel"/>
          : (tab === 'store' || tab === 'stats') && ready(pages[tab].read()) ? <>
            <A href={'/' + enc(login)}>← Back to {login}</A>
            {tab === 'stats' ? <ChatStatsPage login={login}/> : <Store login={login}/>}
          </>
          : p === 'missing' ? <Missing title="No channel here" lead={`Nobody called ${login} streams with moomu, or the link has a typo.`} />
          : <Failed what="this channel" retry={retry}/>}
      </SiteFrame>}
  </ChannelPages.Provider>;
}

function ChannelLayout({ p, tab, signedIn }: Omit<ChannelProps, 'login'> & { p: Profile }) {
  const pages = usePages();
  const base = '/' + enc(p.login);
  const sections = ([
    { id: 'profile', label: 'Channel', show: true },
    { id: 'schedule', label: 'Schedule', show: !!p.schedule?.slots.length },
    { id: 'commands', label: 'Chat commands', show: p.bot },
    { id: 'songs', label: 'Song requests', show: p.bot },
    { id: 'games', label: 'Games', show: p.games },
    { id: 'leaderboard', label: 'Leaderboard', show: p.points },
    { id: 'store', label: 'Rewards', show: p.points || tab === 'store' },
    { id: 'stats', label: 'Chat stats', show: true },
  ] as const).filter(t => t.show);
  const selected = sections.find(t => t.id === tab) ?? sections[0];
  const current = selected.id;
  const home = current === 'profile';
  // Keep the outgoing panel in place for the short gap before the new content
  // or its loading label appears. Games must always stop as soon as we leave.
  const incoming = current === 'profile' || current === 'games' || current === 'schedule' ? null : pages[current];
  const waiting = useSyncExternalStore(incoming?.subscribe ?? idle, () => incoming?.read() === null);
  const [last, setLast] = useState(current);
  useEffect(() => { if (!waiting) setLast(current); }, [current, waiting]);
  const leaving = waiting && last !== current && last !== 'profile' && last !== 'games' && (last === 'schedule' || ready(pages[last].read()));
  const panel = leaving ? last : current;
  function warm(id: ChannelTab) {
    if (id === current || id === 'profile') return;
    if (id === 'schedule') void pages.profile.load();
    else if (id === 'games') void games().catch(() => {});
    else void pages[id].load();
  }
  return (
    <div className="channel-page dark" key={p.login}>
      <ChannelCover profile={p} signedIn={signedIn} compact={!home}/>
      <main className="channel-wrap" id="channel-content">
        {home ? <Community profile={p} warm={warm}/> : (
          <>
            <nav className="channel-sections" aria-label={p.name + '’s pages'}>
              {sections.map(t => <A key={t.id}
                href={t.id === 'profile' ? base : t.id === 'store' ? '/s' + base : t.id === 'stats' ? '/c' + base : base + '/' + t.id}
                data-keep-scroll={t.id === 'profile' ? undefined : ''}
                onPointerEnter={() => warm(t.id)} onFocus={() => warm(t.id)}
                aria-current={t.id === current ? 'page' : undefined}>{t.label}</A>)}
            </nav>
            <div className="channel-inner">
              <div className="channel-panel" inert={leaving}>
                {panel === 'schedule' && p.schedule && <StreamAgenda schedule={p.schedule} channel={{name:p.name, url:base}}/>}
                {panel === 'store' && <Store login={p.login}/>}
                {panel === 'stats' && <ChatStatsPage login={p.login}/>}
                {panel === 'leaderboard' && <Leaderboard login={p.login} />}
                {panel === 'commands' && <Commands />}
                {panel === 'songs' && <Songs name={p.name} />}
                {panel === 'games' && <Suspense fallback={<Waiting label="Loading games"/>}><Games p={p} signedIn={signedIn} /></Suspense>}
              </div>
              {leaving && <Waiting label={'Loading ' + selected.label.toLowerCase()}/>}
            </div>
          </>
        )}
      </main>
      <Footer/>
    </div>
  );
}
