// /app/activity: everything that happened on the channel, newest first, and
// the rewards viewers bought with points that still need handing out.
import { useEffect, useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Loader } from '@/components/motion/loader';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/motion/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { usePath, useQuery, go } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { dayName, EventRow } from '../EventRow';
import { FILTERS, say } from '../events';
import { ago, time } from '../format';
import { type AlertQueue, type StreamEvent, useLive } from '../live';
import { Page } from '../page';

interface Redemption {
  id: number; itemName: string; cost: number; login: string; name: string;
  input: string; at: number; status: 'pending' | 'done' | 'refunded';
}

const SHOW = 'moomu.activity.show';
const PAGE = 50;

export function Activity() {
  const path = usePath();
  const tab = useQuery().get('tab') === 'rewards' ? 'rewards' : 'all';
  const rewards = useRewards();
  const waiting = rewards.list?.filter((r) => r.status === 'pending') ?? [];

  return (
    <Page title="Activity">
      <Tabs value={tab} onValueChange={(v) => go(v === 'rewards' ? `${path}?tab=rewards` : path, { replace: true })} variant="segment" className="self-start">
        <TabsList aria-label="What to show">
          <TabsTrigger value="all" className="min-h-11 px-4">Timeline</TabsTrigger>
          <TabsTrigger value="rewards" className="min-h-11 px-4">
            Rewards to hand out{waiting.length > 0 && <span className="ml-2 tabular-nums">{waiting.length}</span>}
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'rewards' ? <Rewards {...rewards} waiting={waiting} /> : <Timeline />}
    </Page>
  );
}

