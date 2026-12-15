// /app/giveaways: start one, watch entries come in, draw winners, and see
// past giveaways with the seed that proves each draw. The rules match
// crates/moomu-core/src/giveaway.rs.
//
// The signature is the ticket: the giveaway as viewers will see it, which
// fills in as you set it up and becomes the live count once it opens.
import { type ReactNode, useState } from 'react';
import { Trophy } from 'lucide-react';
import { PLATFORM, type Platform } from '@/app/api';
import { Mark, Named } from '@/app/brand/platforms';
import { BouncyAccordion } from '@/components/motion/bouncy-accordion';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { NumberTicker } from '@/components/motion/number-ticker';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, NumberBox, num, Setting, Settings, useView } from '../kit';
import { Loading, Page, Section } from '../page';
import type { UserLevel } from '../commands/types';

type Level = Exclude<UserLevel, 'broadcaster'>;
interface GiveawaySettings { prize: string; keyword: string; level: Level; cost: number; subLuck: number }
interface Winner { userId: string; name: string; round: number; at: number }
interface Giveaway {
  id: number; settings: GiveawaySettings; status: 'open' | 'closed' | 'ended' | 'cancelled'; seedHash: string; seed?: string;
  openedAt: number; closedAt?: number; endedAt?: number; winners: Winner[]; entries: number; tickets: number;
}
interface GiveawaysView {
  current?: Giveaway; entries: { userId: string; name: string; tickets: number; at: number }[]; past: Giveaway[];
  pointsOn: boolean; pointsName: string; botOn: boolean; announcements?: Platform[]; audienceRevision: string;
}

function ViewerPlatform({ id }: { id: string }) {
  const brand = id.startsWith('kick:') ? 'kick' : id.startsWith('youtube:') ? 'youtube' : /^\d+$/.test(id) ? 'twitch' : undefined;
  return brand ? <span className="inline-flex shrink-0 items-center" title={PLATFORM[brand]}>
    <Mark brand={brand} className="size-4" /><span className="sr-only">{PLATFORM[brand]} </span>
  </span> : null;
}

function Destinations({ view }: { view: GiveawaysView }) {
  if (!view.botOn) return null;
  if (!view.announcements?.length) return <Notice>
    {view.current ? 'No chat can receive announcements right now. You can still finish the draw.' : 'No chat is ready. Check your connections and stream status.'}
  </Notice>;
  return <div className="flex flex-col gap-2 text-sm">
    <p className="font-semibold">{view.current ? 'Announcements' : 'Announce and accept entries in'}</p>
    <div className="flex flex-wrap gap-x-5 gap-y-2">{view.announcements.map(p => <Named key={p} brand={p} />)}</div>
    {!view.current && <p className="leading-6 text-muted-foreground">These chats share one draw. Winners are announced in each chat that’s still available.</p>}
  </div>;
}

const LEVELS: { value: Level; label: string }[] = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'subscriber', label: 'Subscribers, members and up' },
  { value: 'vip', label: 'VIPs and mods' },
  { value: 'moderator', label: 'Moderators only' },
];
const levelLabel = (l: Level) => LEVELS.find((x) => x.value === l)?.label ?? 'Everyone';

const when = (at: number) => {
  const d = new Date(at);
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
};
const wordOf = (k: string) => k.trim().replace(/^!/, '').toLowerCase() || 'enter';

const TABS = [{ id: 'draw', label: 'Giveaway' }, { id: 'past', label: 'Past giveaways' }] as const;

