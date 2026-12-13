import { useEnabledPlatform } from '../kit';
// /app/moderation: how strict chat is, each filter's limits, banned words and
// allowed sites, the timeouts, and what MoomuBot did. Changes save a moment
// after they're made. crates/moomu-core/src/moderation.rs checks every save
// again, and its presets come from the server.
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { Mark } from '@/app/brand/platforms';
import { go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, NumberBox, Setting, Settings, ToggleSetting, useView } from '../kit';
import { Loading, Page, Section } from '../page';
import { ChatPreview } from '../commands/parts';

type Preset = 'off' | 'relaxed' | 'standard' | 'strict' | 'custom';
interface Share { on: boolean; min: number; percent: number }
interface Limit { on: boolean; max: number }
interface Rules { links: boolean; caps: Share; symbols: Share; emotes: Limit; length: Limit; repeats: Limit; zalgo: boolean }
type Rule = 'words' | 'links' | 'zalgo' | 'length' | 'repeats' | 'caps' | 'symbols' | 'emotes' | 'nuke';
type Filter = Exclude<Rule, 'nuke'>;
type Trust = 'everyone' | 'regular' | 'subscriber' | 'vip' | 'moderator';
type Action = { kind: 'ladder' } | { kind: 'remove' } | { kind: 'timeout'; seconds: number } | { kind: 'ban' };
interface Tuning { skip?: Trust | null; action: Action }
type Steps = [number, number, number];
interface ModSettings {
  preset: Preset; rules: Rules; exempt: Trust; steps: Steps; words: string[]; allowedLinks: string[]; notice: boolean;
  tuning: Partial<Record<Filter, Tuning>>; regulars: number;
}
interface View {
  settings: ModSettings; permission: 'ok' | 'missing' | 'expired' | 'notMod' | 'botMissing'; operator: boolean; botLogin: string;
  presets: [Preset, { rules: Rules; exempt: Trust; steps: Steps; tuning: ModSettings['tuning'] }][];
}
interface Entry {
  id: number; at: number; userId: string; user: string; rule: Rule; message: string;
  action: 'delete' | 'timeout' | 'ban'; seconds: number; result: 'done' | 'failed'; detail?: string; undoneAt?: number;
}
interface Tried { rule?: Rule; skipped: boolean; steps: Steps; action?: Action }

const LEVELS: { id: Preset; label: string; what: string }[] = [
  { id: 'off', label: 'Off', what: 'Moomu filters are disabled. Platform moderation still applies.' },
  { id: 'relaxed', label: 'Relaxed', what: 'Only links, banned words and glitched text. Subscribers are trusted.' },
  { id: 'standard', label: 'Standard', what: 'The usual spam: links, shouting, walls of symbols, emote floods and very long messages.' },
  { id: 'strict', label: 'Strict', what: 'Tighter limits, and a short timeout from the first message that breaks a rule.' },
];
const CUSTOM = 'Your own mix. Pick a level to start over from it.';

const NAMES: Record<Rule, string> = {
  words: 'Banned words', links: 'Links', zalgo: 'Glitched text', length: 'Long messages', repeats: 'Repeated characters',
  caps: 'Capital letters', symbols: 'Symbols', emotes: 'Emotes', nuke: 'Nuke',
};
const TRUST: { value: Trust; label: string; short: string }[] = [
  { value: 'regular', label: 'Regulars, subscribers, VIPs and moderators', short: 'regulars and up' },
  { value: 'subscriber', label: 'Subscribers, VIPs and moderators', short: 'subscribers and up' },
  { value: 'vip', label: 'VIPs and moderators', short: 'VIPs and up' },
  { value: 'moderator', label: 'Moderators only', short: 'moderators only' },
];
const STEPS = [0, 10, 60, 300, 600, 1800, 3600, 86400];
const TABS = [
  { id: 'filters', label: 'Filters' },
  { id: 'lists', label: 'Words and sites' },
  { id: 'timeouts', label: 'Timeouts' },
  { id: 'log', label: 'Log' },
] as const;
type Tab = (typeof TABS)[number]['id'];
const OLD: Record<string, Tab> = { rules: 'filters', steps: 'timeouts', history: 'log' };
const ALLOW = '/auth/twitch/start?scopes=moderation&next=/app/moderation';
const MAX_WORDS = 200;
const MAX_SITES = 50;

