import { StatefulButton } from '@/components/motion/button/stateful';
// All destinations share a timer's settings, but each chat has its own clock.
import { useEffect, useState } from 'react';
import { ChevronDown, Plus, Send } from 'lucide-react';
import { PLATFORM, type Platform } from '@/app/api';
import { Named } from '@/app/brand/platforms';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/motion/dropdown-menu';
import { Input } from '@/components/motion/input';
import { MessageStatus } from '@/components/motion/message-status';
import { Switch } from '@/components/motion/switch';
import { Tooltip } from '@/components/motion/tooltip';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { useUnsavedChanges } from '../unsaved';
import { Choice, Setting, Settings } from '../kit';
import { Section } from '../page';
import type { Bot } from './Commands';
import { MessageBox, Panel, VARIABLES, withValue } from './parts';
import type { BotTimer, BotView, TimerPlatform, TimerStatus } from './types';

const INTERVALS = [5, 10, 15, 30, 60];
const LINES = [0, 1, 5, 10, 20];
const TIMER_VARIABLES = VARIABLES.filter((v) => ['${channel}', '${uptime}', '${commands}', '${random.1-100}'].includes(v.v));
const MAX = 20;

const minutes = (n: number) => (n < 60 ? `${n} minutes` : n === 60 ? '1 hour' : n % 60 === 0 ? `${n / 60} hours` : `${Math.floor(n / 60)} h ${n % 60} min`);

