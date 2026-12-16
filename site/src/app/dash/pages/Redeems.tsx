// /app/redeems: channel point rewards moomu makes on Twitch and Kick, with
// text to speech built in. The page saves as you go; the server
// (workers/edge/src/redeems.rs) makes, changes or removes each reward on the
// platforms and keeps their ids, so their state is read from the view.
//
// Redemptions show on an overlay of their own (the alert link plus
// `&widget=redeems`), one at a time, apart from the alerts.
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Pause, Play, Plus, Volume2 } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { ColorPicker, ColorPickerArea, ColorPickerContent, ColorPickerHexInput, ColorPickerHue, ColorPickerTrigger } from '@/components/motion/color-picker';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { BRANDS, Mark, Named, type Brand } from '@/app/brand/platforms';
import { go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, NumberBox, num, BrowserLink, SaveState, Setting, Settings, Slide, ToggleSetting, useAutosave, useView } from '../kit';
import { type AlertQueue, useLive } from '../live';
import { Loading, Page, Section } from '../page';
import { Panel } from '../commands/parts';
import { MediaPick, useMedia } from '../overlays/Media';
import { REDEEMS } from '../overlays/model';
import { Stage, type StageHandle } from '../overlays/Stage';
import { ChipList } from './Moderation';

/* --------------------------------------------------------------- Types */

interface OnPlatform { id: string; error: string }
interface PointRedeem {
  id: string;
  kind: 'tts' | 'plain';
  title: string;
  prompt: string;
  cost: number;
  enabled: boolean;
  input: boolean;
  /** Seconds before anyone can redeem it again. */
  cooldown: number;
  twitch: boolean;
  kick: boolean;
  onTwitch: OnPlatform;
  onKick: OnPlatform;
  icon: string;
  iconOnly: boolean;
}
const spokenEvents = [
  ['bits', 'Twitch Bits', 'Cheer messages'],
  ['kicks', 'Kick Kicks', 'Messages sent with Kicks'],
  ['youtubeSupers', 'YouTube Supers', 'Super Chats and Super Stickers'],
  ['youtubeGifts', 'YouTube gifts', 'Gifts purchased with Jewels'],
  ['subscriptions', 'Subscriptions and memberships', 'New subs, renewals and member milestones'],
  ['giftSubs', 'Gift subscriptions and memberships', 'One announcement per gift batch'],
  ['charity', 'Twitch charity donations', 'Donations to charity campaigns'],
] as const;
type SpokenSource = typeof spokenEvents[number][0];
interface TtsRules extends Partial<Record<SpokenSource, boolean>> { maxChars: number; words: string[]; wordMode: 'remove' | 'skip'; readName: boolean; volume: number; delayMs: number; alertSound: boolean }
interface RedeemOverlay { enabled: boolean; sound: string | null; volume: number; durationMs: number; showCost: boolean; accent: string }
interface RedeemSettings { redeems: PointRedeem[]; tts: TtsRules; overlay: RedeemOverlay }
interface RedeemIcon { id: string; name: string; svg: string }
interface RedeemsView {
  brianReady?: boolean;
  settings: RedeemSettings;
  icons: RedeemIcon[];
  twitch: { linked: boolean; permission: 'ok' | 'missing' | 'expired' };
  kick: { linked: boolean; allowed: boolean };
  youtubeLinked: boolean;
}

const TABS = [
  { id: 'rewards', label: 'Rewards' },
  { id: 'overlay', label: 'Overlay' },
  { id: 'speech', label: 'Text to speech' },
  { id: 'platforms', label: 'Platforms' },
] as const;
type Tab = (typeof TABS)[number]['id'];

/** Twitch's own cooldown steps, in seconds. */
const COOLDOWNS = [0, 10, 30, 60, 120, 300, 600, 1800, 3600];
const MAX_REDEEMS = 50;
const ALLOW_TWITCH = '/auth/twitch/start?scopes=redeems&next=/app/redeems?tab=platforms';
const NATIVE = ['kick', 'twitch'] as const;
const nativeMenus = (view: RedeemsView) => NATIVE.filter(platform => view[platform].linked);
const allowed = (view: RedeemsView, platform: typeof NATIVE[number]) =>
  platform === 'kick' ? view.kick.allowed : view.twitch.permission === 'ok';

function cooldown(s: number) {
  if (s === 0) return 'No cooldown';
  if (s % 3600 === 0) return s === 3600 ? '1 hour' : `${s / 3600} hours`;
  if (s % 60 === 0) return s === 60 ? '1 minute' : `${s / 60} minutes`;
  return `${s} seconds`;
}

