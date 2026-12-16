import { StatefulButton } from '@/components/motion/button/stateful';
// The points leaderboard, with a box to look anyone up by name. The channel
// page shows it on its own tab; the store page shows it beside the rewards.
import { type FormEvent, useState } from 'react';
import { call, PLATFORM, type Platform } from '@/app/api';
import { Mark } from '@/app/brand/platforms';
import { A } from '@/app/router';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Card, Empty, Failed, Ranked, Waiting, Missing, ready } from './shared';
import { usePage, usePages } from './pages';
import type { Profile } from './Channel';

export interface Viewer { name: string; balance: number; rank: number; platform?: Platform }
export interface Store {
  channel: string; pointsName: string; storeOn: boolean;
  items: { number: number; name: string; description: string; cost: number; stock?: number | null; cooldown: number; input: boolean; tts?: boolean }[];
  top: Viewer[]; viewer?: Viewer; viewers?: Viewer[]; profile?: Profile;
}

export function Leaderboard({ login }: { login: string }) {
  const [data, retry] = usePage(usePages().store);
  if (data === null) return <Waiting label="Loading the leaderboard" />;
  if (data === 'failed') return <Failed what="the leaderboard" retry={retry}/>;
  if (!ready(data)) return <Missing title="No leaderboard" lead="This channel doesn’t keep points on moomu right now." />;
  return <Board login={login} data={data} />;
}

function ranked(viewers: Viewer[]) {
  return viewers.map(({ name, platform, balance, rank }, i) => ({
    key: `${platform}:${name}:${i}`, value: balance, rank,
    label: <span className="flex min-w-0 items-center gap-2">
      {platform && <Mark brand={platform} title={PLATFORM[platform]} />}
      <span className="truncate">{name}</span>
    </span>,
  }));
}

export function Board({ login, data, className }: { login: string; data: Store; className?: string }) {
  const [who, setWho] = useState('');
  const [found, setFound] = useState<Viewer[] | null | 'error'>(null);
  const [busy, setBusy] = useState(false);
  const name = data.pointsName || 'points';
  const query = who.trim().replace(/^@+/, '');

  const look = async (e: FormEvent) => {
    e.preventDefault();
    if (!query || busy) return;
    setFound(null);
    setBusy(true);
    try {
      const result = await call<Store>('GET', `/v1/public/${encodeURIComponent(login)}?viewer=${encodeURIComponent(query)}`);
      setFound(result.viewers ?? (result.viewer?.rank ? [result.viewer] : []));
    } catch {
      setFound('error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={className} title={`Most ${name}`} lead={<>
      Your linked accounts share one balance and one rank on this channel.{' '}
      <A href={'/viewer?channel='+encodeURIComponent(login)+'&back='+encodeURIComponent(location.pathname)} className="font-medium text-brand-ink underline-offset-4 hover:underline">Link my accounts</A>
    </>}>
      {data.top.length ? (
        <Ranked unit={name} rows={ranked(data.top)} />
      ) : <Empty>Nobody has {name} yet.</Empty>}
      <form onSubmit={look} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Input label="Find a viewer" value={who} onChange={(v) => { setWho(v); setFound(null); }} placeholder="Name or @handle" maxLength={100} readOnly={busy} autoComplete="off" className="sm:flex-1" />
        <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Finding…'} type="submit" variant="secondary" size="lg" disabled={busy || !query} className="min-h-11">{'Find'}</StatefulButton>
      </form>
      <div aria-live="polite" className="text-sm leading-6 empty:hidden">
        {found === 'error' && <span>Couldn’t look up that viewer. Try again.</span>}
        {Array.isArray(found) && (found.length
          ? <Ranked unit={name} rows={ranked(found)} />
          : <span className="text-muted-foreground">Nobody by that name has {name} here.</span>)}
      </div>
      <p className="text-sm leading-6 text-muted-foreground">Earn {name} by watching and chatting. These free loyalty points have no cash value.</p>
    </Card>
  );
}