function unit(s: number): [number, string] {
  return s % 86400 === 0 ? [s / 86400, 'day'] : s % 3600 === 0 ? [s / 3600, 'hour'] : s % 60 === 0 ? [s / 60, 'minute'] : [s, 'second'];
}
/** "5 minutes". */
function lasting(s: number) {
  const [n, u] = unit(s);
  return `${n} ${u}${n === 1 ? '' : 's'}`;
}
/** "Remove the message", "5 minute timeout". */
function stepText(s: number) {
  if (s === 0) return 'Remove the message';
  const [n, u] = unit(s);
  return `${n} ${u} timeout`;
}
function actionText(a: Action) {
  if (a.kind === 'ladder') return 'Follow the timeouts';
  if (a.kind === 'remove') return 'Remove the message only';
  if (a.kind === 'ban') return 'Ban';
  return `Time out for ${lasting(a.seconds)}`;
}
type ActionKey = 'ladder' | 'remove' | 'ban' | `t${number}`;
const keyOf = (a: Action): ActionKey => (a.kind === 'timeout' ? `t${a.seconds}` : a.kind);
const actionOf = (k: ActionKey): Action => (k.startsWith('t') ? { kind: 'timeout', seconds: Number(k.slice(1)) } : { kind: k as 'ladder' | 'remove' | 'ban' });
const plain = (t?: Tuning) => !t || (!t.skip && t.action.kind === 'ladder');
const withValue = (list: number[], n: number) => (list.includes(n) ? list : [...list, n].sort((a, b) => a - b));

/** "Skips subscribers and up · Ban", or nothing when the filter does what the rest do. */
function tuned(t?: Tuning) {
  if (plain(t)) return '';
  const out: string[] = [];
  if (t!.skip) out.push(t!.skip === 'moderator' ? 'Checks everyone but moderators' : `Skips ${TRUST.find((x) => x.value === t!.skip)?.short}`);
  if (t!.action.kind !== 'ladder') out.push(actionText(t!.action));
  return out.join(' · ');
}

const cleanWord = (raw: string) => raw.trim().replace(/\s+/g, ' ').toLowerCase();
function cleanSite(raw: string) {
  const h = raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0];
  return h.replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
}

export function Moderation() {
  const v = useView<View>('moderation');
  const { can } = useChannel();
  const showToast = useToast();
  const path = usePath();
  const asked = useQuery().get('tab') ?? '';
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : OLD[asked] ?? 'filters';
  const [draft, setDraft] = useState<ModSettings | undefined>();
  const [state, setState] = useState<'saving' | 'saved' | null>(null);
  const sent = useRef('');

  useEffect(() => {
    if (v.view && !draft) { setDraft(v.view.settings); sent.current = JSON.stringify(v.view.settings); }
  }, [v.view, draft]);

  useEffect(() => {
    if (!draft || !can.edit) return;
    const body = JSON.stringify(draft);
    if (body === sent.current) return;
    setState('saving');
    const t = window.setTimeout(async () => {
      try {
        const r = await v.api.post<View>('moderation', draft);
        sent.current = body;
        v.set(r);
        setState('saved');
      } catch (x) {
        setState(null);
        showToast({ title: 'That didn’t save', description: (x as Error).message, status: 'error' });
      }
    }, 500);
    return () => window.clearTimeout(t);
  }, [draft, can.edit, v, showToast]);

  const status = state === 'saving' ? 'Saving' : state === 'saved' ? 'Saved' : null;

  return (
    <Page title="moderation" lead="Set filters and choose what happens after repeated violations."
      actions={status ? <span role="status" className="inline-flex min-h-11 items-center text-sm text-muted-foreground">{status}</span> : undefined}>
      <Loading data={v.view && draft ? { view: v.view, s: draft } : undefined} error={v.error} retry={v.reload}>
        {({ view, s }) => {
          const ro = !can.edit;
          const pick = (p: Preset) => {
            const info = view.presets.find(([id]) => id === p)?.[1];
            setDraft(info ? { ...s, preset: p, ...info } : { ...s, preset: p });
          };
          // A change by hand makes the level Custom.
          const tune = (patch: Partial<ModSettings>) => setDraft({ ...s, ...patch, preset: 'custom' });
          const set = (patch: Partial<ModSettings>) => setDraft({ ...s, ...patch });
          return (
            <div className="flex flex-col gap-8">
              <Access view={view} />
              <Strictness value={s.preset} ro={ro} onPick={pick} />
              <Tabs value={tab} onValueChange={(t) => go(t === 'filters' ? path : `${path}?tab=${t}`, { replace: true })} variant="segment" className="max-w-full self-start overflow-x-auto">
                <TabsList aria-label="Part of moderation">
                  {TABS.map((t) => <TabsTrigger key={t.id} value={t.id} className="min-h-11 shrink-0 px-4">{t.label}</TabsTrigger>)}
                </TabsList>
              </Tabs>
              {tab === 'filters' && <Filters s={s} ro={ro || s.preset === 'off'} tune={tune} />}
              {tab === 'lists' && <Lists s={s} ro={ro || s.preset === 'off'} set={set} tune={tune} />}
              {tab === 'timeouts' && <Timeouts s={s} ro={ro || s.preset === 'off'} set={set} tune={tune} />}
              {tab === 'log' && <Log permission={view.permission} />}
            </div>
          );
        }}
      </Loading>
    </Page>
  );
}

