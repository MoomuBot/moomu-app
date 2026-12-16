import { Card as CounterCard } from '@/components/motion/card';
import { Button } from '@/components/motion/button/base';
// Every chat command the channel's bot answers, searchable, with who can use it.
import { useMemo, useState } from 'react';
import type { Platform } from '@/app/api';
import { Named } from '@/app/brand/platforms';
import { Input } from '@/components/motion/input';
import { cn } from '@/lib/utils';
import { Card, Empty, Failed, Missing, Waiting, num, ready } from './shared';
import { usePage, usePages } from './pages';

type Level = 'everyone' | 'follower' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster';
interface Command { platforms?: Platform[]; name: string; aliases: string[]; text: string; usage: string; level: Level; cooldown: number; builtin: boolean }
export interface Commands { platforms?: Platform[]; channel: string; login: string; commands: Command[]; counters: { name: string; label: string; value: number }[] }

const WHO: Record<string, string> = {
  everyone: 'Everyone', follower: 'Followers', subscriber: 'Subscribers', vip: 'VIPs', moderator: 'Moderators', broadcaster: 'The streamer',
};
const FILTERS = ['all', 'everyone', 'subscriber', 'moderator'] as const;
const FILTER_LABEL = { all: 'All', everyone: 'Anyone', subscriber: 'Subscribers', moderator: 'Mods' };

export function Commands() {
  const [data, retry] = usePage(usePages().commands);
  const [q, setQ] = useState('');
  const [platform, setPlatform] = useState<Platform | null>(null);
  const chats = ready(data) ? data.platforms : undefined;
  const selected = platform && chats?.includes(platform) ? platform : null;
  const [who, setWho] = useState<(typeof FILTERS)[number]>('all');

  const list = useMemo(() => {
    if (!ready(data)) return [];
    const s = q.trim().toLowerCase().replace(/^!/, '');
    return data.commands
      .filter((c) => !selected || c.platforms?.includes(selected))
      .filter((c) => who === 'all' || c.level === who || (who === 'moderator' && c.level === 'broadcaster'))
      .filter((c) => !s || c.name.toLowerCase().includes(s) || c.aliases.some((a) => a.toLowerCase().includes(s)) || c.text.toLowerCase().includes(s))
      .sort((a, b) => (a.name === 'ask' ? -1 : b.name === 'ask' ? 1 : a.name.localeCompare(b.name)));
  }, [data, q, who, selected]);

  if (data === null) return <Waiting label="Loading the commands" />;
  if (data === 'failed') return <Failed what="chat commands" retry={retry}/>;
  if (!ready(data)) return <Missing title="No commands" lead="This channel’s bot isn’t answering commands right now." />;

  return (
    <div className="flex flex-col gap-6">
      <Card title="Chat commands" lead="Type one in chat and the bot answers.">
        {chats && chats.length > 1 && (
          <div role="group" aria-label="Chat platform" className="flex flex-wrap gap-1">
            {[null, ...chats].map((p) => (
              <Button variant="plain" key={p ?? 'all'} type="button" aria-pressed={selected === p} onClick={() => setPlatform(p)}
                className={cn('inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-medium', selected === p ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                {p ? <Named brand={p} /> : 'All chats'}
              </Button>
            ))}
          </div>
        )}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
          <Input label="Search" value={q} onChange={setQ} placeholder="!lurk" autoComplete="off" className="sm:flex-1" />
          <div role="group" aria-label="Who can use them" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <Button variant="plain" key={f} type="button" aria-pressed={who === f} onClick={() => setWho(f)}
                className={cn('min-h-11 rounded-full px-4 text-sm font-semibold', who === f ? 'bg-foreground text-background' : 'bg-mist hover:bg-muted dark:bg-muted dark:hover:bg-border')}>
                {FILTER_LABEL[f]}
              </Button>
            ))}
          </div>
        </div>
        {list.length ? (
          <ul className="flex flex-col divide-y divide-border">
            {list.map((c) => (
              <li key={c.name} className="grid gap-2 py-4 sm:grid-cols-[12rem_minmax(0,1fr)_auto] sm:gap-4">
                <div className="min-w-0">
                  <code className="font-mono text-base font-bold text-blue dark:text-brand-ink">{c.usage || `!${c.name}`}</code>
                  {!selected && c.platforms && c.platforms.length !== chats?.length && (
                    <div className="mt-1 flex flex-wrap gap-2 text-xs text-muted-foreground">{c.platforms.map((p) => <Named key={p} brand={p} />)}</div>
                  )}
                  {c.aliases.length > 0 && <p className="truncate text-xs text-muted-foreground">also {c.aliases.map((a) => `!${a}`).join(', ')}</p>}
                </div>
                <p className="min-w-0 break-words text-sm leading-6">{c.text || (c.builtin ? 'Built into moomu.' : '')}</p>
                <p className="text-xs leading-6 text-muted-foreground sm:text-right">
                  {WHO[c.level] ?? c.level}{c.cooldown ? ` · every ${c.cooldown}s` : ''}
                </p>
              </li>
            ))}
          </ul>
        ) : <Empty>{q ? 'No command matches that.' : 'No commands for this group.'}</Empty>}
      </Card>
      {data.counters.length > 0 && (
        <Card title="Counters">
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {data.counters.map((c) => (
              <CounterCard size="compact" variant="muted" key={c.name} className="p-4 dark:bg-muted">
                <dt className="truncate text-sm text-muted-foreground">{c.label || c.name}</dt>
                <dd className="text-3xl font-extrabold tabular-nums tracking-tight">{num(c.value)}</dd>
              </CounterCard>
            ))}
          </dl>
        </Card>
      )}
    </div>
  );
}
