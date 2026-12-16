import { Card } from '@/components/motion/card';
import type { PlatformView } from './Platforms';
// /app/announcements: what the bot says in chat when something happens, like
// a follow or a raid. Pick a moment on the left, change its words on the
// right; changes save a moment after typing stops. The rules match
// crates/moomu-core/src/chat_alerts.rs, which checks them again. What plays
// on stream is the Alerts page.
import { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Switch } from '@/components/motion/switch';
import { BRANDS, Mark, Named } from '@/app/brand/platforms';
import { A, go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, NumberBox, Setting, Settings, useView } from '../kit';
import { Loading, Page } from '../page';
import { ChatPreview } from '../commands/parts';

interface ChatAlert { enabled: boolean; message: string }
interface ChatSettings { alerts: Record<string, ChatAlert>; raidMin: number; bitsMin: number; charityMin: number; watchStreakMin: number; adAutomatic: boolean }
interface Info { id: string; label: string; default: string; variables: string[]; platform: PlatformView['platform'] }
interface Group { id: string; title: string; desc: string; alerts: Info[] }
interface View { settings: ChatSettings; groups: Group[]; needsGrant: string[]; permission: 'ok' | 'missing' | 'expired'; sender: { kind: 'moomu' | 'streamer'; login?: string } }

// The moments that also play an alert on stream come first, in the Alerts page's order.
const FIRST = ['follows', 'subs', 'resubs', 'mass', 'gifts', 'support', 'bits', 'raids'];
const rank = (id: string) => (FIRST.includes(id) ? FIRST.indexOf(id) : FIRST.length);
const ALLOW = '/auth/twitch/start?scopes=alerts&next=/app/announcements';
const MAX = 500;
const SAMPLES: Record<string, string> = { user: 'Cedar', target: 'Rowan', count: '3', amount: '100', months: '6', viewers: '42', bits: '100', tier: '1' };
const name = (g: Group) => g.title.replace(/ alerts$/i, '');

/** What stops a message from saving: the same checks the server makes. */
function problem(info: Info, message: string) {
  const text = message.trim();
  if (!text) return 'Write a message, or put back the default.';
  if ([...text].length > MAX) return `It can be ${MAX} characters at most.`;
  const bad = [...text.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1].trim()).find((v) => !info.variables.includes(v));
  if (bad === undefined) return null;
  return `\${${bad}} isn’t a variable here. ${info.variables.length ? `This one can use ${info.variables.map((v) => `\${${v}}`).join(', ')}.` : 'This one has none.'}`;
}