/** What stops MoomuBot from acting, and the one step that fixes it. */
function Access({ view }: { view: View }) {
  const usesTwitch = useEnabledPlatform('twitch');
  const { can, channel } = useChannel();
  if (!usesTwitch) return null;
  let text: ReactNode = null;
  let action: ReactNode = null;
  if (view.permission === 'notMod') {
    text = <>MoomuBot needs to be a moderator in {can.own ? 'your' : `${channel.name}’s`} chat. Type <code className="rounded-lg bg-muted px-2 py-1 font-mono">/mod {view.botLogin}</code> in Twitch chat.</>;
  } else if (view.permission === 'botMissing') {
    text = view.operator && can.own
      ? <>Twitch filters are paused until MoomuBot is set up. Sign in to Twitch as <b>{view.botLogin}</b> in a private window, then open Set up MoomuBot.</>
      : 'Twitch filters are paused until MoomuBot is connected. You can still try messages here.';
    if (view.operator && can.own) action = <ButtonLink href="/auth/twitch/bot" target="_blank" rel="noopener" variant="secondary" className="min-h-11 shrink-0"><Mark brand="twitch" className="size-5" />Set up MoomuBot</ButtonLink>;
  } else if (view.permission === 'missing' || view.permission === 'expired') {
    text = can.own ? 'MoomuBot needs your permission on Twitch to remove messages and time chatters out.' : `MoomuBot can’t moderate Twitch until ${channel.name} allows it on this page.`;
    if (can.own) action = <ButtonLink href={ALLOW} variant="secondary" className="min-h-11 shrink-0"><Mark brand="twitch" className="size-5" />Allow on Twitch</ButtonLink>;
  }
  if (!text) return null;
  return (
    <div className="flex flex-col items-start gap-4 rounded-3xl bg-card p-6 sm:flex-row sm:items-center sm:justify-between">
      <p className="max-w-[60ch] text-sm leading-6">{text}</p>
      {action}
    </div>
  );
}

/**
 * The page's main choice: four levels on one track, the chosen one filled.
 * Custom isn't a stop on the track; it shows when the filters no longer
 * match a level.
 */
