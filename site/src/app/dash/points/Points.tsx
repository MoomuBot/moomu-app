import { useAutosave } from '../autosave';
import { Card } from '@/components/motion/card';
import type { PlatformView } from '../pages/Platforms';
// /app/points: what viewers buy with their points, how they earn them, every
// viewer's balance, and the chat games. Each tab saves as you go. What
// viewers buy waits under Activity, Rewards, to be marked done.
import { useCallback, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { SortableList, SortableListGroup, SortableListHandle, SortableListItem, SortableListItemContent } from '@/components/motion/sortable-list';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { ChatScope, Mark, WithMarks } from '@/app/brand/platforms';
import { A, go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { channelAddress, PLATFORM } from '@/app/api';
import { useChannel } from '../channel';
import { Choice, NumberBox, num, Setting, Settings, ToggleSetting, useView } from '../kit';
import { Loading, Page, Section } from '../page';
import { Panel } from '../commands/parts';
import { Games } from './Games';
import { Viewers } from './Viewers';
import type { LoyaltySettings, LoyaltyView, StoreItem, StoreSettings, StoreView } from './types';

const TABS = [
  { id: 'rewards', label: 'Rewards' },
  { id: 'earning', label: 'Earning' },
  { id: 'viewers', label: 'Viewers' },
  { id: 'games', label: 'Games' },
] as const;
type Tab = (typeof TABS)[number]['id'];
const ALLOW = '/auth/twitch/start?scopes=loyalty&next=/app/points?tab=earning';
const WAITS = [0, 1, 5, 10, 15, 30, 60, 120, 360, 720, 1440, 10080];

/** Minutes as "1 hour", "3 days". */
export function wait(m: number) {
  if (m === 0) return 'No wait';
  if (m % 1440 === 0) return m === 1440 ? '1 day' : m === 10080 ? '1 week' : `${m / 1440} days`;
  if (m % 60 === 0) return m === 60 ? '1 hour' : `${m / 60} hours`;
  return `${m} min`;
}

const pickLoyalty = (v: LoyaltyView) => v.settings;
const pickStore = (v: StoreView) => v.settings;
export interface Loyalty { view: LoyaltyView; s: LoyaltySettings; set: (s: LoyaltySettings) => void; name: string }

export function Points() {
  const path = usePath();
  const asked = useQuery().get('tab') ?? '';
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : 'rewards';
  const lv = useView<LoyaltyView>('loyalty');
  const sv = useView<StoreView>('loyalty/store');
  const loyalty = useAutosave('loyalty', lv.view, pickLoyalty, lv.set);
  const assigned = useRef(new Map<string, string>());
  const acceptStore = sv.set;
  const onStore = useCallback((result: StoreView, sent: StoreSettings) => {
    sent.items.forEach(({ id }, i) => {
      const saved = result.settings.items[i];
      if (saved && id.startsWith('new-')) assigned.current.set(id, saved.id);
    });
    acceptStore(result);
  }, [acceptStore]);
  const store = useAutosave('loyalty/store', sv.view, pickStore, onStore, {
    // The server assigns permanent IDs in submission order. Match by the
    // temporary ID, even if the creator renamed/reordered the item meanwhile.
    reconcile(current, sent, saved) {
      const ids = new Map(sent.items.map((item, i) => [item.id, saved.items[i]?.id]));
      return { ...current, items: current.items.map(item => {
        const id = ids.get(item.id);
        return item.id.startsWith('new-') && id ? { ...item, id } : item;
      }) };
    },
  });
  const name = loyalty.draft?.name || 'points';

  return (
    <Page title="Loyalty points" lead={`Viewers earn ${name} by watching and chatting. Accounts they link and verify with Moomu share one balance on your channel.`}>
      {loyalty.notice}
      {store.notice}
      <Tabs value={tab} onValueChange={(t) => go(t === 'rewards' ? path : `${path}?tab=${t}`, { replace: true })} variant="underline" className="page-tabs">
        <TabsList aria-label="Part of points">
          {TABS.map((t) => <TabsTrigger key={t.id} value={t.id} className="min-h-11 shrink-0 px-4">{t.label}</TabsTrigger>)}
        </TabsList>
      </Tabs>
      {tab === 'rewards' && (
        <Loading data={sv.view && store.draft ? { view: sv.view, s: store.draft } : undefined} error={sv.error} retry={sv.reload}>
          {({ view, s }) => <Rewards view={view} s={s} assigned={assigned.current} set={store.setDraft} />}
        </Loading>
      )}
      {tab !== 'rewards' && tab !== 'viewers' && (
        <Loading data={lv.view && loyalty.draft ? { view: lv.view, s: loyalty.draft } : undefined} error={lv.error} retry={lv.reload}>
          {({ view, s }) => {
            const l: Loyalty = { view, s, set: loyalty.setDraft, name };
            return tab === 'earning' ? <Earning l={l} /> : <Games l={l} />;
          }}
        </Loading>
      )}
      {tab === 'viewers' && <Viewers name={name} />}
    </Page>
  );
}

/* ------------------------------------------------------------- Rewards */

const blank = (): StoreItem => ({ id: `new-${Math.random().toString(36).slice(2, 10)}`, name: '', description: '', cost: 500, enabled: true, stock: null, cooldown: 0, input: false });
const STARTERS: [string, number][] = [['Hydrate', 100], ['Pick a song', 500], ['Choose the next game', 2000]];

function Rewards({ view, s, set, assigned }: { assigned: ReadonlyMap<string, string>; view: StoreView; s: StoreSettings; set: (s: StoreSettings | ((current: StoreSettings) => StoreSettings)) => void }) {
  const { can, channel } = useChannel();
  const showToast = useToast();
  const [editing, setEditing] = useState<StoreItem | null>(null);
  const name = view.pointsName || 'points';
  const login = channelAddress(channel);
  const link = login ? `${location.origin}/s/${login}` : null;
  const shown = s.items.filter((i) => i.enabled);
  const ro = !can.edit;

  // A reward may be reopened before its first POST assigns its permanent ID.
  // Keep the form mounted under the temporary key while resolving the current item.
  const current = editing && s.items.find(item => item.id === (assigned.get(editing.id) ?? editing.id));
  const voiceTaken = (item: StoreItem) => s.items.some(i => i.id !== item.id && i.enabled && i.tts);
  const put = (item: StoreItem) => set({ ...s, items: s.items.some((i) => i.id === item.id) ? s.items.map((i) => (i.id === item.id ? item : i)) : [...s.items, item] });
  const remove = (item: StoreItem) => {
    const index = s.items.findIndex(x => x.id === item.id);
    set({ ...s, items: s.items.filter((i) => i.id !== item.id) });
    setEditing(null);
    showToast({ title: `${item.name} removed`, status: 'success', action: { label: 'Undo', onClick: () => set(current => {
      if (current.items.some(x => x.id === item.id)) return current;
      const items = [...current.items];
      items.splice(index, 0, item);
      return { ...current, items };
    }) } });
  };

  return (
    <div className="flex flex-col gap-8">
      <Settings>
        <Setting title="Store open" desc={link ? `Viewers see your rewards at ${link.replace(/^https?:\/\//, '')} and with !store in chat.` : 'Viewers see your rewards with !store in chat.'}>
          {link && <CopyButton value={link} showLabel labels={{ copy: 'Copy link', copied: 'Copied' }} className="min-h-11" />}
          <Switch checked={s.enabled} disabled={ro} ariaLabel="Store open" onCheckedChange={(enabled) => set({ ...s, enabled })} />
        </Setting>
      </Settings>
      {!view.pointsOn && (
        <Card size="compact" className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm leading-6">Points are off, so nobody can earn what these cost.</p>
          <ButtonLink href="/app/points?tab=earning" variant="secondary" className="min-h-11 shrink-0">Set up earning</ButtonLink>
        </Card>
      )}
      {view.pointsOn && s.enabled && !view.botOn && (
        <Notice>Viewers buy with !redeem in chat, which only answers while the chat bot is on. The switch is on Commands.</Notice>
      )}
      <Section title={`Rewards · ${s.items.length}`} lead={s.items.length ? 'Drag to change the order, which sets each reward’s number.' : undefined}
        actions={<Button variant="primary" className="min-h-11" disabled={ro} onClick={() => setEditing(blank())}><Plus className="size-4" aria-hidden />New reward</Button>}>
        {s.items.length === 0 ? (
          <Card size="compact" className="flex flex-col gap-4 p-6">
            <div>
              <h3 className="font-semibold">Start from one of these</h3>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">Check the name and price before you add it.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {STARTERS.map(([title, cost]) => (
                <Button variant="plain" key={title} type="button" disabled={ro} onClick={() => setEditing({ ...blank(), name: title, cost })}
                  className="flex min-h-11 items-center gap-2 rounded-full bg-muted px-4 text-sm transition-colors hover:bg-foreground hover:text-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  <span className="font-semibold">{title}</span><span className="tabular-nums opacity-70">{num(cost)}</span>
                </Button>
              ))}
            </div>
          </Card>
        ) : (
          <SortableList items={s.items} onItemsChange={(items) => set({ ...s, items })} getItemLabel={(i) => i.name} disabled={ro}
            label="Rewards" className="max-w-none" itemClassName="border-0 bg-card p-2 pr-4">
            {(items) => (
              <SortableListGroup aria-label="Rewards">
                {items.map((item) => (
                  <SortableListItem key={item.id} id={item.id}>
                    <SortableListHandle className="size-11" />
                    <SortableListItemContent className="flex items-center gap-4">
                      <Button variant="plain" type="button" onClick={() => setEditing(item)}
                        className={cn('flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center rounded-xl text-left focus-visible:outline-2 focus-visible:outline-ring', !item.enabled && 'opacity-60')}>
                        <span className="w-full truncate font-semibold">{item.name}</span>
                        <span className="w-full truncate text-sm text-muted-foreground">
                          {[item.enabled ? `!redeem ${shown.indexOf(item) + 1}` : 'Hidden from the store', item.cooldown ? `${wait(item.cooldown)} each` : '', item.stock === null ? '' : item.stock === 0 ? 'Sold out' : `${num(item.stock)} left`, item.tts ? '!tts' : item.input ? 'asks for a message' : ''].filter(Boolean).join(' · ')}
                        </span>
                      </Button>
                      <span className="shrink-0 text-right font-semibold tabular-nums">{num(item.cost)}<span className="sr-only"> {name}</span></span>
                      <Switch checked={item.enabled} disabled={ro || (!!item.tts && !item.enabled && voiceTaken(item))} ariaLabel={`${item.name} in the store`} onCheckedChange={(enabled) => put({ ...item, enabled })} />
                    </SortableListItemContent>
                  </SortableListItem>
                ))}
              </SortableListGroup>
            )}
          </SortableList>
        )}
        <p className="text-sm text-muted-foreground">
          <A href="/app/tts" className="font-semibold underline underline-offset-4">Text to speech</A> rewards play automatically. Other purchases wait under <A href="/app/activity?tab=rewards" className="font-semibold underline underline-offset-4">Activity</A>{view.pending ? `, where ${num(view.pending)} ${view.pending === 1 ? 'is' : 'are'} waiting now` : ''}.
        </p>
      </Section>
      {editing && (
        <RewardPanel voiceTaken={voiceTaken(current || editing)} key={editing.id} item={editing} isNew={!current} name={name} ro={ro} onClose={() => setEditing(null)}
          onSave={(it) => { put(current ? { ...it, id: current.id } : it); setEditing(null); }}
          onDelete={current ? () => remove(current) : undefined} />
      )}
    </div>
  );
}

