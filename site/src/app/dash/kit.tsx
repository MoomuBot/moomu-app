import { Button } from '@/components/motion/button/base';
import { Card } from '@/components/motion/card';
// Small pieces the settings pages share: a setting row, number and money
// fields that save when left, a labelled select, the page's data with
// save-and-toast, and a browser source link block.
import { marked } from '@/app/brand/platforms';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BouncyAccordion } from '@/components/motion/bouncy-accordion';
import { CopyButton } from '@/components/motion/copy-button';
import { Input } from '@/components/motion/input';
import { InlineSlider } from '@/components/motion/range-slider-inline';
import { MorphSelect as Select, MorphSelectContent as SelectContent, MorphSelectItem as SelectItem, MorphSelectTrigger as SelectTrigger, MorphSelectValue as SelectValue } from '@/components/motion/select-morph';
import { Switch } from '@/components/motion/switch';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from './channel';

/** One setting: what it is on the left, the control on the right (stacked on phones). */
export function Setting({ title, desc, children, className }: { title: ReactNode; desc?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={cn('field-row flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8', className)}>
      <div className="min-w-0">
        <div className="font-semibold">{marked(title)}</div>
        {desc && <p className="mt-1 max-w-[56ch] text-sm leading-6 text-muted-foreground">{marked(desc)}</p>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** A list of settings with hairlines between them. */
export function Settings({ children, className }: { children: ReactNode; className?: string }) {
  return <Card className={cn('field-group gap-0 divide-y divide-border px-5 py-0 sm:px-6', className)}>{children}</Card>;
}

/** A switch that reads as its own setting. */
export function ToggleSetting({ title, desc, on, onChange, disabled }: { title: string; desc?: ReactNode; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <Setting title={title} desc={desc}>
      <Switch checked={on} onCheckedChange={onChange} disabled={disabled} ariaLabel={title} />
    </Setting>
  );
}

/** A whole number that saves when the field is left or Enter is pressed. */
export function NumberBox({ label, value, min = 0, max = 1_000_000, onCommit, disabled, suffix, decimals = 0, className }: {
  label: string; value: number; min?: number; max?: number; onCommit: (n: number) => void; disabled?: boolean; suffix?: string; decimals?: number; className?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text.replace(',', '.'));
    const f = 10 ** decimals;
    const v = Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * f) / f)) : value;
    setText(String(v));
    if (v !== value) onCommit(v);
  };
  return (
    <div className={cn('flex items-center gap-2', className)}>
      <Input
        aria-label={label}
        inputMode={decimals ? 'decimal' : 'numeric'}
        value={text}
        disabled={disabled}
        onChange={setText}
        onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
        className="w-28"
        classNames={{ input: 'min-h-11 tabular-nums' }}
      />
      {suffix && <span className="text-sm text-muted-foreground">{suffix}</span>}
    </div>
  );
}