function Strictness({ value, ro, onPick }: { value: Preset; ro: boolean; onPick: (p: Preset) => void }) {
  const at = LEVELS.findIndex((l) => l.id === value);
  const what = at >= 0 ? LEVELS[at].what : CUSTOM;
  return (
    <section aria-labelledby="strict-title" className="flex flex-col gap-4 rounded-3xl bg-mist p-6 text-brand-ink dark:bg-card dark:text-foreground">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="strict-title" className="text-xl font-bold tracking-[-0.02em]">How strict</h2>
        {value === 'custom' && <span className="text-sm font-semibold">Custom</span>}
      </div>
      <div role="radiogroup" aria-labelledby="strict-title" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {LEVELS.map((l, i) => {
          const on = l.id === value;
          const filled = at >= 0 && i <= at && at > 0 && i > 0;
          return (
            <button key={l.id} type="button" role="radio" aria-checked={on} disabled={ro} onClick={() => onPick(l.id)}
              className={cn('flex min-h-11 flex-col items-start justify-end gap-2 rounded-2xl px-4 py-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed',
                on ? 'bg-blue text-white' : filled ? 'bg-blue/15 hover:bg-blue/25 dark:bg-blue/30' : 'bg-white/70 hover:bg-white dark:bg-white/5 dark:hover:bg-white/10')}>
              <span aria-hidden className="flex gap-1">
                {[1, 2, 3].map((n) => <span key={n} className={cn('h-2 w-4 rounded-full', n <= i ? (on ? 'bg-white' : 'bg-blue') : on ? 'bg-white/30' : 'bg-current opacity-15')} />)}
              </span>
              <span className="font-semibold">{l.label}</span>
            </button>
          );
        })}
      </div>
      <p className="max-w-[60ch] text-sm leading-6">{what}</p>
    </section>
  );
}

interface TuneProps { filter: Filter; s: ModSettings; ro: boolean; tune: (p: Partial<ModSettings>) => void }

/** A filter's own "never checks" and "what happens", folded under its row. */
function TuneFields({ filter, s, ro, tune }: TuneProps) {
  const t = s.tuning[filter];
  const action = t?.action ?? { kind: 'ladder' as const };
  const everyone = TRUST.find((x) => x.value === s.exempt)?.label ?? '';
  const outs = (action.kind === 'timeout' ? withValue(STEPS, action.seconds) : STEPS).filter((x) => x > 0);
  const change = (patch: Partial<Tuning>) => {
    const next: Tuning = { action: { kind: 'ladder' }, ...t, ...patch };
    const tuning = { ...s.tuning };
    if (plain(next)) delete tuning[filter]; else tuning[filter] = next;
    tune({ tuning });
  };
  return (
    <div className="flex flex-col gap-4 rounded-2xl bg-muted p-4 sm:flex-row sm:flex-wrap sm:items-end">
      <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
        Never checks
        <Choice<Trust | 'same'> label="Never checks" className="w-full sm:w-80" disabled={ro} value={t?.skip ?? 'same'}
          onChange={(x) => change({ skip: x === 'same' ? null : x })}
          options={[{ value: 'same', label: `Same as the rest: ${everyone}` }, ...TRUST.map((x) => ({ value: x.value, label: x.label }))]} />
      </label>
      <label className="flex min-w-0 flex-col gap-2 text-sm font-medium">
        What happens
        <Choice<ActionKey> label="What happens" className="w-full sm:w-64" disabled={ro} value={keyOf(action)} onChange={(k) => change({ action: actionOf(k) })}
          options={[
            { value: 'ladder', label: 'Follow the timeouts' },
            { value: 'remove', label: 'Remove the message only' },
            ...outs.map((x) => ({ value: `t${x}` as ActionKey, label: `Time out for ${lasting(x)}` })),
            { value: 'ban', label: 'Ban' },
          ]} />
      </label>
      <p className="basis-full text-sm leading-6 text-muted-foreground">
        {action.kind === 'ladder' && 'Removes the message, then times out chatters who keep going.'}
        {action.kind === 'remove' && 'Never times anyone out, and doesn’t count towards the timeouts.'}
        {action.kind === 'timeout' && 'From the first message. It counts towards the timeouts of the other filters.'}
        {action.kind === 'ban' && 'From the first message. You can unban from the log.'}
      </p>
    </div>
  );
}