/** Ids are the page's to make: letters and digits, which the server keeps. */
const newId = () => `r${Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('')}`;
const blank = (view: RedeemsView): PointRedeem => ({
  id: newId(), kind: 'plain', title: '', prompt: '', cost: 100, enabled: true, input: false, cooldown: 0,
  twitch: view.twitch.linked, kick: view.kick.linked,
  onTwitch: { id: '', error: '' }, onKick: { id: '', error: '' }, icon: '', iconOnly: false,
});
const STARTERS: [string, number, string][] = [['Hydrate', 100, 'drop'], ['Stretch', 300, 'gem'], ['Pick the next song', 1000, 'note']];

/** The icon a redeem shows when it hasn't picked one. */
const iconOf = (r: PointRedeem) => r.icon || (r.kind === 'tts' ? 'mic' : 'gem');

/** One of the overlay's icons, drawn the way the overlay draws it. */
function Glyph({ svg, className }: { svg: string; className?: string }) {
  // The outlines come from moomu itself (moomu_core::redeems::ICONS).
  return <svg className={cn('size-5', className)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** Where a redeem stands on the platforms, read from what the server saved. */
function where(r: PointRedeem, view: RedeemsView): { text: string; bad: boolean } {
  const saved = view.settings.redeems.find((x) => x.id === r.id);
  if (!saved) return { text: 'Saving', bad: false };
  const errs = nativeMenus(view).map(p => p === 'kick' ? saved.onKick.error : saved.onTwitch.error).filter(Boolean);
  if (errs.length) return { text: errs.join(' '), bad: true };
  if (!r.enabled) return { text: 'Off, so viewers don’t see it', bad: false };
  const on = [
    r.kick && view.kick.linked && saved.onKick.id ? 'Kick' : '',
    r.twitch && view.twitch.linked && saved.onTwitch.id ? 'Twitch' : '',
  ].filter(Boolean);
  return on.length ? { text: `On ${on.join(' and ')}`, bad: false } : { text: 'No active reward menu', bad: false };
}

const pick = (v: RedeemsView) => v.settings;

/* ---------------------------------------------------------------- Page */

export function Redeems() {
  const path = usePath();
  const query = useQuery();
  const showToast = useToast();
  const asked = query.get('tab') ?? '';
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : 'rewards';
  const v = useView<RedeemsView>('redeems', tab === 'speech' ? 65000 : undefined);
  const onSaved = useCallback((r: RedeemsView) => v.set(r), [v.set]); // eslint-disable-line react-hooks/exhaustive-deps
  const store = useAutosave('redeems', v.view, pick, onSaved, 500);

  // Back from Kick after allowing rewards.
  useEffect(() => {
    if (query.get('link') !== 'done' || query.get('platform') !== 'kick') return;
    showToast({ title: 'Kick rewards allowed', status: 'success' });
    go(`${path}?tab=platforms`, { replace: true });
  }, [query, path, showToast]);

  return (
    <Page title="Platform rewards" lead="Choose how viewers spend points in chat and in their channel’s reward menu." actions={<SaveState state={store.state} />}>
      <Tabs value={tab} onValueChange={(t) => go(t === 'rewards' ? path : `${path}?tab=${t}`, { replace: true })} variant="underline" className="page-tabs">
        <TabsList aria-label="Part of point redeems">
          {TABS.map((t) => <TabsTrigger key={t.id} value={t.id} className="min-h-11 shrink-0 px-4">{t.label}</TabsTrigger>)}
        </TabsList>
      </Tabs>
      <Loading data={v.view && store.draft ? { view: v.view, s: store.draft } : undefined} error={v.error} retry={v.reload}>
        {({ view, s }) => {
          const set = store.setDraft as (s: RedeemSettings) => void;
          if (tab === 'overlay') return <Overlay view={view} s={s} set={set} />;
          if (tab === 'speech') return <Speech s={s} set={set} brianReady={view.brianReady} />;
          if (tab === 'platforms') return <Platforms view={view} />;
          return <Rewards view={view} s={s} set={set} />;
        }}
      </Loading>
    </Page>
  );
}

/* ------------------------------------------------------------- Rewards */

function Rewards({ view, s, set }: { view: RedeemsView; s: RedeemSettings; set: (s: RedeemSettings) => void }) {
  const { can } = useChannel();
  const showToast = useToast();
  const [editing, setEditing] = useState<PointRedeem | null>(null);
  const [filter, setFilter] = useState('');
  const ro = !can.edit;
  const tts = s.redeems.find((r) => r.kind === 'tts');
  // Text to speech first, then the rest in the order they were made.
  const list = [...(tts ? [tts] : []), ...s.redeems.filter((r) => r.kind !== 'tts')];
  const shown = list.filter((r) => r.title.toLowerCase().includes(filter.trim().toLowerCase()));
  const known = (r: PointRedeem) => s.redeems.some((x) => x.id === r.id);
  const svg = (r: PointRedeem) => view.icons.find((i) => i.id === iconOf(r))?.svg ?? '';
  const menus = nativeMenus(view);
  const chats = [...menus, ...(view.youtubeLinked ? ['youtube'] as const : [])];
  const permissions = menus.filter(p => !allowed(view, p));

  const put = (r: PointRedeem) => set({ ...s, redeems: known(r) ? s.redeems.map((x) => (x.id === r.id ? r : x)) : [...s.redeems, r] });
  const remove = (r: PointRedeem) => {
    const before = s;
    set({ ...s, redeems: s.redeems.filter((x) => x.id !== r.id) });
    setEditing(null);
    showToast({ title: `${r.title} removed`, description: 'Removed from linked reward menus.', status: 'success', action: { label: 'Undo', onClick: () => set(before) } });
  };

  return (
    <div className="flex flex-col gap-8">
      <Section title="Chat rewards"
        actions={<ButtonLink href="/app/points" variant={menus.length ? 'secondary' : 'primary'} className="min-h-11">Open loyalty store</ButtonLink>}>
        {chats.length > 0 ? <>
          <p className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium">
            {chats.map(p => <Named key={p} brand={p} />)}
          </p>
          <p className="max-w-[68ch] text-sm leading-6 text-muted-foreground">
            With the store and bot on, viewers use <code>!store</code> to browse and <code>!redeem</code> to spend points. Linked accounts share one Moomu balance on this channel.
            {view.youtubeLinked && ' Set up YouTube rewards here in the loyalty store.'}
          </p>
        </> : <p className="text-sm leading-6 text-muted-foreground">
          {can.own ? <a className="font-medium text-brand-ink" href="/app/platforms">Connect a streaming account</a> : 'Ask the owner to connect a streaming account'} to accept redemptions in chat.
        </p>}
      </Section>
      {(menus.length > 0 || list.length > 1 || tts?.enabled) && <Section title="Channel point rewards"
        actions={<>
          {list.length > 6 && <Input aria-label="Find a reward" placeholder="Find a reward" value={filter} onChange={setFilter} className="w-48" classNames={{ input: 'min-h-11' }} />}
          {menus.length > 0 && !ro && <Button variant="primary" className="min-h-11" disabled={s.redeems.length >= MAX_REDEEMS} onClick={() => setEditing(blank(view))}><Plus className="size-4" aria-hidden />New reward</Button>}
        </>}>
        {menus.length > 0 ? <p className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm font-medium">
          {menus.map(p => <Named key={p} brand={p} />)}
        </p> : <Notice>These saved rewards have no connected channel point menu.</Notice>}
        {permissions.length > 0 && <Notice>
          {permissions.map(p => BRANDS[p].name).join(' and ')} {permissions.length === 1 ? 'needs' : 'need'} permission to sync rewards.{' '}
          <a className="font-medium text-brand-ink" href="/app/redeems?tab=platforms">Review permissions</a>
        </Notice>}
        <ul className="flex flex-col gap-2">
          {shown.map((r) => {
            const w = where(r, view);
            const kind = r.kind === 'tts' ? 'Reads the message aloud' : r.iconOnly ? 'Icon only on stream' : r.input ? 'Viewer adds a message' : '';
            return (
              <li key={r.id} className="flex items-center gap-4 rounded-3xl bg-card p-2 pr-4">
                <span className={cn('grid size-11 shrink-0 place-items-center rounded-2xl', r.enabled ? 'bg-blue text-white' : 'bg-muted text-muted-foreground')}>
                  <Glyph svg={svg(r)} />
                </span>
                <button type="button" onClick={() => setEditing(r)}
                  className={cn('flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center rounded-xl text-left focus-visible:outline-2 focus-visible:outline-ring', !r.enabled && 'opacity-60')}>
                  <span className="w-full truncate font-semibold">{r.title}</span>
                  <span className={cn('w-full truncate text-sm', w.bad ? 'text-danger' : 'text-muted-foreground')}>
                    {w.bad ? w.text : [kind, w.text, r.cooldown ? `${cooldown(r.cooldown)} between` : ''].filter(Boolean).join(' · ')}
                  </span>
                </button>
                <span className="shrink-0 text-right font-semibold tabular-nums">{num(r.cost)}<span className="sr-only"> points</span></span>
                <Switch checked={r.enabled} disabled={ro || (!menus.length && !r.enabled)} ariaLabel={`${r.title} on`}
                  onCheckedChange={(enabled) => enabled && !menus.some(p => r[p]) ? setEditing({ ...r, enabled }) : put({ ...r, enabled })} />
              </li>
            );
          })}
        </ul>
        {list.length > 0 && filter && shown.length === 0 && <p className="text-sm text-muted-foreground">No reward is called that.</p>}
        {!ro && menus.length > 0 && list.length <= 1 && (
          <div className="flex flex-col gap-4 rounded-3xl bg-card p-6">
            <div>
              <h3 className="font-semibold">Add a first reward</h3>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">Start from one of these, then check the name and cost.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {STARTERS.map(([title, cost, icon]) => (
                <button key={title} type="button" disabled={ro} onClick={() => setEditing({ ...blank(view), title, cost, icon })}
                  className="flex min-h-11 items-center gap-2 rounded-full bg-muted px-4 text-sm transition-colors hover:bg-foreground hover:text-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  <span className="font-semibold">{title}</span><span className="tabular-nums opacity-70">{num(cost)}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <p className="max-w-[72ch] text-sm leading-6 text-muted-foreground">
          These rewards use each platform’s own points, separate from Moomu loyalty points. Redemptions appear in Activity and on the rewards overlay.
        </p>
      </Section>}
      {editing && (
        <RedeemPanel key={editing.id} redeem={editing} isNew={!known(editing)} view={view} ro={ro} canTry={s.overlay.enabled}
          onClose={() => setEditing(null)}
          onSave={(r) => { put(r); setEditing(null); showToast({ title: known(r) ? `${r.title} saved` : `${r.title} added`, status: 'success' }); }}
          onDelete={known(editing) && editing.kind !== 'tts' ? () => remove(editing) : undefined} />
      )}
    </div>
  );
}

function RedeemPanel({ redeem, isNew, view, ro, canTry, onSave, onClose, onDelete }: {
  redeem: PointRedeem; isNew: boolean; view: RedeemsView; ro: boolean; canTry: boolean; onSave: (r: PointRedeem) => void; onClose: () => void; onDelete?: () => void;
}) {
  const { api } = useChannel();
  const { icons } = view;
  const menus = nativeMenus(view);
  const showToast = useToast();
  const [d, setD] = useState(redeem);
  const [trying, setTrying] = useState(false);
  const set = (p: Partial<PointRedeem>) => setD((x) => ({ ...x, ...p }));
  const tts = redeem.kind === 'tts';
  const changed = isNew || JSON.stringify(d) !== JSON.stringify(redeem);
  const needsMenu = d.enabled && !menus.some(p => d[p]);
  const ready = d.title.trim() !== '' && !needsMenu;
  const submit = () => ready && onSave({ ...d, title: d.title.trim().replace(/\s+/g, ' '), prompt: d.prompt.trim() });
  const tryIt = async () => {
    setTrying(true);
    try {
      await api.post('redeems/test', { message: redeem.input ? 'Hollow Knight please' : '', redeem: redeem.id });
      showToast({ title: 'Showing on your redeems overlay', status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t show', description: (x as Error).message, status: 'error' });
    } finally {
      setTrying(false);
    }
  };
  return (
    <Panel open title={isNew ? 'New reward' : redeem.title} onClose={onClose}
      footer={<>
        {onDelete && !ro && <DeleteButton showLabel labels={{ delete: 'Delete', confirm: `Delete ${redeem.title}?` }} onDelete={onDelete} />}
        {!isNew && !tts && !ro && (
          <Button variant="ghost" className="min-h-11" disabled={!canTry || changed || trying} onClick={() => void tryIt()}>
            {trying ? 'Sending' : 'Try on stream'}
          </Button>
        )}
        <Button variant="ghost" className="ml-auto min-h-11" onClick={onClose}>Cancel</Button>
        <Button variant="primary" className="min-h-11" disabled={ro || !ready || !changed} onClick={submit}>{isNew ? 'Add reward' : 'Save'}</Button>
      </>}>
      {tts && <p className="text-sm leading-6 text-muted-foreground">Viewers type a message when they redeem this, and moomu reads it aloud. How it reads is under Text to speech.</p>}
      <Input label="Name" value={d.title} maxLength={45} placeholder="Hydrate" disabled={ro} onChange={(title) => set({ title })} classNames={{ input: 'min-h-11' }} />
      <Input label="Description" value={d.prompt} maxLength={200} placeholder={tts ? 'Type a message and I read it aloud' : 'I take a drink of water on stream'} disabled={ro} onChange={(prompt) => set({ prompt })} classNames={{ input: 'min-h-11' }} />
      <Settings>
        <Setting title="Cost" desc="In channel points.">
          <NumberBox label="Cost" value={d.cost} min={1} max={1_000_000} disabled={ro} onCommit={(cost) => set({ cost })} />
        </Setting>
        <Setting title="Cooldown" desc="Before anyone can redeem it again.">
          <Choice<number> label="Cooldown" value={d.cooldown} disabled={ro} className="w-40" onChange={(c) => set({ cooldown: c })}
            options={(COOLDOWNS.includes(d.cooldown) ? COOLDOWNS : [...COOLDOWNS, d.cooldown].sort((a, b) => a - b)).map((c) => ({ value: c, label: cooldown(c) }))} />
        </Setting>
        {!tts && <ToggleSetting title="Viewer adds a message" desc="Such as a song name." on={d.input} disabled={ro} onChange={(input) => set({ input })} />}
        {!tts && <ToggleSetting title="Show only the icon" desc="On stream: the icon, who redeemed it and the reward. Good for Hydrate or Stretch." on={d.iconOnly} disabled={ro} onChange={(iconOnly) => set({ iconOnly })} />}
        {menus.map(p => (
          <Setting key={p} title={<Named brand={p} />} desc={allowed(view, p) ? 'Channel point menu' : 'Needs permission under Platforms'}>
            <Switch checked={d[p]} disabled={ro} ariaLabel={`On ${BRANDS[p].name}`} onCheckedChange={on => set({ [p]: on })} />
          </Setting>
        ))}
        {view.youtubeLinked && <Setting title={<Named brand="youtube" />} desc="Chat rewards are managed separately in the loyalty store." />}
        <ToggleSetting title="Visible to viewers" desc={needsMenu ? 'Select a connected reward menu or turn visibility off.' : undefined}
          on={d.enabled} disabled={ro || (!menus.length && !d.enabled)} onChange={(enabled) => set({ enabled })} />
      </Settings>
      {icons.length > 0 && (
        <div className="flex flex-col gap-2">
          <span id="redeem-icon" className="text-sm font-semibold">Icon on stream</span>
          <div role="radiogroup" aria-labelledby="redeem-icon" className="flex flex-wrap gap-2">
            {icons.map((i) => {
              const on = i.id === iconOf(d);
              return (
                <button key={i.id} type="button" role="radio" aria-checked={on} aria-label={i.name} title={i.name} disabled={ro} onClick={() => set({ icon: i.id })}
                  className={cn('grid size-11 place-items-center rounded-2xl transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    on ? 'bg-blue text-white' : 'bg-muted hover:bg-foreground hover:text-background')}>
                  <Glyph svg={i.svg} />
                </button>
              );
            })}
          </div>
        </div>
      )}
      {!isNew && !tts && !canTry && !ro && <p className="text-sm text-muted-foreground">Turn on Show on stream under Overlay to try it there.</p>}
    </Panel>
  );
}

/* ------------------------------------------------------------- Overlay */

const SAMPLE_TTS = 'that clutch was unreal, how did you even pull that off in ranked';

function Overlay({ view, s, set }: { view: RedeemsView; s: RedeemSettings; set: (s: RedeemSettings) => void }) {
  const { can } = useChannel();
  const { queue, setQueue } = useLive();
  const media = useMedia();
  const stage = useRef<StageHandle>(null);
  const timer = useRef<number | undefined>(undefined);
  const o = s.overlay;
  const ro = !can.edit;
  const put = (p: Partial<RedeemOverlay>) => set({ ...s, overlay: { ...o, ...p } });
  const tts = s.redeems.find((r) => r.kind === 'tts');
  const plain = s.redeems.find((r) => r.kind !== 'tts');
  const latest = useRef({ o, tts, plain, view });
  latest.current = { o, tts, plain, view };

  const play = useCallback((speak: boolean) => {
    const { o: ov, tts: t, plain: p, view: current } = latest.current;
    const { icons } = current;
    const r = speak ? t : p;
    const menus = nativeMenus(current).filter(platform => !r || r[platform]);
    const icon = r ? iconOf(r) : 'gem';
    const message = speak ? SAMPLE_TTS : r?.input && !r.iconOnly ? 'Hollow Knight please' : undefined;
    const reading = speak ? SAMPLE_TTS.length * 65 : 0;
    const id = stage.current?.play('redemption', {
      name: 'Willow', reward: r?.title || 'Hydrate', cost: ov.showCost && r ? num(r.cost) : undefined,
      platform: menus.length === 1 ? menus[0] : 'moomu', message,
      icon, iconSvg: icons.find((i) => i.id === icon)?.svg ?? '', iconOnly: !!r?.iconOnly, accent: ov.accent,
      durationMs: Math.min(30_000, speak ? Math.max(ov.durationMs, reading + 1900) : Math.max(ov.durationMs, (message?.length ?? 0) * 65 + 2000)),
      volume: ov.volume, tts: speak ? 'preview' : undefined, ttsDelayMs: 0, ttsMs: reading, ttsLead: 0,
    });
    window.clearTimeout(timer.current);
    if (speak && id !== undefined) timer.current = window.setTimeout(() => stage.current?.post({ type: 'speaking', id }), 900);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const open = queue?.redeemOverlaysConnected;
  return (
    <div className="flex flex-col gap-8">
      {queue && (queue.muted || queue.paused) && <Held queue={queue} setQueue={setQueue} />}
      <section aria-label="Preview" className="flex flex-col gap-4">
        <Stage ref={stage} code={REDEEMS} values={{}} title="Redeems overlay preview" onLoaded={() => play(true)} />
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" className="min-h-11" onClick={() => play(true)}><Play className="size-4" aria-hidden />Text to speech</Button>
          <Button variant="secondary" className="min-h-11" onClick={() => play(false)}><Play className="size-4" aria-hidden />{plain ? plain.title : 'A redeem'}</Button>
        </div>
      </section>
      <BrowserLink widget="redeems" title="Add the redeems overlay to OBS or Meld Studio" open={open === 0}
        steps={<li>Put it above your game. It stays empty until someone redeems.</li>} />
      <Section title="On stream" lead={open === undefined ? undefined : open === 0 ? 'Waiting for the overlay to connect.' : `Connected ${open === 1 ? 'in one place' : `in ${open} places`}.`}>
        <Settings>
          <ToggleSetting title="Show on stream" desc={o.enabled ? 'Every redemption shows, and text to speech is read aloud.' : 'Off. Nothing shows, and viewers who redeem text to speech get their points back.'}
            on={o.enabled} disabled={ro} onChange={(enabled) => put({ enabled })} />
          <Setting title="Colour" desc="The icon tile, and the words as they’re read.">
            <ColorPicker value={o.accent} onValueChange={(c) => put({ accent: c.toLowerCase() })}>
              <ColorPickerTrigger className="min-h-11" aria-label="Redeems colour" disabled={ro} />
              <ColorPickerContent>
                <ColorPickerArea label="Redeems colour: shade" />
                <ColorPickerHue label="Redeems colour: hue" />
                <ColorPickerHexInput aria-label="Redeems colour: hex" />
              </ColorPickerContent>
            </ColorPicker>
          </Setting>
          <ToggleSetting title="Show what it cost" on={o.showCost} disabled={ro} onChange={(showCost) => put({ showCost })} />
          <Setting title="Time on screen" desc="For a redemption with no message. Messages stay up while they’re read, up to 30 seconds.">
            <Slide label="Time on screen" value={Math.round(o.durationMs / 1000)} min={3} max={15} unit=" s" disabled={ro} onCommit={(n) => put({ durationMs: n * 1000 })} />
          </Setting>
        </Settings>
        <div className="flex flex-col gap-4 rounded-3xl bg-card p-4 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <MediaPick media={media} kind="sound" label="Sound as each one shows" value={o.sound ?? undefined} onChange={(id) => put({ sound: id ?? null })} />
          </div>
          {o.sound && <Slide label="Sound volume" value={o.volume} min={0} max={100} step={5} unit="%" disabled={ro} onCommit={(volume) => put({ volume })} />}
        </div>
        <p className="max-w-[72ch] text-sm leading-6 text-muted-foreground">
          Redemptions take turns and never cover your alerts. Ones still waiting after 15 minutes are dropped. Keep the link to yourself: anyone with it can see your redemptions.
        </p>
      </Section>
    </div>
  );
}

/** Muted or paused alerts hold redemptions too. */
function Held({ queue, setQueue }: { queue: AlertQueue; setQueue: (q: AlertQueue) => void }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const what = queue.muted ? 'unmute' : 'resume';
  const go = async () => {
    try {
      setQueue(await api.post<AlertQueue>(`alerts/${what}`));
      showToast({ title: what === 'unmute' ? 'Alert sounds are back on' : 'Alerts are playing again', status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    }
  };
  return (
    <div className="flex flex-col items-start gap-4 rounded-3xl bg-mist p-6 text-brand-ink dark:bg-card dark:text-foreground sm:flex-row sm:items-center sm:justify-between">
      <p className="max-w-[60ch] text-sm leading-6">
        {queue.muted ? 'Alerts are muted, so redemptions show with no sound and text to speech stays silent.' : 'Alerts are paused, so redemptions wait in line until you resume.'}
      </p>
      {can.moderate && (
        <Button variant="secondary" className="min-h-11 shrink-0" onClick={() => void go()}>
          {queue.muted ? <Volume2 className="size-4" aria-hidden /> : <Pause className="size-4" aria-hidden />}{queue.muted ? 'Unmute' : 'Resume'}
        </Button>
      )}
    </div>
  );
}

/* -------------------------------------------------------------- Speech */

/** A voice the dashboard plays itself. One at a time. */
let voice: HTMLAudioElement | null = null;
function playHere(key: string, id: string, volume: number) {
  voice?.pause();
  voice = new Audio(`/tts/${key}/${encodeURIComponent(id)}`);
  voice.volume = Math.min(1, Math.max(0, volume / 100));
  return voice.play();
}

const cleanWord = (raw: string) => {
  const w = raw.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return w ? { value: w.slice(0, 50) } : { error: 'Letters and numbers only.' };
};

function Speech({ s, set, brianReady }: { s: RedeemSettings; set: (s: RedeemSettings) => void; brianReady?: boolean }) {
  const { api, can, channel } = useChannel();
  const t = s.tts;
  const o = s.overlay;
  const ro = !can.edit;
  const put = (p: Partial<TtsRules>) => set({ ...s, tts: { ...t, ...p } });
  const [sample, setSample] = useState('');
  const [heard, setHeard] = useState<{ text: string; note?: string; ok: boolean } | null>(null);
  const [trying, setTrying] = useState(false);
  useEffect(() => () => { voice?.pause(); }, []);

  const hear = async () => {
    const m = sample.trim();
    if (!m) return;
    setTrying(true);
    try {
      const r = await api.post<{ text: string; tts?: string; overlays?: number; muted?: boolean }>('redeems/test', { message: m });
      const silent = !r.overlays || r.muted;
      let note = r.muted ? 'Alerts are muted, so your overlay showed it silently. It played here instead.'
        : !r.overlays ? 'Your redeems overlay isn’t connected, so it played here.'
          : `Playing on your redeems overlay${r.overlays > 1 ? `, open in ${r.overlays} places` : ''}.`;
      if (silent && r.tts) {
        try { await playHere(channel.key, r.tts, t.volume); } catch { note = 'Your browser blocked the sound here. Press Play again.'; }
      }
      setHeard({ text: r.text, note, ok: true });
    } catch (x) {
      setHeard({ text: (x as Error).message, ok: false });
    } finally {
      setTrying(false);
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-4 rounded-3xl bg-mist p-6 text-brand-ink dark:bg-card dark:text-foreground">
        <div>
          <h2 className="text-lg font-semibold">Brian</h2>
          <p className="mt-1 max-w-[60ch] text-sm leading-6 opacity-80">{brianReady === false ? 'Brian is temporarily unavailable. Speech is paused until he reconnects.' : 'Play a filtered message on your Redeems overlay. Anyone watching your stream can hear it.'}</p>
        </div>
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); void hear(); }}>
          <Input aria-label="A message to hear" value={sample} maxLength={500} placeholder="hello chat, check out my site example.com"
            onChange={(x) => { setSample(x); setHeard(null); }} className="min-w-0 flex-1" classNames={{ input: 'min-h-11 bg-white dark:bg-background' }} />
          <Button type="submit" variant="primary" className="min-h-11 shrink-0" disabled={ro || trying || !sample.trim() || !o.enabled}>
            <Volume2 className="size-4" aria-hidden />{trying ? 'Playing' : 'Play'}
          </Button>
        </form>
        {!o.enabled && <p className="text-sm">Turn on Show on stream under Overlay to hear it.</p>}
        {heard && (
          <p role="status" className={cn('text-sm leading-6', !heard.ok && 'text-danger')}>
            {heard.ok ? <>Reads “<span className="font-semibold">{heard.text}</span>”. {heard.note}</> : heard.text}
          </p>
        )}
      </section>
      <Section title="Alerts" lead="Brian reads messages on your Alerts overlay. Without a message, he announces the event. Your alert minimums still apply.">
        <Settings>
          {spokenEvents.map(([key, title, desc]) => <ToggleSetting key={key} title={title} desc={desc} on={!!t[key]} disabled={ro} onChange={on => put({ [key]: on })} />)}
        </Settings>
        {can.own && <a className="text-sm font-medium text-brand-ink underline underline-offset-4" href="/app/tips?tab=voice">Manage tip speech, minimums and message format</a>}
      </Section>
      <Section title="Points" lead="Channel rewards and store messages play on the Redeems overlay.">
        <div className="flex flex-wrap gap-x-6 gap-y-3 text-sm font-medium underline underline-offset-4">
          <a href="/app/redeems">Channel point rewards</a>
          <a href="/app/points">Set up !tts in the loyalty store</a>
        </div>
      </Section>
      <Section title="How it reads">
        <Settings>
          <ToggleSetting title="Say who sent it" desc={t.readName ? '“Mia says: hello chat”' : '“hello chat”'} on={t.readName} disabled={ro} onChange={(readName) => put({ readName })} />
          <Setting title="Voice volume" desc="For alerts and point rewards. Tips have their own volume.">
            <Slide label="Voice volume" value={t.volume} min={0} max={100} step={5} unit="%" disabled={ro} onCommit={(volume) => put({ volume })} />
          </Setting>
          <Setting title="Longest message read" desc="Longer ones stop at the last whole word.">
            <Slide label="Longest message read" value={t.maxChars} min={20} max={300} step={10} disabled={ro} onCommit={(maxChars) => put({ maxChars })} />
          </Setting>
          <ToggleSetting title="Play the redeem sound first"
            desc={!o.sound ? 'Pick a sound under Overlay first. Until then the message is read straight away.' : t.alertSound ? 'Your redeem sound plays, then the message.' : 'The message is read straight away.'}
            on={t.alertSound} disabled={ro} onChange={(alertSound) => put({ alertSound })} />
          {((t.alertSound && o.sound) || spokenEvents.some(([key]) => t[key])) && (
            <Setting title="Wait after the sound">
              <Slide label="Wait after the sound" value={t.delayMs / 1000} min={0} max={10} step={0.5} unit=" s" disabled={ro} onCommit={(n) => put({ delayMs: Math.round(n * 1000) })} />
            </Setting>
          )}
        </Settings>
      </Section>
      <Section title="Filtered words" lead="Never read aloud, on top of your banned words from Moderation. Parts of words count. Slurs and their usual misspellings are always blocked.">
        <ChipList label="Filtered words" hint={`${t.words.length} of 200`} items={t.words} max={200} placeholder="Type a word, then Enter" disabled={ro}
          clean={cleanWord} onChange={(words) => put({ words })} />
        <Settings>
          <Setting title="When a message has one">
            <Choice<'remove' | 'skip'> label="When a message has a filtered word" value={t.wordMode} disabled={ro} className="w-56" onChange={(wordMode) => put({ wordMode })}
              options={[{ value: 'remove', label: 'Leave the word out' }, { value: 'skip', label: 'Give the points back' }]} />
          </Setting>
        </Settings>
        <p className="max-w-[72ch] text-sm leading-6 text-muted-foreground">Links, symbols and long nonsense words are never read. When nothing is left, the viewer gets their points back.</p>
      </Section>
    </div>
  );
}

/* ----------------------------------------------------------- Platforms */

function Platforms({ view }: { view: RedeemsView }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const allowKick = async () => {
    setBusy(true);
    try {
      location.href = (await api.post<{ url: string }>('platforms/kick/link?rewards=1')).url;
    } catch (x) {
      showToast({ title: 'Kick didn’t open', description: (x as Error).message, status: 'error' });
      setBusy(false);
    }
  };
  const t = view.twitch;
  const k = view.kick;
  const rows: { brand: Brand; linked: boolean; state: string; act?: ReactNode }[] = [
    {
      brand: 'kick', linked: k.linked,
      state: k.allowed ? 'Moomu can manage your channel point rewards.' : 'Moomu needs permission to manage your channel point rewards.',
      act: !k.allowed && can.own && <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => void allowKick()}>{busy ? 'Opening Kick…' : 'Allow on Kick'}</Button>,
    },
    {
      brand: 'twitch', linked: t.linked,
      state: t.permission === 'ok' ? 'Moomu can manage rewards on eligible channels.'
        : t.permission === 'expired' ? 'Channel point permission expired. Allow access again.' : 'Moomu needs permission to manage your channel point rewards.',
      act: t.permission !== 'ok' && can.own && <ButtonLink href={ALLOW_TWITCH} variant="secondary" className="min-h-11">Allow on Twitch</ButtonLink>,
    },
    {
      brand: 'youtube', linked: view.youtubeLinked,
      state: 'Set up chat rewards with Moomu loyalty points and the !redeem command.',
      act: <ButtonLink href="/app/points" variant="secondary" className="min-h-11">Open loyalty store</ButtonLink>,
    },
  ];
  return (
    <Section title="Where viewers redeem" lead={can.own ? undefined : 'Only the channel owner can allow moomu on a platform.'}>
      <ul className="flex flex-col gap-2">
        {rows.map((r) => (
          <li key={r.brand} className="flex flex-col gap-4 rounded-3xl bg-card p-4 sm:flex-row sm:items-center">
            <Mark brand={r.brand} chip className="size-11 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{BRANDS[r.brand].name} <span className="ml-2 text-sm font-normal text-muted-foreground">{r.linked ? 'Connected' : 'Not connected'}</span></p>
              {r.linked && <p className="text-sm leading-6 text-muted-foreground">{r.state}</p>}
            </div>
            {r.linked ? r.act : can.own && <ButtonLink href="/app/platforms" variant="secondary" className="min-h-11">Connect {BRANDS[r.brand].name}</ButtonLink>}
          </li>
        ))}
      </ul>
    </Section>
  );
}
