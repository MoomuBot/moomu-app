import { Tooltip } from '@/components/motion/tooltip';
import { Picker } from '@/app/ui/Picker';
import { Button } from '@/components/motion/button/base';
import { Drawer } from '@/components/motion/drawer';
import {
  Activity, AudioLines, Bell, CalendarDays, ChevronDown, ChartNoAxesCombined, Gift, Home, LayoutTemplate, Link2, LogOut, Megaphone, MessageSquareText, Music, PanelLeft,
  ListChecks, Globe, Route, Search, Settings, ShieldCheck, Sparkles, Store, Ticket, Video, Wallet, X, ExternalLink, Menu, type LucideIcon,
} from 'lucide-react';
import { type ReactNode, useMemo, useState, useEffect, useLayoutEffect, useRef } from 'react';
import { CommandPalette, type CommandItem } from '@/components/motion/command-palette';
import { ThemeToggle } from '@/components/motion/theme-toggle';
import { channelAddress, signOut } from '@/app/api';
import { Symbol, Wordmark } from '@/app/brand/logo';
import { A, go, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Avatar } from '@/app/ui/avatar';
import { useChannel } from './channel';
import { Mark } from '@/app/brand/platforms';
import './workspace.css';
import './desk.css';

// Discord's own mark in place of a stand-in icon, typed to sit with the others.
const DiscordIcon = ((props: { className?: string }) => <Mark brand="discord" {...props} />) as unknown as LucideIcon;

export interface NavPage {
  path: string;
  label: string;
  icon: LucideIcon;
  group: string;
  /** Extra words the search box should match. */
  keywords?: string[];
  ownerOnly?: boolean;
  operatorOnly?: boolean;
}

export const NAV: NavPage[] = [
  { path: '/app', label: 'Home', icon: Home, group: '' },
  { path: '/app/checks', label: 'Stream check', icon: ListChecks, group: '', keywords: ['diagnostics', 'status', 'errors', 'timers', 'delivery'] },
  { path: '/app/activity', label: 'Activity', icon: Activity, group: '', keywords: ['events', 'history', 'feed'] },
  { path: '/app/analytics', label: 'Analytics', icon: ChartNoAxesCombined, group: '', keywords: ['statistics', 'streams', 'recap'] },
  { path: '/app/schedule', label: 'Schedule', icon: CalendarDays, group: 'Stream', ownerOnly: true, keywords: ['calendar', 'weekly', 'time zone', 'channel page'] },
  { path: '/app/alerts', label: 'Alerts', icon: Bell, group: 'Stream', keywords: ['follow', 'sub', 'raid', 'obs', 'meld'] },
  { path: '/app/tts', label: 'Text to speech', icon: AudioLines, group: 'Stream', keywords: ['tts', '!tts', 'voice', 'audio', 'obs', 'meld', 'read aloud', 'spoken alerts'] },
  { path: '/app/overlays', label: 'Overlays', icon: LayoutTemplate, group: 'Stream', keywords: ['widgets', 'obs', 'meld', 'html'] },
  { path: '/app/marketplace', label: 'Marketplace', icon: Store, group: 'Stream', keywords: ['designs', 'themes', 'alerts', 'overlays', 'chat'] },
  { path: '/app/media', label: 'Viewer media', icon: Video, group: 'Stream', keywords: ['youtube', 'clips', 'videos'] },
  { path: '/app/songs', label: 'Song requests', icon: Music, group: 'Stream', keywords: ['spotify', 'queue', 'music'] },
  { path: '/app/commands', label: 'Chat bot', icon: MessageSquareText, group: 'Chat', keywords: ['bot', 'timers', 'quotes', 'counters'] },
  { path: '/app/announcements', label: 'Announcements', icon: Megaphone, group: 'Chat', keywords: ['chat alerts', 'messages'] },
  { path: '/app/moderation', label: 'Moderation', icon: ShieldCheck, group: 'Chat', keywords: ['filters', 'banned words', 'timeouts'] },
  { path: '/app/points', label: 'Loyalty points', icon: Sparkles, group: 'Community', keywords: ['store', 'rewards', 'balances', 'games'] },
  { path: '/app/redeems', label: 'Platform rewards', icon: Gift, group: 'Community', keywords: ['redeems', 'tts', 'channel points'] },
  { path: '/app/giveaways', label: 'Giveaways', icon: Ticket, group: 'Community', keywords: ['raffle', 'draw'] },
  { path: '/app/tips', label: 'Tips', icon: Wallet, group: 'Community', ownerOnly: true, keywords: ['stripe', 'donations', 'payments', 'refund', 'dispute', 'fraud', 'chargeback'] },
  { path: '/app/setup', label: 'Setup guide', icon: Route, group: 'Manage', keywords: ['start', 'import', 'connect', 'onboarding'] },
  { path: '/app/platforms', label: 'Connections', icon: Link2, group: 'Manage', keywords: ['twitch', 'kick', 'youtube', 'link'] },
  { path: '/app/site-stats', label: 'Site stats', icon: Globe, group: 'Manage', operatorOnly: true, keywords: ['accounts', 'signups', 'website', 'statistics'] },
  { path: '/app/discord', label: 'Discord', icon: DiscordIcon, group: 'Manage', keywords: ['go live', 'recap', 'webhook'] },
];