function Row({ name, desc, on, onToggle, children, open, onOpen, ...tp }: TuneProps & {
  name: string; desc?: string; on: boolean; onToggle: (v: boolean) => void; children?: ReactNode; open: boolean; onOpen: (v: boolean) => void;
}) {
  const summary = tuned(tp.s.tuning[tp.filter]);
  return (
    <div className="flex flex-col gap-4 py-4">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className={cn('flex min-w-0 flex-col gap-2', !on && 'opacity-60')}>
          <div className="font-semibold">{name}</div>
          {desc && <p className="text-sm leading-6 text-muted-foreground">{desc}</p>}
          {children && <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">{children}</div>}
          {summary && !open && <p className="text-sm font-medium text-blue dark:text-mist-deep">{summary}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" className="min-h-11" aria-expanded={open} onClick={() => onOpen(!open)}>{open ? 'Done' : 'Adjust'}</Button>
          <Switch checked={on} disabled={tp.ro} ariaLabel={name} onCheckedChange={onToggle} />
        </div>
      </div>
      {open && <TuneFields {...tp} />}
    </div>
  );
}

function Filters({ s, ro, tune }: { s: ModSettings; ro: boolean; tune: (p: Partial<ModSettings>) => void }) {
  const [open, setOpen] = useState<Filter | null>(null);
  const r = s.rules;
  const rule = <K extends keyof Rules>(k: K, x: Rules[K]) => tune({ rules: { ...r, [k]: x } });
  const props = (f: Filter) => ({ filter: f, s, ro, tune, open: open === f, onOpen: (x: boolean) => setOpen(x ? f : null) });
  const num = (label: string, value: number, min: number, max: number, onCommit: (n: number) => void) => (
    <NumberBox label={label} value={value} min={min} max={max} disabled={ro} onCommit={onCommit} />
  );
  return (
    <div className="grid items-start gap-8 lg:grid-cols-[1fr_22rem]">
      <Section title="Filters" lead={s.preset === 'off' ? 'Pick a level above to turn the filters on.' : 'Each one removes a message that breaks it.'}>
        <Settings>
          <Row name="Links" desc="Any site that isn’t on your allowed list." on={r.links} onToggle={(x) => rule('links', x)} {...props('links')} />
          <Row name="Capital letters" on={r.caps.on} onToggle={(x) => rule('caps', { ...r.caps, on: x })} {...props('caps')}>
            {num('Percent capitals', r.caps.percent, 10, 100, (n) => rule('caps', { ...r.caps, percent: n }))}<span>% or more, from</span>
            {num('Fewest letters', r.caps.min, 1, 500, (n) => rule('caps', { ...r.caps, min: n }))}<span>letters</span>
          </Row>
          <Row name="Symbols" on={r.symbols.on} onToggle={(x) => rule('symbols', { ...r.symbols, on: x })} {...props('symbols')}>
            {num('Percent symbols', r.symbols.percent, 10, 100, (n) => rule('symbols', { ...r.symbols, percent: n }))}<span>% or more, from</span>
            {num('Fewest characters', r.symbols.min, 1, 500, (n) => rule('symbols', { ...r.symbols, min: n }))}<span>characters</span>
          </Row>
          <Row name="Emotes" on={r.emotes.on} onToggle={(x) => rule('emotes', { ...r.emotes, on: x })} {...props('emotes')}>
            <span>More than</span>{num('Most emotes', r.emotes.max, 1, 100, (n) => rule('emotes', { ...r.emotes, max: n }))}<span>emotes</span>
          </Row>
          <Row name="Long messages" on={r.length.on} onToggle={(x) => rule('length', { ...r.length, on: x })} {...props('length')}>
            <span>More than</span>{num('Most characters', r.length.max, 20, 500, (n) => rule('length', { ...r.length, max: n }))}<span>characters</span>
          </Row>
          <Row name="Repeated characters" on={r.repeats.on} onToggle={(x) => rule('repeats', { ...r.repeats, on: x })} {...props('repeats')}>
            <span>More than</span>{num('Most in a row', r.repeats.max, 3, 100, (n) => rule('repeats', { ...r.repeats, max: n }))}<span>of one character in a row</span>
          </Row>
          <Row name="Glitched text" desc="Letters with stacked marks, often used to cover chat." on={r.zalgo} onToggle={(x) => rule('zalgo', x)} {...props('zalgo')} />
        </Settings>
      </Section>
      <Try s={s} />
    </div>
  );
}

const AS: { id: string; label: string; level: string; regular: boolean; who: string }[] = [
  { id: 'new', label: 'A new chatter', level: 'everyone', regular: false, who: 'new chatters' },
  { id: 'regular', label: 'A regular', level: 'everyone', regular: true, who: 'regulars' },
  { id: 'subscriber', label: 'A subscriber', level: 'subscriber', regular: false, who: 'subscribers' },
  { id: 'vip', label: 'A VIP', level: 'vip', regular: false, who: 'VIPs' },
];

/** What the settings on the page, saved or not, would do to a message. */
function Try({ s }: { s: ModSettings }) {
  const { api } = useChannel();
  const [text, setText] = useState('');
  const [as, setAs] = useState('new');
  const [result, setResult] = useState<{ r: Tried; who: string; text: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => setResult(null), [s, as]);

  const run = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    const who = AS.find((x) => x.id === as) ?? AS[0];
    try {
      setError('');
      const r = await api.post<Tried>('moderation/try', { message: text, level: who.level, regular: who.regular, settings: s });
      setResult({ r, who: who.who, text });
    } catch (x) {
      setError((x as Error).message);
    }
  };

  let answer = '';
  if (result) {
    const { r, who } = result;
    const ladder = r.steps.map((x, i) => (i === 0 ? stepText(x) : stepText(x).toLowerCase())).join(', then ');
    if (s.preset === 'off') answer = 'Moderation is off, so nothing happens.';
    else if (r.skipped && r.rule) answer = `${NAMES[r.rule]} would catch this, but that filter skips ${who}.`;
    else if (r.skipped) answer = `MoomuBot never moderates ${who} with these settings.`;
    else if (r.rule) answer = `${NAMES[r.rule]} catches this. ${r.action ? actionText(r.action) : ladder}.`;
    else answer = 'Nothing catches this.';
  }
  const caught = !!result && !result.r.skipped && !!result.r.rule && s.preset !== 'off';

  return (
    <form onSubmit={(e) => void run(e)} className="flex flex-col gap-4 rounded-3xl bg-card p-6 lg:sticky lg:top-8">
      <div>
        <h2 className="text-xl font-bold tracking-[-0.02em]">Try a message</h2>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">Uses what’s on this page, saved or not.</p>
      </div>
      <Input aria-label="Message" placeholder="Type a chat message" value={text} maxLength={500} onChange={(x) => { setText(x); setResult(null); }} classNames={{ input: 'min-h-11' }} />
      <div className="flex flex-wrap gap-2">
        <Choice label="Sent by" value={as} onChange={setAs} className="min-w-0 flex-1" options={AS.map((x) => ({ value: x.id, label: x.label }))} />
        <Button type="submit" variant="secondary" className="min-h-11" disabled={!text.trim()}>Try</Button>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {result && (
        <div className="flex flex-col gap-2" role="status">
          <ChatPreview lines={[{ name: 'Cedar', text: caught ? <s className="text-white/60">{result.text}</s> : result.text }]} />
          <p className={cn('text-sm leading-6', caught ? 'font-semibold' : 'text-muted-foreground')}>{answer}</p>
        </div>
      )}
    </form>
  );
}

/** Items added one at a time as chips, each saved straight away. */
export function ChipList({ label, hint, items, max, placeholder, mono, clean, onChange, disabled }: {
  label: string; hint: string; items: string[]; max: number; placeholder: string; mono?: boolean; disabled: boolean;
  clean: (raw: string) => { value?: string; error?: string }; onChange: (items: string[]) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const id = `chips-${label.replace(/\W+/g, '-').toLowerCase()}`;
  const add = () => {
    if (!text.trim()) { setError(''); return; }
    const r = clean(text);
    if (r.error || !r.value) { setError(r.error ?? ''); return; }
    if (items.includes(r.value)) { setError(`${r.value} is already on the list.`); return; }
    if (items.length >= max) { setError(`Up to ${max}.`); return; }
    onChange([...items, r.value]);
    setText('');
    setError('');
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-4 px-1">
        <label htmlFor={id} className="text-sm font-medium">{label}</label>
        <span className="text-sm text-muted-foreground">{hint}</span>
      </div>
      <div className={cn('flex min-h-11 flex-wrap items-center gap-2 rounded-3xl border px-2 py-2 focus-within:ring-2', error ? 'border-danger focus-within:ring-danger/25' : 'border-border focus-within:border-foreground/40 focus-within:ring-ring/40')}>
        {items.map((w) => (
          <span key={w} className={cn('inline-flex max-w-full items-center gap-1 rounded-full bg-muted py-1 pl-4 pr-1 text-sm', mono && 'font-mono')}>
            <span className="truncate">{w}</span>
            {!disabled && (
              <button type="button" aria-label={`Remove ${w}`} onClick={() => onChange(items.filter((x) => x !== w))}
                className="grid size-8 shrink-0 place-items-center rounded-full hover:bg-foreground hover:text-background focus-visible:outline-2 focus-visible:outline-ring">
                <X className="size-4" aria-hidden />
              </button>
            )}
          </span>
        ))}
        {!disabled && items.length < max && (
          <input id={id} value={text} placeholder={items.length ? 'Add another' : placeholder} autoComplete="off" spellCheck={false}
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
            onChange={(e) => { setText(e.target.value); if (error) setError(''); }} onBlur={add}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || (mono && (e.key === ' ' || e.key === ','))) { e.preventDefault(); add(); }
              if (e.key === 'Escape') { setText(''); setError(''); }
            }}
            className="min-h-9 min-w-40 flex-1 bg-transparent px-2 text-sm outline-none placeholder:text-muted-foreground/70" />
        )}
        {disabled && items.length === 0 && <span className="px-2 text-sm text-muted-foreground">None</span>}
      </div>
      {error && <p id={`${id}-error`} role="alert" className="px-1 text-sm text-danger">{error}</p>}
    </div>
  );
}

