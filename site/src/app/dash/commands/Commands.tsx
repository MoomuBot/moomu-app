// /app/commands: what the chat bot answers. Your own commands and the
// built-in ones, timers, counters, quotes and the AI chatbot, each in a tab.
// A side panel edits one thing at a time.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Search } from 'lucide-react';
import { Button, ButtonLink } from "@/components/motion/button/base";
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { Mark } from '@/app/brand/platforms';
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
  { id: 'library', label: 'Library' },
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
      title="commands"
      lead={s ? (s.enabled ? `Replies in your Twitch chat come from ${sender}.` : 'The bot is off, so nothing answers in chat.') : 'What the bot answers in your Twitch chat.'}
      actions={s && (
        <Switch checked={s.enabled} disabled={!can.edit} label={s.enabled ? 'Bot is on' : 'Bot is off'}
          onCheckedChange={(on) => void b.save({ ...s, enabled: on }, on ? 'The bot is on' : 'The bot is off')} />
      )}
    >
      <Loading data={b.view} error={b.error} retry={b.reload}>
        {(view) => {
          const bot: Bot = { view, save: b.save, set: b.set, sender };
          return (
            <div className="flex flex-col gap-8">
              <Tabs value={tab} onValueChange={(t) => go(t === 'library' ? path : `${path}?tab=${t}`, { replace: true })} variant="segment" className="max-w-full self-start overflow-x-auto">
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

type Show = 'all' | 'mine' | 'builtin';

function Library({ bot }: { bot: Bot }) {
  const { view, save } = bot;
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
  const own = s.commands.map((c, i) => ({ c, i })).filter(({ c }) => hit(c.name, c.aliases, c.reply));
  // Music and media commands live on their own pages; !ask on the AI chatbot tab.
  const builtins = view.builtins.filter((b) => b.group !== 'music' && b.group !== 'media' && b.name !== 'ask' && hit(b.name, b.aliases, b.about));
  const editing = open === 'new' ? blank() : open !== null ? s.commands[open] : undefined;
  const editingBuiltin = builtin ? view.builtins.find((b) => b.name === builtin) : undefined;
  const waiting = (needs: 'commands' | 'moderation') => view.permissions[needs] !== 'ok' && view.permissions[needs] !== 'expired'
    && view.builtins.some((b) => b.needs === needs && mine(view, b).enabled && !replaced(s, b.name));
  const full = s.commands.length >= 100;

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <Input aria-label="Find a command" placeholder="Find a command or a reply" value={find} onChange={setFind} leftIcon={<Search />} className="flex-1" classNames={{ input: 'min-h-11' }} />
        <Choice<Show> label="Which commands" value={show} onChange={setShow} className="w-full sm:w-48"
          options={[{ value: 'all', label: 'All commands' }, { value: 'mine', label: 'Yours' }, { value: 'builtin', label: 'Built in' }]} />
        {can.edit && (
          <Button variant="primary" className="min-h-11" disabled={full} onClick={() => setOpen('new')}>
            <Plus className="size-4" aria-hidden />New command
          </Button>
        )}
      </div>

      {show !== 'builtin' && (
        <Section title={`Your commands · ${s.commands.length}`} lead={full ? 'You have 100, the most a channel can have. Delete one to add another.' : undefined}>
          {s.commands.length === 0 && <p className="text-sm text-muted-foreground">None yet. A good first one is !discord with a link to your server.</p>}
          {s.commands.length > 0 && own.length === 0 && <p className="text-sm text-muted-foreground">None of yours match that.</p>}
          {own.length > 0 && (
            <ul className="flex flex-col divide-y divide-border">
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
        <Section title={`Built in · ${builtins.length}`} lead="Yours answer first when a name is the same." actions={<A href="/app/songs?tab=rules" className="text-sm font-semibold underline underline-offset-4">Song request commands</A>}>
          {waiting('commands') && (
            <div className="flex flex-col items-start gap-4 rounded-3xl bg-card p-6 sm:flex-row sm:items-center sm:justify-between">
              <p className="max-w-[56ch] text-sm leading-6">
                Some built-in commands make clips, change your title and category, and read followers. Twitch asks {can.own ? 'you' : channel.name} to allow that first.
              </p>
              {can.own && <ButtonLink href={ALLOW_COMMANDS} variant="secondary" className="min-h-11 shrink-0"><Mark brand="twitch" className="size-5" />Allow on Twitch</ButtonLink>}
            </div>
          )}
          {waiting('moderation') && (
            <Notice>
              {view.permissions.moderation === 'notMod'
                ? `Moderation commands need ${view.sender.login ?? 'moomubot'} to be a moderator. Type /mod ${view.sender.login ?? 'moomubot'} in your Twitch chat.`
                : 'Moderation commands need moomu to be allowed to moderate. You can allow it on the Moderation page.'}
            </Notice>
          )}
          {builtins.length === 0 && <p className="text-sm text-muted-foreground">No built-in command matches that.</p>}
          {builtins.length > 0 && (
            <ul className="flex flex-col divide-y divide-border">
              {builtins.map((b) => {
                const m = mine(view, b);
                const over = replaced(s, b.name);
                const quotesOff = b.group === 'quotes' && !s.quotes.enabled;
                return (
                  <Row key={b.name} name={b.name} on={m.enabled} dim={over || quotesOff} who={levelShort(m.level)} wait={short(m.cooldown)}
                    text={over ? `Your own !${b.name} answers instead.` : quotesOff ? 'Quotes are off, on the Quotes tab.' : b.about}
                    onOpen={() => setOpenBuiltin(b.name)} disabled={!can.edit}
                    onToggle={(on) => void setBuiltin(bot, b, { enabled: on }, `!${b.name} ${on ? 'on' : 'off'}`)} />
                );
              })}
            </ul>
          )}
          <p className="text-sm text-muted-foreground">Moderators skip every wait. Viewers see the full list at the link !commands gives.</p>
        </Section>
      )}

      <CommandPanel key={String(open)} bot={bot} open={editing !== undefined} command={editing ?? blank()} index={typeof open === 'number' ? open : undefined}
        onClose={() => setOpen(null)} />
      <BuiltinPanel bot={bot} b={editingBuiltin} onClose={() => setOpenBuiltin(null)} />
    </div>
  );
}

/** One command in a list: its name and reply open it; who, wait and the switch sit beside. */
function Row({ name, text, on, dim, who, wait, onOpen, onToggle, disabled }: {
  name: string; text: string; on: boolean; dim?: boolean; who: string; wait: string; onOpen: () => void; onToggle: (on: boolean) => void; disabled: boolean;
}) {
  const facts = useMemo(() => [who, wait === 'None' ? 'no wait' : `${wait} wait`].join(' · '), [who, wait]);
  return (
    <li className={cn('flex items-center gap-4 py-2', (!on || dim) && 'text-muted-foreground')}>
      <button type="button" onClick={onOpen}
        className="flex min-h-11 min-w-0 flex-1 flex-col items-start gap-1 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:flex-row sm:items-baseline sm:gap-4">
        <span className={cn('shrink-0 font-mono text-sm font-semibold sm:w-36 sm:truncate', on && !dim && 'text-foreground')}>!{name}</span>
        <span className="line-clamp-2 min-w-0 flex-1 text-sm leading-6 sm:line-clamp-1">{text}</span>
        <span className="shrink-0 text-sm text-muted-foreground">{facts}</span>
      </button>
      <Switch checked={on} disabled={disabled} onCheckedChange={onToggle} ariaLabel={`!${name} on or off`} />
    </li>
  );
}