export function Giveaways() {
  const path = usePath();
  const tab = useQuery().get('tab') === 'past' ? 'past' : 'draw';
  const v = useView<GiveawaysView>('giveaways', 5000);
  return (
    <Page title="Giveaways">
      <Tabs value={tab} onValueChange={(t) => go(t === 'draw' ? path : `${path}?tab=${t}`, { replace: true })} variant="underline" className="page-tabs">
        <TabsList aria-label="Part of giveaways">
          {TABS.map((t) => <TabsTrigger key={t.id} value={t.id} className="min-h-11 shrink-0 px-4">{t.label}</TabsTrigger>)}
        </TabsList>
      </Tabs>
      <Loading data={v.view} error={v.error} retry={v.reload}>
        {(view) => tab === 'past' ? <Past list={view.past} /> : (
          <div className="flex flex-col gap-8">
            {!view.botOn && (
              <div className="flex flex-col items-start gap-4 rounded-3xl bg-card p-6 sm:flex-row sm:items-center sm:justify-between">
                <p className="max-w-[60ch] text-sm leading-6">The chat bot is off, so nobody can enter. Turn it on to collect entries.</p>
                <ButtonLink href="/app/commands" variant="secondary" className="min-h-11 shrink-0">Open commands</ButtonLink>
              </div>
            )}
            {view.current ? <Current view={view} g={view.current} onView={v.set} /> : <Start view={view} onView={v.set} />}
          </div>
        )}
      </Loading>
    </Page>
  );
}

/* -------------------------------------------------------------- Ticket */

/** The giveaway as a ticket, notched at the sides. */
function Ticket({ prize, word, lines, children, live }: { prize: string; word: string; lines: [string, string][]; children?: ReactNode; live?: boolean }) {
  return (
    <article aria-label="The giveaway"
      className="ticket relative flex flex-col gap-6 overflow-hidden rounded-3xl p-8 text-white"
      style={{ WebkitMask: 'radial-gradient(circle 16px at 0 50%, #0000 98%, #000) left / 51% 100% no-repeat, radial-gradient(circle 16px at 100% 50%, #0000 98%, #000) right / 51% 100% no-repeat', mask: 'radial-gradient(circle 16px at 0 50%, #0000 98%, #000) left / 51% 100% no-repeat, radial-gradient(circle 16px at 100% 50%, #0000 98%, #000) right / 51% 100% no-repeat' }}>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-semibold text-white/80">{live ? 'Giveaway' : 'Your giveaway'}</span>
        <h2 className="text-balance text-3xl font-bold leading-tight sm:text-4xl">{prize || 'Your prize'}</h2>
        <p className="text-base">Type <span className="rounded-lg bg-white/15 px-2 py-1 font-mono font-semibold">!{word}</span> in chat to enter</p>
      </div>
      <div className="border-t-2 border-dashed border-white/30" aria-hidden />
      <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {lines.map(([k, val]) => (
          <div key={k} className="min-w-0">
            <dt className="text-sm text-white/80">{k}</dt>
            <dd className="truncate font-semibold">{val}</dd>
          </div>
        ))}
      </dl>
      {children}
    </article>
  );
}

/* --------------------------------------------------------------- Start */