function Lists({ s, ro, set, tune }: { s: ModSettings; ro: boolean; set: (p: Partial<ModSettings>) => void; tune: (p: Partial<ModSettings>) => void }) {
  const [open, setOpen] = useState(false);
  const summary = tuned(s.tuning.words);
  return (
    <div className="grid items-start gap-8 lg:grid-cols-2">
      <Section title="Banned words" lead="They apply at every level but Off, and match whole words whatever the capitals.">
        <ChipList label="Words and phrases" hint={`${s.words.length} of ${MAX_WORDS}`} items={s.words} max={MAX_WORDS} disabled={ro}
          placeholder="A word or a whole phrase" onChange={(words) => set({ words })}
          clean={(raw) => { const w = cleanWord(raw); return w.length > 50 ? { error: 'A banned word can be 50 characters at most.' } : { value: w }; }} />
        <div className="flex flex-col gap-4 rounded-2xl bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">Who and what happens</div>
              <p className="text-sm text-muted-foreground">{summary || 'Same as the filters'}</p>
            </div>
            <Button variant="ghost" className="min-h-11" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Done' : 'Adjust'}</Button>
          </div>
          {open && <TuneFields filter="words" s={s} ro={ro} tune={tune} />}
        </div>
      </Section>
      <Section title="Allowed sites" lead="Links to these never count, and neither do their subdomains.">
        <ChipList label="Sites" hint={`${s.allowedLinks.length} of ${MAX_SITES}`} items={s.allowedLinks} max={MAX_SITES} mono disabled={ro}
          placeholder="Such as example.com" onChange={(allowedLinks) => set({ allowedLinks })}
          clean={(raw) => { const h = cleanSite(raw); return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? { value: h } : { error: 'Use a site name, such as example.com.' }; }} />
      </Section>
    </div>
  );
}

