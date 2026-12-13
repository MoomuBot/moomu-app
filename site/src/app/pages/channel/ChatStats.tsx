// Chat stats: /c lists the busiest chats on moomu, /c/{login} shows one
// channel's messages, top chatters, emotes, commands and hashtags.
import { type FormEvent, useEffect, useState } from 'react';
import { call } from '@/app/api';
import { A, go } from '@/app/router';
import { Avatar } from '@/app/ui/avatar';
import { SiteFrame } from '@/app/ui/site';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { NumberTicker } from '@/components/motion/number-ticker';
import { Card, Empty, Hero, Missing, Ranked, Waiting, num, ready, useLoad } from './shared';

interface Emote { id: string; name: string; uses: number; url: string }
interface Stats {
  channel: { login: string; name: string; avatar: string; banner: string };
  since: number | null; total: number; perSecond: number | null; live: boolean;
  chatters: { login: string; name: string; messages: number }[];
  emotes: { twitch: Emote[]; '7tv': Emote[]; bttv: Emote[]; ffz: Emote[] };
  commands: { name: string; uses: number }[];
  hashtags: { name: string; uses: number }[];
  imported: { messages: number; chatters: number } | null;
}
interface Top { login: string; name: string; avatar?: string; total: number }

const EMOTES: { id: keyof Stats['emotes']; label: string }[] = [
  { id: 'twitch', label: 'Twitch emotes' }, { id: '7tv', label: '7TV emotes' }, { id: 'bttv', label: 'BTTV emotes' }, { id: 'ffz', label: 'FFZ emotes' },
];

function rate(n: number | null): string {
  if (n === null) return '-';
  return n >= 10 ? n.toFixed(0) : n >= 0.1 ? n.toFixed(2) : n.toFixed(3);
}

export function ChatTop({ signedIn }: { signedIn: boolean }) {
  const data = useLoad(() => call<Top[]>('GET', '/v1/chatstats/top'), []);
  const [q, setQ] = useState('');
  useEffect(() => { document.title = 'Chat stats · moomu'; }, []);
  const find = (e: FormEvent) => {
    e.preventDefault();
    const login = q.trim().replace(/^@/, '').toLowerCase();
    if (/^[a-z0-9_.-]{1,30}$/.test(login)) go(`/c/${encodeURIComponent(login)}`);
  };
  return (
    <SiteFrame signedIn={signedIn} wide>
      <div className="flex flex-col gap-6">
        <div className="flex max-w-2xl flex-col gap-2 py-8">
          <h1 className="text-4xl font-extrabold tracking-[-0.03em] sm:text-5xl">Chat stats</h1>
          <p className="text-lg leading-8 text-muted-foreground">Messages, top chatters, emotes and commands for every channel on moomu.</p>
        </div>
        <form onSubmit={find} className="flex max-w-xl flex-col gap-2 sm:flex-row sm:items-end">
          <Input label="Find a channel" value={q} onChange={setQ} placeholder="Channel name" autoComplete="off" className="sm:flex-1" />
          <Button type="submit" size="lg" className="min-h-11" disabled={!q.trim()}>Show stats</Button>
        </form>
        <Card title="Busiest chats">
          {data === null ? <Waiting label="Loading the busiest chats" />
            : !ready(data) ? <Empty>We couldn’t load the list. Refresh to try again.</Empty>
            : data.length === 0 ? <Empty>No chats counted yet.</Empty>
            : (
              <ol className="flex flex-col">
                {data.map((r, i) => (
                  <li key={r.login}>
                    <A href={`/c/${encodeURIComponent(r.login)}`} className="grid min-h-11 grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-4 rounded-2xl px-2 py-2 hover:bg-mist dark:hover:bg-muted">
                      <span className={`text-right font-extrabold tabular-nums text-blue dark:text-brand-ink ${i < 3 ? 'text-3xl' : 'text-xl opacity-70'}`}>{i + 1}</span>
                      <span className="flex min-w-0 items-center gap-2"><Avatar src={r.avatar} name={r.name} size={32} /><span className="truncate font-semibold">{r.name}</span></span>
                      <span className="font-mono text-sm tabular-nums">{num(r.total)}<span className="sr-only"> messages</span></span>
                    </A>
                  </li>
                ))}
              </ol>
            )}
        </Card>
      </div>
    </SiteFrame>
  );
}