/** A labelled pick-one, for settings rows. */
export function Choice<T extends string | number>({ label, value, options, onChange, disabled, className }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean; className?: string;
}) {
  return (
    <Select value={String(value)} disabled={disabled} onValueChange={(v) => {
      const o = options.find((x) => String(x.value) === v);
      if (o) onChange(o.value);
    }} className={cn('w-56', className)}>
      <SelectTrigger className="min-h-11" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        {options.map((o) => <SelectItem key={String(o.value)} value={String(o.value)}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

/**
 * A page's data from one GET, kept fresh while the tab is open when `every`
 * is set. `run` sends a change, shows the server's answer and says what
 * happened in a toast.
 */
export function useView<T>(path: string, every?: number) {
  const { api } = useChannel();
  const showToast = useToast();
  const [view, setView] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  const generation = useRef(0);
  const load = useCallback(() => {
    const id = ++generation.current;
    return api.get<T>(path).then(
      (v) => { if (id === generation.current) { setView(v); setError(null); } },
      (x: Error) => { if (id === generation.current) setError(x.message); },
    );
  }, [api, path]);
  useLayoutEffect(() => {
    setView(undefined);
    setError(null);
  }, [path, api]);
  useEffect(() => {
    void load();
    const t = every ? window.setInterval(() => { if (!document.hidden) void load(); }, every) : undefined;
    return () => { ++generation.current; window.clearInterval(t); };
  }, [load, every]);

  const run = useCallback(async (p: Promise<T>, done?: string) => {
    try {
      const result = await p;
      ++generation.current;
      setError(null);
      setView(result);
      if (done) showToast({ title: done });
      return true;
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
      return false;
    }
  }, [showToast]);

  const set = useCallback((next: Parameters<typeof setView>[0]) => {
    ++generation.current;
    setError(null);
    setView(next);
  }, []);
  return { view, error, reload: load, run, set, api };
}

export type Who = 'everyone' | 'followers' | 'subscriber' | 'vip' | 'moderator';
export const WHO: { value: Who; label: string }[] = [
  { value: 'everyone', label: 'Everyone' },
  { value: 'followers', label: 'Followers where verifiable' },
  { value: 'subscriber', label: 'Subscribers, members and up' },
  { value: 'vip', label: 'VIPs and up' },
  { value: 'moderator', label: 'Moderators' },
];

export const FOLLOW_RULE = 'Twitch followers qualify with follower access. Kick and YouTube require a subscriber or member, VIP, or moderator.';

export const seconds = (n: number) => (n < 60 ? `${n} seconds` : n % 60 === 0 ? `${n / 60} minute${n === 60 ? '' : 's'}` : `${Math.floor(n / 60)}m ${n % 60}s`);

/** Both broadcasters open the same private URL. */
export function BrowserSteps({ height = 1080, audioOnly = false }: { height?: number; audioOnly?: boolean }) {
  return <>
    <li>Copy the link and keep it private. Anyone with the link can open this source.</li>
    <li>
      <p><strong>OBS Studio</strong> · Add a Browser source and paste the URL. For mixer controls, select “Control audio via OBS”.</p>
      <p className="mt-2"><strong>Meld Studio</strong> · Add a Browser layer and paste the URL. For sound, enable “Add an audio track for the source” and check the Audio Mixer.</p>
    </li>
    {audioOnly
      ? <li>This source stays transparent. Reuse it across scenes. In OBS, leave “Shutdown source when not visible” and “Refresh browser when scene becomes active” off.</li>
      : <li>Set the browser size to {Math.round(height * 16 / 9)} × {height} and fit the layer to your scene.</li>}
  </>;
}

interface BrowserLinkProps { widget: string; title: string; steps?: ReactNode; open?: boolean }
export function BrowserLink(props: BrowserLinkProps) {
  const { can } = useChannel();
  return can.edit ? <PrivateBrowserLink {...props} /> : null;
}

function PrivateBrowserLink({ widget, title, steps, open }: BrowserLinkProps) {
  const { view, error, reload } = useView<{ url: string }>('overlay');
  if (error) return <p role="alert" className="text-sm text-danger">Couldn’t load the private browser source.{' '}
    <Button variant="plain" type="button" className="underline" onClick={reload}>Try again</Button></p>;
  if (!view) return null;
  const url = `${view.url}&widget=${widget}`;
  const body = (
    <div className="flex flex-col gap-4 pb-2">
      <ol className="flex list-decimal flex-col gap-2 pl-6 text-sm leading-6">
        <BrowserSteps audioOnly={widget === 'speech'} />
        {steps}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-xl bg-muted px-4 py-2 text-sm" style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>
          {url.replace(/token=[^&]+/, 'token=…')}
        </code>
        <CopyButton value={url} showLabel labels={{ copy: 'Copy link', copied: 'Copied' }} className="min-h-11" />
      </div>
    </div>
  );
  return <BouncyAccordion items={[{ id: 'obs', title: marked(title), description: body }]} collapsible defaultValue={open ? 'obs' : null} />;
}

/** Money in the channel's currency. */
export function money(n: number, currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n);
  } catch {
    return `${n.toFixed(2)} ${currency}`;
  }
}

/**
 * A draft of the settings in a page's view that saves itself a moment after
 * each change. `pick` and `onSaved` need to be stable.
 */
export function useAutosave<V, S>(path: string, view: V | undefined, pick: (v: V) => S, onSaved: (v: V) => void, delay = 600) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [draft, setDraft] = useState<S | undefined>();
  const [state, setState] = useState<'saving' | 'saved' | null>(null);
  const sent = useRef('');
  useEffect(() => {
    if (view && draft === undefined) { const s = pick(view); setDraft(s); sent.current = JSON.stringify(s); }
  }, [view, draft, pick]);
  useEffect(() => {
    if (draft === undefined || !can.edit) return;
    const body = JSON.stringify(draft);
    if (body === sent.current) return;
    setState('saving');
    const t = window.setTimeout(async () => {
      try {
        const r = await api.post<V>(path, draft);
        sent.current = body;
        onSaved(r);
        setState('saved');
      } catch (x) {
        setState(null);
        showToast({ title: 'That didn’t save', description: (x as Error).message, status: 'error' });
      }
    }, delay);
    return () => window.clearTimeout(t);
  }, [draft, can.edit, api, path, onSaved, delay, showToast]);
  return { draft, setDraft, state };
}

/** "Saving" or "Saved" beside a page's title. */
export function SaveState({ state }: { state: 'saving' | 'saved' | null }) {
  if (!state) return null;
  return <span role="status" className="inline-flex min-h-11 items-center text-sm text-muted-foreground">{state === 'saving' ? 'Saving' : 'Saved'}</span>;
}

/** 1,234 */
export const num = (n: number) => n.toLocaleString();

/** A slider that saves once it stops moving. */
export function Slide({ label, value, min, max, step = 1, unit = '', disabled, onCommit, className }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; disabled?: boolean; onCommit: (n: number) => void; className?: string;
}) {
  const [n, setN] = useState(value);
  const latest = useRef(onCommit);
  latest.current = onCommit;
  useEffect(() => setN(value), [value]);
  useEffect(() => {
    if (n === value) return;
    const t = window.setTimeout(() => latest.current(n), 400);
    return () => window.clearTimeout(t);
  }, [n, value]);
  return (
    <div className={cn('flex w-full items-center gap-4 sm:w-64', className)}>
      <div className="min-w-0 flex-1">
        <InlineSlider value={n} min={min} max={max} step={step} showTicks={false} disabled={disabled} onValueChange={setN} label={label} format={(x) => `${x}${unit}`} />
      </div>
    </div>
  );
}


/** Permission prompts are relevant only on channels using that integration. */
export function useEnabledPlatform(platform: 'kick' | 'twitch' | 'youtube') {
  const {view} = useView<{platform:string; enabled:boolean; account?:{needsRelink:boolean}}[]>('platforms');
  return !!view?.some(p => p.platform===platform && p.enabled && p.account && !p.account.needsRelink);
}
