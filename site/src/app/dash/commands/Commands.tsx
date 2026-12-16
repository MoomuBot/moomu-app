import { Card } from '@/components/motion/card';
import { useEnabledPlatform } from '../kit';
// /app/commands: what the chat bot answers. Your own commands and the
// built-in ones, timers, counters, quotes and the AI chatbot, each in a tab.
// A side panel edits one thing at a time.
import { useCallback, useEffect, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { Button, ButtonLink } from "@/components/motion/button/base";
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { ChatScope, Mark, Named } from '@/app/brand/platforms';
import type { Platform } from '@/app/api';
import { availableChats } from './types';
import { A, go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, useView } from '../kit';
import { Loading, Page, Section } from '../page';
import { Chatbot } from './Chatbot';
import { Counters, Quotes } from './Community';
import { BuiltinPanel, CommandPanel } from './Editors';
import { levelShort, short } from './parts';
import { Timers } from './Timers';
import type { BotCommand, BotSettings, BotView, Builtin, BuiltinSetting } from './types';

const TABS = [
  { id: 'library', label: 'Commands' },
  { id: 'timers', label: 'Timers' },
  { id: 'counters', label: 'Counters' },
  { id: 'quotes', label: 'Quotes' },
  { id: 'chatbot', label: 'AI chatbot' },
] as const;
type Tab = (typeof TABS)[number]['id'];
// Older links used these names.
const OLD: Record<string, Tab> = { commands: 'library', assistant: 'chatbot' };
export const ALLOW_COMMANDS = '/auth/twitch/start?scopes=commands&next=/app/commands';

export type Save = (next: BotSettings, done?: string, undo?: BotSettings) => Promise<boolean>;
export interface Bot { view: BotView; save: Save; set: (v: BotView) => void; sender: string }

/** The bot's view and one way to save it, with an undo on the toast when there's something to bring back. */
function useBot() {
  const v = useView<BotView>('bot', 30_000);
  const showToast = useToast();
  const { api } = v;
  const save: Save = useCallback(async (next, done, undo) => {
    try {
      v.set(await api.post<BotView>('bot', next));
      if (done) showToast({
        title: done, status: 'success',
        action: undo ? { label: 'Undo', onClick: () => { void api.post<BotView>('bot', undo).then(v.set, () => undefined); } } : undefined,
      });
      return true;
    } catch (x) {
      showToast({ title: 'That didn’t save', description: (x as Error).message, status: 'error' });
      return false;
    }
  }, [api, showToast, v]);
  return { ...v, save };
}

export function Commands() {
  const path = usePath();
  const query = useQuery();
  const asked = query.get('tab') ?? '';
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : OLD[asked] ?? 'library';
  const { channel, can } = useChannel();
  const b = useBot();
  const s = b.view?.settings;
  const sender = b.view?.sender.kind === 'streamer' ? channel.name : 'MoomuBot';

  return (
    <Page
      title="Chat bot"
      actions={s && (
        <Switch checked={s.enabled} disabled={!can.edit} label="Enable bot"
          onCheckedChange={(on) => void b.save({ ...s, enabled: on }, on ? 'The bot is on' : 'The bot is off')} />
      )}
    >
      <Loading data={b.view} error={b.error} retry={b.reload}>
        {(view) => {
          const bot: Bot = { view, save: b.save, set: b.set, sender };
          return (
            <div className="flex flex-col gap-8">
              <Tabs value={tab} onValueChange={(t) => go(t === 'library' ? path : `${path}?tab=${t}`, { replace: true })} variant="underline" className="page-tabs">
                <TabsList aria-label="Part of commands">
                  {TABS.map((t) => <TabsTrigger key={t.id} value={t.id} className="min-h-11 shrink-0 px-4">{t.label}</TabsTrigger>)}
                </TabsList>
              </Tabs>
              {tab === 'library' && <Library bot={bot} />}
              {tab === 'timers' && <Timers bot={bot} />}
              {tab === 'counters' && <Counters bot={bot} />}
              {tab === 'quotes' && <Quotes bot={bot} />}
              {tab === 'chatbot' && <Chatbot bot={bot} />}
            </div>
          );
        }}
      </Loading>
    </Page>
  );
}

const blank = (): BotCommand => ({ name: '', aliases: [], reply: '', level: 'everyone', cooldown: 0, userCooldown: 0, enabled: true, count: 0 });

/** A built-in's own settings, or its defaults if never changed. */
export const mine = (view: BotView, b: Builtin): BuiltinSetting =>
  view.settings.builtins.find((x) => x.name === b.name) ?? { name: b.name, enabled: b.on, level: b.level, cooldown: b.cooldown };

/** A streamer's own command or counter with the same name answers instead. */
export const replaced = (s: BotSettings, name: string) =>
  s.commands.some((c) => c.name === name || c.aliases.includes(name)) || s.counters.some((c) => c.name === name);

export function setBuiltin(bot: Bot, b: Builtin, patch: Partial<BuiltinSetting>, done: string) {
  const { view } = bot;
  return bot.save({ ...view.settings, builtins: view.builtins.map((x) => (x.name === b.name ? { ...mine(view, x), ...patch } : mine(view, x))) }, done);
}

type Show = 'all' | 'mine' | 'builtin' | 'enabled' | 'disabled';

function Library({ bot }: { bot: Bot }) {
  const { view, save } = bot;
  const [filter, setFilter] = useState<Platform | null>(null);
  const chats = view.activeChats;
  const selected = filter && chats?.includes(filter) ? filter : null;
  const twitchEnabled = useEnabledPlatform('twitch');
  const usesTwitch = (chats?.includes('twitch') ?? twitchEnabled) && (!selected || selected === 'twitch');
  const s = view.settings;
  const { can, channel } = useChannel();
  const query = useQuery();
  const [find, setFind] = useState('');
  const [show, setShow] = useState<Show>('all');
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const [builtin, setOpenBuiltin] = useState<string | null>(null);

  // /app/commands?new=1 opens a blank command.
  useEffect(() => {
    if (!query.get('new') || !can.edit) return;
    if (s.commands.length < 100) setOpen('new');
    go('/app/commands', { replace: true });
  }, [query, can.edit, s.commands.length]);

  const q = find.trim().toLowerCase().replace(/^!/, '');
  const hit = (name: string, aliases: string[], text: string) => !q || name.includes(q) || aliases.some((a) => a.includes(q)) || text.toLowerCase().includes(q);
  const matches = (on: boolean) => show === 'enabled' ? on : show === 'disabled' ? !on : true;
  const own = s.commands.map((c, i) => ({ c, i })).filter(({ c }) => matches(c.enabled) && hit(c.name, c.aliases, c.reply));
  // Music and media commands live on their own pages; !ask on the AI chatbot tab.
  const builtins = view.builtins.filter((b) => {
    if (b.group === 'music' || b.group === 'media' || b.name === 'ask') return false;
    const available = availableChats(view, b.name);
    if (chats && !(selected ? available.includes(selected) : available.length)) return false;
    return matches(mine(view, b).enabled) && hit(b.name, b.aliases, b.about);
  });
  const editing = open === 'new' ? blank() : open !== null ? s.commands[open] : undefined;
  const editingBuiltin = builtin ? view.builtins.find((b) => b.name === builtin) : undefined;
  const waiting = (needs: 'commands' | 'moderation') => usesTwitch && s.enabled && view.permissions[needs] !== 'ok'
    && builtins.some((b) => b.needs === needs && mine(view, b).enabled && !replaced(s, b.name));
  const full = s.commands.length >= 100;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <Input aria-label="Find a command" placeholder="Find a command or a reply" value={find} onChange={setFind} leftIcon={<Search />} className="flex-1" classNames={{ input: 'min-h-11' }} />
        <Choice<Show> label="Which commands" value={show} onChange={setShow} className="w-full sm:w-48"
          options={[{ value: 'all', label: 'All commands' }, { value: 'mine', label: 'Custom' }, { value: 'builtin', label: 'Built-in' },
            { value: 'enabled', label: 'Enabled' }, { value: 'disabled', label: 'Disabled' }]} />
        {can.edit && (
          <Button variant="primary" className="min-h-11" disabled={full} onClick={() => setOpen('new')}>
            <Plus className="size-4" aria-hidden />New command
          </Button>
        )}
      </div>

      {show !== 'builtin' && (
        <Section title="Custom commands" lead={full ? 'You have 100, the most a channel can have. Delete one to add another.' : undefined}>
          <ChatScope platforms={chats}>Shared across</ChatScope>
          {s.commands.length === 0 && <p className="text-sm text-muted-foreground">None yet. A good first one is !discord with a link to your server.</p>}
          {s.commands.length > 0 && own.length === 0 && <p className="text-sm text-muted-foreground">None of yours match that.</p>}
          {own.length > 0 && (
            <ul className="command-list">
              <ColumnNames/>
              {own.map(({ c, i }) => (
                <Row key={c.name + i} name={c.name} text={c.reply} on={c.enabled} who={levelShort(c.level)}
                  wait={c.cooldown ? short(c.cooldown) : c.userCooldown ? `${short(c.userCooldown)} each` : 'None'}
                  onOpen={() => setOpen(i)} disabled={!can.edit}
                  onToggle={(on) => void save({ ...s, commands: s.commands.map((x, j) => (j === i ? { ...x, enabled: on } : x)) }, `!${c.name} ${on ? 'on' : 'off'}`)} />
              ))}
            </ul>
          )}
        </Section>
      )}

      {show !== 'mine' && (
        <Section title="Built-in commands" actions={<A href="/app/songs?tab=rules" className="text-sm font-semibold underline underline-offset-4">Song request commands</A>}>
          {chats?.length === 1 && <ChatScope platforms={chats}>Available on</ChatScope>}
          {chats && chats.length > 1 && (
            <div role="group" aria-label="Built-in commands by platform" className="flex flex-wrap gap-1">
              {[null, ...chats].map((p) => (
                <Button variant="plain" key={p ?? 'all'} type="button" aria-pressed={selected === p} onClick={() => setFilter(p)}
                  className={cn('inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-medium', selected === p ? 'bg-muted text-foreground' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground')}>
                  {p ? <Named brand={p} /> : 'All chats'}
                </Button>
              ))}
            </div>
          )}
          {waiting('commands') && (
            <Card size="compact" className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
              <p className="max-w-[56ch] text-sm leading-6">
                {can.own ? 'Allow access to create clips, edit stream details and look up followers on Twitch.' : 'Ask the owner to allow clips, stream edits and follower lookups on Twitch.'}
              </p>
              {can.own && <ButtonLink href={ALLOW_COMMANDS} variant="secondary" className="min-h-11 shrink-0"><Mark brand="twitch" className="size-5" />Allow on Twitch</ButtonLink>}
            </Card>
          )}
          {waiting('moderation') && (
            <Notice>
              {view.permissions.moderation === 'notMod'
                ? `Moderation commands need ${view.sender.login ?? 'moomubot'} to be a moderator. Type /mod ${view.sender.login ?? 'moomubot'} in your Twitch chat.`
                : <>Twitch moderation commands need access. <A href="/app/moderation" className="underline underline-offset-4">Check moderation settings</A></>}
            </Notice>
          )}
          {chats?.length === 0 ? <p className="text-sm text-muted-foreground">Connect and enable a chat to see its available commands.</p> : builtins.length === 0 && <p className="text-sm text-muted-foreground">No built-in command matches that.</p>}
          {builtins.length > 0 && (
            <ul className="command-list">
              <ColumnNames/>
              {builtins.map((b) => {
                const m = mine(view, b);
                const available = availableChats(view, b.name);
                const over = replaced(s, b.name);
                const quotesOff = b.group === 'quotes' && !s.quotes.enabled;
                return (
                  <Row key={b.name} name={b.name} platforms={!selected && available.length !== chats?.length ? available : undefined} on={m.enabled} dim={over || quotesOff} who={levelShort(m.level)} wait={short(m.cooldown)}
                    text={over ? `Your own !${b.name} answers instead.` : quotesOff ? 'Quotes are off, on the Quotes tab.' : b.about}
                    onOpen={() => setOpenBuiltin(b.name)} disabled={!can.edit}
                    onToggle={(on) => void setBuiltin(bot, b, { enabled: on }, `!${b.name} ${on ? 'on' : 'off'}`)} />
                );
              })}
            </ul>
          )}
          <p className="text-sm text-muted-foreground">Settings apply to all supported chats. Each chat has its own cooldown. Moderators skip it.</p>
        </Section>
      )}

      <CommandPanel key={String(open)} bot={bot} open={editing !== undefined} command={editing ?? blank()} index={typeof open === 'number' ? open : undefined}
        onClose={() => setOpen(null)} />
      <BuiltinPanel bot={bot} b={editingBuiltin} onClose={() => setOpenBuiltin(null)} />
    </div>
  );
}

function ColumnNames() {
  return <li className="command-columns" aria-hidden="true">
    <span>Command</span><span>Response or action</span><span>Access</span><span>Cooldown</span><span>Enabled</span>
  </li>;
}
function Row({ name, text, platforms, on, dim, who, wait, onOpen, onToggle, disabled }: {
  name: string; text: string; platforms?: Platform[]; on: boolean; dim?: boolean; who: string; wait: string; onOpen: () => void; onToggle: (on: boolean) => void; disabled: boolean;
}) {
  return (
    <li className={cn('command-row', (!on || dim) && 'text-muted-foreground')}>
      <Button variant="plain" type="button" onClick={onOpen}>
        <span className="font-mono truncate font-semibold">!{name}</span>
        <span className="flex min-w-0 items-center gap-2">
          {platforms?.map((p) => <Named key={p} brand={p} className="shrink-0 text-xs text-muted-foreground" />)}
          <span className="line-clamp-2 sm:line-clamp-1">{text}</span>
        </span>
        <span>{who}</span>
        <span><span className="sr-only">Cooldown </span>{wait}</span>
      </Button>
      <Switch checked={on} disabled={disabled} onCheckedChange={onToggle} ariaLabel={`!${name} on or off`} />
    </li>
  );
}
