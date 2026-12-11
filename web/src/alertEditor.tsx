// The alert parts of the editor (editor.tsx): each event's switch and its
// settings (smallest amount, time on screen, words, sound, image), the
// sample alerts the preview plays, and the alert queue's bar.
//
// The per-event settings are crates/moomu-core/src/alerts.rs and every alert
// shares them. What MoomuBot says in chat is its own page, Chat
// announcements.

import { useEffect, useState } from 'react';
import { api, type AlertState, type Kind, type KindSettings, type MediaFile, type TipSettings } from './api';
import { useChannel } from './channel';
import { MediaPick, Range } from './mediaPick';
import { sendTest, TESTS } from './pages';
import { Link } from './router';
import { SRow, Slider } from './studio';
import { errorText, EventBox, Gate, Icon, num, Skel, Switch, useAutosave, useToast } from './ui';

/** `ev` is the event's icon; `hue` its square's colour, the platform it comes from (Moomu's own blue for tips). */
export interface Meta { name: string; short: string; ev: string; hue: string; unit?: string; smallest?: string; words?: string; said?: string; message?: boolean }
export const META: Partial<Record<Kind, Meta>> = {
  follow: { name: 'Follow', short: 'Follow', ev: 'ev-follow', hue: 'pf-twitch', words: 'textFollow', said: 'just followed' },
  subscriber: { name: 'Subscription', short: 'Sub', ev: 'ev-sub', hue: 'pf-twitch', words: 'textSub', said: 'subscribed', message: true },
  communityGift: { name: 'Gifted subs', short: 'Gift', ev: 'ev-gift', hue: 'pf-twitch', unit: 'subs', smallest: 'Fewest gifted subs', words: 'textGift', said: 'gifted' },
  cheer: { name: 'Bits', short: 'Bits', ev: 'ev-bits', hue: 'pf-twitch', unit: 'bits', smallest: 'Fewest bits', words: 'textCheer', said: 'cheered', message: true },
  raid: { name: 'Raid', short: 'Raid', ev: 'ev-raid', hue: 'pf-twitch', unit: 'viewers', smallest: 'Fewest raiders', words: 'textRaid', said: 'is raiding' },
  tip: { name: 'Tip', short: 'Tip', ev: 'ev-tip', hue: 'pf-moomu', unit: '', smallest: 'Smallest tip', words: 'textTip', said: 'sent a tip', message: true },
  charity: { name: 'Charity', short: 'Charity', ev: 'ev-charity', hue: 'pf-twitch', unit: '', smallest: 'Smallest donation', words: 'textCharity', said: 'donated to charity', message: true },
  hypeTrain: { name: 'Hype train', short: 'Hype', ev: 'ev-hype', hue: 'pf-twitch', words: 'textHype', said: 'Level {amount} and climbing' },
  redemption: { name: 'Points reward', short: 'Reward', ev: 'ev-redeem', hue: 'pf-twitch', words: 'textRedemption', said: 'redeemed' },
};
/**
 * More samples for the preview, for designs that tell them apart (Spotlight):
 * the same event kinds from other platforms and in other forms.
 */
export const VARIANTS: { id: string; short: string; kind: Kind; event: Record<string, unknown>; view?: Record<string, unknown> }[] = [
  { id: 'prime', short: 'Prime', kind: 'subscriber', event: { platform: 'twitch', tier: 'prime', amount: 1, message: undefined } },
  { id: 'resub', short: 'Resub', kind: 'subscriber', event: { platform: 'twitch', tier: '1000', amount: 14, message: 'Fourteen months and still the best stream' } },
  { id: 'bomb', short: 'Gift bomb', kind: 'communityGift', event: { platform: 'twitch', amount: 50 }, view: { detail: 'Gifted 50 subs to the community' } },
  { id: 'member', short: 'Member', kind: 'subscriber', event: { platform: 'youtube', amount: 1, message: undefined } },
  { id: 'gifted', short: 'Gifted members', kind: 'communityGift', event: { platform: 'youtube', amount: 5 } },
  { id: 'superchat', short: 'Super Chat', kind: 'tip', event: { platform: 'youtube', rawType: 'superChatEvent', amount: 20, currency: 'USD', message: 'Saved my whole week, thank you' } },
  { id: 'kicks', short: 'KICKs', kind: 'cheer', event: { platform: 'kick', amount: 250, currency: 'kicks', message: 'lets go' } },
  { id: 'bigbits', short: 'Big cheer', kind: 'cheer', event: { platform: 'twitch', amount: 10000, message: 'Cheer10000 for the clutch' } },
];
// Redemptions play on the redeems overlay (Point redeems), not here.
export const ORDER = (Object.keys(META) as Kind[]).filter((k) => k !== 'redemption');
/** Long enough that a sample stays on screen while you look. */
export const HOLD_MS = 3_600_000;
export const PREVIEW_KEY = 'moomu.alertPreview';

