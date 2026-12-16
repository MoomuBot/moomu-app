import { Tooltip } from '@/components/motion/tooltip';
import { Input } from '@/components/motion/input';
// Pieces the Commands page's tabs share: who may use a command, its wait,
// the side panel that edits one thing, a message box with variables, the
// "also answers to" names, and a preview of the reply in chat.
import { type ReactNode, useId, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Drawer } from '@/components/motion/drawer';
import { cn } from '@/lib/utils';
import { Choice } from '../kit';
import type { UserLevel } from './types';

export const LEVELS: { value: UserLevel; label: string; short: string }[] = [
  { value: 'everyone', label: 'Everyone', short: 'Everyone' },
  { value: 'subscriber', label: 'Subscribers and up', short: 'Subs' },
  { value: 'vip', label: 'VIPs and up', short: 'VIPs' },
  { value: 'moderator', label: 'Moderators', short: 'Mods' },
  { value: 'broadcaster', label: 'Only you', short: 'Only you' },
];
const ORDER: UserLevel[] = LEVELS.map((l) => l.value);
export const levelShort = (l: UserLevel) => LEVELS.find((x) => x.value === l)?.short ?? 'Everyone';

export const COOLDOWNS = [0, 5, 10, 30, 60, 300];
export const withValue = (list: number[], n: number) => (list.includes(n) ? list : [...list, n].sort((a, b) => a - b));

