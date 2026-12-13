// Every chat command the channel's bot answers, searchable, with who can use it.
import { useMemo, useState } from 'react';
import { call } from '@/app/api';
import { Input } from '@/components/motion/input';
import { cn } from '@/lib/utils';
import { Card, Empty, Missing, Waiting, num, ready, useLoad } from './shared';

type Level = 'everyone' | 'follower' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster';
interface Command { name: string; aliases: string[]; text: string; usage: string; level: Level; cooldown: number; builtin: boolean }
interface Commands { channel: string; login: string; commands: Command[]; counters: { name: string; label: string; value: number }[] }

const WHO: Record<string, string> = {
  everyone: 'Everyone', follower: 'Followers', subscriber: 'Subscribers', vip: 'VIPs', moderator: 'Moderators', broadcaster: 'The streamer',
};
const FILTERS = ['all', 'everyone', 'subscriber', 'moderator'] as const;
const FILTER_LABEL = { all: 'All', everyone: 'Anyone', subscriber: 'Subscribers', moderator: 'Mods' };

export function Commands({ login }: { login: string }) {
  const data = useLoad(() => call<Commands>('GET', `/v1/public/${encodeURIComponent(login)}/commands`), [login]);
  const [q, setQ] = useState('');
  const [who, setWho] = useState<(typeof FILTERS)[number]>('all');

  const list = useMemo(() => {
    if (!ready(data)) return [];
    const s = q.trim().toLowerCase().replace(/^!/, '');
    return data.commands
      .filter((c) => who === 'all' || c.level === who || (who === 'moderator' && c.level === 'broadcaster'))
      .filter((c) => !s || c.name.toLowerCase().includes(s) || c.aliases.some((a) => a.toLowerCase().includes(s)) || c.text.toLowerCase().includes(s))
      .sort((a, b) => (a.name === 'ask' ? -1 : b.name === 'ask' ? 1 : a.name.localeCompare(b.name)));
  }, [data, q, who]);

  if (data === null) return <Waiting label="Loading the commands" />;
  if (!ready(data)) return <Missing title="No commands" lead="This channel’s bot isn’t answering commands right now." />;

  return (
    <div className="flex flex-col gap-6">
      <Card title="Chat commands" lead="Type one in chat and the bot answers.">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
          <Input label="Search" value={q} onChange={setQ} placeholder="!lurk" autoComplete="off" className="sm:flex-1" />
          <div role="group" aria-label="Who can use them" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button key={f} type="button" aria-pressed={who === f} onClick={() => setWho(f)}
                className={cn('min-h-11 rounded-full px-4 text-sm font-semibold', who === f ? 'bg-foreground text-background' : 'bg-mist hover:bg-muted dark:bg-muted dark:hover:bg-border')}>
                {FILTER_LABEL[f]}
              </button>
            ))}
          </div>
        </div>
        {list.length ? (
          <ul className="flex flex-col divide-y divide-border">
            {list.map((c) => (
              <li key={c.name} className="grid gap-2 py-4 sm:grid-cols-[12rem_minmax(0,1fr)_auto] sm:gap-4">
                <div className="min-w-0">
                  <code className="font-mono text-base font-bold text-blue dark:text-brand-ink">!{c.usage || c.name}</code>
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
              <div key={c.name} className="rounded-3xl bg-mist p-4 dark:bg-muted">
                <dt className="truncate text-sm text-muted-foreground">{c.label || c.name}</dt>
                <dd className="text-3xl font-extrabold tabular-nums tracking-tight">{num(c.value)}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}
    </div>
  );
}