function stateText(s: AlertState | null): string {
  if (!s) return 'Connecting';
  const parts: string[] = [];
  if (s.paused) parts.push('Paused');
  if (s.muted) parts.push('Muted');
  if (s.playing !== null) parts.push('An alert is on screen');
  if (s.queued) parts.push(`${num(s.queued)} waiting`);
  if (!parts.length) parts.push(s.overlaysConnected ? `Ready, on screen in ${num(s.overlaysConnected)} ${s.overlaysConnected === 1 ? 'place' : 'places'}` : 'No alert overlay open in OBS right now');
  return parts.join(', ');
}

export function readPref(key: string, fallback: boolean): boolean {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v === '1'; } catch { return fallback; }
}
export function writePref(key: string, on: boolean) {
  try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* private window */ }
}

/** The alert queue: how it stands, and pause, mute and skip. */
export function QueueBar() {
  const ch = useChannel();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const s = ch.alerts;
  const run = async (id: string, action: 'pause' | 'resume' | 'mute' | 'unmute' | 'skip', ok: string) => {
    setBusy(id);
    try { ch.setAlerts(await api.alert(ch.key, action)); toast(ok); } catch (x) { toast(errorText(x), true); } finally { setBusy(null); }
  };
  return (
    <div className="queue-bar">
      <span className={'queue-dot' + (s?.overlaysConnected ? ' on' : '')} aria-hidden="true" />
      <span className="queue-text" aria-live="polite">{stateText(s)}</span>
      {ch.can.moderate && (
        <span className="queue-ctl">
          <button className="btn sm icon" type="button" aria-pressed={!!s?.paused} disabled={!s || busy === 'pause'}
            aria-label={s?.paused ? 'Resume alerts' : 'Pause alerts'} title={s?.paused ? 'Resume alerts' : 'Pause alerts'}
            onClick={() => run('pause', s?.paused ? 'resume' : 'pause', s?.paused ? 'Alerts resumed' : 'Alerts paused')}>
            <Icon id={s?.paused ? 'play' : 'pause'} />
          </button>
          <button className="btn sm icon" type="button" aria-pressed={!!s?.muted} disabled={!s || busy === 'mute'}
            aria-label={s?.muted ? 'Unmute alerts' : 'Mute alerts'} title={s?.muted ? 'Unmute alerts' : 'Mute alerts'}
            onClick={() => run('mute', s?.muted ? 'unmute' : 'mute', s?.muted ? 'Alerts unmuted' : 'Alerts muted')}>
            <Icon id={s?.muted ? 'volx' : 'vol'} />
          </button>
          <button className="btn sm icon" type="button" disabled={!s || s.playing === null || busy === 'skip'}
            aria-label="Skip the alert on screen" title="Skip the alert on screen" onClick={() => run('skip', 'skip', 'Skipped the alert on screen')}>
            <Icon id="skip" />
          </button>
        </span>
      )}
    </div>
  );
}

function summary(k: KindSettings, m: Meta, money: (n: number) => string): string {
  if (!k.enabled) return 'Off';
  const parts: string[] = [];
  if (m.unit !== undefined && k.minAmount > 0) parts.push(m.unit ? `From ${num(k.minAmount)} ${m.unit}` : `From ${money(k.minAmount)}`);
  parts.push(`${Math.round(k.durationMs / 1000)}s`);
  if (k.sound) parts.push('Sound');
  if (k.image) parts.push('Image');
  return parts.join(', ');
}

