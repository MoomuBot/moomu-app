// The commands tab of the channel page: every chat command a channel's bot
// answers. The bot's !commands links to /{login}/commands.
//
// One table, A to Z with !ask first, so a viewer scans a single column of
// commands; a search and a "who can use it" filter narrow it down.

import { useMemo, useState } from 'react';
import { type PublicCommand, type PublicCommands, type UserLevel } from './api';
import { Icon, num, Seg } from './ui';

type Who = 'all' | 'everyone' | 'subscriber' | 'vip' | 'moderator';

const WHO: Record<UserLevel, string> = {
  everyone: 'Everyone',
  subscriber: 'Subscribers',
  vip: 'VIPs',
  moderator: 'Moderators',
  broadcaster: 'Streamer',
};
// The filter folds the streamer's own commands in with the moderators'.
const group = (l: UserLevel): Who => (l === 'broadcaster' ? 'moderator' : l);

function wait(s: number): string {
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return m >= 60 ? '1h' : `${m}m`;
}

function Row({ c }: { c: PublicCommand }) {
  const args = c.usage.startsWith(`!${c.name}`) ? c.usage.slice(c.name.length + 1).trim() : '';
  return (
    <tr>
      <th scope="row" className="cmd-name">
        <code>!{c.name}</code>{args && <code className="cmd-args"> {args}</code>}
        {c.aliases.length > 0 && <span className="cmd-alias">or {c.aliases.map((a) => '!' + a).join(', ')}</span>}
      </th>
      <td className="cmd-text">{c.text}</td>
      <td className={c.level === 'everyone' ? 'cmd-who all' : 'cmd-who'}>
        {c.level !== 'everyone' && <Icon id="lock" />}{WHO[c.level]}
      </td>
      <td className={c.cooldown ? 'cmd-cd' : 'cmd-cd none'}>{c.cooldown ? wait(c.cooldown) : <span className="faint">None</span>}</td>
    </tr>
  );
}

/** The commands tab of the channel page at /{login}/commands. */
export function CommandsBody({ data }: { data: PublicCommands }) {
  const [q, setQ] = useState('');
  const [who, setWho] = useState<Who>('all');

  const all = useMemo(
    // !ask leads the list; the rest go A to Z.
    () => [...data.commands].sort((a, b) => Number(b.name === 'ask') - Number(a.name === 'ask') || a.name.localeCompare(b.name)),
    [data],
  );
  const shown = useMemo(() => {
    const w = q.trim().toLowerCase().replace(/^!/, '');
    return all.filter((c) => (who === 'all' || group(c.level) === who)
      && (!w || c.name.includes(w) || c.aliases.some((a) => a.includes(w)) || c.text.toLowerCase().includes(w)));
  }, [all, q, who]);

  // Only the levels this channel uses get a filter button.
  const levels = (['everyone', 'subscriber', 'vip', 'moderator'] as const).filter((l) => all.some((c) => group(c.level) === l));
  const options: { id: Who; label: string }[] = [
    { id: 'all', label: 'All' },
    ...levels.map((l) => ({ id: l as Who, label: l === 'moderator' ? 'Mods' : l === 'subscriber' ? 'Subs' : WHO[l] })),
  ];

  return (
    <div className="cmds">
      <div className="cmds-tools">
        <label className="pub-search">
          <Icon id="search" />
          <span className="sr-only">Find a command</span>
          <input className="input" type="search" placeholder="Find a command" value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        {levels.length > 1 && <Seg<Who> label="Who can use them" options={options} value={who} onChange={setWho} />}
      </div>
      <p className="cmds-count" aria-live="polite">
        {shown.length === all.length ? `${num(all.length)} commands` : `${num(shown.length)} of ${num(all.length)} commands`}
        <span className="faint"> · type them in {data.channel}’s Twitch chat</span>
      </p>
      {shown.length === 0
        ? <p className="empty">{all.length === 0 ? 'No commands yet.' : 'No command matches that.'}</p>
        : (
          <table className="cmd-table">
            <thead>
              <tr><th scope="col">Command</th><th scope="col">What it does</th><th scope="col">Who</th><th scope="col">Cooldown</th></tr>
            </thead>
            <tbody>{shown.map((c) => <Row key={c.name} c={c} />)}</tbody>
          </table>
        )}
      {data.counters.length > 0 && (
        <section className="cmds-counters" aria-labelledby="pub-counters">
          <h2 id="pub-counters">Counters</h2>
          <p className="muted small">Type a counter's command to see its count in chat.</p>
          <table className="cmd-table counters">
            <thead><tr><th scope="col">Command</th><th scope="col">Counter</th><th scope="col" className="num">Count</th></tr></thead>
            <tbody>
              {data.counters.map((c) => (
                <tr key={c.name}>
                  <th scope="row" className="cmd-name"><code>!{c.name}</code></th>
                  <td className="cmd-text">{c.label}</td>
                  <td className="num">{num(c.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}