function next(st: TimerStatus | undefined, now: number) {
  if (!st) return '';
  switch (st.waiting) {
    case 'off': return 'Timer off';
    case 'bot': return 'Bot off';
    case 'live': return 'Waiting for stream';
    case 'platform': return 'Platform off';
    case 'relink': return 'Reconnect account';
    case 'unavailable': return 'Chat unavailable';
    case 'quiet': return 'Waiting for chat to resume';
    case 'chat': return st.linesNeeded === 1 ? '1 more message' : `${st.linesNeeded} more messages`;
  }
  if (!st.nextAt) return '';
  const m = Math.ceil((st.nextAt - now) / 60_000);
  if (m <= 0) return 'Due now';
  if (m < 60) return `Next in ${m} min`;
  return `Next at ${new Date(st.nextAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

function TimerProgress({ view, timer, now }: { view: BotView; timer: BotTimer; now: number }) {
  if (!timer.enabled) return <span>Timer off</span>;
  if (!view.settings.enabled) return <span>Bot off</span>;
  if (!view.timerPlatforms) return <span>Chat status unavailable</span>;
  if (!view.timerPlatforms.length) return <span>No linked chats</span>;
  return alphabetic(view.timerPlatforms).map(({ platform, timers }) => (
    <span key={platform} className="inline-flex items-center gap-1.5">
      <Named brand={platform} className="font-medium text-foreground" />
      {next(timers.find(t => t.id === timer.id), now)}
    </span>
  ));
}

const alphabetic = (chats: TimerPlatform[]) => [...chats].sort((a, b) => a.platform.localeCompare(b.platform));

const blank = (): BotTimer => ({ id: '', name: '', message: '', interval: 15, lines: 5, liveOnly: true, enabled: true });

export function Timers({ bot }: { bot: Bot }) {
  const { view, save } = bot;
  const s = view.settings;
  const { can } = useChannel();
  const showToast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  const editing = open === 'new' ? blank() : s.timers.find(t => t.id === open);

  const sendNow = async (platform: Platform) => {
    if (!editing?.id) return false;
    try {
      await bot.post(`bot/timers/${encodeURIComponent(editing.id)}/send?platform=${platform}`);
      showToast({ title: `Posted ${editing.name} to ${PLATFORM[platform]}`, status: 'success' });
      return true;
    } catch (x) {
      showToast({ title: 'That didn’t post', description: (x as Error).message, status: 'error' });
      return false;
    }
  };

  return (
    <Section title="Timers" lead="Each chat has its own countdown. Only viewer messages in that chat count toward its next post."
      actions={can.edit ? <Button variant="primary" className="min-h-11" disabled={s.timers.length >= MAX} onClick={() => setOpen('new')}><Plus className="size-4" aria-hidden />New timer</Button> : undefined}>
      {s.timers.length === 0 && <p className="text-sm text-muted-foreground">No timers yet. One that shares your Discord every half hour is a good start.</p>}
      {s.timers.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {s.timers.map((t) => (
            <li key={t.id} className={cn('flex items-center gap-2 py-2 sm:gap-4', !t.enabled && 'text-muted-foreground')}>
              <Button variant="plain" type="button" onClick={() => setOpen(t.id)}
                className="flex min-h-11 min-w-0 flex-1 flex-col items-start gap-1 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                <span className="flex w-full flex-wrap items-baseline justify-between gap-x-4">
                  <span className={cn('font-semibold [overflow-wrap:anywhere]', t.enabled && 'text-foreground')}>{t.name}</span>
                  <span className="text-sm text-muted-foreground">{minutes(t.interval)} · {t.lines === 0 ? 'Time only' : t.lines === 1 ? '1 viewer message' : `${t.lines} viewer messages`}</span>
                </span>
                <span className="line-clamp-2 max-w-full text-sm leading-6 [overflow-wrap:anywhere]">{t.message}</span>
                <span className="mt-1 flex flex-wrap gap-x-5 gap-y-1.5 text-[13px] text-muted-foreground tabular-nums">
                  <TimerProgress view={view} timer={t} now={now} />
                </span>
              </Button>
              <Switch checked={t.enabled} disabled={!can.edit} ariaLabel={`${t.name} on or off`}
                onCheckedChange={(on) => bot.change((s) => ({ ...s, timers: s.timers.map((x) => x.id === t.id ? { ...x, enabled: on } : x) }))} />
            </li>
          ))}
        </ul>
      )}
      <TimerPanel key={String(open)} open={editing !== undefined} timer={editing ?? blank()} isNew={open === 'new'} ro={!can.edit}
        platforms={view.timerPlatforms && alphabetic(view.timerPlatforms)} now={now}
        canSend={s.enabled && !!editing?.enabled} onSend={sendNow} onClose={() => setOpen(null)}
        onDelete={async () => {
          if (!editing?.id) return;
          const index = s.timers.findIndex((t) => t.id === editing.id);
          await bot.remove(
            (s) => ({ ...s, timers: s.timers.filter((t) => t.id !== editing.id) }),
            `Deleted ${editing.name}`,
            (s) => ({ ...s, timers: [...s.timers.slice(0, index), editing, ...s.timers.slice(index)] }),
          );
          setOpen(null);
        }}
        onSave={async (t) => {
          if (await save((s) => ({
            ...s,
            timers: open === 'new' ? [...s.timers, t] : s.timers.map((x) => x.id === open ? { ...t, enabled: x.enabled } : x),
          }), open === 'new' ? `Added ${t.name.trim()}` : `Saved ${t.name.trim()}`)) setOpen(null);
        }} />
    </Section>
  );
}

function TimerPanel({ open, timer, isNew, ro, platforms, now, canSend, onSend, onSave, onDelete, onClose }: {
  open: boolean; timer: BotTimer; isNew: boolean; ro: boolean; platforms?: TimerPlatform[]; now: number; canSend: boolean;
  onSend: (platform: Platform) => Promise<boolean>; onSave: (t: BotTimer) => Promise<void>; onDelete: () => Promise<void>; onClose: () => void;
}) {
  const [draft, setDraft] = useState(timer);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sending, setSending] = useState<Platform | null>(null);
  const [sent, setSent] = useState<Platform | null>(null);
  useEffect(() => {
    if (!sent) return;
    const timeout = window.setTimeout(() => setSent(null), 3500);
    return () => window.clearTimeout(timeout);
  }, [sent]);
  const busy = saving || deleting || sending !== null;
  const set = (p: Partial<BotTimer>) => setDraft((d) => ({ ...d, ...p }));
  const ready = !!draft.name.trim() && !!draft.message.trim();
  const changed = JSON.stringify({ ...draft, enabled: timer.enabled }) !== JSON.stringify(timer);
  useUnsavedChanges(open && !ro && changed);
  const blocked = !canSend ? 'Turn the bot and this timer on first' : changed ? 'Save changes before posting'
    : !platforms?.some(p => p.canSend) ? 'No chat is available right now' : undefined;
  const send = async (platform: Platform) => {
    if (busy || blocked || !platforms?.some(p => p.platform === platform && p.canSend)) return;
    setSent(null);
    setSending(platform);
    try {
      if (await onSend(platform)) setSent(platform);
    } finally { setSending(null); }
  };
  const submit = async () => {
    if (ro || !ready || !changed || busy) return;
    setSaving(true);
    try { await onSave(draft); } finally { setSaving(false); }
  };
  return (
    <Panel open={open} onClose={() => { if (!saving && !deleting) onClose(); }} title={isNew ? 'New timer' : timer.name}
      footer={ro ? <Button variant="secondary" className="ml-auto min-h-11" onClick={onClose}>Close</Button> : <>
        {!isNew && <DeleteButton disabled={busy} showLabel labels={{ delete: 'Delete', confirm: `Delete ${timer.name}?` }} onDelete={async () => {
          if (busy) return;
          setDeleting(true);
          try { await onDelete(); } finally { setDeleting(false); }
        }} />}
        {!isNew && <DropdownMenu>
          <Tooltip content={blocked}>
            <span className="inline-flex" tabIndex={blocked ? 0 : undefined}>
              <DropdownMenuTrigger disabled={busy || !!blocked}>
                <StatefulButton state={sending ? 'loading' : 'idle'} loadingText={'Posting…'} variant="ghost" className="min-h-11 gap-1.5 px-2" disabled={busy || !!blocked}>
                  <Send className="hidden size-4 sm:inline" aria-hidden />Post now<ChevronDown className="size-3.5" aria-hidden />
                </StatefulButton>
              </DropdownMenuTrigger>
            </span>
          </Tooltip>
          <DropdownMenuContent side="top" align="center" className="w-60">
            <p className="px-3 py-2 text-xs leading-5 text-muted-foreground">Skip the wait and restart this timer in one chat.</p>
            {platforms?.map(p => (
              <DropdownMenuItem key={p.platform} disabled={!p.canSend || busy || !!blocked} className="min-h-11" textValue={PLATFORM[p.platform]}
                onSelect={() => void send(p.platform)}>
                Post to <Named brand={p.platform} />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>}
        <StatefulButton state={saving ? 'loading' : 'idle'} loadingText={'Saving'} variant="primary" className="ml-auto min-h-11" disabled={busy || !ready || !changed} onClick={() => void submit()}>{isNew ? 'Add timer' : 'Save'}</StatefulButton>
      </>}>
      <form inert={saving || deleting} aria-busy={saving || deleting} className="flex flex-col gap-8" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Input label="Name, only you see it" placeholder="Discord reminder" maxLength={40} value={draft.name} onChange={(name) => set({ name })} disabled={ro} autoFocus={isNew} classNames={{ input: 'min-h-11' }} />
        <MessageBox label="Message" value={draft.message} onChange={(message) => set({ message })} vars={TIMER_VARIABLES} disabled={ro} placeholder="Our Discord is where clips and schedules land first." />
        <Settings>
          <Setting title="Time between posts">
            <Choice label="Time between posts" value={draft.interval} disabled={ro} onChange={(interval) => set({ interval })}
              options={withValue(INTERVALS, draft.interval).map((n) => ({ value: n, label: minutes(n) }))} />
          </Setting>
          <Setting title="Viewer messages per chat" desc={draft.lines === 0 ? 'This timer can post in a silent chat.' : 'Each chat counts from its last post. Messages from you and the bot don’t count.'}>
            <Choice label="Viewer messages per chat" value={draft.lines} disabled={ro} onChange={(lines) => set({ lines })}
              options={withValue(LINES, draft.lines).map((n) => ({ value: n, label: n === 0 ? 'Time only' : n === 1 ? '1 message' : `${n} messages` }))} />
          </Setting>
        </Settings>
        <fieldset className="min-w-0">
          <legend className="font-semibold">Automatic posts</legend>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            Each chat has its own countdown. {draft.lines > 0 && 'After five minutes of silence, that chat waits for a new viewer message. '}
            Timers in the same chat stay at least 30 seconds apart.
          </p>
          {platforms?.length ? <Settings>
            {platforms.map(({ platform, timers }) => {
              const status = !changed && next(timers.find(t => t.id === timer.id), now);
              // Only persistent chat supports scheduling outside a live stream.
              const offline = platform === 'twitch';
              return (
                <Setting key={platform} title={<span className="inline-flex flex-wrap items-center gap-2">
                  <Named brand={platform} />
                  {(sending === platform || sent === platform) && (
                    <MessageStatus showLabel status={sending === platform ? 'sending' : 'sent'} />
                  )}
                </span>} desc={status || undefined}>
                  {offline && !ro ? <Choice<'live' | 'any'> label={`When to post on ${PLATFORM[platform]}`}
                    value={draft.liveOnly ? 'live' : 'any'} onChange={mode => set({ liveOnly: mode === 'live' })}
                    options={[{ value: 'live', label: 'Live only' }, { value: 'any', label: 'Live and offline' }]} />
                    : <span className="text-sm font-medium">{offline && !draft.liveOnly ? 'Live and offline' : 'Live only'}</span>}
                </Setting>
              );
            })}
          </Settings> : <p className="mt-3 text-sm">
            {platforms ? 'No chats linked. Connect a platform before this timer can post.' : 'Chat status unavailable. Reload to check your connections.'}
          </p>}
        </fieldset>
      </form>
    </Panel>
  );
}