/** A wait in a few characters: 30s, 5m, 1h. */
export function short(n: number) {
  if (n === 0) return 'None';
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.round(n / 60)}m`;
  return `${Math.round(n / 3600)}h`;
}
export function wait(n: number) {
  if (n === 0) return 'No wait';
  if (n < 60) return `${n} seconds`;
  if (n < 3600) return n === 60 ? '1 minute' : `${Math.round(n / 60)} minutes`;
  return '1 hour';
}

export function WhoChoice({ value, min = 'everyone', onChange, disabled, label = 'Who can use it' }: {
  value: UserLevel; min?: UserLevel; onChange: (v: UserLevel) => void; disabled?: boolean; label?: string;
}) {
  const options = LEVELS.filter((l) => ORDER.indexOf(l.value) >= ORDER.indexOf(min)).map(({ value, label }) => ({ value, label }));
  return <Choice label={label} value={value} options={options} onChange={onChange} disabled={disabled} />;
}

export function WaitChoice({ value, onChange, disabled, label = 'Cooldown' }: { value: number; onChange: (v: number) => void; disabled?: boolean; label?: string }) {
  return <Choice label={label} value={value} options={withValue(COOLDOWNS, value).map((n) => ({ value: n, label: wait(n) }))} onChange={onChange} disabled={disabled} />;
}

/** The side panel that edits one command, timer or setup. */
export function Panel({ open, title, onClose, footer, children }: { open: boolean; title: ReactNode; onClose: () => void; footer?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <Drawer open={open} onOpenChange={(o) => { if (!o) onClose(); }} ariaLabel={typeof title === 'string' ? title : undefined}
      className="w-[min(560px,100vw)] max-w-full">
      <div className="flex items-center justify-between gap-4 border-b border-border px-(--panel-inset) py-4">
        <h2 id={id} className="min-w-0 truncate text-xl font-bold tracking-[-0.02em]">{title}</h2>
        <Button variant="ghost" size="icon" className="shrink-0" aria-label="Close" onClick={onClose}><X className="size-5" aria-hidden /></Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-8 overflow-y-auto p-(--panel-inset)">{children}</div>
      {footer && <div className="flex flex-wrap items-center gap-2 border-t border-border px-(--panel-inset) py-4">{footer}</div>}
    </Drawer>
  );
}

export interface Variable { v: string; what: string }
export const VARIABLES: Variable[] = [
  { v: '${user}', what: 'The viewer who used the command' },
  { v: '${touser}', what: 'The name typed after the command, or the viewer' },
  { v: '${1}', what: 'The first word after the command (up to ${9})' },
  { v: '${args}', what: 'Everything typed after the command' },
  { v: '${channel}', what: 'Your name' },
  { v: '${count}', what: 'How many times it has been used' },
  { v: '${uptime}', what: 'How long you have been live' },
  { v: '${random.1-100}', what: 'A random number in that range' },
  { v: '${commands}', what: 'The link to every command viewers can use' },
];
export const MAX_REPLY = 500;

/** A message box with buttons that put a variable where the cursor is. */
export function MessageBox({ label, value, onChange, vars = [], max = MAX_REPLY, rows = 3, placeholder, disabled, mono }: {
  label: string; value: string; onChange: (v: string) => void; vars?: Variable[]; max?: number; rows?: number; placeholder?: string; disabled?: boolean; mono?: boolean;
}) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (v: string) => {
    const el = ref.current;
    const at = el ? el.selectionStart : value.length;
    const end = el ? el.selectionEnd : at;
    onChange((value.slice(0, at) + v + value.slice(end)).slice(0, max));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + v.length, at + v.length); });
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-4 px-1">
        <label htmlFor={id} className="text-sm font-medium">{label}</label>
        <span className="text-sm tabular-nums text-muted-foreground">{value.length}/{max}</span>
      </div>
      <textarea id={id} ref={ref} rows={rows} maxLength={max} value={value} placeholder={placeholder} disabled={disabled} spellCheck={!mono}
        onChange={(e) => onChange(e.target.value)}
        className={cn('w-full resize-y rounded-lg border border-border-strong bg-background px-3.5 py-3 text-base leading-6 outline-none transition-colors',
          'placeholder:text-muted-foreground/60 focus:border-foreground/40 focus:ring-2 focus:ring-ring/40 disabled:opacity-60',
          mono && 'font-mono text-sm')} />
      {vars.length > 0 && !disabled && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Put in a variable">
          {vars.map((x) => (
            <Tooltip key={x.v} content={x.what}><Button variant="plain" type="button" onClick={() => insert(x.v)}
              className="min-h-11 rounded-full bg-muted px-4 font-mono text-sm transition-colors hover:bg-foreground hover:text-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              {x.v}
            </Button></Tooltip>
          ))}
        </div>
      )}
    </div>
  );
}

/** Other names a command answers to, typed as chips. */
export function Aliases({ label, hint, values, onChange, max = 5, disabled, taken = [], placeholder = 'Add a name' }: {
  label: string; hint?: string; values: string[]; onChange: (v: string[]) => void; max?: number; disabled?: boolean; taken?: string[]; placeholder?: string;
}) {
  const id = useId();
  const [text, setText] = useState('');
  const add = () => {
    const a = text.trim().replace(/^!+/, '').toLowerCase();
    setText('');
    if (a && !values.includes(a) && !taken.includes(a) && values.length < max) onChange([...values, a]);
  };
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="px-1 text-sm font-medium">{label}</label>
      <div className="flex min-h-11 flex-wrap items-center gap-2 rounded-lg border border-border-strong bg-background px-2 py-1 focus-within:border-foreground/40 focus-within:ring-2 focus-within:ring-ring/40">
        {values.map((a) => (
          <span key={a} className="inline-flex items-center gap-1 rounded-full bg-muted py-1 pl-4 pr-1 font-mono text-sm">
            !{a}
            {!disabled && (
              <Button variant="plain" type="button" aria-label={`Remove !${a}`} onClick={() => onChange(values.filter((x) => x !== a))}
                className="grid size-8 place-items-center rounded-full hover:bg-foreground hover:text-background focus-visible:outline-2 focus-visible:outline-ring">
                <X className="size-4" aria-hidden />
              </Button>
            )}
          </span>
        ))}
        {!disabled && values.length < max && (
          <Input classNames={{root:"contents",field:"contents",input:"min-h-9 min-w-32 flex-1 bg-transparent px-2 font-mono text-sm outline-none placeholder:font-sans placeholder:text-muted-foreground/60"}} id={id} value={text} placeholder={values.length ? 'Add another' : placeholder}
            onChange={nextText => setText(nextText.replace(/\s/g, ''))} onBlur={add}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ' || e.key === ',') { e.preventDefault(); add(); }
              if (e.key === 'Backspace' && !text && values.length) onChange(values.slice(0, -1));
            }}
             />
        )}
        {disabled && values.length === 0 && <span className="px-2 text-sm text-muted-foreground">None</span>}
      </div>
      {hint && <p className="px-1 text-sm text-muted-foreground">{hint}</p>}
    </div>
  );
}

export type ChatLine = { name: string; text: ReactNode; bot?: boolean } | { note: string };

/** A couple of lines of chat, to show how a reply reads. */
export function ChatPreview({ lines }: { lines: ChatLine[] }) {
  return (
    <div aria-live="polite" className="flex flex-col gap-2 rounded-3xl bg-black p-4 text-sm leading-6 text-white dark:bg-white/10">
      {lines.map((l, i) => 'note' in l
        ? <p key={i} className="text-white/70">{l.note}</p>
        : (
          <p key={i} className="break-words">

            <span className={cn('font-semibold', l.bot ? 'text-sky-300' : 'text-white/80')}>{l.name}</span>: {l.text}
          </p>
        ))}
    </div>
  );
}