export function Announcements() {
  const platforms = useView<PlatformView[]>('platforms');
  const active = platforms.view?.filter(p => p.enabled && p.account && p.capabilities.chatSend) ?? [];
  const usesTwitch = active.some(p => p.platform === 'twitch');
  const v = useView<View>('chat-alerts');
  const { can, channel } = useChannel();
  const showToast = useToast();
  const path = usePath();
  const open = useQuery().get('open');
  const [draft, setDraft] = useState<ChatSettings | undefined>();
  const [state, setState] = useState<'saved' | 'saving' | 'waiting' | null>(null);
  const sent = useRef<string>('');
  const writes = useRef(Promise.resolve());
  const queued = useRef(0);
  const { api, set: accept } = v;

  useEffect(() => {
    if (v.view && !draft) { setDraft(v.view.settings); sent.current = JSON.stringify(v.view.settings); }
  }, [v.view, draft]);

  const infos = useMemo(() => v.view?.groups.flatMap((g) => g.alerts) ?? [], [v.view]);
  const valid = draft ? infos.every((i) => !draft.alerts[i.id] || !problem(i, draft.alerts[i.id].message)) : false;

  // Save a moment after the last change, once every message passes.
  useEffect(() => {
    if (!draft || !can.edit) return;
    const body = JSON.stringify(draft);
    if (body === sent.current && queued.current === 0) { setState(null); return; }
    if (!valid) { setState('waiting'); return; }
    setState('saving');
    let current = true;
    const t = window.setTimeout(() => {
      ++queued.current;
      writes.current = writes.current.then(async () => {
        try {
          const r = await api.post<View>('chat-alerts', draft);
          sent.current = body;
          if (current) { accept(r); setState('saved'); }
        } catch (x) {
          if (current) {
            setState(null);
            showToast({ title: 'That didn’t save', description: (x as Error).message, status: 'error' });
          }
        } finally {
          --queued.current;
        }
      });
    }, 700);
    return () => { current = false; window.clearTimeout(t); };
  }, [draft, valid, can.edit, api, accept, showToast]);

  const status = state === 'saving' ? 'Saving' : state === 'waiting' ? 'Fix the message to save' : state === 'saved' ? 'Saved' : null;

  return (
    <Page title="announcements" lead={<>Send a message in the chat where the event happened. For on-screen alerts, open <A className="text-brand-ink" href="/app/alerts">Alerts</A>.</>}
      actions={status ? <span role="status" className="inline-flex min-h-11 items-center text-sm text-muted-foreground">{status}</span> : undefined}>
      <Loading data={platforms.view && v.view && draft ? { view: v.view, s: draft } : undefined} error={platforms.error || v.error} retry={platforms.error ? platforms.reload : v.reload}>
        {({ view, s }) => {
          // The server declares one destination per rule. Keep inactive rules
          // intact when saving a different platform's copy.
          const groups = view.groups.map(g => {
            const alerts = g.alerts.filter(a => active.some(p => p.platform === a.platform));
            const title = g.id === 'support' ? [...new Set(alerts.map(a => ['superchat','sticker'].includes(a.id) ? 'Supers' : a.label))].join(' · ') : g.title;
            return { ...g, alerts, title };
          }).filter(g => g.alerts.length).sort((a, b) => rank(a.id) - rank(b.id));
          const group = groups.find((g) => g.id === open) ?? groups[0];
          const pick = (id: string) => go(`${path}?open=${id}`, { replace: true });
          const onCount = (g: Group) => g.alerts.filter((a) => s.alerts[a.id]?.enabled).length;
          const setGroup = (g: Group, on: boolean) => setDraft({ ...s, alerts: Object.fromEntries(Object.entries(s.alerts).map(([k, a]) => [k, g.alerts.some((x) => x.id === k) ? { ...a, enabled: on } : a])) });
          const wantsGrant = usesTwitch && view.permission === 'missing' && groups.some((g) => view.needsGrant.includes(g.id) && g.alerts.some((a) => a.platform === 'twitch' && s.alerts[a.id]?.enabled));
          if (!group) return <p className="text-sm text-muted-foreground">Connect a channel with chat in <A href="/app/platforms" className="text-brand-ink">Connections</A> to set up announcements.</p>;
          return (
            <div className="flex flex-col gap-8">
              {wantsGrant && (
                <Card size="compact" className="flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center sm:justify-between">
                  <p className="max-w-[56ch] text-sm leading-6">
                    {can.own ? 'Charity, ad break, hype train, prediction and poll announcements need you to allow them on Twitch first.' : `Some of these need ${channel.name} to allow them on Twitch first.`}
                  </p>
                  {can.own && <ButtonLink href={ALLOW} variant="secondary" className="min-h-11 shrink-0"><Mark brand="twitch" className="size-5" />Allow on Twitch</ButtonLink>}
                </Card>
              )}
              <div className="grid gap-8 lg:grid-cols-[16rem_1fr]">
                <Choice label="Moment" value={group.id} onChange={pick} className="w-full lg:hidden" options={groups.map((g) => ({ value: g.id, label: name(g) }))} />
                <nav aria-label="Moments" className="hidden flex-col gap-1 lg:flex">
                  {groups.map((g) => {
                    return (
                      <Button variant="plain" key={g.id} type="button" aria-current={g.id === group.id ? 'true' : undefined} onClick={() => pick(g.id)}
                        className={cn('flex min-h-11 items-center justify-between gap-4 rounded-2xl px-4 text-left text-sm transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring',
                          g.id === group.id && 'bg-foreground font-semibold text-background hover:bg-foreground')}>
                        <span className="min-w-0 text-balance">{name(g)}</span>
                        <span className="inline-flex shrink-0 items-center gap-1.5">
                          {[...new Set(g.alerts.map(a => a.platform))].sort().map(p =>
                            <Mark key={p} brand={p} title={BRANDS[p].name} className={cn('size-3.5', g.id === group.id && 'text-current dark:text-current')} />
                          )}
                        </span>
                      </Button>
                    );
                  })}
                </nav>
                <section key={group.id} className="flex min-w-0 flex-col gap-8" aria-labelledby="moment-title">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h2 id="moment-title" className="text-xl font-bold tracking-[-0.02em]">{name(group)}</h2>
                      {group.desc && <p className="mt-1 max-w-[60ch] text-sm leading-6 text-muted-foreground">{group.desc}</p>}
                    </div>
                    {group.alerts.length === 1
                      ? <Switch checked={onCount(group) > 0} disabled={!can.edit} ariaLabel={`${name(group)} in chat`} onCheckedChange={(on) => setGroup(group, on)} />
                      : <span className="shrink-0 text-sm text-muted-foreground">{onCount(group)} of {group.alerts.length} on</span>}
                  </div>
                  {group.alerts.map((a) => s.alerts[a.id] && (
                    <Message key={a.id} info={a} alert={s.alerts[a.id]} many={group.alerts.length > 1} ro={!can.edit}
                      sender={a.platform !== 'youtube' && view.sender.kind === 'moomu' ? 'MoomuBot' : active.find(p => p.platform === a.platform)?.account?.name || channel.name}
                      onChange={(p) => setDraft({ ...s, alerts: { ...s.alerts, [a.id]: { ...s.alerts[a.id], ...p } } })} />
                  ))}
                  <Extras group={group.id} s={s} ro={!can.edit} set={(p) => setDraft({ ...s, ...p })} />
                </section>
              </div>
            </div>
          );
        }}
      </Loading>
    </Page>
  );
}