function RewardPanel({ voiceTaken, item, isNew, name, ro, onSave, onClose, onDelete }: {
  voiceTaken: boolean; item: StoreItem; isNew: boolean; name: string; ro: boolean; onSave: (i: StoreItem) => void; onClose: () => void; onDelete?: () => void;
}) {
  const [d, setD] = useState(item);
  const set = (p: Partial<StoreItem>) => setD((x) => ({ ...x, ...p }));
  const changed = isNew || JSON.stringify(d) !== JSON.stringify(item);
  const conflict = voiceTaken && d.tts && d.enabled;
  const ready = d.name.trim() !== '' && !conflict;
  const waits = WAITS.includes(d.cooldown) ? WAITS : [...WAITS, d.cooldown].sort((a, b) => a - b);
  const submit = () => ready && onSave({ ...d, name: d.name.trim(), description: d.description.trim() });
  return (
    <Panel open title={isNew ? 'New reward' : item.name} onClose={onClose}
      footer={<>
        {onDelete && !ro && <DeleteButton showLabel labels={{ delete: 'Delete', confirm: `Delete ${item.name}?` }} onDelete={onDelete} />}
        <Button variant="ghost" className="ml-auto min-h-11" onClick={onClose}>Cancel</Button>
        <Button variant="primary" className="min-h-11" disabled={ro || !ready || !changed} onClick={submit}>{isNew ? 'Add reward' : 'Save'}</Button>
      </>}>
      <Input label="Name" value={d.name} maxLength={40} placeholder="Hydrate" disabled={ro} onChange={(name) => set({ name })} classNames={{ input: 'min-h-11' }} />
      <Input label="What viewers get" value={d.description} maxLength={200} placeholder="I take a drink of water on stream" disabled={ro} onChange={(description) => set({ description })} classNames={{ input: 'min-h-11' }} />
      <Settings>
        <Setting title="Cost" desc={`In ${name}.`}>
          <NumberBox label="Cost" value={d.cost} min={1} max={10_000_000} disabled={ro} onCommit={(cost) => set({ cost })} />
        </Setting>
        <Setting title="Each viewer waits">
          <Choice<number> label="Each viewer waits" value={d.cooldown} disabled={ro} className="w-40" onChange={(cooldown) => set({ cooldown })}
            options={waits.map((m) => ({ value: m, label: wait(m) }))} />
        </Setting>
        <Setting title="How many">
          <Choice<'any' | 'some'> label="How many" className="w-36" value={d.stock === null ? 'any' : 'some'} disabled={ro}
            onChange={(x) => set({ stock: x === 'any' ? null : item.stock ?? 10 })} options={[{ value: 'any', label: 'Unlimited' }, { value: 'some', label: 'Limited' }]} />
          {d.stock !== null && <NumberBox label="How many are left" value={d.stock} max={1_000_000} disabled={ro} onCommit={(stock) => set({ stock })} />}
        </Setting>
        <ToggleSetting title="Read messages aloud" desc="Viewers use !tts in chat. Only one active reward can use this command. Check the audio source under Text to speech." on={!!d.tts} disabled={ro} onChange={tts => set({ tts, input: tts || item.input })} />
        {!d.tts && <ToggleSetting title="Viewer adds a message" desc="Such as a song name." on={d.input} disabled={ro} onChange={(input) => set({ input })} />}
        <ToggleSetting title="Shown in the store" on={d.enabled} disabled={ro} onChange={(enabled) => set({ enabled })} />
      </Settings>
      {conflict && <Notice>Another reward uses !tts. Turn it off before enabling this one.</Notice>}
      <p className="text-sm leading-6 text-muted-foreground">
        Viewers type <code className="rounded-lg bg-muted px-2 py-1 font-mono text-foreground">{d.tts ? '!tts' : '!redeem ' + (d.name.trim() || 'Hydrate')}{d.input ? ' their message' : ''}</code> and pay {num(d.cost)} {name}
        {d.stock !== null ? `, while ${num(d.stock)} ${d.stock === 1 ? 'is' : 'are'} left` : ''}{d.cooldown ? `, once every ${wait(d.cooldown)} each` : ''}.
      </p>
    </Panel>
  );
}

