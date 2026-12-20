import { Tooltip } from '@/components/motion/tooltip';
import { Button } from '@/components/motion/button/base';
import { useState, useEffect, useRef } from 'react';
import { ArrowRight, ArrowUpRight, CalendarDays, ChevronDown, Play, ChartNoAxesColumn, Check, Copy, Dices, Gift, Heart, House, Link2, Music2, Terminal, Trophy } from 'lucide-react';
import { Wordmark } from '@/app/brand/logo';
import { Mark, isBrand } from '@/app/brand/platforms';
import { A } from '@/app/router';
import { useToast } from '@/app/toasts';
import type { ChannelTab, Profile } from './Channel';
import { ready } from './shared';
import { usePage, usePages } from './pages';

const enc = (v: string) => encodeURIComponent(v).replace('%40', '@');

function Share() {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(location.origin + location.pathname);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ title: 'Copy the link from your address bar', status: 'error' });
    }
  }
  return <Button variant="plain" type="button" onClick={copy} aria-live="polite">{copied ? <Check/> : <Link2/>}{copied ? 'Copied' : 'Share'}</Button>;
}

export function ChannelCover({ profile: p, signedIn, compact }: { profile: Profile; signedIn: boolean; compact: boolean }) {
  const [broken, setBroken] = useState(false);
  const links = (p.platforms ?? []).filter(a => a.url.startsWith('https://'))
    .sort((a, b) => Number(b.live) - Number(a.live) || a.label.localeCompare(b.label));
  const live = links.some(a => a.live) || p.live;
  // Profile.banner currently comes from an offline image. It may say "offline".
  const automatic = !live && p.banner.startsWith('https://') ? p.banner : '';
  const banner = broken ? '' : p.cover?.startsWith('/media/') ? p.cover
    : !p.cover || p.cover === 'auto' ? automatic : '';
  const base = '/' + enc(p.login);
  return (
    <header className="channel-cover" data-compact={compact} data-custom={!!banner}>
      <a href="#channel-content" className="sr-only focus:not-sr-only">Skip to content</a>
      {p.cover !== 'plain' && <img className="channel-landscape" alt="" src={banner || '/assets/dusk.webp'} fetchPriority="high"
        onError={() => setBroken(true)} referrerPolicy="no-referrer"/>}
      <div className="channel-wrap">
        <div className="channel-top">
          <A href="/" aria-label="Moomu home"><Wordmark/></A>
          <Share/>
          <A href={signedIn ? '/viewer?channel='+enc(p.login)+'&back='+enc(location.pathname) : '/signin?next=' + enc(location.pathname)}>{signedIn ? 'My points' : 'Sign in'} <ArrowUpRight/></A>
        </div>
        <div className="channel-scene">
          <div className="channel-title">
            <div className="channel-byline">
              {(p.avatar.startsWith('https://') || p.avatar.startsWith('/media/')) &&
                <img key={p.avatar} src={p.avatar} alt="" onError={e => {e.currentTarget.hidden = true;}}/>}
              <A href={base} data-transition-cover={compact ? '' : undefined}>@{p.login.replace(/^@/, '')}</A>
              {live && <span>Live now</span>}
            </div>
            <h1 data-long={p.name.length > 12}><A href={base} data-transition-cover={compact ? '' : undefined}>{p.name || p.login}</A></h1>
            {!compact && p.description.trim() && <p>{p.description.trim()}</p>}
            <div className="channel-actions">
              <Destinations links={links}/>
              {p.tips && <A href={'/tip' + base} className="send-tip"><Heart/>Send a tip</A>}
            </div>
          </div>
          {!compact && p.bot && <Soundtrack login={p.login}/>}
        </div>
      </div>
    </header>
  );
}

function Destinations({ links }: { links: NonNullable<Profile['platforms']> }) {
  const picker = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (picker.current && !picker.current.contains(event.target as Node)) picker.current.open = false;
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);
  if (!links.length) return null;
  if (links.length === 1) {
    const a = links[0];
    return <a className="watch-live" href={a.url} target="_blank" rel="noreferrer">
      {isBrand(a.platform) && <Mark brand={a.platform}/>}Watch on {a.label}
    </a>;
  }
  return (
    <details className="watch-picker" ref={picker}
      onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.currentTarget.open = false;
          e.currentTarget.querySelector('summary')?.focus();
        }
      }}>
      <summary className="watch-live"><Play fill="currentColor" size={16}/>{links.some(a => a.live) ? 'Watch live' : 'Channels'}<ChevronDown/></summary>
      <div>
        {links.map(a => <a key={a.platform} href={a.url} target="_blank" rel="noreferrer"
          onClick={() => { if (picker.current) picker.current.open = false; }}>
          {isBrand(a.platform) && <Mark brand={a.platform}/>}{a.label}
          {a.live && <span>Live</span>}<ArrowUpRight/>
        </a>)}
      </div>
    </details>
  );
}

