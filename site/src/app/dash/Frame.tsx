// The dashboard frame: beUI's animated sidebar, a slim top bar with search
// (beUI command palette) and the theme switch, and the page beside them.
import {
  Activity, Bell, Gift, Home, LayoutTemplate, Link2, LogOut, Megaphone, MessageSquareText, Music, PanelLeft,
  Search, Settings, ShieldCheck, Sparkles, Ticket, Video, Wallet, X, type LucideIcon,
} from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import {
  AnimatedSidebar, AnimatedSidebarClose, AnimatedSidebarContent, AnimatedSidebarFooter, AnimatedSidebarGroup,
  AnimatedSidebarGroupContent, AnimatedSidebarGroupLabel, AnimatedSidebarHeader, AnimatedSidebarInset,
  AnimatedSidebarMenu, AnimatedSidebarMenuButton, AnimatedSidebarMenuItem, AnimatedSidebarProvider,
  AnimatedSidebarRail, AnimatedSidebarTrigger,
} from '@/components/motion/animated-sidebar';
import { CommandPalette, type CommandItem } from '@/components/motion/command-palette';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/motion/select';
import { ThemeToggle } from '@/components/motion/theme-toggle';
import { signOut } from '@/app/api';
import { Symbol } from '@/app/brand/logo';
import { go } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Avatar } from '@/app/ui/avatar';
import { useChannel } from './channel';
import { Mark } from '@/app/brand/platforms';

// Discord's own mark in place of a stand-in icon, typed to sit with the others.
const DiscordIcon = ((props: { className?: string }) => <Mark brand="discord" {...props} />) as unknown as LucideIcon;

export interface NavPage {
  path: string;
  label: string;
  icon: LucideIcon;
  group: string;
  /** Extra words the search box should match. */
  keywords?: string[];
}

export const NAV: NavPage[] = [
  { path: '/app', label: 'Overview', icon: Home, group: '' },
  { path: '/app/activity', label: 'Activity', icon: Activity, group: '', keywords: ['events', 'history', 'feed'] },
  { path: '/app/alerts', label: 'Alerts', icon: Bell, group: 'On screen', keywords: ['follow', 'sub', 'raid', 'obs'] },
  { path: '/app/overlays', label: 'Overlays', icon: LayoutTemplate, group: 'On screen', keywords: ['widgets', 'obs', 'html'] },
  { path: '/app/media', label: 'Viewer media', icon: Video, group: 'On screen', keywords: ['youtube', 'clips', 'videos'] },
  { path: '/app/songs', label: 'Song requests', icon: Music, group: 'On screen', keywords: ['spotify', 'queue', 'music'] },
  { path: '/app/commands', label: 'Commands', icon: MessageSquareText, group: 'Chat', keywords: ['bot', 'timers', 'quotes', 'counters'] },
  { path: '/app/announcements', label: 'Announcements', icon: Megaphone, group: 'Chat', keywords: ['chat alerts', 'messages'] },
  { path: '/app/moderation', label: 'Moderation', icon: ShieldCheck, group: 'Chat', keywords: ['filters', 'banned words', 'timeouts'] },
  { path: '/app/points', label: 'Points', icon: Sparkles, group: 'Viewers', keywords: ['loyalty', 'balances', 'games'] },
  { path: '/app/redeems', label: 'Point redeems', icon: Gift, group: 'Viewers', keywords: ['rewards', 'tts', 'store'] },
  { path: '/app/giveaways', label: 'Giveaways', icon: Ticket, group: 'Viewers', keywords: ['raffle', 'draw'] },
  { path: '/app/tips', label: 'Tips', icon: Wallet, group: 'Money', keywords: ['stripe', 'donations', 'payouts'] },
  { path: '/app/platforms', label: 'Platforms', icon: Link2, group: 'Connections', keywords: ['twitch', 'kick', 'youtube', 'link'] },
  { path: '/app/discord', label: 'Discord', icon: DiscordIcon, group: 'Connections', keywords: ['go live', 'recap', 'webhook'] },
];

