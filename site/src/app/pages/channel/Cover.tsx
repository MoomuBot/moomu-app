import { useState, useEffect, useRef } from 'react';
import { ArrowRight, ArrowUpRight, ChevronDown, Play, ChartNoAxesColumn, Check, Copy, Dices, Heart, Link2, Music2, Terminal, Trophy } from 'lucide-react';
import { Wordmark } from '@/app/brand/logo';
import { Mark, isBrand } from '@/app/brand/platforms';
import { A } from '@/app/router';
import { useToast } from '@/app/toasts';
import type { Profile } from './Channel';
import { storeOf } from './Leaderboard';
import { ready, useLoad } from './shared';
import { useSongs } from './Songs';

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
  return <button type="button" onClick={copy} aria-live="polite">{copied ? <Check/> : <Link2/>}{copied ? 'Copied' : 'Share'}</button>;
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
          <A href={signedIn ? '/app' : '/signin?next=' + enc(location.pathname)}>{signedIn ? 'Dashboard' : 'Sign in'} <ArrowUpRight/></A>
        </div>
        <div className="channel-scene">
          <div className="channel-title">
            <div className="channel-byline">
              {p.avatar.startsWith('https://') && <img src={p.avatar} alt="" onError={e => {e.currentTarget.hidden = true;}}/>}
              <A href={base}>@{p.login.replace(/^@/, '')}</A>
              {live && <span>Live now</span>}
            </div>
            <h1 data-long={p.name.length > 12}><A href={base}>{p.name || p.login}</A></h1>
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
  const songs = useSongs(login);
  if (!ready(songs) || !songs.enabled || !songs.playing || !songs.current) return null;
  return (
    <A className="channel-track" href={'/' + enc(login) + '/songs'}>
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

export function Community({ profile: p }: { profile: Profile }) {
  const base = '/' + enc(p.login);
  const destinations = [
    { show: p.bot, icon: Terminal, label: 'Chat commands', href: base + '/commands' },
    { show: p.bot, icon: Music2, label: 'Song requests', href: base + '/songs' },
    { show: p.games, icon: Dices, label: 'Games', href: base + '/games' },
    { show: p.points, icon: Trophy, label: 'Leaderboard', href: base + '/leaderboard' },
    { show: true, icon: ChartNoAxesColumn, label: 'Chat stats', href: '/c' + base },
  ].filter(d => d.show);
  return (
    <div className="community">
      {p.points && <Rewards login={p.login}/>}
      <nav aria-label="Community">
        {destinations.length > 1 && <h2>Community</h2>}
        {destinations.map(({ href, icon: Icon, label }) => (
          <A key={href} href={href}><Icon/>{label}<ArrowRight/></A>
        ))}
      </nav>
    </div>
  );
}

function Rewards({ login }: { login: string }) {
  const data = useLoad(() => storeOf(login), [login]);
  const toast = useToast();
  const href = '/s/' + enc(login);
  if (!ready(data)) return data === 'failed' ? <A href={href}>View rewards →</A> : null;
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
      <div className="channel-heading"><h2>Channel rewards</h2><A href={href}>View all <ArrowRight/></A></div>
      <ul>
        {items.map(item => (
          <li key={item.number}>
            <div>
              <h3>{item.name}</h3>
              {item.description && <p>{item.description}</p>}
            </div>
            <span><i aria-hidden="true"/>{item.cost.toLocaleString()} {unit}</span>
            <button type="button" onClick={() => copy(item.number, item.input)} title={'Copy !redeem ' + item.number} aria-label={'Copy chat command for ' + item.name}><Copy/></button>
          </li>
        ))}
      </ul>
    </section>
  );
}
