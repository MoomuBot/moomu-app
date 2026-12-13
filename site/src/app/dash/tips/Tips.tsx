// /app/tips: tips coming in, the tip page and how it looks, protection from
// chargebacks, text to speech, and the Stripe account money goes to. Settings
// save as you go (POST tips/settings answers with the settings).
import { type ReactNode, useCallback, useState } from 'react';
import { ExternalLink, Search } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { Mark } from '@/app/brand/platforms';
import { go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, money, NumberBox, SaveState, Setting, Settings, Slide, ToggleSetting, useAutosave, useView } from '../kit';
import { Loading, Page, Section } from '../page';
import { ChipList } from '../pages/Moderation';
import { Look } from './Look';
import { countryName, methodName, type Tip, type TipSettings, type TipStatus, type TipsView } from './types';

const TABS = [
  { id: 'tips', label: 'Tips' },
  { id: 'page', label: 'Tip page' },
  { id: 'protection', label: 'Protection' },
  { id: 'voice', label: 'Text to speech' },
  { id: 'payouts', label: 'Payouts' },
] as const;
type Tab = (typeof TABS)[number]['id'];
type Act = 'approve' | 'reject' | 'refund' | 'block' | 'unblock';

const STATUS: Record<TipStatus, string> = {
  held: 'Waiting', shown: 'Shown', rejected: 'Turned back', refunded: 'Refunded', disputed: 'Disputed', failed: 'Failed',
};

function ago(t: number) {
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
}

const pick = (v: TipsView) => v.settings;
export interface TipsCtx { view: TipsView; s: TipSettings; set: (p: Partial<TipSettings>) => void }