export function EventItem({ k, meta, open, money, currency, media, words, onWords, onToggle, onKind, onUpload, onDelete }: {
  k: KindSettings; meta: Meta; open: boolean; money(n: number): string; currency: string; media: MediaFile[] | null;
  words: string | null; onWords(w: string): void; onToggle(): void;
  onKind(k: KindSettings, now?: boolean): void; onUpload(f: File): Promise<MediaFile | null>; onDelete(id: string): Promise<void>;
}) {
  const ch = useChannel();
  const toast = useToast();
  const [testing, setTesting] = useState(false);
  const set = (patch: Partial<KindSettings>, now = false) => onKind({ ...k, ...patch }, now);
  const test = TESTS.find((t) => t.kind === k.kind);
  const body = 'ev-body-' + k.kind;
  const runTest = async () => {
    if (!test) return;
    setTesting(true);
    try {
      const r = await sendTest(ch.key, test);
      toast(r.alert ? `Test ${meta.name.toLowerCase()} sent to OBS` : `Test ${meta.name.toLowerCase()} added to Activity. Its alert is off, so OBS shows nothing.`);
    } catch (x) { toast(errorText(x), true); } finally { setTesting(false); }
  };
  return (
    <div className={'ev-item' + (open ? ' open' : '')}>
      <div className="gr ev-item-head">
        <EventBox icon={meta.ev} hue={meta.hue} />
        <button className="ev-name ev-open" type="button" aria-expanded={open} aria-controls={body} onClick={onToggle}>
          <span className="ev-text"><span className="t1">{meta.name}</span><span className="t2">{summary(k, meta, money)}</span></span>
          <Icon id="chevron-down" />
        </button>
        <Switch label={`${meta.name} alerts`} on={k.enabled} disabled={!ch.can.edit} onChange={(v) => set({ enabled: v }, true)} />
      </div>
      {open && (
        <div className="ev-body" id={body}>
          <Gate on={ch.can.edit}>
            <div className="grp">
              {meta.unit !== undefined && (
                <SRow title={meta.smallest} htmlFor={'min-' + k.kind} desc={`Smaller ${meta.unit || 'tips'} still show in Activity`}>
                  <AmountField id={'min-' + k.kind} value={k.minAmount} money={meta.unit === '' ? currency : null} onChange={(n) => set({ minAmount: n })} />
                </SRow>
              )}
              <SRow title="Time on screen">
                <Slider label="Time on screen" value={Math.round(k.durationMs / 1000)} min={2} max={20} unit="s" onChange={(s) => set({ durationMs: s * 1000 })} />
              </SRow>
              {words !== null && meta.words && (
                <SRow title="Words" htmlFor={'words-' + k.kind} desc="Shown after the name">
                  <WordsField id={'words-' + k.kind} value={words} placeholder={meta.said!} onChange={onWords} />
                </SRow>
              )}
              {meta.message && (
                <SRow title="Show what they wrote">
                  <Switch label="Show what they wrote" on={k.showMessage} onChange={(v) => set({ showMessage: v }, true)} />
                </SRow>
              )}
              <SRow title="Sound" htmlFor={'sound-' + k.kind} wide>
                <MediaPick what="sound" id={'sound-' + k.kind} value={k.sound} files={media} volume={k.volume}
                  onPick={(v) => set({ sound: v }, true)} onUpload={onUpload} onDelete={onDelete} />
              </SRow>
              {k.sound && (
                <SRow title="Volume">
                  <Range label={`${meta.name} sound volume`} value={k.volume} onChange={(v) => set({ volume: v })} />
                </SRow>
              )}
              <SRow title="Image or GIF" htmlFor={'image-' + k.kind} desc="Shows beside the alert" wide>
                <MediaPick what="image" id={'image-' + k.kind} value={k.image} files={media} volume={k.volume}
                  onPick={(v) => set({ image: v }, true)} onUpload={onUpload} onDelete={onDelete} />
              </SRow>
            </div>
            {k.kind === 'tip' && <TipSpeech money={money} />}
          </Gate>
          {ch.can.moderate && test && (
            <div className="ev-foot">
              <button className="btn sm" type="button" disabled={testing} onClick={() => void runTest()}><Icon id="send" />Send a test to OBS</button>
              {meta.unit === '' && <span className="t2">Amounts are in {currency}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Text that saves a moment after typing stops, and at once on Enter or leaving. */
function WordsField({ id, value, placeholder, onChange }: { id: string; value: string; placeholder: string; onChange(v: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    if (text === value) return;
    const t = setTimeout(() => onChange(text.slice(0, 60)), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return <input id={id} className="input words" value={text} maxLength={60} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />;
}

/** Read tips aloud and how loud, from the Tips settings. */
function TipSpeech({ money }: { money(n: number): string }) {
  const ch = useChannel();
  const tips = useAutosave<TipSettings>((s) => api.saveTipSettings(ch.key, s));
  const [failed, setFailed] = useState(false);
  useEffect(() => { api.tips(ch.key).then((v) => tips.reset(v.settings)).catch(() => setFailed(true)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [ch.key]);
  const t = tips.value;
  if (failed) return null;
  return (
    <div className="grp">
      <SRow title="Read the message aloud" desc={`${t && t.ttsMin > 0 ? `From ${money(t.ttsMin)}. ` : ''}Read by Brian`}>
        {t ? <Switch label="Read the message aloud" on={t.tts} onChange={(v) => tips.set({ ...t, tts: v }, true)} /> : <Skel w={40} h={22} round />}
      </SRow>
      <SRow title="Voice volume">
        {t ? <Range label="Voice volume" value={t.ttsVolume} disabled={!t.tts} onChange={(v) => tips.set({ ...t, ttsVolume: v })} /> : <Skel w={150} h={16} />}
      </SRow>
      <SRow title="What's read, filters and timing">
        <Link className="btn sm" href="/app/tips">Open Tips</Link>
      </SRow>
    </div>
  );
}

/** A number box that saves when you leave it or press Enter. */
export function AmountField({ id, value, money, max = 1_000_000, onChange }: {
  id: string; value: number; money?: string | null; max?: number; onChange(n: number): void;
}) {
  const [text, setText] = useState(value ? String(value) : '');
  useEffect(() => setText(value ? String(value) : ''), [value]);
  const commit = () => {
    const raw = Number(text.replace(/[^\d.]/g, ''));
    const n = money ? Math.round(raw * 100) / 100 : Math.round(raw);
    const v = Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : value;
    setText(v ? String(v) : '');
    if (v !== value) onChange(v);
  };
  const sign = money ? new Intl.NumberFormat(undefined, { style: 'currency', currency: money }).formatToParts(0).find((p) => p.type === 'currency')?.value : null;
  const input = (
    <input id={id} className="input amount" type="text" inputMode={money ? 'decimal' : 'numeric'} value={text} placeholder="Any"
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
  );
  return sign ? <span className="prefixed amount-wrap">{sign}{input}</span> : input;
}
