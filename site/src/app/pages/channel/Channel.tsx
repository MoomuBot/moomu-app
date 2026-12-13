// A streamer's public page at /{login}, with tabs for the leaderboard, the
// chat commands, the song queue and the points games. Each tab has its own
// address, so a link can open straight to it.
import { useEffect } from 'react';
import { call } from '@/app/api';
import { A } from '@/app/router';
import { SiteFrame } from '@/app/ui/site';
import { ButtonLink } from '@/components/motion/button/base';
import { cn } from '@/lib/utils';
import { Commands } from './Commands';
import { Games } from './Games';
import { Leaderboard } from './Leaderboard';
import { Hero, Missing, Waiting, Watch, ready, useLoad, type Load } from './shared';
import { Songs } from './Songs';

export type ChannelTab = 'profile' | 'leaderboard' | 'commands' | 'songs' | 'games';

export interface Profile {
  login: string; name: string; avatar: string; banner: string; description: string;
  bot: boolean; points: boolean; tips: boolean; live: boolean; games?: boolean;
  platforms?: { platform: string; label: string; login: string; name: string; url: string; live: boolean }[];
}

const enc = encodeURIComponent;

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

  const tabs: { id: ChannelTab; label: string; on: boolean }[] = [
    { id: 'profile', label: 'About', on: true },
    { id: 'leaderboard', label: 'Leaderboard', on: p.points },
    { id: 'commands', label: 'Commands', on: p.bot },
    { id: 'songs', label: 'Songs', on: p.bot },
    { id: 'games', label: 'Games', on: !!p.games },
  ];
  const shown = tabs.filter((t) => t.on);
  const current = shown.some((t) => t.id === tab) ? tab : 'profile';
  const live = p.live || !!p.platforms?.some((x) => x.live);

  return (
    <SiteFrame signedIn={signedIn} wide>
      <div className="flex flex-col gap-6">
        <Hero name={p.name} avatar={p.avatar} banner={p.banner} live={live} sub={<span>@{p.login}</span>}>
          {p.tips && <ButtonLink href={`/tip/${enc(p.login)}`} size="lg" className="min-h-11">Tip {p.name}</ButtonLink>}
          <ButtonLink href={`/c/${enc(p.login)}`} variant="secondary" size="lg" className="min-h-11">Chat stats</ButtonLink>
        </Hero>

        {shown.length > 1 && (
          <nav aria-label={`${p.name}’s pages`} className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
            <ul className="flex w-max gap-2">
              {shown.map((t) => (
                <li key={t.id}>
                  <A href={t.id === 'profile' ? `/${enc(p.login)}` : `/${enc(p.login)}/${t.id}`}
                    aria-current={t.id === current ? 'page' : undefined}
                    className={cn('inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold',
                      t.id === current ? 'bg-foreground text-background' : 'bg-card text-muted-foreground hover:text-foreground')}>
                    {t.label}
                  </A>
                </li>
              ))}
            </ul>
          </nav>
        )}

        {current === 'profile' && <About p={p} />}
        {current === 'leaderboard' && <Leaderboard login={p.login} />}
        {current === 'commands' && <Commands login={p.login} />}
        {current === 'songs' && <Songs login={p.login} name={p.name} />}
        {current === 'games' && <Games p={p} signedIn={signedIn} />}
      </div>
    </SiteFrame>
  );
}

function About({ p }: { p: Profile }) {
  const bio = p.description.trim();
  return (
    <section className="flex flex-col gap-6 rounded-[2rem] bg-card p-4 sm:p-8">
      <p className={cn('max-w-[60ch] whitespace-pre-line text-lg leading-8', !bio && 'text-muted-foreground')}>
        {bio || `${p.name} hasn’t written anything here yet.`}
      </p>
      <Watch platforms={p.platforms ?? []} />
    </section>
  );
}