function Timeouts({ s, ro, set, tune }: { s: ModSettings; ro: boolean; set: (p: Partial<ModSettings>) => void; tune: (p: Partial<ModSettings>) => void }) {
  const labels = ['First time', 'Second time', 'Third time and after'];
  return (
    <Section title="Timeouts" lead="What happens each time a chatter breaks a filter. Strikes are forgotten after an hour without one.">
      <Settings>
        {labels.map((label, i) => (
          <Setting key={label} title={label}>
            <Choice<number> label={label} value={s.steps[i]} disabled={ro}
              onChange={(n) => { const steps = [...s.steps] as Steps; steps[i] = n; tune({ steps }); }}
              options={withValue(STEPS, s.steps[i]).map((x) => ({ value: x, label: stepText(x) }))} />
          </Setting>
        ))}
        <Setting title="Never moderated" desc="You and your moderators never are.">
          <Choice<Trust> label="Never moderated" className="w-72 max-w-full" value={s.exempt} disabled={ro} onChange={(exempt) => tune({ exempt })}
            options={TRUST.map((x) => ({ value: x.value, label: x.label }))} />
        </Setting>
        <Setting title="Regulars" desc="Chatters without a badge count as regulars once MoomuBot has seen this many of their messages.">
          <NumberBox label="Messages to be a regular" value={s.regulars} min={1} max={100_000} disabled={ro} onCommit={(regulars) => set({ regulars })} />
        </Setting>
        <ToggleSetting title="Say why in chat" desc="Such as “@Cedar, links aren’t allowed here (message removed)”." on={s.notice} disabled={ro} onChange={(notice) => set({ notice })} />
      </Settings>
    </Section>
  );
}