function Message({ info, alert, many, ro, sender, onChange }: { info: Info; alert: ChatAlert; many: boolean; ro: boolean; sender: string; onChange: (p: Partial<ChatAlert>) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = `msg-${info.id}`;
  const bad = problem(info, alert.message);
  const samples: Record<string,string> = { ...SAMPLES, amount: ['superchat','sticker'].includes(info.id) ? '4.99 USD' : SAMPLES.amount };
  const example = alert.message.replace(/^\/me\s+/, '').replace(/\$\{([^}]*)\}/g, (_, x: string) => samples[x.trim()] ?? `[${x.trim()}]`);
  const insert = (v: string) => {
    const el = ref.current;
    const text = `\${${v}}`;
    const at = el?.selectionStart ?? alert.message.length;
    const end = el?.selectionEnd ?? at;
    onChange({ message: alert.message.slice(0, at) + text + alert.message.slice(end) });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + text.length, at + text.length); });
  };
  return (
    <div className={cn('flex flex-col gap-4', many && 'border-t border-border pt-8 first-of-type:border-t-0 first-of-type:pt-0')}>
      <div className="flex min-h-11 items-center justify-between gap-4">
        <label htmlFor={id} className="flex flex-wrap items-center gap-x-3 gap-y-1 font-semibold"><Named brand={info.platform} /><span className="font-normal text-muted-foreground">{many ? info.label : 'Message'}</span></label>
        <div className="flex items-center gap-2">
          {!ro && alert.message !== info.default && (
            <Button variant="ghost" className="min-h-11" onClick={() => onChange({ message: info.default })}><RotateCcw className="size-4" aria-hidden />Default</Button>
          )}
          {many && <Switch checked={alert.enabled} disabled={ro} ariaLabel={`${info.label} in chat`} onCheckedChange={(enabled) => onChange({ enabled })} />}
        </div>
      </div>
      <textarea id={id} ref={ref} rows={2} maxLength={MAX} value={alert.message} disabled={ro}
        aria-invalid={bad ? true : undefined} aria-describedby={bad ? `${id}-error` : undefined}
        onChange={(e) => onChange({ message: e.target.value.replace(/[\r\n]+/g, ' ') })}
        className={cn('w-full resize-y rounded-2xl border bg-transparent px-4 py-3 text-base leading-6 outline-none transition-colors focus:ring-2 disabled:opacity-60',
          bad ? 'border-danger focus:ring-danger/25' : 'border-border focus:border-foreground/40 focus:ring-ring/40')} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!ro && info.variables.length > 0 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Put in a variable">
            {info.variables.map((x) => (
              <Button variant="plain" key={x} type="button" onClick={() => insert(x)}
                className="min-h-11 rounded-full bg-muted px-4 font-mono text-sm transition-colors hover:bg-foreground hover:text-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                {`\${${x}}`}
              </Button>
            ))}
          </div>
        )}
        <span className="ml-auto text-sm tabular-nums text-muted-foreground">{[...alert.message].length}/{MAX}</span>
      </div>
      {bad ? <p id={`${id}-error`} role="alert" className="text-sm text-danger">{bad} It saves once that’s fixed.</p>
        : <ChatPreview lines={[{ name: sender, text: example, bot: true }]} />}
    </div>
  );
}

function Extras({ group, s, ro, set }: { group: string; s: ChatSettings; ro: boolean; set: (p: Partial<ChatSettings>) => void }) {
  const row = (title: string, desc: string | undefined, key: 'raidMin' | 'bitsMin' | 'watchStreakMin' | 'charityMin', max: number, decimals = 0) => (
    <Settings><Setting title={title} desc={desc}>
      <NumberBox label={title} value={s[key]} max={max} decimals={decimals} disabled={ro} onCommit={(n) => set({ [key]: n })} />
    </Setting></Settings>
  );
  if (group === 'raids') return row('Fewest raiders', 'Smaller raids pass quietly.', 'raidMin', 1_000_000);
  if (group === 'bits') return row('Fewest bits', undefined, 'bitsMin', 1_000_000);
  if (group === 'streaks') return row('Fewest streams in a row', undefined, 'watchStreakMin', 10_000);
  if (group === 'charity') return row('Smallest donation', 'In US dollars.', 'charityMin', 1_000_000, 2);
  if (group === 'ads') return (
    <Settings><Setting title="Automatic ad breaks" desc="Also announce the ads Twitch runs on your ad schedule.">
      <Switch checked={s.adAutomatic} disabled={ro} ariaLabel="Automatic ad breaks" onCheckedChange={(adAutomatic) => set({ adAutomatic })} />
    </Setting></Settings>
  );
  return null;
}
