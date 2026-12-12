// The dashboard frame: a sidebar with the pages in groups that fold away, and
// your name with Settings at the foot; a top bar with the search that jumps to
// any page or action (Ctrl K) and the alert controls. The sidebar can shrink to
// its icons. On phones the top bar opens the sidebar as a drawer. Settings
// opens as a window over the page.

import { Command } from 'cmdk';
import { useEffect, useRef, useState, type ComponentType } from 'react';
import { api } from './api';
import { AnnouncementsPage } from './announcements';
import { ROLE_NAMES, useChannel } from './channel';
import { CommandsPage } from './bot';
import { DiscordPage } from './discord';
import { GiveawaysPage } from './giveaways';
import { HomePage } from './home';
import { ModerationPage } from './moderation';
import { AlertsPage, OverlayPage } from './overlay';
import { ActivityPage, NotFoundPage } from './pages';
import { PermissionNotice } from './permissionNotice';
import { PointsPage } from './points';
import { RedeemsPage } from './redeems';
import { Link, navigate } from './router';
import { SettingsWindow, type SettingsSection } from './settings';
import { TipsPage } from './tipsAdmin';
import { PlatformsPage } from './platforms';
import { SongsPage } from './songs';
import { MediaPage } from './media';
import { Avatar, errorText, Icon, Logo, useToast } from './ui';
import { Floating, Select } from './dropdown';

interface Page { path: string; label: string; icon: string; view: ComponentType; group: string; nav?: string }

const PAGES: Page[] = [
  { path: '/app', label: 'Overview', icon: 'home', view: HomePage, group: 'Workspace' },
  { path: '/app/activity', label: 'Activity', icon: 'activity', view: ActivityPage, group: 'Workspace' },
  { path: '/app/alerts', label: 'Alerts', icon: 'bell', view: AlertsPage, group: 'Stream' },
  { path: '/app/overlays', label: 'Overlays', icon: 'layers', view: OverlayPage, group: 'Stream' },
  { path: '/app/platforms', label: 'Platforms', icon: 'link', view: PlatformsPage, group: 'Stream' },
  { path: '/app/tips', label: 'Tips', icon: 'tip', view: TipsPage, group: 'Stream' },
  { path: '/app/songs', label: 'Song requests', icon: 'music', view: SongsPage, group: 'Stream' },
  { path: '/app/media', label: 'Viewer media', icon: 'video', view: MediaPage, group: 'Stream' },
  { path: '/app/commands', label: 'Commands', icon: 'terminal', view: CommandsPage, group: 'Chat' },
  { path: '/app/announcements', label: 'Announcements', icon: 'message', view: AnnouncementsPage, group: 'Chat' },
  { path: '/app/moderation', label: 'Moderation', icon: 'shield', view: ModerationPage, group: 'Chat' },
  { path: '/app/points', label: 'Points', icon: 'gem', view: PointsPage, group: 'Community' },
  { path: '/app/redeems', label: 'Point redeems', icon: 'ev-redeem', view: RedeemsPage, group: 'Community' },
  { path: '/app/giveaways', label: 'Giveaways', icon: 'ticket', view: GiveawaysPage, group: 'Community' },
  { path: '/app/discord', label: 'Discord', icon: 'discord', view: DiscordPage, group: 'Community' },
];
/** Pages that are not in the sidebar, shown under the page they belong to. */
const SUBPAGES: Page[] = [];
/** Old addresses keep working: bookmarks, Moomu Control and older links. */
const MOVED: Record<string, string> = {
  '/app/stats': '/app',
  '/app/overlay': '/app/overlays',
  '/app/bot': '/app/commands',
  '/app/chat-alerts': '/app/announcements',
  '/app/loyalty': '/app/points',
  '/app/store': '/app/points',
};

/**
 * Older Alerts links: a tab on it, or its style page, opens that tab of the
 * alert on stream; its old Chat tab is Chat announcements.
 */