/* ------------------------------------------------------------- Earning */

type Rule = 'watch' | 'active' | 'follow' | 'sub' | 'gift' | 'cheer';

function Earning({ l }: { l: Loyalty }) {
  const { view: platforms } = useView<PlatformView[]>('platforms');
  const active = platforms?.filter(p => p.account && p.enabled && !p.account.needsRelink);
  const usesTwitch = active?.some(p => p.platform === 'twitch');
  const chats = active?.map(p => p.platform);
  const follows = active?.filter(p => p.capabilities.follows).map(p => PLATFORM[p.platform]);
  const currencies = active?.filter(p => p.capabilities.tips).map(p => ({kick: 'Kicks', twitch: 'Bits', youtube: 'Jewels'})[p.platform]);
  const chatWatch = chats?.filter(p => p === 'kick' || p === 'youtube').map(p => PLATFORM[p]);
  const { can, channel } = useChannel();
  const { view, s, set } = l;
  const [nameText, setNameText] = useState(s.name);
  const ro = !can.edit;
  const every = view.everyMinutes === 1 ? 'every minute' : `every ${view.everyMinutes} minutes`;
  const rules: { key: Rule; title: string; desc: string }[] = [
    { key: 'watch', title: 'Watching', desc: `For each viewer in chat, ${every} you’re live on any platform.` },
    { key: 'active', title: 'Chatting bonus', desc: `Extra for viewers who chatted, ${every}.` },
    ...(follows?.length ? [{ key: 'follow' as const, title: 'Following', desc: `Once per viewer on ${follows.join(' and ')}.` }] : []),
    { key: 'sub', title: 'Subscriptions and memberships', desc: 'For a new subscription, renewal, membership or member milestone.' },
    { key: 'gift', title: 'Gift subscriptions and memberships', desc: 'For each one gifted.' },
    { key: 'cheer', title: 'Virtual gifts', desc: currencies?.length ? `For every 100 ${new Intl.ListFormat('en', { type: 'disjunction' }).format(currencies)}.` : 'For every 100 units in a gift.' },
  ];
  const commitName = () => {
    const n = nameText.trim().slice(0, 20);
    if (!n) { setNameText(s.name); return; }
    if (n !== s.name) set({ ...s, name: n });
  };
  const cmd = (s.name || 'points').toLowerCase().replace(/ /g, '');
  return (
    <div className="flex flex-col gap-8">
      {usesTwitch && s.enabled && view.permission !== 'ok' && (
        <Card size="compact" className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
          <p className="max-w-[60ch] text-sm leading-6">
            {can.own ? 'On Twitch, only viewers who chat earn for watching right now. Let moomu see who’s in your Twitch chat so people who only watch earn too.' : `On Twitch, only viewers who chat earn for watching until ${channel.name} allows the chat list.`}
          </p>
          {can.own && <ButtonLink href={ALLOW} variant="secondary" className="min-h-11 shrink-0"><Mark brand="twitch" className="size-5" />Allow on Twitch</ButtonLink>}
        </Card>
      )}
      <Section title="How viewers earn">
        <ChatScope platforms={chats}>Earn points on</ChatScope>
        <Settings>
          <Setting title="Points" desc={!s.enabled ? 'Off. Nobody earns until you turn them on.' : view.live ? `On, and paying ${num(view.viewers)} viewers now.` : 'On. Paid while you’re live.'}>
            <Switch checked={s.enabled} disabled={ro} ariaLabel="Points" onCheckedChange={(enabled) => set({ ...s, enabled })} />
          </Setting>
          <Setting title="What they’re called" desc={`Viewers check theirs with !${cmd}.`}>
            <Input aria-label="What points are called" value={nameText} maxLength={20} placeholder="points" disabled={ro}
              onChange={setNameText} onBlur={commitName} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
              className="w-44" classNames={{ input: 'min-h-11' }} />
          </Setting>
          {rules.map((r) => (
            <Setting key={r.key} title={r.title} desc={r.desc}>
              <NumberBox label={r.title} value={s[r.key]} max={100_000} disabled={ro} onCommit={(n) => set({ ...s, [r.key]: n })} />
            </Setting>
          ))}
          <ToggleSetting title="Viewers can give points" desc="With !give @name 100." on={s.give} disabled={ro} onChange={(give) => set({ ...s, give })} />
        </Settings>
        <p className="max-w-[72ch] text-sm leading-6 text-muted-foreground">
          {!!chatWatch?.length && <>On <WithMarks text={chatWatch.join(' and ')} />, viewers count as watching for 30 minutes after they last chat. </>}
          You and your bot never earn. Viewers see the top five with !top, and moderators add or take away with !addpoints @name 100.
        </p>
      </Section>
    </div>
  );
}