function Start({ view, onView }: { view: GiveawaysView; onView: (v: GiveawaysView) => void }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [d, setD] = useState<GiveawaySettings>({ prize: '', keyword: 'enter', level: 'everyone', cost: 0, subLuck: 1 });
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<GiveawaySettings>) => setD((x) => ({ ...x, ...p }));
  const word = wordOf(d.keyword);
  const ro = !can.moderate;
  const ready = !ro && !busy && !!d.prize.trim() && view.botOn && !!view.announcements?.length;
  const start = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      onView(await api.post<GiveawaysView>('giveaways', { ...d, prize: d.prize.trim(), keyword: word,
        announcements: view.announcements, audienceRevision: view.audienceRevision }));
      showToast({ title: 'The giveaway is open', description: `Viewers can type !${word} now.`, status: 'success' });
    } catch (x) {
      showToast({ title: 'It didn’t start', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <form className="flex flex-col gap-6" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        <Input label="Prize" value={d.prize} maxLength={100} placeholder="A Steam key for Hollow Knight" disabled={ro} onChange={(prize) => set({ prize })} classNames={{ input: 'min-h-11' }} />
        <Settings>
          <Setting title="Chat word" desc={`Viewers type !${word}. One entry per account.`}>
            <Input aria-label="Chat word" value={d.keyword} maxLength={26} disabled={ro} onChange={(keyword) => set({ keyword })} className="w-40" classNames={{ input: 'min-h-11' }} />
          </Setting>
          <Setting title="Who can enter">
            <Choice<Level> label="Who can enter" value={d.level} disabled={ro} className="w-56" onChange={(level) => set({ level })} options={LEVELS} />
          </Setting>
          <Setting title="Bonus tickets" desc="Applies to subscribers, members, VIPs and moderators.">
            <Choice<number> label="Bonus tickets" value={d.subLuck} disabled={ro} className="w-40" onChange={(subLuck) => set({ subLuck })}
              options={[1, 2, 3, 4, 5].map((n) => ({ value: n, label: n === 1 ? 'Equal odds' : `${n} times` }))} />
          </Setting>
          <Setting title="Entry cost" desc={view.pointsOn ? `In ${view.pointsName}. Zero makes it free.` : 'Turn points on to charge for entries.'}>
            <NumberBox label="Entry cost" value={d.cost} max={1_000_000} disabled={ro || !view.pointsOn} onCommit={(cost) => set({ cost })} />
          </Setting>
        </Settings>
        <Destinations view={view} />
        {!can.moderate && <Notice>Only moderators, editors and the channel owner can start a giveaway.</Notice>}
        <Button type="submit" variant="primary" className="min-h-11 self-start" disabled={!ready}>{busy ? 'Starting' : 'Start the giveaway'}</Button>
      </form>
      <Ticket prize={d.prize.trim()} word={word} lines={[
        ['Entry', d.cost && view.pointsOn ? `${num(d.cost)} ${view.pointsName}` : 'Free'],
        ['Who', levelLabel(d.level)],
        ['Bonus tickets', d.subLuck === 1 ? 'Equal odds' : `${d.subLuck}× tickets`],
      ]} />
    </div>
  );
}

/* ------------------------------------------------------------- Current */

function Current({ view, g, onView }: { view: GiveawaysView; g: Giveaway; onView: (v: GiveawaysView) => void }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const open = g.status === 'open';
  const latest = g.winners.at(-1);
  const act = async (action: 'close' | 'draw' | 'end' | 'cancel') => {
    setBusy(true);
    try {
      const v = await api.post<GiveawaysView>(`giveaways/${g.id}/${action}`);
      onView(v);
      if (action === 'draw') {
        const w = v.current?.winners.at(-1);
        showToast({ title: w ? `${w.name} won` : 'Drawn', status: 'success' });
      } else {
        showToast({ title: { close: 'Entries are closed', end: 'The giveaway is over', cancel: 'The giveaway was cancelled' }[action] });
      }
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
      <div className="flex flex-col gap-4">
        <Ticket live prize={g.settings.prize} word={g.settings.keyword} lines={[
          ['Entry', g.settings.cost ? `${num(g.settings.cost)} ${view.pointsName}` : 'Free'],
          ['Who', levelLabel(g.settings.level)],
          ['Opened', new Date(g.openedAt).toDateString() === new Date().toDateString() ? new Date(g.openedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : new Date(g.openedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })],
        ]}>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="text-sm text-white/80">{open ? 'Taking entries' : 'Entries closed'}</p>
              <p className="text-5xl font-bold tabular-nums leading-none"><NumberTicker value={g.entries} startOnView={false} /></p>
              <p className="mt-1 text-sm text-white/80">{g.entries === 1 ? 'entry' : 'entries'}{g.tickets !== g.entries ? `, ${num(g.tickets)} tickets` : ''}</p>
            </div>
            {latest && (
              <div className="min-w-0 sm:text-right" aria-live="polite">
                <p className="text-sm text-white/80">{g.winners.length > 1 ? `Winner ${latest.round}` : 'Winner'}</p>
                <p key={latest.round} className="winner-in [overflow-wrap:anywhere] text-2xl font-bold"><ViewerPlatform id={latest.userId} /> {latest.name}</p>
              </div>
            )}
          </div>
        </Ticket>
        <Destinations view={view} />
        {can.moderate && (
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" className="min-h-11" disabled={busy || g.entries === 0 || g.winners.length >= g.entries} onClick={() => void act('draw')}>
              <Trophy className="size-4" aria-hidden />{g.winners.length ? 'Draw another' : 'Draw a winner'}
            </Button>
            {open && <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => void act('close')}>Close entries</Button>}
            {g.winners.length > 0 && <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => void act('end')}>Finish</Button>}
            {g.winners.length === 0 && <Button variant="ghost" className="min-h-11 text-danger" disabled={busy} onClick={() => void act('cancel')}>Cancel it</Button>}
          </div>
        )}
      </div>
      <div className="flex flex-col gap-8">
        {g.winners.length > 1 && (
          <Section title="Winners">
            <ol className="flex flex-col gap-2">
              {g.winners.map((w) => (
                <li key={w.round} className="flex min-h-11 items-center gap-4 rounded-2xl bg-card px-4">
                  <span className="w-6 text-sm font-semibold tabular-nums text-muted-foreground">{w.round}</span>
                  <ViewerPlatform id={w.userId} />
                  <span className="min-w-0 flex-1 truncate font-semibold">{w.name}</span>
                  <span className="shrink-0 text-sm text-muted-foreground">{when(w.at)}</span>
                </li>
              ))}
            </ol>
          </Section>
        )}
        <Section title="Entries" lead={view.entries.length ? 'Newest first.' : `Nobody yet. Entries show here as viewers type !${g.settings.keyword}.`}>
          {view.entries.length > 0 && (
            <ul className="flex flex-wrap gap-2">
              {view.entries.map((e) => (
                <li key={e.userId} className={cn('inline-flex min-h-9 items-center gap-2 rounded-full bg-muted px-4 text-sm', g.winners.some((w) => w.userId === e.userId) && 'bg-foreground text-background')}>
                  <ViewerPlatform id={e.userId} />{e.name}{e.tickets > 1 && <span className="tabular-nums opacity-70">{e.tickets} tickets</span>}
                </li>
              ))}
            </ul>
          )}
          {g.entries > view.entries.length && <p className="text-sm text-muted-foreground">And {num(g.entries - view.entries.length)} more.</p>}
        </Section>
        <BouncyAccordion collapsible items={[{ id: 'proof', title: 'Check the draw', description: <Proof g={g} /> }]} />
      </div>
    </div>
  );
}