function Timeline() {
  const { api, can } = useChannel();
  const live = useLive();
  const showToast = useToast();
  const [show, setShow] = useState(() => {
    const v = localStorage.getItem(SHOW);
    return FILTERS.some((f) => f.id === v) ? v! : 'all';
  });
  const [typed, setTyped] = useState('');
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ events: StreamEvent[]; more: boolean } | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);

  useEffect(() => {
    if (!q) {
      setFound(null);
      return;
    }
    let gone = false;
    setSearching(true);
    api
      .get<{ events: StreamEvent[] }>(`history?filter=alerts&limit=${PAGE}&q=${encodeURIComponent(q)}`)
      .then((r) => !gone && setFound({ events: r.events, more: r.events.length === PAGE }))
      .catch((e: Error) => !gone && showToast({ title: "Search didn't work", description: e.message, status: 'error' }))
      .finally(() => !gone && setSearching(false));
    return () => {
      gone = true;
    };
  }, [q, api, showToast]);

  const searchMore = async () => {
    const last = found?.events.at(-1);
    if (!last) return;
    setSearching(true);
    try {
      const r = await api.get<{ events: StreamEvent[] }>(`history?filter=alerts&limit=${PAGE}&before=${last.seq}&q=${encodeURIComponent(q)}`);
      setFound((f) => ({ events: [...(f?.events ?? []), ...r.events], more: r.events.length === PAGE }));
    } finally {
      setSearching(false);
    }
  };

  const pick = (v: string) => {
    setShow(v);
    localStorage.setItem(SHOW, v);
  };

  const kinds = FILTERS.find((f) => f.id === show)?.kinds ?? [];
  const source = found ? found.events : live.events;
  const events = kinds.length ? source.filter((e) => kinds.includes(e.kind)) : source;
  const days = useMemo(() => {
    const out: { name: string; events: StreamEvent[] }[] = [];
    for (const e of events) {
      const name = dayName(Date.parse(e.createdAt));
      if (out.at(-1)?.name === name) out.at(-1)!.events.push(e);
      else out.push({ name, events: [e] });
    }
    return out;
  }, [events]);

  const replay = async (e: StreamEvent) => {
    try {
      const queue = await api.post<AlertQueue>(`alerts/replay/${e.seq}`);
      live.setQueue(queue);
      const connected = e.kind === 'redemption' ? queue.redeemOverlaysConnected : queue.overlaysConnected;
      const description = queue.paused ? 'The queue is paused. Resume it in Alerts.' :
        connected === 0 ? 'Waiting for the overlay to connect.' : 'Check the active scene in OBS for playback.';
      showToast({ title: 'Replay requested', description, status: 'success' });
    } catch (x) {
      showToast({ title: "That alert can't play right now", description: (x as Error).message, status: 'error' });
    }
  };

  const filtered = !!q || show !== 'all';
  const more = found ? found.more : live.more;
  const loading = !live.loaded || (searching && !found);

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2 sm:grid-cols-[minmax(0,1fr)_14rem_auto]">
        <Input
          type="search"
          value={typed}
          onChange={setTyped}
          placeholder="Search names and messages"
          aria-label="Search activity"
          leftIcon={<Search className="size-4" />}
          classNames={{ input: 'h-11' }}
        />
        <Select value={show} onValueChange={pick}>
          <SelectTrigger className="min-h-11 w-full" aria-label="Kind of activity">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FILTERS.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="secondary" className="h-11" disabled={!events.length} onClick={() => saveCsv(events)}>
          <Download aria-hidden className="size-4" />
          Save as CSV
        </Button>
      </div>

      {!live.connected && live.loaded && (
        <p className="text-sm text-muted-foreground">Reconnecting. New activity shows up again once moomu is back.</p>
      )}

      {loading ? (
        <div className="grid min-h-64 place-items-center">
          <Loader variant="dots" label="Loading activity" />
        </div>
      ) : days.length === 0 ? (
        <div className="flex flex-col items-start gap-4 rounded-3xl bg-muted p-8">
          <h2 className="text-xl font-bold tracking-[-0.02em]">{filtered ? 'Nothing matches' : 'Quiet so far'}</h2>
          <p className="max-w-[52ch] text-sm leading-6 text-muted-foreground">
            {filtered
              ? 'Try another name or word, or show everything.'
              : 'New events will appear here as they arrive.'}
          </p>
          {filtered ? (
            <Button variant="secondary" className="h-11" onClick={() => { setTyped(''); pick('all'); }}>
              Show everything
            </Button>
          ) : (
            <Button variant="secondary" className="h-11" onClick={() => go('/app/platforms')}>
              See linked platforms
            </Button>
          )}
        </div>
      ) : (
        days.map((d) => (
          <section key={d.name} aria-label={d.name}>
            <h2 className="sticky top-16 z-10 -mx-2 flex items-baseline justify-between bg-background/95 px-2 py-2 text-sm font-bold">
              {d.name}
              <span className="font-normal tabular-nums text-muted-foreground">{d.events.length.toLocaleString()}</span>
            </h2>
            <ol>
              {d.events.map((e) => (
                <EventRow key={e.seq} e={e} fresh={!found && e.seq > live.freshFrom} onReplay={can.moderate ? replay : undefined} />
              ))}
            </ol>
          </section>
        ))
      )}

      {more && !loading && (
        <Button variant="secondary" className="h-11 self-center" disabled={searching || live.loadingMore} onClick={found ? searchMore : live.loadMore}>
          {searching || live.loadingMore ? 'Loading' : 'Show older'}
        </Button>
      )}
    </div>
  );
}

function useRewards() {
  const { api } = useChannel();
  const [list, setList] = useState<Redemption[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let gone = false;
    const load = () =>
      Promise.all([
        api.get<{ redemptions: Redemption[] }>('loyalty/redemptions?status=pending&limit=200'),
        api.get<{ redemptions: Redemption[] }>('loyalty/redemptions?status=done&limit=50'),
      ])
        .then(([p, d]) => {
          if (gone) return;
          setList([...p.redemptions, ...d.redemptions]);
          setError(false);
        })
        .catch(() => !gone && setError(true));
    void load();
    const t = setInterval(load, 20_000);
    return () => {
      gone = true;
      clearInterval(t);
    };
  }, [api]);
  return { list, setList, error };
}