export function Frame({ path, title, children }: { path: string; title: string; children: ReactNode }) {
  const { me, channel, switchTo } = useChannel();
  const toast = useToast();
  const [searching, setSearching] = useState(false);

  const groups = useMemo(() => [...new Set(NAV.map((p) => p.group))], []);
  const current = (p: string) => (p === '/app' ? path === '/app' : path === p || path.startsWith(p + '/'));

  const commands: CommandItem[] = useMemo(
    () => [
      ...NAV.map((p) => ({ id: p.path, label: p.label, group: 'Pages', icon: p.icon, keywords: p.keywords, onSelect: () => go(p.path) })),
      { id: 'settings', label: 'Settings', group: 'Pages', icon: Settings, keywords: ['account', 'security', 'team', 'apps'], onSelect: () => go('/app/settings') },
      { id: 'site', label: 'Your channel page', group: 'Elsewhere', icon: Home, keywords: ['public'], onSelect: () => go(`/${channel.login}`) },
    ],
    [channel.login],
  );

  const leave = async () => {
    try {
      await signOut();
      location.assign('/');
    } catch (e) {
      toast({ title: "Couldn't sign out", description: e instanceof Error ? e.message : String(e), status: 'error' });
    }
  };

  const you = me.identities[0];

  return (
    <AnimatedSidebarProvider className="min-h-dvh bg-background">
      <AnimatedSidebar ariaLabel="Dashboard" collapsible="icon" variant="inset" panelClassName="border-none">
        <AnimatedSidebarHeader className="gap-2 p-3">
          <div className="flex min-h-11 items-center gap-2 px-2">
            <Symbol className="h-6 w-auto shrink-0 text-blue dark:text-brand-ink" title="moomu" />
            <span className="text-lg font-extrabold tracking-[-0.03em] group-data-[state=collapsed]/sidebar:hidden">moomu</span>
            <AnimatedSidebarClose className="ml-auto text-muted-foreground hover:bg-muted md:hidden">
              <X aria-hidden className="size-4" />
            </AnimatedSidebarClose>
          </div>
          {me.channels.length > 1 ? (
            <div className="group-data-[state=collapsed]/sidebar:hidden">
              <Select value={channel.key} onValueChange={switchTo}>
                <SelectTrigger className="min-h-11 w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {me.channels.map((c) => (
                    <SelectItem key={c.key} value={c.key}>
                      {c.name || c.login}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <div className="flex min-h-11 items-center gap-2 px-2 group-data-[state=collapsed]/sidebar:hidden">
              <Avatar src={channel.avatar} name={channel.name || channel.login} size={24} />
              <span className="truncate text-sm font-semibold">{channel.name || channel.login}</span>
            </div>
          )}
        </AnimatedSidebarHeader>

        <AnimatedSidebarContent className="px-2">
          {groups.map((g) => (
            <AnimatedSidebarGroup key={g || 'top'} className="pb-2">
              {g && <AnimatedSidebarGroupLabel>{g}</AnimatedSidebarGroupLabel>}
              <AnimatedSidebarGroupContent>
                <AnimatedSidebarMenu>
                  {NAV.filter((p) => p.group === g).map((p) => (
                    <AnimatedSidebarMenuItem key={p.path}>
                      <AnimatedSidebarMenuButton href={p.path} isActive={current(p.path)} icon={<p.icon className="size-4" />} className="min-h-11">
                        {p.label}
                      </AnimatedSidebarMenuButton>
                    </AnimatedSidebarMenuItem>
                  ))}
                </AnimatedSidebarMenu>
              </AnimatedSidebarGroupContent>
            </AnimatedSidebarGroup>
          ))}
        </AnimatedSidebarContent>

        <AnimatedSidebarFooter className="gap-1 p-3">
          <AnimatedSidebarMenu>
            <AnimatedSidebarMenuItem>
              <AnimatedSidebarMenuButton href="/app/settings" isActive={current('/app/settings')} icon={<Settings className="size-4" />} className="min-h-11">
                Settings
              </AnimatedSidebarMenuButton>
            </AnimatedSidebarMenuItem>
            <AnimatedSidebarMenuItem>
              <AnimatedSidebarMenuButton onSelect={() => void leave()} icon={<LogOut className="size-4" />} className="min-h-11">
                Sign out{you ? ` ${you.displayName || you.login}` : ''}
              </AnimatedSidebarMenuButton>
            </AnimatedSidebarMenuItem>
          </AnimatedSidebarMenu>
        </AnimatedSidebarFooter>
        <AnimatedSidebarRail />
      </AnimatedSidebar>

      <AnimatedSidebarInset className="min-w-0 bg-card">
        <header className="sticky top-0 z-10 flex h-16 items-center gap-2 bg-card/90 px-4 backdrop-blur sm:px-6">
          <AnimatedSidebarTrigger className="size-11 text-muted-foreground hover:bg-muted hover:text-foreground">
            <PanelLeft aria-hidden className="size-4" />
          </AnimatedSidebarTrigger>
          <span className="sr-only">{title}</span>
          <button
            type="button"
            onClick={() => setSearching(true)}
            className="ml-auto flex min-h-11 w-full max-w-xs items-center gap-2 rounded-full bg-muted px-4 text-left text-sm text-muted-foreground hover:text-foreground"
          >
            <Search aria-hidden className="size-4" />
            <span className="flex-1">Jump to a page</span>
            <kbd className="hidden font-sans text-xs sm:inline">Ctrl K</kbd>
          </button>
          <ThemeToggle className="size-11" />
        </header>
        <div className="mx-auto w-full max-w-5xl px-4 pb-16 pt-4 sm:px-8">{children}</div>
      </AnimatedSidebarInset>

      <CommandPalette items={commands} open={searching} onOpenChange={setSearching} placeholder="Find a page or setting" recent="moomu.recent" />
    </AnimatedSidebarProvider>
  );
}