const shortcuts = [
  ['TTS filters and slur protection', '/app/tts?tab=filters'], ['TTS sources', '/app/tts?tab=sources'],
  ['Timers', '/app/commands?tab=timers'], ['Quotes', '/app/commands?tab=quotes'],
  ['Counters', '/app/commands?tab=counters'], ['AI chatbot', '/app/commands?tab=chatbot'],
  ['Sign-in & security', '/app/settings?section=security'], ['Chat, Control & connected apps', '/app/settings?section=apps'],
  ['Appearance', '/app/settings?section=appearance'], ['Viewer balances', '/app/points?tab=viewers'],
  ['Redemption queue', '/app/activity?tab=rewards'], ['Moderation log', '/app/moderation?tab=log'],
];
const groups = Array.from(new Set(NAV.map(p => p.group)));

export function Frame({ path, title, warm, children }: { warm: (path: string) => void; path: string; title: string; children: ReactNode }) {
  const { me, channel, switchTo, can } = useChannel();
  const toast = useToast();
  const [searching, setSearching] = useState(false);
  const [wide, setWide] = useState(() => localStorage.getItem('moomu.nav') !== 'hidden');
  const [drawer, showDrawer] = useState(false);
  const workspace = useRef<HTMLDivElement>(null);
  const previousPage = useRef(path);
  useLayoutEffect(() => {
    // Palette commands and in-page buttons can also change routes. Keep
    // tabs, search filters and inline editor actions at their current depth.
    if (previousPage.current === path) return;
    previousPage.current = path;
    if (!location.hash) {
      window.scrollTo({ top: 0, behavior: 'instant' });
      workspace.current?.querySelector('main')?.focus({ preventScroll: true });
    }
  }, [path]);
  const query = useQuery().toString();
  const channelPage = '/' + channelAddress(channel);
  const pages = useMemo(() => NAV.filter(p =>
    (can.own || !p.ownerOnly) && (me.operator === true || !p.operatorOnly)
  ), [can.own, me.operator]);
  const commands: CommandItem[] = useMemo(() => [
    ...pages.map(p => ({id:p.path, label:p.label, group:'Pages', icon:p.icon, keywords:p.keywords, onSelect:()=>go(p.path)})),
    ...(can.own ? [{id:'tip-payouts',label:'Balance & payouts',icon:Wallet,group:'Tools',keywords:['stripe','withdraw','bank','schedule'],onSelect:()=>go('/app/tips?tab=payouts')}] : []),
    ...[...shortcuts, ...(can.own ? [['Channel cover','/app/settings?section=cover'],['Import from another bot','/app/settings?section=import'],['Team','/app/settings?section=team']] : [])]
      .map(([label,url])=>({id:url,label,group:'Tools',onSelect:()=>go(url)})),
    {id:'settings',label:'Settings',icon:Settings,group:'Pages',onSelect:()=>go('/app/settings')},
    ...(channelPage === '/' ? [] : [{id:'site',label:'Your channel page',icon:ExternalLink,group:'Pages',onSelect:()=>go(channelPage)}]),
  ], [pages, can.own, channelPage]);
  useEffect(() => {
    showDrawer(false);
    setSearching(false);
  }, [path,query]);
  const leave = async () => {
    try {
      await signOut();
      location.assign('/');
    } catch (e) {
      toast({title:"Couldn’t sign out",description:e instanceof Error ? e.message : String(e),status:'error'});
    }
  };
  const [closed, setClosed] = useState(() => new Set(localStorage.getItem('moomu.groups')?.split('|').filter(Boolean)));
  const toggle = (group: string) => {
    const next = new Set(closed);
    if (next.has(group)) next.delete(group);
    else next.add(group);
    setClosed(next);
    localStorage.setItem('moomu.groups', [...next].join('|'));
  };
  useEffect(() => {
    const active = NAV.find(p => p.path === path)?.group;
    if (active) setClosed(previous => {
      const next = new Set(previous);
      next.delete(active);
      return next;
    });
  }, [path]);
  useLayoutEffect(() => {
    // Keep the current destination visible even when a deep link or search
    // opens a group near the bottom of a short sidebar.
    const active = workspace.current?.querySelector<HTMLElement>('aside .side nav a[aria-current]');
    if (wide && active?.offsetHeight) active.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [path, closed, wide]);
  const navigation = (
    <div className="side">
      <div className="side-logo">
        <A href="/" aria-label="Moomu home"><Wordmark /></A>
        <Button variant="plain" className="small-screen" onClick={()=>showDrawer(false)} aria-label="Close navigation"><X/></Button>
      </div>
      <nav aria-label="Dashboard" onClick={e=>{if ((e.target as Element).closest('a')) showDrawer(false);}}>
        {groups.map(group=><div key={group}>
          {group && <h2><Button variant="plain" type="button" onClick={()=>toggle(group)} aria-expanded={!closed.has(group)}>{group}<ChevronDown/></Button></h2>}
          {!closed.has(group) && pages.filter(p=>p.group===group).map(({path:url,label,icon:Icon})=>
            <A key={url} href={url} onPointerEnter={()=>warm(url)} onFocus={()=>warm(url)} aria-current={url===path?'page':undefined}><Icon/>{label}</A>)}
        </div>)}
      </nav>
      <div className="side-bottom">
        <A href="/app/settings" onPointerEnter={()=>warm("/app/settings")} onFocus={()=>warm("/app/settings")} aria-current={path==='/app/settings'?'page':undefined}><Settings/>Settings</A>
        <Button variant="plain" onClick={leave}><LogOut/>Sign out</Button>
      </div>
    </div>
  );
  return (
    <div ref={workspace} className="workspace" data-page={path.split('/')[2] || 'home'} data-wide={wide}>
      <a href="#workspace-content" className="skip-workspace sr-only focus:not-sr-only">Skip to content</a>
      <header className="workspace-bar">
        <div className="workspace-trail">
          <Button variant="plain" className="big-screen" aria-label="Toggle sidebar" aria-expanded={wide} onClick={()=>{
            localStorage.setItem('moomu.nav',wide?'hidden':'visible'); setWide(!wide);
          }}><PanelLeft/></Button>
          <Button variant="plain" className="small-screen" aria-label="Open navigation" onClick={()=>showDrawer(true)}><Menu/></Button>
          <A href="/" aria-label="Moomu home" className="workspace-logo">
            <Wordmark className="big-screen" /><Symbol className="small-screen" />
          </A>
          <Avatar src={channel.avatar} name={channel.name || channel.login} size={20} className="rounded-sm"/>
          {me.channels.length>1 ? <Picker label="Current channel" value={channel.key} onChange={switchTo}
            options={me.channels.map(c=>({value:c.key,label:c.profile?.name || c.name || c.login}))}/>
            : <span className="truncate font-medium">{channel.name || channel.login}</span>}
          <span className="crumb truncate">{title}</span>
        </div>
        <Button variant="plain" className="finder" onClick={()=>setSearching(true)} aria-label="Search tools">
          <Search/><span>Search tools</span><kbd>Ctrl K</kbd>
        </Button>
        <div className="workspace-actions">
          {channel.profile && <Tooltip content="Public channel page">
            <A className="channel-link" href={channelPage} target="_blank" rel="noreferrer" aria-label="Public channel page">
              <span className="big-screen">View channel</span><ExternalLink/>
            </A>
          </Tooltip>}
          <ThemeToggle className="size-9"/>
        </div>
      </header>
      {wide && <aside>{navigation}</aside>}
      <Drawer side="left" open={drawer} onOpenChange={showDrawer} className="overflow-hidden" ariaLabel="Navigation">{navigation}</Drawer>
      <main id="workspace-content" aria-label={title} tabIndex={-1} key={channel.key}>{children}</main>
      <CommandPalette items={commands} open={searching} onOpenChange={setSearching} placeholder="Find a page, tool or setting" recent="moomu.recent"/>
    </div>
  );
}