function ago(at: number) {
  const sec = (Date.now() - at) / 1000;
  if (sec < 60) return 'Just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return new Date().toDateString() === d.toDateString() ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

function Log({ permission }: { permission: View['permission'] }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [more, setMore] = useState(false);
  const first = useRef(true);

  const load = useCallback(async () => {
    try {
      const { entries: fresh } = await api.get<{ entries: Entry[] }>('moderation/log');
      if (first.current) setMore(fresh.length === 50);
      first.current = false;
      const oldest = fresh.at(-1)?.id ?? Infinity;
      setEntries((old) => [...fresh, ...(old ?? []).filter((e) => e.id < oldest)]);
    } catch {
      setEntries((old) => old ?? []);
    }
  }, [api]);

  useEffect(() => {
    void load();
    const t = window.setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => window.clearInterval(t);
  }, [load]);

  const older = async () => {
    if (!entries?.length) return;
    try {
      const { entries: page } = await api.get<{ entries: Entry[] }>(`moderation/log?before=${entries[entries.length - 1].id}`);
      setEntries([...entries, ...page]);
      setMore(page.length === 50);
    } catch (x) {
      showToast({ title: 'Couldn’t load more', description: (x as Error).message, status: 'error' });
    }
  };

  const lift = async (e: Entry) => {
    try {
      const done = await api.post<Entry>(`moderation/log/${e.id}/undo`);
      setEntries((list) => list?.map((x) => (x.id === e.id ? done : x)) ?? null);
      showToast({ title: `${e.user} can chat again`, status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    }
  };

  const now = Date.now();
  return (
    <Section title="Log" lead="What MoomuBot removed, timed out or banned. Timeouts and bans can be lifted here."
      actions={<Button variant="ghost" className="min-h-11" onClick={() => void load()}><RefreshCw className="size-4" aria-hidden />Refresh</Button>}>
      {entries === null && <p className="text-sm text-muted-foreground">Loading</p>}
      {entries?.length === 0 && (
        <p className="rounded-3xl bg-card p-6 text-sm leading-6 text-muted-foreground">
          {permission === 'ok' ? 'Nothing yet. When a message breaks a filter, it shows here.' : 'Nothing yet. Allow moderation and pick a level, and what MoomuBot does shows here.'}
        </p>
      )}
      {!!entries?.length && (
        <ul className="flex flex-col divide-y divide-border">
          {entries.map((e) => {
            const active = e.result === 'done' && !e.undoneAt && (e.action === 'ban' || (e.action === 'timeout' && e.at + e.seconds * 1000 > now));
            const what = e.result === 'failed' ? `Not done: ${e.detail ?? 'The platform rejected the action'}`
              : e.action === 'delete' ? 'Message removed' : e.action === 'ban' ? 'Banned' : `Timed out for ${lasting(e.seconds)}`;
            return (
              <li key={e.id} className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{e.user}</span>
                    <span className="rounded-full bg-muted px-2 py-1 text-xs font-medium">{NAMES[e.rule]}</span>
                  </div>
                  <p className="break-words text-sm leading-6 text-muted-foreground">{e.result === 'done' ? <s>{e.message}</s> : e.message}</p>
                  <p className={cn('text-sm', e.result === 'failed' ? 'text-danger' : 'text-foreground')}>
                    {what}{e.undoneAt ? (e.action === 'ban' ? ' · unbanned' : ' · lifted') : ''} · <time dateTime={new Date(e.at).toISOString()}>{ago(e.at)}</time>
                  </p>
                </div>
                {active && can.moderate && (
                  <Button variant="secondary" className="min-h-11 shrink-0 self-start sm:self-center" onClick={() => void lift(e)}>{e.action === 'ban' ? 'Unban' : 'Lift timeout'}</Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {more && <Button variant="secondary" className="min-h-11 self-start" onClick={() => void older()}>Show older</Button>}
    </Section>
  );
}