function alertsMoved(path: string): string | null {
  const q = new URLSearchParams(location.search);
  if (path === '/app/alerts/style') return '/app/alerts?o=alerts&tab=design';
  const tab = q.get('tab');
  if (path !== '/app/alerts' || !tab || q.get('o')) return null;
  if (tab === 'chat') return '/app/announcements';
  const now = ['look', 'colors', 'motion', 'settings'].includes(tab) ? 'design' : ['canvas', 'overlay'].includes(tab) ? 'source' : tab;
  return '/app/alerts?' + new URLSearchParams({ o: 'alerts', tab: now }).toString();
}

// Which groups are folded and whether the sidebar is shrunk to its icons are
// kept in this browser.
const FOLD_KEY = 'moomu.nav.folded';
const RAIL_KEY = 'moomu.nav.rail';
function readStore(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStore(key: string, value: string | null) {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); } catch { /* private window: this visit only */ }
}

export function Shell({ path }: { path: string }) {
  const ch = useChannel();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [rail, setRail] = useState(() => readStore(RAIL_KEY) === '1');
  const [folded, setFolded] = useState<string[]>(() => (readStore(FOLD_KEY) ?? '').split(',').filter(Boolean));
  const [quick, setQuick] = useState(false);
  const quickButton = useRef<HTMLButtonElement>(null);
  const [palette, setPalette] = useState(false);
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const side = useRef<HTMLElement>(null);
  const wasOpen = useRef(false);
  const clean = path.replace(/\/+$/, '') || '/app';
  const isSettings = clean === '/app/settings';
  const page = isSettings ? PAGES[0] : [...PAGES, ...SUBPAGES].find((p) => p.path === clean);
  const navPath = page?.nav ?? page?.path;
  const View = page?.view ?? NotFoundPage;

  // Old page addresses move to where that page lives now.
  useEffect(() => {
    const to = MOVED[clean] ?? alertsMoved(clean);
    if (to) navigate(to + (to.includes('?') ? '' : location.search) + location.hash, true);
  }, [clean]);

  // The one-tap link from chat is the server's, so a click inside the
  // dashboard loads it for real.
  useEffect(() => {
    if (clean === '/app/reconnect') location.replace(location.pathname + location.search);
  }, [clean]);

  // /app/settings opens the Settings window over Home, for older links.
  useEffect(() => {
    if (isSettings) setSettings((s) => s ?? (new URLSearchParams(location.search).get('section') === 'security' ? 'security' : 'account'));
  }, [isSettings]);

  useEffect(() => {
    document.title = `${isSettings ? 'Settings' : page?.label ?? 'Not found'} · Moomu`;
    setQuick(false);
    setOpen(false);
  }, [page, isSettings]);

  // Ctrl or Cmd + K opens the search from anywhere.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); if (!settings && !document.querySelector('.drawer, .modal')) { setQuick(false); setOpen(false); setPalette((v) => !v); } }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [settings]);

  // The phone drawer: focus moves into it when it opens and back to the menu
  // button when it closes; the page behind it is inert meanwhile.
  useEffect(() => {
    if (open) side.current?.querySelector<HTMLElement>('.side-nav a')?.focus();
    else if (wasOpen.current) menuButton.current?.focus();
    wasOpen.current = open;
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const wide = matchMedia('(min-width: 721px)');
    const resized = () => wide.matches && setOpen(false);
    addEventListener('keydown', esc);
    wide.addEventListener('change', resized);
    return () => {
      removeEventListener('keydown', esc);
      wide.removeEventListener('change', resized);
    };
  }, [open]);

  // Only a lost connection that lasts a few seconds gets a quiet note.
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (ch.connected) { setLost(false); return; }
    const t = setTimeout(() => setLost(true), 6000);
    return () => clearTimeout(t);
  }, [ch.connected]);

  const toggleRail = () => {
    setRail((r) => { writeStore(RAIL_KEY, r ? null : '1'); return !r; });
  };
  const toggleGroup = (g: string) => {
    setFolded((f) => {
      const next = f.includes(g) ? f.filter((x) => x !== g) : [...f, g];
      writeStore(FOLD_KEY, next.length ? next.join(',') : null);
      return next;
    });
  };
  const s = ch.alerts;
  const alertAction = async (a: 'pause' | 'resume' | 'mute' | 'unmute', done: string) => {
    try { ch.setAlerts(await api.alert(ch.key, a)); toast(done); } catch (x) { toast(errorText(x), true); }
  };
  const groups: { name: string; pages: Page[] }[] = [];
  for (const p of PAGES) {
    const last = groups[groups.length - 1];
    if (last && last.name === p.group) last.pages.push(p);
    else groups.push({ name: p.group, pages: [p] });
  }

  const closeSettings = () => {
    setSettings(null);
    if (isSettings) navigate('/app', true);
  };

  return (
    <div className={'shell' + (open ? ' open' : '') + (rail ? ' shrunk' : '')}>
      <div className="drawer-scrim" onClick={() => setOpen(false)} />
      <aside ref={side} className="side" aria-label="Moomu">
        <div className="side-top">
          <Link className="side-brand" href="/app" aria-label="Moomu home"><Logo small /></Link>
          <button className="icon-btn side-rail" type="button" onClick={toggleRail} aria-pressed={rail}
            aria-label={rail ? 'Show the sidebar' : 'Shrink the sidebar'} title={rail ? 'Show the sidebar' : 'Shrink the sidebar'}>
            <Icon id="sidebar" />
          </button>
          <button className="icon-btn side-close" type="button" onClick={() => setOpen(false)} aria-label="Close menu">
            <Icon id="x" />
          </button>
        </div>
        <div className="workspace">
          <Avatar name={ch.name} url={ch.avatar} />
          {ch.channels.length > 1 ? (
            <Select className="sm" label="Switch channel" value={ch.key} onChange={ch.switchTo}
              options={ch.channels.map(c => ({ value: c.key, label: c.name || c.login || 'Your channel' }))} />
          ) : <div><strong>{ch.name}</strong><small>{ch.role === 'owner' ? 'My channel' : ROLE_NAMES[ch.role]}</small></div>}
        </div>
        <nav className="side-nav" aria-label="Pages">
          {groups.map((g) => {
            const shut = !!g.name && folded.includes(g.name);
            const gid = 'nav-' + g.name.toLowerCase();
            return (
              <div className="side-group" key={g.name || 'top'}>
                {g.name && (
                  <button className="side-label" type="button" aria-expanded={!shut} aria-controls={gid} onClick={() => toggleGroup(g.name)}>
                    <span>{g.name}</span><Icon id={shut ? 'chevron-down' : 'chevron-up'} />
                  </button>
                )}
                <div id={g.name ? gid : undefined} className="side-items" hidden={shut}>
                  {g.pages.map((p) => (
                    <Link key={p.path} className="si" href={p.path} current={p.path === navPath && !isSettings} title={p.label}>
                      <Icon id={p.icon} /><span>{p.label}</span>
                    </Link>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>
        <div className="side-foot">
          <div className="side-me">
            <button className="si workspace-settings" type="button" aria-label="Settings" title="Settings" onClick={() => { setOpen(false); setSettings('account'); }}>
              <Icon id="settings" /><span>Settings</span>
            </button>
          </div>
        </div>
      </aside>

      <div className="frame" inert={open}>
        <header className="topbar">
          <button ref={menuButton} className="icon-btn top-menu" type="button" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
            <Icon id="menu" />
          </button>
          <Link className="side-brand top-brand" href="/app" aria-label="Moomu home"><Logo small /></Link>
          <div className="crumbs"><Link href="/app">Dashboard</Link><Icon id="chevron" /><span>{page?.label ?? 'Page not found'}</span></div>
          <button className="top-search" type="button" onClick={() => setPalette(true)} aria-keyshortcuts="Control+K Meta+K" aria-label="Search pages and actions">
            <Icon id="search" /><span className="top-search-text">Search pages and actions</span><span className="kbd">Ctrl K</span>
          </button>
          <div className="top-actions">
            {ch.can.moderate && (
              <>
                <button ref={quickButton} type="button" aria-label="Quick actions" aria-expanded={quick} aria-haspopup="menu"
                  className="btn top-new" onClick={() => setQuick(!quick)}><Icon id="plus" /><span>Quick actions</span></button>
                {quick && (
                  <Floating anchor={quickButton} onClose={() => setQuick(false)}>
                    <div className="menu quick-menu" role="menu" aria-label="Quick actions" onClick={() => setQuick(false)}>
                      {ch.can.edit && <Link role="menuitem" className="menu-item" href="/app/commands?new=1"><Icon id="terminal" />New command</Link>}
                      {ch.can.edit && <Link role="menuitem" className="menu-item" href="/app/commands?tab=timers"><Icon id="clock" />Manage timers</Link>}
                      {ch.can.edit && <Link role="menuitem" className="menu-item" href="/app/alerts"><Icon id="bell" />Preview alerts</Link>}
                      <Link role="menuitem" className="menu-item" href="/app/giveaways"><Icon id="ticket" />Manage giveaway</Link>
                      <Link role="menuitem" className="menu-item" href="/app/songs"><Icon id="music" />Song queue</Link>
                      <Link role="menuitem" className="menu-item" href="/app/redeems"><Icon id="ev-redeem" />Review redeems</Link>
                    </div>
                  </Floating>
                )}
              </>
            )}
            {ch.can.moderate && s && (
              <>
                <button className="icon-btn" type="button" aria-pressed={s.muted} onClick={() => void alertAction(s.muted ? 'unmute' : 'mute', s.muted ? 'Alerts unmuted' : 'Alerts muted')}
                  aria-label={s.muted ? 'Unmute alerts' : 'Mute alerts'} title={s.muted ? 'Alerts are muted. Unmute' : 'Mute alerts'}>
                  <Icon id={s.muted ? 'volx' : 'vol'} />
                </button>
                <button className="icon-btn" type="button" aria-pressed={s.paused} onClick={() => void alertAction(s.paused ? 'resume' : 'pause', s.paused ? 'Alerts resumed' : 'Alerts paused')}
                  aria-label={s.paused ? 'Resume alerts' : 'Pause alerts'} title={s.paused ? 'Alerts are paused. Resume' : 'Pause alerts'}>
                  <Icon id={s.paused ? 'play' : 'pause'} />
                </button>
              </>
            )}
          </div>
        </header>
        <main className="main" id="content">
          {lost && <div className="notice reconnect" role="status">Reconnecting to live events. Nothing is lost while this shows.</div>}
          {!ch.can.edit && (
            <div className="notice role-note">
              {ch.can.moderate
                ? <span>You are a moderator for {ch.name}. Settings are read only here; the alert queue, points, rewards, giveaways, quotes and counters work as usual.</span>
                : <span>You can see everything on {ch.name}&apos;s channel, but only the owner and editors can change it.</span>}
            </div>
          )}
          <PermissionNotice path={path} />
          <View />
        </main>
      </div>
      {palette && <Palette pages={PAGES} onClose={() => setPalette(false)} openSettings={(s) => setSettings(s)} />}
      {settings && <SettingsWindow section={settings} onSection={setSettings} onClose={closeSettings} />}
    </div>
  );
}

/** Jump to any page or run a common action by typing (cmdk). */
function Palette({ pages, onClose, openSettings }: { pages: Page[]; onClose(): void; openSettings(s: SettingsSection): void }) {
  const ch = useChannel();
  const toast = useToast();
  const go = (to: string) => { onClose(); navigate(to); scrollTo(0, 0); };
  const s = ch.alerts;
  const alertAction = async (a: 'pause' | 'resume' | 'mute' | 'unmute' | 'skip', done: string) => {
    onClose();
    try { ch.setAlerts(await api.alert(ch.key, a)); toast(done); } catch (x) { toast(errorText(x), true); }
  };
  const actions: { label: string; icon: string; run(): void; when: boolean }[] = [
    { label: s?.paused ? 'Resume alerts' : 'Pause alerts', icon: s?.paused ? 'play' : 'pause', when: ch.can.moderate && !!s,
      run: () => void alertAction(s?.paused ? 'resume' : 'pause', s?.paused ? 'Alerts resumed' : 'Alerts paused') },
    { label: s?.muted ? 'Unmute alerts' : 'Mute alerts', icon: s?.muted ? 'vol' : 'volx', when: ch.can.moderate && !!s,
      run: () => void alertAction(s?.muted ? 'unmute' : 'mute', s?.muted ? 'Alerts unmuted' : 'Alerts muted') },
    { label: 'Skip the alert on screen', icon: 'skip', when: ch.can.moderate && s?.playing !== null && !!s, run: () => void alertAction('skip', 'Skipped the alert on screen') },
    ...['Timers', 'Counters', 'Quotes'].map(label => ({ label, icon: 'terminal', when: true, run: () => go('/app/commands?tab=' + label.toLowerCase()) })),
    { label: 'Points earning rules', icon: 'gem', when: true, run: () => go('/app/points?tab=earning') },
    { label: 'Song request rules', icon: 'music', when: true, run: () => go('/app/songs?tab=rules') },
    { label: 'Media clips', icon: 'video', when: true, run: () => go('/app/media?tab=clips') },
    { label: 'Redeem speech settings', icon: 'ev-redeem', when: true, run: () => go('/app/redeems?tab=speech') },
    { label: 'Moderation log', icon: 'shield', when: true, run: () => go('/app/moderation?tab=history') },
    { label: 'Sign-in and security', icon: 'shield', when: true, run: () => { onClose(); openSettings('security'); } },
    { label: 'Import channel data', icon: 'import', when: ch.can.own, run: () => { onClose(); openSettings('import'); } },
    { label: 'Edit alert design', icon: 'palette', when: ch.can.edit, run: () => go('/app/alerts?o=alerts&tab=design') },
    { label: 'Edit chat announcements', icon: 'message', when: true, run: () => go('/app/announcements') },
    { label: 'New command', icon: 'plus', when: ch.can.edit, run: () => go('/app/commands?new=1') },
    { label: 'Start a giveaway', icon: 'ticket', when: ch.can.moderate, run: () => go('/app/giveaways') },
    { label: 'Open Settings', icon: 'settings', when: true, run: () => { onClose(); openSettings('account'); } },
    { label: 'Change theme', icon: 'palette', when: true, run: () => { onClose(); openSettings('appearance'); } },
  ];
  return (
    <div className="palette-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <Command className="palette" label="Search" loop onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <div className="palette-input"><Icon id="search" /><Command.Input autoFocus placeholder="Search pages and actions" /></div>
        <Command.List>
          <Command.Empty>Nothing by that name.</Command.Empty>
          <Command.Group heading="Pages">
            {pages.map((p) => (
              <Command.Item key={p.path} value={p.label} onSelect={() => go(p.path)}>
                <Icon id={p.icon} />{p.label}
              </Command.Item>
            ))}
          </Command.Group>
          <Command.Group heading="Actions">
            {actions.filter((a) => a.when).map((a) => (
              <Command.Item key={a.label} value={a.label} onSelect={a.run}>
                <Icon id={a.icon} />{a.label}
              </Command.Item>
            ))}
          </Command.Group>
        </Command.List>
      </Command>
    </div>
  );
}
