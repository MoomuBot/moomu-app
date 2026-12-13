// The points leaderboard, with a box to look anyone up by name. The channel
// page shows it on its own tab; the store page shows it beside the rewards.
import { type FormEvent, useState } from 'react';
import { call } from '@/app/api';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Card, Empty, Ranked, Waiting, Missing, ready, useLoad } from './shared';

export interface Viewer { name: string; balance: number; rank: number }
export interface Store {
  channel: string; pointsName: string; storeOn: boolean;
  items: { number: number; name: string; description: string; cost: number; stock?: number | null; cooldown: number; input: boolean }[];
  top: Viewer[]; viewer?: Viewer;
}

export const storeOf = (login: string, viewer?: string) =>
  call<Store>('GET', `/v1/public/${encodeURIComponent(login)}${viewer ? `?viewer=${encodeURIComponent(viewer)}` : ''}`);

export function Leaderboard({ login }: { login: string }) {
  const data = useLoad(() => storeOf(login), [login]);
  if (data === null) return <Waiting label="Loading the leaderboard" />;
  if (!ready(data)) return <Missing title="No leaderboard" lead="This channel doesn’t keep points on moomu right now." />;
  return <Board login={login} data={data} />;
}

export function Board({ login, data, className }: { login: string; data: Store; className?: string }) {
  const [who, setWho] = useState('');
  const [found, setFound] = useState<Viewer | null | 'none'>(null);
  const [busy, setBusy] = useState(false);
  const name = data.pointsName || 'points';

  const look = async (e: FormEvent) => {
    e.preventDefault();
    const q = who.trim().replace(/^@/, '');
    if (!q) return;
    setBusy(true);
    try {
      setFound((await storeOf(login, q)).viewer ?? 'none');
    } catch {
      setFound('none');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={className} title={`Most ${name}`} lead={`Viewers earn ${name} by watching and chatting. They’re free loyalty points with no cash value.`}>
      {data.top.length ? (
        <Ranked unit={name} rows={data.top.map((v) => ({ key: v.name, label: v.name, value: v.balance, rank: v.rank }))} />
      ) : <Empty>Nobody has {name} yet.</Empty>}
      <form onSubmit={look} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Input label="Look someone up" value={who} onChange={(v) => { setWho(v); setFound(null); }} placeholder="Their name" autoComplete="off" className="sm:flex-1" />
        <Button type="submit" variant="secondary" size="lg" disabled={busy || !who.trim()} className="min-h-11">Find</Button>
      </form>
      <p aria-live="polite" className="text-sm leading-6">
        {found === 'none' && <span className="text-muted-foreground">Nobody by that name has {name} here.</span>}
        {found && found !== 'none' && <><b>{found.name}</b> has <b className="tabular-nums">{found.balance.toLocaleString()}</b> {name}, in place <b className="tabular-nums">{found.rank.toLocaleString()}</b>.</>}
      </p>
    </Card>
  );
}