export function Tips() {
  const path = usePath();
  const asked = useQuery().get('tab') ?? '';
  const tab: Tab = TABS.some((t) => t.id === asked) ? (asked as Tab) : 'tips';
  const [showTest, setShowTest] = useState(false);
  const v = useView<TipsView>(showTest ? 'tips?test=1' : 'tips', 15000);
  const onSaved = useCallback((r: TipsView) => v.set((cur) => cur && { ...cur, settings: r as unknown as TipSettings }), [v.set]); // eslint-disable-line react-hooks/exhaustive-deps
  const auto = useAutosave('tips/settings', v.view, pick, onSaved);
  const held = v.view?.tips.filter((t) => t.status === 'held').length ?? 0;

  return (
    <Page title="tips" lead="Viewers tip on your own page, paid straight into your Stripe account. moomu takes no cut." actions={<SaveState state={auto.state} />}>
      {v.view && auto.draft && <PageLink view={v.view} s={auto.draft} />}
      <Tabs value={tab} onValueChange={(t) => go(t === 'tips' ? path : `${path}?tab=${t}`, { replace: true })} variant="segment" className="max-w-full self-start overflow-x-auto">
        <TabsList aria-label="Part of tips">
          {TABS.map((t) => (
            <TabsTrigger key={t.id} value={t.id} className="min-h-11 shrink-0 px-4">
              {t.label}{t.id === 'tips' && held > 0 && <span className="ml-2 rounded-full bg-blue px-2 text-xs font-semibold leading-5 text-white">{held}</span>}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Loading data={v.view && auto.draft ? { view: v.view, s: auto.draft } : undefined} error={v.error} retry={v.reload}>
        {({ view, s }) => {
          const c: TipsCtx = { view, s, set: (p) => auto.setDraft((d) => d && { ...d, ...p }) };
          if (tab === 'page') return <Owner><Look c={c} /></Owner>;
          if (tab === 'protection') return <Owner><Protection c={c} /></Owner>;
          if (tab === 'voice') return <Owner><Voice c={c} /></Owner>;
          return (
            <div className="flex flex-col gap-8">
              {!view.platformReady && <Notice>Connecting Stripe isn’t available right now. You can still set up your tip page.</Notice>}
              <Account view={view} />
              {tab === 'payouts' ? <Payouts view={view} reload={v.reload} /> : <TipList view={view} set={v.set} showTest={showTest} setShowTest={setShowTest} />}
            </div>
          );
        }}
      </Loading>
    </Page>
  );
}

function Owner({ children }: { children: ReactNode }) {
  const { can, channel } = useChannel();
  return can.own ? <>{children}</> : <Notice>Only {channel.name} can change this.</Notice>;
}

/** The tip page's link, once Stripe can take payments. */
function PageLink({ view, s }: { view: TipsView; s: TipSettings }) {
  const acct = view.account;
  if (!acct?.chargesEnabled || !view.pageUrl) return null;
  const state = !s.enabled ? 'Paused. The page is up but doesn’t take tips.' : view.testMode ? 'Test mode, so no real money moves.' : 'Taking tips.';
  return (
    <div className="flex flex-col gap-4 rounded-3xl bg-mist p-4 text-brand-ink dark:bg-card dark:text-foreground sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1 px-2">
        <p className="truncate font-mono text-base font-semibold">{view.pageUrl.replace(/^https?:\/\//, '')}</p>
        <p className="text-sm opacity-80">{state}</p>
      </div>
      <div className="flex shrink-0 gap-2">
        <a href={view.pageUrl} target="_blank" rel="noreferrer"
          className="inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-ring dark:hover:bg-white/10">
          <ExternalLink className="size-4" aria-hidden />Open
        </a>
        <CopyButton value={view.pageUrl} showLabel labels={{ copy: 'Copy link', copied: 'Copied' }} className="min-h-11" />
      </div>
    </div>
  );
}

/** Connect Stripe, or finish setting it up. Nothing when it's ready. */
function Account({ view }: { view: TipsView }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [country, setCountry] = useState(view.account?.country || (view.countries.includes('US') ? 'US' : view.countries[0] ?? ''));
  const [busy, setBusy] = useState(false);
  const acct = view.account;
  if (acct?.chargesEnabled) return null;
  const connect = async () => {
    setBusy(true);
    try {
      location.href = (await api.post<{ url: string }>('tips/connect', { country })).url;
    } catch (x) {
      showToast({ title: 'Stripe didn’t open', description: (x as Error).message, status: 'error' });
      setBusy(false);
    }
  };
  if (!acct) {
    return (
      <section className="flex flex-col gap-6 rounded-3xl bg-blue p-8 text-white">
        <div className="flex items-center gap-4">
          <Mark brand="stripe" chip className="size-11" />
          <div>
            <h2 className="text-2xl font-bold">Take tips with Stripe</h2>
            <p className="mt-1 max-w-[56ch] text-base leading-6 text-white/85">Money goes straight to your own Stripe account. Viewers pay by card, Apple Pay, Google Pay and their local methods.</p>
          </div>
        </div>
        {can.own ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <Choice<string> label="Where you live" value={country} className="w-full sm:w-64"
              onChange={setCountry} options={[...view.countries].sort((a, b) => countryName(a).localeCompare(countryName(b))).map((c) => ({ value: c, label: countryName(c) }))} />
            <Button variant="primary" className="min-h-11" disabled={busy || !view.platformReady || !country} onClick={() => void connect()}>Connect Stripe</Button>
          </div>
        ) : <p className="text-sm text-white/85">Only the channel owner can connect Stripe.</p>}
      </section>
    );
  }
  const needs = [
    acct.stripeStatus ? `Card payments are ${acct.stripeStatus}${acct.reasons?.length ? ` (${acct.reasons.join(', ').replace(/_/g, ' ')})` : ''}.` : '',
    acct.needs?.length ? `Still needed: ${acct.needs.join(', ').replace(/_/g, ' ')}.` : '',
  ].filter(Boolean).join(' ');
  return (
    <section className="flex flex-col items-start gap-4 rounded-3xl bg-card p-6 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <h2 className="text-lg font-semibold">{acct.detailsSubmitted ? 'Stripe is checking your details' : 'Finish setting up Stripe'}</h2>
        <p className="mt-1 max-w-[60ch] text-sm leading-6 text-muted-foreground">
          {acct.detailsSubmitted ? 'Tips open as soon as Stripe is done.' : 'Stripe needs a few more details before tips can open.'} {needs}
        </p>
      </div>
      {can.own && <Button variant="primary" className="min-h-11 shrink-0" disabled={busy} onClick={() => void connect()}><Mark brand="stripe" className="size-4 text-current" />{acct.detailsSubmitted ? 'Check with Stripe' : 'Finish setup'}</Button>}
    </section>
  );
}

/* ---------------------------------------------------------------- Tips */

function TipList({ view, set, showTest, setShowTest }: { view: TipsView; set: (f: (v: TipsView | undefined) => TipsView | undefined) => void; showTest: boolean; setShowTest: (b: boolean) => void }) {
  const { api } = useChannel();
  const showToast = useToast();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | TipStatus>('all');
  const held = view.tips.filter((t) => t.status === 'held');
  const recent = view.tips.filter((t) => t.status !== 'held');
  const q = search.trim().toLowerCase();
  const shown = recent.filter((t) => (filter === 'all' || t.status === filter) && `${t.name} ${t.message}`.toLowerCase().includes(q));
  if (!view.account && view.tips.length === 0 && !view.testTips) return null;

  const act = async (t: Tip, action: Act) => {
    try {
      const next = await api.post<Tip>(`tips/${encodeURIComponent(t.id)}/${action}`);
      set((v) => v && { ...v, tips: v.tips.map((x) => (x.id === t.id ? next : x)) });
      showToast({ title: { approve: 'Sent to the stream', reject: 'Refunded', refund: 'Refunded', block: `${t.name} can’t tip you now`, unblock: `${t.name} can tip again` }[action], status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    }
  };

  return (
    <>
      {held.length > 0 && (
        <Section title={`Waiting for you · ${held.length}`} lead="Paid, not shown yet. Send each one to the stream, or refund it in full.">
          <ul className="flex flex-col gap-2">{held.map((t) => <TipRow key={t.id} t={t} act={act} />)}</ul>
        </Section>
      )}
      <Section title="Recent"
        actions={(showTest || (view.testTips ?? 0) > 0) ? (
          <Button variant="ghost" className="min-h-11" aria-pressed={showTest} onClick={() => setShowTest(!showTest)}>
            {showTest ? 'Hide test tips' : `Show test tips (${view.testTips})`}
          </Button>
        ) : undefined}>
        {(recent.length > 0 || q || filter !== 'all') && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input aria-label="Find a tip" placeholder="Names and messages" value={search} onChange={setSearch} leftIcon={<Search className="size-4" aria-hidden />}
              className="min-w-0 flex-1" classNames={{ input: 'min-h-11' }} />
            <Choice<'all' | TipStatus> label="Status" value={filter} className="sm:w-48" onChange={setFilter}
              options={[{ value: 'all', label: 'Any status' }, ...(Object.keys(STATUS) as TipStatus[]).filter((k) => k !== 'held').map((k) => ({ value: k, label: STATUS[k] }))]} />
          </div>
        )}
        {recent.length === 0 ? (
          <p className="text-sm text-muted-foreground">{!showTest && (view.testTips ?? 0) > 0 ? 'No real tips yet. Test tips are hidden.' : 'No tips yet. Share your tip page link to get the first one.'}</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">No tip matches. <button type="button" className="min-h-11 font-semibold underline underline-offset-4" onClick={() => { setSearch(''); setFilter('all'); }}>Show all</button></p>
        ) : (
          <ul className="flex flex-col gap-2">{shown.map((t) => <TipRow key={t.id} t={t} act={act} />)}</ul>
        )}
      </Section>
    </>
  );
}

function TipRow({ t, act }: { t: Tip; act: (t: Tip, a: Act) => void }) {
  const { can } = useChannel();
  const when = t.paidAt ?? t.createdAt;
  const facts = [
    methodName(t.method),
    t.method === 'card' ? (t.verified ? '3D Secure' : 'Not verified by the bank') : '',
    t.country ? countryName(t.country) : '',
    t.cardCountry && t.cardCountry !== t.country ? `Card from ${countryName(t.cardCountry)}` : '',
    t.risk && t.risk !== 'normal' ? `Stripe Radar says ${t.risk} risk` : '',
    t.email,
  ].filter(Boolean);
  const notes = [
    t.status === 'held' && t.holdReason ? `Held: ${t.holdReason}.${t.releaseAt && !t.needsApproval ? ` Shows on its own at ${new Date(t.releaseAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : ''}` : '',
    t.status === 'disputed' ? `Dispute ${t.disputeStatus?.replace(/_/g, ' ') || 'open'}. ${t.evidenceSent ? 'Evidence sent to Stripe.' : 'Answer it in your Stripe dashboard.'}` : '',
    t.note && t.status !== 'held' ? t.note : '',
  ].filter(Boolean);
  return (
    <li className={cn('flex flex-col gap-4 rounded-3xl p-4 sm:flex-row', t.status === 'held' ? 'bg-mist text-brand-ink dark:bg-card dark:text-foreground' : 'bg-card')}>
      <div className="flex min-w-0 flex-1 gap-4">
        <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-2xl bg-foreground text-lg font-bold text-background">{(t.name || '?').charAt(0).toUpperCase()}</span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-semibold">{t.name}</span>
            <span className="font-semibold tabular-nums">{money(t.amount, t.currency)}</span>
            <span className={cn('rounded-full px-2 text-xs font-semibold leading-5', t.status === 'held' ? 'bg-blue text-white' : t.status === 'disputed' ? 'bg-danger/10 text-danger' : 'bg-muted text-muted-foreground')}>{STATUS[t.status]}</span>
            {t.blocked && <span className="rounded-full bg-danger/10 px-2 text-xs font-semibold leading-5 text-danger">Blocked</span>}
            {t.test && <span className="rounded-full bg-muted px-2 text-xs font-semibold leading-5">Test</span>}
            <time className="ml-auto text-sm opacity-70" dateTime={new Date(when).toISOString()} title={new Date(when).toLocaleString()}>{ago(when)}</time>
          </div>
          {t.message && <p className="mt-1 break-words text-base leading-6">{t.message}</p>}
          {facts.length > 0 && <p className="mt-1 text-sm opacity-70">{facts.join(' · ')}</p>}
          {notes.map((n) => <p key={n} className="mt-1 text-sm">{n}</p>)}
          {t.clip && <a className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4" href={t.clip} target="_blank" rel="noreferrer">Clip of the moment</a>}
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-start gap-2 sm:justify-end">
        {t.status === 'held' && can.moderate && <>
          <Button variant="primary" className="min-h-11" onClick={() => act(t, 'approve')}>Show it</Button>
          <Button variant="secondary" className="min-h-11" onClick={() => act(t, 'reject')}>Refund</Button>
        </>}
        {t.status === 'shown' && can.edit && <Button variant="ghost" className="min-h-11" onClick={() => act(t, 'refund')}>Refund</Button>}
        {can.edit && t.status !== 'failed' && <Button variant="ghost" className="min-h-11" onClick={() => act(t, t.blocked ? 'unblock' : 'block')}>{t.blocked ? 'Unblock' : 'Block'}</Button>}
      </div>
    </li>
  );
}

/* ---------------------------------------------------------- Protection */

function Protection({ c }: { c: TipsCtx }) {
  const { s, set } = c;
  return (
    <Section title="Chargeback protection" lead="Every card tip asks the bank to verify with 3D Secure, and bank debits, buy now pay later and PayPal are never offered. Anyone who disputes a tip on any moomu channel can’t tip anywhere on moomu again.">
      <Settings>
        <Setting title="Hold tips before they show">
          <Choice<TipSettings['hold']> label="Hold tips before they show" value={s.hold} className="w-48" onChange={(hold) => set({ hold })}
            options={[{ value: 'approve', label: 'Until I approve' }, { value: 'delay', label: 'For a while' }, { value: 'off', label: 'Never' }]} />
        </Setting>
        {s.hold === 'delay' && (
          <Setting title="How long" desc="Then the tip shows on its own.">
            <NumberBox label="How long to hold" value={s.delaySeconds} max={3600} suffix="sec" onCommit={(delaySeconds) => set({ delaySeconds })} />
          </Setting>
        )}
        {s.hold !== 'off' && <>
          <Setting title="Hold tips of at least" desc="Zero holds no tip for its size.">
            <NumberBox label="Hold tips of at least" value={s.holdOver} decimals={2} suffix={s.currency} onCommit={(holdOver) => set({ holdOver })} />
          </Setting>
          <ToggleSetting title="Hold someone’s first tip" on={s.holdFirst} onChange={(holdFirst) => set({ holdFirst })} />
          <ToggleSetting title="Hold card tips the bank didn’t verify" on={s.holdUnverified} onChange={(holdUnverified) => set({ holdUnverified })} />
        </>}
        <Setting title="Card from another country than the viewer">
          <Choice<TipSettings['mismatch']> label="Card from another country than the viewer" value={s.mismatch} className="w-36" onChange={(mismatch) => set({ mismatch })}
            options={[{ value: 'block', label: 'Refuse' }, { value: 'hold', label: 'Hold' }, { value: 'allow', label: 'Allow' }]} />
        </Setting>
        <ToggleSetting title="Refund when the bank warns of fraud" desc="Stops most chargebacks before they happen. Stripe keeps its fee." on={s.refundOnWarning} onChange={(refundOnWarning) => set({ refundOnWarning })} />
        <ToggleSetting title="Answer disputes for me" desc="Sends Stripe the message, times, country, 3D Secure result and a clip." on={s.autoEvidence} onChange={(autoEvidence) => set({ autoEvidence })} />
      </Settings>
    </Section>
  );
}

/* --------------------------------------------------------------- Voice */

const TTS_FULL = '{name} tipped {amount}. {message}';
const TTS_MESSAGE = '{message}';

/** What's read for a sample tip, the way the server reads it. */
function sampleSpeech(s: TipSettings) {
  const fold = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const blocked = (w: string) => { const f = fold(w); return !!f && s.ttsWords.some((b) => f.includes(b)); };
  let words = 'Love the stream, you earned a snack!'.split(' ');
  if (words.some(blocked)) words = s.ttsWordMode === 'skip' ? [] : words.filter((w) => !blocked(w));
  let msg = '';
  for (const w of words) {
    if ((msg ? msg.length + 1 : 0) + w.length > s.ttsMaxChars) { if (!msg) msg = w.slice(0, s.ttsMaxChars); break; }
    msg += (msg ? ' ' : '') + w;
  }
  const out = (s.ttsTemplate.trim() || TTS_FULL)
    .split('{name}').join('Ann').split('{amount}').join(s.currency === 'USD' ? '5 dollars' : `5 ${s.currency}`).split('{message}').join(msg)
    .split(/\s+/).filter(Boolean).join(' ');
  return /[\p{L}\p{N}]/u.test(out) ? out : '';
}

const cleanWord = (raw: string) => {
  const w = raw.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return w ? { value: w.slice(0, 50) } : { error: 'Letters and numbers only.' };
};

function Voice({ c }: { c: TipsCtx }) {
  const { view, s, set } = c;
  const mode = s.ttsTemplate === TTS_FULL ? 'full' : s.ttsTemplate === TTS_MESSAGE ? 'message' : 'custom';
  const [template, setTemplate] = useState(s.ttsTemplate);
  const commit = (t: string) => { const v = t.trim() || TTS_FULL; setTemplate(v); if (v !== s.ttsTemplate) set({ ttsTemplate: v }); };
  const sample = sampleSpeech(s);
  return (
    <div className="flex flex-col gap-8">
      <section aria-label="What viewers hear" className="flex flex-col gap-2 rounded-3xl bg-mist p-6 text-brand-ink dark:bg-card dark:text-foreground">
        <p className="text-sm opacity-80">For a 5 tip from Ann that says “Love the stream, you earned a snack!”</p>
        <p className="text-2xl font-semibold leading-snug">{s.tts ? (sample ? `“${sample}”` : 'Nothing is read.') : 'Tips aren’t read aloud.'}</p>
      </section>
      <Section title="Reading tips aloud" lead="Tips are read on your alerts overlay after the alert sound. Links are never read.">
        <Settings>
          <ToggleSetting title="Read tips aloud" on={s.tts} onChange={(tts) => set({ tts })} />
          <Setting title="Only tips of at least" desc="Zero reads every tip.">
            <NumberBox label="Only tips of at least" value={s.ttsMin} decimals={2} suffix={s.currency} onCommit={(ttsMin) => set({ ttsMin })} />
          </Setting>
          <Setting title="What’s read">
            <Choice<'full' | 'message' | 'custom'> label="What’s read" value={mode} className="w-64"
              onChange={(m) => set({ ttsTemplate: m === 'full' ? TTS_FULL : m === 'message' ? TTS_MESSAGE : '{name} says {message}' })}
              options={[{ value: 'full', label: 'Name, amount and message' }, { value: 'message', label: 'Just the message' }, { value: 'custom', label: 'My own words' }]} />
          </Setting>
          {mode === 'custom' && (
            <Setting title="Your words" desc="Use {name}, {amount} and {message}.">
              <Input aria-label="Your words" value={template} maxLength={200} onChange={setTemplate} onBlur={() => commit(template)}
                onKeyDown={(e) => { if (e.key === 'Enter') commit(template); }} className="w-full sm:w-72" classNames={{ input: 'min-h-11' }} />
            </Setting>
          )}
          <Setting title="Longest message read">
            <Slide label="Longest message read" value={s.ttsMaxChars} min={20} max={500} step={10} onCommit={(ttsMaxChars) => set({ ttsMaxChars })} />
          </Setting>
          <Setting title="Voice volume" desc="Apart from the alert sound.">
            <Slide label="Voice volume" value={s.ttsVolume} min={0} max={100} step={5} unit="%" onCommit={(ttsVolume) => set({ ttsVolume })} />
          </Setting>
          <Setting title="Wait after the alert sound">
            <Slide label="Wait after the alert sound" value={s.ttsDelayMs / 1000} min={0} max={10} step={0.5} unit=" s" onCommit={(n) => set({ ttsDelayMs: Math.round(n * 1000) })} />
          </Setting>
        </Settings>
        {view.brianReady === false && <Notice>The usual voice isn’t answering right now, so a stand-in reads tips until it’s back. moomu checks again every 10 minutes.</Notice>}
      </Section>
      <Section title="Filtered words" lead="Never read aloud. Parts of words count, so “darn” also catches “darnit”. A name with one of them is read as “Someone”. Slurs and their usual misspellings are always blocked.">
        <ChipList label="Filtered words" hint={`${s.ttsWords.length} of 200`} items={s.ttsWords} max={200} placeholder="Type a word, then Enter" disabled={false}
          clean={cleanWord} onChange={(ttsWords) => set({ ttsWords })} />
        <Settings>
          <Setting title="When a message has one">
            <Choice<'remove' | 'skip'> label="When a message has a filtered word" value={s.ttsWordMode} className="w-56" onChange={(ttsWordMode) => set({ ttsWordMode })}
              options={[{ value: 'remove', label: 'Leave the word out' }, { value: 'skip', label: 'Don’t read the message' }]} />
          </Setting>
        </Settings>
      </Section>
    </div>
  );
}

/* ------------------------------------------------------------- Payouts */

function Payouts({ view, reload }: { view: TipsView; reload: () => void }) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const acct = view.account;
  if (!acct) return null;
  const update = async () => {
    setBusy(true);
    try {
      location.href = (await api.post<{ url: string }>('tips/connect', { country: acct.country })).url;
    } catch (x) {
      showToast({ title: 'Stripe didn’t open', description: (x as Error).message, status: 'error' });
      setBusy(false);
    }
  };
  const disconnect = async () => {
    try {
      await api.post('tips/disconnect');
      reload();
      showToast({ title: 'Stripe is no longer connected', status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    }
  };
  return (
    <Section title="Stripe account" lead="Payouts, receipts and taxes are in your Stripe dashboard.">
      <Settings>
        <Setting title="Card payments">{acct.chargesEnabled ? 'On' : 'Not ready yet'}</Setting>
        <Setting title="Country">{countryName(acct.country)}</Setting>
        <Setting title="Account"><span className="font-mono text-sm">{acct.id}</span></Setting>
        {acct.chargesEnabled && acct.due > 0 && (
          <Setting title="Stripe needs more details" desc="Payouts may pause until you add them.">
            {can.own && <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => void update()}>Update in Stripe</Button>}
          </Setting>
        )}
        <Setting title="Your Stripe dashboard">
          <a href="https://dashboard.stripe.com" target="_blank" rel="noreferrer"
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-muted px-4 text-sm font-semibold hover:bg-foreground hover:text-background focus-visible:outline-2 focus-visible:outline-ring">
            <Mark brand="stripe" className="size-4 text-current" />Open Stripe
          </a>
        </Setting>
        {can.own && (
          <Setting title="Disconnect" desc="Closes your tip page. Your Stripe account and its money stay as they are.">
            <DeleteButton showLabel labels={{ delete: 'Disconnect', confirm: 'Disconnect Stripe?' }} onDelete={() => void disconnect()} />
          </Setting>
        )}
      </Settings>
      <TakeTips c={view} />
    </Section>
  );
}

/** Pausing tips lives with the amounts, on the tip page tab; this just points there. */
function TakeTips({ c }: { c: TipsView }) {
  if (c.settings.enabled) return null;
  return <Notice>Tips are paused. Turn them back on under Tip page.</Notice>;
}