export function ChatStatsPage({ login, signedIn }: { login: string; signedIn: boolean }) {
  const data = useLoad(() => call<Stats>('GET', `/v1/public/${encodeURIComponent(login)}/chatstats`), [login]);
  useEffect(() => { document.title = ready(data) ? `${data.channel.name}’s chat · moomu` : 'Chat stats · moomu'; }, [data]);

  if (!ready(data)) {
    return (
      <SiteFrame signedIn={signedIn} wide>
        {data === null ? <Waiting label="Loading the chat stats" />
          : data === 'missing' ? <Missing title="No chat stats here" lead={`moomu isn’t counting chat for ${login}, or the link has a typo.`} />
          : <Missing title="This page didn’t load" lead="We couldn’t reach moomu. Refresh to try again." />}
      </SiteFrame>
    );
  }
  const c = data.channel;
  const since = data.since ? new Date(data.since).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : null;
  const emotes = EMOTES.filter((e) => data.emotes[e.id].length > 0);

  return (
    <SiteFrame signedIn={signedIn} wide>
      <div className="flex flex-col gap-6">
        <Hero name={c.name} avatar={c.avatar} banner={c.banner} live={data.live} sub={<A href={`/${encodeURIComponent(c.login)}`} className="hover:underline">@{c.login}</A>} />
        <section className="grid gap-6 rounded-[2rem] bg-blue p-6 text-white sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end sm:p-8">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wider text-white/80">Messages</p>
            <p className="text-5xl font-extrabold tabular-nums tracking-[-0.04em] sm:text-7xl"><NumberTicker value={data.total} locale /></p>
            <p className="mt-2 max-w-[56ch] text-sm leading-6 text-white/85">
              {data.imported
                ? `Includes ${num(data.imported.messages)} messages from ${num(data.imported.chatters)} chatters counted before moomu${since ? `, then moomu’s count since ${since}` : ''}.`
                : since ? `Counted since ${since}.` : 'moomu starts counting with the next message.'}
            </p>
          </div>
          <div className="sm:text-right">
            <p className="text-sm font-semibold uppercase tracking-wider text-white/80">{data.live ? 'Per second now' : 'Per second'}</p>
            <p className="text-3xl font-extrabold tabular-nums">{rate(data.perSecond)}</p>
          </div>
        </section>
        <div className="grid items-start gap-6 lg:grid-cols-2">
          <Card title="Top chatters">
            {data.chatters.length ? <Ranked unit="messages" rows={data.chatters.map((x) => ({ key: x.login, label: x.name, value: x.messages }))} /> : <Empty>No chatters yet.</Empty>}
          </Card>
          <div className="flex flex-col gap-6">
            {emotes.map((e) => (
              <Card key={e.id} title={e.label}>
                <Ranked unit="uses" rows={data.emotes[e.id].map((x) => ({ key: x.id, label: x.name, value: x.uses, img: x.url }))} />
              </Card>
            ))}
            {data.commands.length > 0 && (
              <Card title="Commands">
                <Ranked unit="uses" rows={data.commands.map((x) => ({ key: x.name, label: <code className="font-mono">!{x.name}</code>, value: x.uses }))} />
              </Card>
            )}
            {data.hashtags.length > 0 && (
              <Card title="Hashtags">
                <Ranked unit="uses" rows={data.hashtags.map((x) => ({ key: x.name, label: `#${x.name}`, value: x.uses }))} />
              </Card>
            )}
            {!emotes.length && !data.commands.length && !data.hashtags.length && <Empty>No emotes, commands or hashtags counted yet.</Empty>}
          </div>
        </div>
      </div>
    </SiteFrame>
  );
}
