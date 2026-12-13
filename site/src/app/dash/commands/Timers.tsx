// The Timers tab: messages the bot posts on a schedule, waiting for chat to
// be active so it never talks to an empty room.
import { useEffect, useState } from 'react';
import { Plus, Send } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, Setting, Settings } from '../kit';
import { Section } from '../page';
import type { Bot } from './Commands';
import { MessageBox, Panel, VARIABLES, withValue } from './parts';
import type { BotTimer, BotView, TimerStatus } from './types';

const INTERVALS = [5, 10, 15, 30, 60];
const LINES = [0, 1, 5, 10, 20];
const TIMER_VARIABLES = VARIABLES.filter((v) => ['${channel}', '${uptime}', '${commands}', '${random.1-100}'].includes(v.v));
const MAX = 20;

const minutes = (n: number) => (n < 60 ? `${n} minutes` : n === 60 ? '1 hour' : n % 60 === 0 ? `${n / 60} hours` : `${Math.floor(n / 60)} h ${n % 60} min`);

function next(st: TimerStatus | undefined, now: number) {
  if (!st) return '';
  switch (st.waiting) {
    case 'off': return 'Off';
    case 'bot': return 'Waits for the bot to be on';
    case 'live': return 'Waits for you to go live';
    case 'chat': return st.linesNeeded === 1 ? 'Waits for 1 more chat line' : `Waits for ${st.linesNeeded} more chat lines`;
  }
  if (!st.nextAt) return '';
  const m = Math.round((st.nextAt - now) / 60_000);
  if (m <= 0) return 'Next, with the next chat line';
  if (m === 1) return 'Next in about a minute';
  if (m < 60) return `Next in about ${m} minutes`;
  return `Next at ${new Date(st.nextAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

const blank = (): BotTimer => ({ id: '', name: '', message: '', interval: 15, lines: 5, liveOnly: true, enabled: true });

export function Timers({ bot }: { bot: Bot }) {
  const { view, save } = bot;
  const s = view.settings;
  const { can, api } = useChannel();
  const showToast = useToast();
  const [open, setOpen] = useState<number | 'new' | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const editing = open === 'new' ? blank() : open !== null ? s.timers[open] : undefined;

  const sendNow = async (t: BotTimer) => {
    try {
      bot.set(await api.post<BotView>(`bot/timers/${encodeURIComponent(t.id)}/send`));
      showToast({ title: `Posted ${t.name} in your chat`, status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t post', description: (x as Error).message, status: 'error' });
    }
  };

  return (
    <Section title="Timers" lead="Messages the bot posts on a schedule. A timer can wait for chat to be active, so it never talks to an empty room."
      actions={can.edit ? <Button variant="primary" className="min-h-11" disabled={s.timers.length >= MAX} onClick={() => setOpen('new')}><Plus className="size-4" aria-hidden />New timer</Button> : undefined}>
      {s.timers.length === 0 && <p className="text-sm text-muted-foreground">No timers yet. One that shares your Discord every half hour is a good start.</p>}
      {s.timers.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {s.timers.map((t, i) => (
            <li key={t.id || i} className={cn('flex items-center gap-4 py-2', !t.enabled && 'text-muted-foreground')}>
              <button type="button" onClick={() => setOpen(i)}
                className="flex min-h-11 min-w-0 flex-1 flex-col items-start gap-1 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                <span className="flex w-full flex-wrap items-baseline justify-between gap-x-4">
                  <span className={cn('font-semibold', t.enabled && 'text-foreground')}>{t.name}</span>
                  <span className="text-sm text-muted-foreground">Every {minutes(t.interval)} · {next(view.timers.find((x) => x.id === t.id), now)}</span>
                </span>
                <span className="line-clamp-2 text-sm leading-6">{t.message}</span>
              </button>
              <Switch checked={t.enabled} disabled={!can.edit} ariaLabel={`${t.name} on or off`}
                onCheckedChange={(on) => void save({ ...s, timers: s.timers.map((x, j) => (j === i ? { ...x, enabled: on } : x)) }, `${t.name} ${on ? 'on' : 'off'}`)} />
            </li>
          ))}
        </ul>
      )}
      <TimerPanel key={String(open)} open={editing !== undefined} timer={editing ?? blank()} isNew={open === 'new'} ro={!can.edit}
        canSend={s.enabled && !!editing?.enabled && open !== 'new'} onSend={() => editing && void sendNow(editing)} onClose={() => setOpen(null)}
        onDelete={async () => { if (typeof open === 'number' && await save({ ...s, timers: s.timers.filter((_, j) => j !== open) }, `Deleted ${editing?.name}`, s)) setOpen(null); }}
        onSave={async (t) => {
          const timers = open === 'new' ? [...s.timers, t] : s.timers.map((x, j) => (j === open ? t : x));
          if (await save({ ...s, timers }, open === 'new' ? `Added ${t.name.trim()}` : `Saved ${t.name.trim()}`)) setOpen(null);
        }} />
    </Section>
  );
}

function TimerPanel({ open, timer, isNew, ro, canSend, onSend, onSave, onDelete, onClose }: {
  open: boolean; timer: BotTimer; isNew: boolean; ro: boolean; canSend: boolean; onSend: () => void; onSave: (t: BotTimer) => Promise<void>; onDelete: () => Promise<void>; onClose: () => void;
}) {
  const [draft, setDraft] = useState(timer);
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<BotTimer>) => setDraft((d) => ({ ...d, ...p }));
  const ready = !!draft.name.trim() && !!draft.message.trim();
  const changed = isNew || JSON.stringify(draft) !== JSON.stringify(timer);
  const submit = async () => {
    if (ro || !ready) return;
    setBusy(true);
    try { await onSave(draft); } finally { setBusy(false); }
  };
  return (
    <Panel open={open} onClose={onClose} title={isNew ? 'New timer' : timer.name}
      footer={ro ? <Button variant="secondary" className="ml-auto min-h-11" onClick={onClose}>Close</Button> : <>
        {!isNew && <DeleteButton className="min-h-11" labels={{ delete: 'Delete', confirm: `Delete ${timer.name}?` }} onDelete={onDelete} />}
        {!isNew && <Button variant="ghost" className="min-h-11" disabled={!canSend} onClick={onSend} title={canSend ? undefined : 'Turn the bot and this timer on first'}><Send className="size-4" aria-hidden />Post now</Button>}
        <Button variant="primary" className="ml-auto min-h-11" disabled={busy || !ready || !changed} onClick={() => void submit()}>{busy ? 'Saving' : isNew ? 'Add timer' : 'Save'}</Button>
      </>}>
      <form className="flex flex-col gap-8" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Input label="Name, only you see it" placeholder="Discord reminder" maxLength={40} value={draft.name} onChange={(name) => set({ name })} disabled={ro} autoFocus={isNew} classNames={{ input: 'min-h-11' }} />
        <MessageBox label="Message" value={draft.message} onChange={(message) => set({ message })} vars={TIMER_VARIABLES} disabled={ro} placeholder="Our Discord is where clips and schedules land first." />
        <Settings>
          <Setting title="Post every">
            <Choice label="Post every" value={draft.interval} disabled={ro} onChange={(interval) => set({ interval })}
              options={withValue(INTERVALS, draft.interval).map((n) => ({ value: n, label: minutes(n) }))} />
          </Setting>
          <Setting title="Chat lines in between" desc="So it never posts to a quiet chat.">
            <Choice label="Chat lines in between" value={draft.lines} disabled={ro} onChange={(lines) => set({ lines })}
              options={withValue(LINES, draft.lines).map((n) => ({ value: n, label: n === 0 ? 'Any' : n === 1 ? '1 line' : `${n} lines` }))} />
          </Setting>
          <Setting title="Only while live">
            <Switch checked={draft.liveOnly} disabled={ro} ariaLabel="Only while live" onCheckedChange={(liveOnly) => set({ liveOnly })} />
          </Setting>
        </Settings>
        <p className="text-sm leading-6 text-muted-foreground">
          {draft.liveOnly ? 'While you’re live, the bot' : 'The bot'} posts this every {minutes(draft.interval)}
          {draft.lines > 0 ? `, once ${draft.lines === 1 ? 'a chat line has' : `${draft.lines} chat lines have`} come in since the last time` : ''}. Timers stay at least 30 seconds apart.
        </p>
      </form>
    </Panel>
  );
}
