import { Card } from '@/components/motion/card';
import { PageLoader } from '@/app/ui/PageLoader';
// The Viewers tab: everyone with points, richest first, and one viewer's
// balance and recent changes in a side panel.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { BRANDS, Mark } from '@/app/brand/platforms';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { num } from '../kit';
import { Panel } from '../commands/parts';
import type { PointsEntry, PointsViewer, ViewerPlatform } from './types';

const PAGE = 50;
const PLATFORMS: ViewerPlatform[] = ['kick', 'twitch', 'youtube'];

export function Viewers({ name }: { name: string }) {
  const { api } = useChannel();
  const [q, setQ] = useState('');
  const [on, setOn] = useState<'all' | ViewerPlatform>('all');
  const [list, setList] = useState<PointsViewer[] | null>(null);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<PointsViewer | null>(null);
  const asked = useRef(0);

  const load = useCallback(async (query: string, offset: number) => {
    const n = ++asked.current;
    const p = new URLSearchParams({ q: query.trim(), offset: String(offset), limit: String(PAGE) });
    if (on !== 'all') p.set('platform', on);
    try {
      const r = await api.get<{ viewers: PointsViewer[]; total: number }>(`loyalty/viewers?${p}`);
      if (n !== asked.current) return;
      setTotal(r.total);
      setList((old) => (offset === 0 ? r.viewers : [...(old ?? []), ...r.viewers]));
    } catch {
      if (n === asked.current) setList((old) => old ?? []);
    }
  }, [api, on]);

  useEffect(() => {
    const t = window.setTimeout(() => void load(q, 0), q ? 250 : 0);
    return () => window.clearTimeout(t);
  }, [q, load]);

  const searching = q.trim() !== '';
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <Input aria-label="Search viewers" placeholder="Search viewers" value={q} onChange={setQ} leftIcon={<Search className="size-4" aria-hidden />}
          className="w-full sm:max-w-xs" classNames={{ input: 'min-h-11' }} />
        <Tabs value={on} onValueChange={(v) => { setList(null); setOn(v as typeof on); }} variant="segment" className="max-w-full self-start overflow-x-auto">
          <TabsList aria-label="Platform">
            <TabsTrigger value="all" className="min-h-11 shrink-0 px-4">All</TabsTrigger>
            {PLATFORMS.map((p) => (
              <TabsTrigger key={p} value={p} className="min-h-11 shrink-0 gap-2 px-4"><Mark brand={p} className="size-4" />{BRANDS[p].name}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <span role="status" className="text-sm text-muted-foreground sm:ml-auto">
          {list ? `${num(total)} ${total === 1 ? 'viewer' : 'viewers'}${searching ? ' found' : ''}` : ''}
        </span>
      </div>
      <p className="text-sm leading-6 text-muted-foreground">
        Linked accounts count as one viewer. Filtering by platform shows the name they use there and their full balance on this channel.
      </p>
      {list === null && <PageLoader size="inline" label="Loading" />}
      {list?.length === 0 && (
        <p className="rounded-3xl bg-card p-6 text-sm leading-6 text-muted-foreground">
          {searching ? 'No viewer matches that name.' : `Nobody has any ${name} yet. Viewers start earning once points are on and you go live.`}
        </p>
      )}
      {!!list?.length && (
        <ol className="flex flex-col divide-y divide-border">
          {list.map((v, i) => (
            <li key={v.id}>
              <Button variant="plain" type="button" onClick={() => setOpen(v)}
                className="grid min-h-11 w-full grid-cols-[2rem_1fr_auto_auto] items-center gap-4 rounded-xl py-4 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:grid-cols-[2rem_1fr_8rem_8rem_auto]">
                <span className="text-right text-sm tabular-nums text-muted-foreground">{searching ? '' : i + 1}</span>
                <span className="flex min-w-0 items-center gap-2">
                  <Mark brand={v.platform} chip className="size-5 shrink-0" title={BRANDS[v.platform].name} />
                  <span className="truncate font-semibold">{v.name}</span>
                </span>
                <span className="hidden text-right text-sm tabular-nums text-muted-foreground sm:block">{num(v.earned)} earned</span>
                <span className="text-right font-semibold tabular-nums">{num(v.balance)}</span>
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
              </Button>
            </li>
          ))}
        </ol>
      )}
      {!!list && list.length < total && (
        <Button variant="secondary" className="min-h-11 self-start" onClick={() => void load(q, list.length)}>Show more</Button>
      )}
      {open && (
        <ViewerPanel viewer={open} name={name} onClose={() => setOpen(null)}
          onSaved={(nv) => { setOpen(nv); setList((old) => old?.map((x) => (x.id === nv.id ? nv : x)) ?? null); }} />
      )}
    </div>
  );
}

function when(at: number) {
  const d = new Date(at);
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

function ViewerPanel({ viewer, name, onClose, onSaved }: { viewer: PointsViewer; name: string; onClose: () => void; onSaved: (v: PointsViewer) => void }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [entries, setEntries] = useState<PointsEntry[] | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `loyalty/viewers/${encodeURIComponent(viewer.id)}`;

  const ledger = useCallback(() => {
    api.get<{ entries: PointsEntry[] }>(`${path}/ledger`).then((r) => setEntries(r.entries), () => setEntries([]));
  }, [api, path]);
  useEffect(ledger, [ledger]);

  const delta = Math.round(Number(amount.replace(/,/g, '')));
  const valid = amount.trim() !== '' && Number.isFinite(delta) && delta !== 0;
  const apply = async (sign: 1 | -1) => {
    if (!valid) return;
    setBusy(true);
    try {
      const v = await api.post<PointsViewer>(`${path}/adjust`, { delta: sign * Math.abs(delta), reason });
      onSaved(v);
      setAmount('');
      setReason('');
      ledger();
      showToast({ title: `${v.name} has ${num(v.balance)} ${name}`, status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel open title={<span className="flex items-center gap-2"><Mark brand={viewer.platform} chip className="size-6" title={BRANDS[viewer.platform].name} />{viewer.name}</span>} onClose={onClose}>
      <dl className="grid grid-cols-2 gap-4">
        <Card size="compact" className="p-4">
          <dt className="text-sm text-muted-foreground">Channel balance</dt>
          <dd className="text-2xl font-bold tabular-nums">{num(viewer.balance)}</dd>
        </Card>
        <Card size="compact" className="p-4">
          <dt className="text-sm text-muted-foreground">Total earned</dt>
          <dd className="text-2xl font-bold tabular-nums">{num(viewer.earned)}</dd>
        </Card>
      </dl>
      {can.moderate && (
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void apply(1); }}>
          <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
            <Input label="Amount" inputMode="numeric" placeholder="100" value={amount} onChange={(x) => setAmount(x.replace(/[^\d,]/g, ''))} classNames={{ input: 'min-h-11 tabular-nums' }} />
            <Input label="Reason" maxLength={60} placeholder="Won the raffle" value={reason} onChange={setReason} classNames={{ input: 'min-h-11' }} />
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" className="min-h-11" disabled={busy || !valid} onClick={() => void apply(-1)}>Take away</Button>
            <Button type="submit" variant="primary" className="min-h-11" disabled={busy || !valid}>Add</Button>
          </div>
        </form>
      )}
      <section className="flex flex-col gap-2" aria-labelledby="ledger-title">
        <h3 id="ledger-title" className="font-semibold">Recent changes</h3>
        {entries === null && <PageLoader size="inline" label="Loading" />}
        {entries?.length === 0 && <p className="text-sm text-muted-foreground">No changes kept for this viewer.</p>}
        {!!entries?.length && (
          <ul className="flex flex-col divide-y divide-border">
            {entries.map((e) => (
              <li key={e.id} className="grid grid-cols-[5rem_1fr_auto] items-baseline gap-4 py-2 text-sm">
                <span className={cn('font-semibold tabular-nums', e.delta < 0 ? 'text-danger' : 'text-foreground')}>{e.delta > 0 ? '+' : ''}{num(e.delta)}</span>
                <span className="min-w-0 truncate text-muted-foreground">{e.reason}</span>
                <time className="text-muted-foreground" dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Panel>
  );
}