function Proof({ g }: { g: Giveaway }) {
  return (
    <div className="flex flex-col gap-4 pb-2 text-sm leading-6">
      <dl className="flex flex-col gap-2">
        <div><dt className="font-semibold">Seed hash, fixed when it opened</dt><dd className="break-all font-mono text-muted-foreground">{g.seedHash}</dd></div>
        <div><dt className="font-semibold">Seed</dt><dd className="break-all font-mono text-muted-foreground">{g.seed ?? 'Shown after the first draw.'}</dd></div>
      </dl>
      <p className="max-w-[72ch] text-muted-foreground">
        Hash the seed with SHA-256 and it matches the hash above. Winner number N comes from hashing “seed:N”, reading the first 8 bytes as a number, and counting that many tickets (modulo the total) through the entries in the order they came in, skipping earlier winners.
      </p>
    </div>
  );
}

/* ---------------------------------------------------------------- Past */

function Past({ list }: { list: Giveaway[] }) {
  if (list.length === 0) return <p className="text-sm text-muted-foreground">No giveaways yet. Finished ones show here with their seed.</p>;
  return (
    <Section title={`Past giveaways · ${list.length}`} lead="Each keeps its seed, so anyone can check who should have won.">
      <BouncyAccordion collapsible items={list.map((g) => ({
        id: String(g.id),
        title: (
          <span className="flex min-w-0 flex-col items-start text-left">
            <span className="w-full truncate font-semibold">{g.settings.prize}</span>
            <span className="w-full truncate text-sm font-normal text-muted-foreground">
              {when(g.openedAt)} · {num(g.entries)} {g.entries === 1 ? 'entry' : 'entries'} · {g.status === 'cancelled' ? 'Cancelled' : g.winners.length ? `Won by ${g.winners.map((w) => w.name).join(', ')}` : 'No winner drawn'}
            </span>
          </span>
        ),
        description: <Proof g={g} />,
      }))} />
    </Section>
  );
}