function Rewards({ list, setList, error, waiting }: ReturnType<typeof useRewards> & { waiting: Redemption[] }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState<number | null>(null);
  const done = (list ?? []).filter((r) => r.status !== 'pending').slice(0, 20);

  const act = async (r: Redemption, action: 'done' | 'refund' | 'reopen') => {
    setBusy(r.id);
    try {
      const next = await api.post<Redemption>(`loyalty/redemptions/${r.id}/${action}`);
      setList((l) => (l ?? []).map((x) => (x.id === r.id ? next : x)));
      showToast({
        title: action === 'done' ? `${r.itemName} handed to ${r.name}` : action === 'refund' ? `${r.name} got ${r.cost.toLocaleString()} points back` : 'Back on the list',
        status: 'success',
        action: action === 'reopen' ? undefined : { label: 'Undo', onClick: () => void act(next, 'reopen') },
      });
    } catch (x) {
      showToast({ title: "That didn't go through", description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(null);
    }
  };

  if (list === null && !error) {
    return (
      <div className="grid min-h-64 place-items-center">
        <Loader variant="dots" label="Loading rewards" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      {error && <Notice tone="error">The reward list didn't refresh. moomu tries again every 20 seconds.</Notice>}
      <section className="flex flex-col gap-2">
        <h2 className="text-xl font-bold tracking-[-0.02em]">Waiting</h2>
        <p className="text-sm leading-6 text-muted-foreground">Oldest first. Mark a reward done once it's given, or give the points back.</p>
        {waiting.length === 0 ? (
          <p className="mt-2 rounded-3xl bg-muted p-6 text-sm leading-6 text-muted-foreground">Nothing waiting. Rewards viewers buy in your store show up here.</p>
        ) : (
          <ol className="mt-2">
            {[...waiting].sort((a, b) => a.at - b.at).map((r) => (
              <li key={r.id} className="flex flex-col gap-3 border-b border-border py-4 last:border-none sm:flex-row sm:items-center">
                <div className="min-w-0 flex-1">
                  <p className="text-base leading-6">
                    <span className="font-bold">{r.name}</span> bought {r.itemName}
                  </p>
                  {r.input && <p className="mt-1 break-words text-sm leading-6 text-foreground/80">{r.input}</p>}
                  <p className="mt-1 text-sm text-muted-foreground">
                    {r.cost.toLocaleString()} points · {ago(r.at)}
                  </p>
                </div>
                {can.moderate && (
                  <div className="flex gap-2">
                    <Button variant="primary" className="h-11" disabled={busy !== null} onClick={() => act(r, 'done')}>Mark done</Button>
                    <Button variant="ghost" className="h-11" disabled={busy !== null} onClick={() => act(r, 'refund')}>Give points back</Button>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
      {done.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-xl font-bold tracking-[-0.02em]">Handled</h2>
          <ol>
            {done.map((r) => (
              <li key={r.id} className="flex items-center gap-4 border-b border-border py-3 last:border-none">
                <p className="min-w-0 flex-1 text-sm leading-6">
                  <span className="font-semibold">{r.name}</span> · {r.itemName}
                  <span className="text-muted-foreground"> · {r.status === 'refunded' ? 'points given back' : 'done'} {time(r.at)}</span>
                </p>
                {can.moderate && (
                  <Button variant="ghost" size="sm" className="min-h-11" disabled={busy !== null} onClick={() => act(r, 'reopen')}>
                    Undo
                  </Button>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function saveCsv(events: StreamEvent[]) {
  const cell = (v: unknown) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [['when', 'platform', 'kind', 'name', 'amount', 'currency', 'message', 'test']];
  for (const e of events) {
    rows.push([e.createdAt, e.platform, e.kind, e.actor?.displayName ?? '', String(e.amount ?? ''), e.currency ?? '', e.message ?? '', e.platform === 'moomu' ? 'yes' : '']);
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(',')).join('\n') + '\n'], { type: 'text/csv' }));
  a.download = `moomu-activity-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
