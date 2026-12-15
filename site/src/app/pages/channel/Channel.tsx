// A streamer's public page at /{login}, with tabs for the leaderboard, the
// chat commands, the song queue and the points games. Each tab has its own
// address, so a link can open straight to it.
import { lazy, Suspense, type ReactNode, useEffect } from 'react';
import { call } from '@/app/api';
import { A } from '@/app/router';
import { SiteFrame } from '@/app/ui/site';
import { ChannelCover, Community } from './Cover';
import { Footer } from '@/app/ui/footer';
import './channel.css';
import { Commands } from './Commands';

import { Leaderboard } from './Leaderboard';
import { Missing, Waiting, ready, useLoad, type Load } from './shared';
import { Songs } from './Songs';

const Games = lazy(() => import('./Games').then(m => ({ default: m.Games })));

export type ChannelTab = 'profile' | 'leaderboard' | 'commands' | 'songs' | 'games';

export interface Profile {
  login: string; name: string; avatar: string; banner: string; cover?: string; description: string;
  bot: boolean; points: boolean; tips: boolean; live: boolean; games?: boolean;
  platforms?: { platform: string; label: string; login: string; name: string; url: string; live: boolean }[];
}

const enc = (v: string) => encodeURIComponent(v).replace('%40', '@');

export function Channel({ login, tab, signedIn }: { login: string; tab: ChannelTab; signedIn: boolean }) {
  const p: Load<Profile> = useLoad(() => call<Profile>('GET', `/v1/public/${enc(login)}/profile`), [login]);

  useEffect(() => {
    document.title = ready(p) ? `${p.name} · moomu` : 'moomu';
  }, [p]);

  if (!ready(p)) {
    return (
      <SiteFrame signedIn={signedIn} wide>
        {p === null ? <Waiting label="Loading the channel" />
          : p === 'missing' ? <Missing title="No channel here" lead={`Nobody called ${login} streams with moomu, or the link has a typo.`} />
          : <Missing title="This page didn’t load" lead="We couldn’t reach moomu. Refresh to try again." />}
      </SiteFrame>
    );
  }

  return <ChannelLayout p={p} tab={tab} signedIn={signedIn}/>;
}

type SectionName = ChannelTab | 'store' | 'stats';

// Direct store and chat links can still work when the profile is unavailable.
interface SectionProps { login: string; tab: 'store' | 'stats'; signedIn: boolean; children: ReactNode; profile?: Profile }

export function ChannelSection(props: SectionProps) {
  // Direct stats and rewards links include the profile. Fall back for older
  // cached responses.
  const { profile, tab, signedIn, children } = props;
  if (profile && typeof profile.description === 'string') return <ChannelLayout p={profile} tab={tab} signedIn={signedIn}>{children}</ChannelLayout>;
  return <LoadSection {...props} />;
}

function LoadSection({ login, tab, signedIn, children }: SectionProps) {
  const p = useLoad(() => call<Profile>('GET', '/v1/public/' + enc(login) + '/profile'), [login]);
  if (!ready(p)) return <SiteFrame signedIn={signedIn} wide>
    {p === null ? <Waiting label="Loading the channel"/> : <><A href={'/' + enc(login)}>← Back to {login}</A>{children}</>}
  </SiteFrame>;
  return <ChannelLayout p={p} tab={tab} signedIn={signedIn}>{children}</ChannelLayout>;
}

function ChannelLayout({ p, tab, signedIn, children }: {
  p: Profile; tab: SectionName; signedIn: boolean; children?: ReactNode;
}) {
  const base = '/' + enc(p.login);
  const sections = [
    { id: 'profile', label: 'Channel', show: true },
    { id: 'commands', label: 'Chat commands', show: p.bot },
    { id: 'songs', label: 'Song requests', show: p.bot },
    { id: 'games', label: 'Games', show: p.games },
    { id: 'leaderboard', label: 'Leaderboard', show: p.points },
  ].filter(t => t.show);
  const current = children || sections.some(t => t.id === tab) ? tab : 'profile';
  const home = current === 'profile';
  return (
    <div className="channel-page dark" key={p.login}>
      <ChannelCover profile={p} signedIn={signedIn} compact={!home}/>
      <main className="channel-wrap" id="channel-content">
        {home ? <Community profile={p}/> : (
          <>
            <nav className="channel-sections" aria-label={p.name + '’s pages'}>
              {sections.map(t => <A key={t.id} href={t.id === 'profile' ? base : base + '/' + t.id}
                aria-current={t.id === current ? 'page' : undefined}>{t.label}</A>)}
              {p.points && <A href={'/s' + base} aria-current={tab === 'store' ? 'page' : undefined}>Rewards</A>}
              <A href={'/c' + base} aria-current={tab === 'stats' ? 'page' : undefined}>Chat stats</A>
            </nav>
            <div className="channel-inner">
              {children}
              {current === 'leaderboard' && <Leaderboard login={p.login} />}
              {current === 'commands' && <Commands login={p.login} />}
              {current === 'songs' && <Songs login={p.login} name={p.name} />}
              {current === 'games' && <Suspense fallback={<Waiting label="Loading games"/>}><Games key={String(signedIn)} p={p} signedIn={signedIn} /></Suspense>}
            </div>
          </>
        )}
      </main>
      <Footer/>
    </div>
  );
}