// The track links to the real queue. A paused player gets no playing indicator.
function Soundtrack({ login }: { login: string }) {
  const [songs] = usePage(usePages().songs, 10_000);
  if (!ready(songs) || !songs.enabled || !songs.playing || !songs.current) return null;
  return (
    <A className="channel-track" href={'/' + enc(login) + '/songs'} data-transition-cover="">
      <i className="vinyl" aria-hidden="true"/>
      <div>
        <small>Now playing</small>
        <strong>{songs.current.title}</strong>
        <span>{songs.current.author}</span>
      </div>
      <div className="levels" aria-hidden="true"><i/><i/><i/><i/><i/></div>
    </A>
  );
}

export function channelSections(p: Profile, tab: ChannelTab) {
  const base = '/' + enc(p.login);
  return ([
    { id: 'profile', show: true, icon: House, label: 'Channel', href: base },
    { id: 'schedule', show: !!(p.schedule?.slots.length || p.schedule?.events?.length), icon: CalendarDays, label: 'Schedule', href: base + '/schedule' },
    { id: 'commands', show: p.bot, icon: Terminal, label: 'Chat commands', href: base + '/commands' },
    { id: 'songs', show: p.bot, icon: Music2, label: 'Song requests', href: base + '/songs' },
    { id: 'games', show: p.games, icon: Dices, label: 'Games', href: base + '/games' },
    { id: 'leaderboard', show: p.points, icon: Trophy, label: 'Leaderboard', href: base + '/leaderboard' },
    { id: 'store', show: p.points || tab === 'store', icon: Gift, label: 'Rewards', href: '/s' + base },
    { id: 'stats', show: true, icon: ChartNoAxesColumn, label: 'Chat stats', href: '/c' + base },
  ] as const).filter(d => d.show);
}

export function Community({ profile: p, sections, warm }: {
  profile: Profile; sections: ReturnType<typeof channelSections>; warm: (tab: ChannelTab) => void;
}) {
  const destinations = sections.filter(d => d.id !== 'profile' && d.id !== 'store');
  return (
    <div className="community" data-points={p.points}>
      <nav aria-label="Community">
        {destinations.length > 1 && <h2>Community</h2>}
        {destinations.map(({ id, icon: Icon, label, href }) => (
          <A key={id} href={href} data-transition-cover=""
            onPointerEnter={() => warm(id)} onFocus={() => warm(id)}><Icon/>{id === 'schedule' ? 'Stream schedule' : label}<ArrowRight/></A>
        ))}
      </nav>
      {p.points && <Rewards login={p.login}/>}
    </div>
  );
}

function Rewards({ login }: { login: string }) {
  const [data] = usePage(usePages().store);
  const toast = useToast();
  const href = '/s/' + enc(login);
  if (!ready(data)) return data === 'failed' ? <A href={href} data-transition-cover="">View rewards →</A> : null;
  const items = data.items.filter(i => i.stock !== 0).slice(0, 3);
  if (!data.storeOn || !items.length) return null;
  const unit = data.pointsName || 'points';
  async function copy(number: number, input: boolean) {
    const command = '!redeem ' + number;
    try {
      await navigator.clipboard.writeText(command);
      toast({ title: command + ' copied', description: input ? 'Paste it in chat and add a message before sending.' : 'Paste it in chat to redeem.' });
    } catch {
      toast({ title: 'Type ' + command + (input ? ' and your message' : '') + ' in chat' });
    }
  }
  return (
    <section className="channel-rewards">
      <div className="channel-heading"><h2>Channel rewards</h2><A href={href} data-transition-cover="">View all <ArrowRight/></A></div>
      <ul>
        {items.map(item => (
          <li key={item.number}>
            <div>
              <h3>{item.name}</h3>
              {item.description && <p>{item.description}</p>}
            </div>
            <span><i aria-hidden="true"/>{item.cost.toLocaleString()} {unit}</span>
            <Tooltip content={'Copy !redeem ' + item.number}><Button variant="plain" type="button" onClick={() => copy(item.number, item.input)} aria-label={'Copy chat command for ' + item.name}><Copy/></Button></Tooltip>
          </li>
        ))}
      </ul>
    </section>
  );
}
