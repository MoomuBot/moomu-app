// What an alert or overlay is, as the server stores it (workers/edge/src/overlays.rs),
// and the small rules the Alerts and Overlays pages share.
import type { Platform } from '@/app/api';
import { isAlert } from './selection';
import spotHtml from '@widgets/moomu-spotlight.html?raw';
import spotCss from '@widgets/moomu-spotlight.css?raw';
import spotJs from '@widgets/moomu-spotlight.js?raw';
import spotFields from '@widgets/moomu-spotlight.json?raw';
import chatHtml from '@widgets/twitch-chat.html?raw';
import chatCss from '@widgets/twitch-chat.css?raw';
import chatJs from '@widgets/twitch-chat.js?raw';
import chatFields from '@widgets/twitch-chat.json?raw';
import redHtml from '@widgets/moomu-redeems.html?raw';
import redCss from '@widgets/moomu-redeems.css?raw';
import redJs from '@widgets/moomu-redeems.js?raw';
import redFields from '@widgets/moomu-redeems.json?raw';
import type { Kind } from '../live';

/** Code in StreamElements' five parts. It runs in the sandboxed /overlay-frame. */
export interface Code {
  marketId?: string;
  /** Keep third-party source isolated even after installation and edits. */
  marketSource?: boolean;
  name: string;
  html: string;
  css: string;
  js: string;
  fields: string;
  values: Record<string, unknown>;
  alerts: boolean;
}

export type SoundOn = 'any' | 'alert' | 'follow' | 'subscriber' | 'giftedSub' | 'communityGift' | 'cheer' | 'raid' | 'redemption' | 'chat' | 'tip' | 'charity' | 'hypeTrain';
export interface Sound { on: SoundOn; media: string; volume: number }

/** Same precedence as overlayPage in the browser source. Older designs can
 * have an alert-wide rule in addition to the channel's alert settings. */
export function soundFor(rules: Sound[], kind: string, alerts: boolean): Sound | undefined {
  const find = (on: string) => rules.find(r => r.on === on && r.media);
  return find(kind) ?? (alerts ? find('alert') : undefined) ?? find('any');
}

export interface Overlay {
  id: string;
  name: string;
  /** moomu's own designs: these run moomu's code with the streamer's values. */
  builtin?: 'alerts' | 'spotlight' | 'chat';
  values?: Record<string, unknown>;
  code?: Code;
  /** The alert the alert link shows. */
  active?: boolean;
  sounds: Sound[];
  /** The OBS source's height when not 1080. */
  resolution?: number | null;
}

/** How each event plays, shared by every alert design (crates/moomu-core/src/alerts.rs). */
export interface EventSetting {
  kind: Kind;
  enabled: boolean;
  minAmount: number;
  durationMs: number;
  label: string;
  template: string;
  showMessage: boolean;
  sound?: string;
  image?: string;
  volume: number;
}

export interface MediaFile { id: string; name: string; size: number; at: number }

export const MAX_ITEMS = 24;
export const MAX_CODE_BYTES = 100_000;

export const SPOTLIGHT: Code = { name: 'Spotlight', html: spotHtml, css: spotCss, js: spotJs, fields: spotFields, values: {}, alerts: true };
export const REDEEMS: Code = { name: 'Point redeems', html: redHtml, css: redCss, js: redJs, fields: redFields, values: {}, alerts: true };
export const CHAT: Code = { name: 'Chat', html: chatHtml, css: chatCss, js: chatJs, fields: chatFields, values: {}, alerts: false };

/** Only the words carry over from the retired Pill design's values. */
const wordsOnly = (v: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(v ?? {}).filter(([k]) => k.startsWith('text')));

/** The code an overlay runs, with its values. */
export function codeOf(o: Overlay): Code {
  if (o.builtin === 'alerts' && o.code) return { ...o.code, alerts: true };
  if (o.builtin) {
    const base = o.builtin === 'chat' ? CHAT : SPOTLIGHT;
    return { ...base, values: { ...base.values, ...(o.builtin === 'alerts' ? wordsOnly(o.values) : o.values ?? {}) } };
  }
  return o.code ?? NEW_OVERLAY;
}

/** The same overlay with some values changed, wherever its values live. */
export function withValues(o: Overlay, patch: Record<string, unknown>): Overlay {
  if (o.code) return { ...o, code: { ...o.code, values: { ...o.code.values, ...patch } } };
  if (o.builtin === 'alerts') return { ...o, builtin: 'spotlight', values: { ...wordsOnly(o.values), ...patch } };
  return { ...o, values: { ...(o.values ?? {}), ...patch } };
}

export { isAlert, makeActive } from './selection';
export const isMoomus = (o: Overlay) => !!o.builtin && !o.code;

/** The alert the link shows, picked the way the server picks it. */
export function onStream(list: Overlay[]) {
  const alerts = list.filter(isAlert);
  return alerts.find((o) => o.active) ?? alerts.find((o) => o.id === 'alerts') ?? alerts[0];
}


/** moomu's own alert: always kept, always first, never deleted. */
export function pinnedAlert(list: Overlay[]) {
  const s = list.filter((o) => o.builtin === 'spotlight');
  return s.find((o) => o.id === 'spotlight') ?? s.find((o) => o.id === 'moomu-spotlight') ?? s[0];
}

export function describe(o: Overlay, pinned: boolean) {
  if (pinned) return 'Built-in alert';
  if (isMoomus(o)) return o.builtin === 'chat' ? 'moomu chat' : 'moomu design';
  return 'Custom design';
}

export const newId = () => 'o' + Math.random().toString(36).slice(2, 9);

/** A name nobody else in the list has: "New alert", then "New alert 2". */
export function freeName(list: Overlay[], base: string) {
  const taken = new Set(list.map((o) => o.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n++;
  return `${base} ${n}`;
}

export interface Field {
  type?: string;
  label?: string;
  value?: unknown;
  options?: Record<string, string>;
  min?: number;
  max?: number;
  step?: number;
  group?: string;
}

export function readFields(text: string): { fields: Record<string, Field>; error: string | null } {
  if (!text.trim()) return { fields: {}, error: null };
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { fields: {}, error: 'Fields should be one JSON object.' };
    return { fields: v as Record<string, Field>, error: null };
  } catch (x) {
    return { fields: {}, error: `Fields aren't valid JSON yet: ${(x as Error).message}` };
  }
}

/** Every event kind an alert can play, with the words the designs use for each. */
export const EVENTS: { kind: Kind; name: string; unit?: string; words?: string; said: string; message?: boolean }[] = [
  { kind: 'follow', name: 'Follows', words: 'textFollow', said: 'just followed' },
  { kind: 'subscriber', name: 'Subs & memberships', words: 'textSub', said: 'subscribed', message: true },
  { kind: 'communityGift', name: 'Gifted subs & memberships', unit: 'subs', words: 'textGift', said: 'gifted' },
  { kind: 'cheer', name: 'Bits, Kicks and Jewels', unit: 'units', words: 'textCheer', said: 'cheered', message: true },
  { kind: 'raid', name: 'Raids', unit: 'viewers', words: 'textRaid', said: 'is raiding' },
  { kind: 'tip', name: 'Tips & Super Chats', unit: '', words: 'textTip', said: 'sent a tip', message: true },
  { kind: 'charity', name: 'Charity', unit: '', words: 'textCharity', said: 'donated to charity', message: true },
  { kind: 'hypeTrain', name: 'Hype trains', words: 'textHype', said: 'Level {amount} and climbing' },
];

/** Local previews can try unlinked platforms too. Only offer real event sources. */
export type PreviewSource = Platform | 'stripe';
const ALL: PreviewSource[] = ['kick', 'twitch', 'youtube'];
const SOURCES: Partial<Record<Kind, PreviewSource[]>> = {
  follow: ['kick', 'twitch'], redemption: ['kick', 'twitch'],
  giftedSub: ['twitch', 'youtube'], tip: ['stripe', 'youtube'],
  raid: ['twitch'], charity: ['twitch'], hypeTrain: ['twitch'],
};
export const previewSources = (kind: string) => SOURCES[kind as Kind] ?? ALL;
export function previewSource(kind: string, preferred?: string): PreviewSource {
  const sources = previewSources(kind);
  return sources.find(source => source === preferred) ?? sources[0];
}

/** Made-up people for previews and test alerts. */
const person = (name: string, id: string) => ({ id, login: name.toLowerCase(), displayName: name });
let sampleSeq = 2_000_000;

export function sample(kind: string, source?: PreviewSource): Record<string, unknown> {
  const base = { seq: ++sampleSeq, receivedAt: Date.now(), kind, platform: source ?? 'moomu' };
  switch (kind) {
    case 'follow': return { ...base, actor: person('Pebble', '1') };
    case 'subscriber': return { ...base, actor: person('Saffron', '2'), amount: 4, message: 'four months, still here' };
    case 'giftedSub': return { ...base, actor: person('Saffron', '2'), sender: 'Gusto', amount: 1 };
    case 'communityGift': return { ...base, actor: person('Gusto', '3'), amount: 10 };
    case 'cheer': return { ...base, actor: person('Fig', '4'), amount: 1000, currency: source === 'kick' ? 'kicks' : source === 'youtube' ? 'jewels' : undefined, message: 'that save was ridiculous' };
    case 'raid': return { ...base, actor: person('Comet', '5'), amount: 64 };
    case 'tip': return { ...base, actor: person('Marlo', '6'), amount: 15, currency: 'USD', message: 'snacks are on me' };
    case 'redemption': return { ...base, actor: person('Juno', '7'), redemption: 'Stretch break' };
    case 'charity': return { ...base, actor: person('Ollie', '8'), amount: 20, currency: 'USD', raw: { charity_name: 'Tree Fund' } };
    case 'hypeTrain': return { ...base, amount: 3 };
    default: {
      const lines = [['Pebble', 'hiii'], ['Fig', 'this song slaps'], ['Saffron', 'one more round'], ['Comet', 'lol']];
      const [who, message] = lines[sampleSeq % lines.length];
      return { ...base, kind: 'chat', actor: person(who, `c${sampleSeq % lines.length}`), message };
    }
  }
}

/** What the alert shows for each sample, the way the server words a real one. */
const SAMPLE_VIEW: Record<string, { label: string; name: string; detail: string }> = {
  follow: { label: 'New follower', name: 'Pebble', detail: '' },
  subscriber: { label: 'New subscriber', name: 'Saffron', detail: '4 months' },
  communityGift: { label: 'Gifted subs', name: 'Gusto', detail: 'gave 10 subs' },
  cheer: { label: 'Cheer', name: 'Fig', detail: '1,000 bits' },
  raid: { label: 'Raid', name: 'Comet', detail: 'with 64 viewers' },
  tip: { label: 'Tip', name: 'Marlo', detail: '$15.00' },
  charity: { label: 'Charity', name: 'Ollie', detail: '$20.00 to Tree Fund' },
  hypeTrain: { label: 'Hype train', name: 'Hype train', detail: 'Level 3' },
};

export function sampleView(kind: string, source?: PreviewSource) {
  const view = SAMPLE_VIEW[kind];
  if (source === 'youtube') {
    if (kind === 'subscriber') return { ...view, label: 'Member milestone' };
    if (kind === 'communityGift') return { ...view, label: 'Gifted memberships', detail: 'gave 10 memberships' };
    if (kind === 'tip') return { ...view, label: 'Super Chat' };
    if (kind === 'cheer') return { ...view, label: 'Jewels', detail: '1,000 Jewels' };
  }
  if (source === 'kick' && kind === 'cheer') return { ...view, label: 'KICKs', detail: '1,000 KICKs' };
  return view;
}

/** Data a preview starts with, so widgets that list recent events aren't empty. */
export const SAMPLE_DATA = {
  recent: ['raid', 'cheer', 'subscriber', 'follow'].map(kind => sample(kind)),
  latest: ['follow', 'subscriber', 'communityGift', 'cheer', 'raid'].map(kind => sample(kind)),
  top: [{ kind: 'cheer', name: 'Fig', amount: 1000 }],
  chat: [sample('chat')],
  goal: null,
};

/** Test events sent to the real queue, which play in OBS like real ones. */
export const TESTS: { kind: Kind; label: string; name: string; amount?: number; message?: string }[] = [
  { kind: 'follow', label: 'Follow', name: 'Pebble' },
  { kind: 'subscriber', label: 'Sub', name: 'Saffron', amount: 4, message: 'four months, still here' },
  { kind: 'communityGift', label: 'Gifted subs', name: 'Gusto', amount: 10 },
  { kind: 'cheer', label: 'Cheer', name: 'Fig', amount: 1000, message: 'that save was ridiculous' },
  { kind: 'raid', label: 'Raid', name: 'Comet', amount: 64 },
  { kind: 'tip', label: 'Tip', name: 'Marlo', amount: 15, message: 'snacks are on me' },
];

/** A new alert: the smallest one that works, filling the canvas, written to be read and changed. */
export const NEW_ALERT: Code = {
  name: 'New alert',
  alerts: true,
  values: {},
  html: `<section id="alert" class="alert" hidden>
  <p id="label" class="label"></p>
  <h1 id="name" class="name"></h1>
  <p id="detail" class="detail"></p>
  <p id="message" class="message"></p>
</section>`,
  css: `/* The whole 1920 by 1080 canvas is yours. */
.alert {
  position: fixed; inset: 0; box-sizing: border-box;
  display: grid; align-content: end; gap: 8px; padding: 96px 128px;
  background: {{background}}; color: {{text}};
  font-family: "{{font}}", sans-serif;
}
.label { margin: 0; font-size: 36px; font-weight: 700; color: {{accent}}; }
.name { margin: 0; font-size: 176px; line-height: .95; font-weight: 800; letter-spacing: -0.04em; }
.detail { margin: 0; font-size: 48px; }
.message { margin: 16px 0 0; font-size: 40px; max-width: 1300px; }
.detail:empty, .message:empty { display: none; }

.alert[hidden] { display:none; }
@media (prefers-reduced-motion:no-preference) {
.alert.in { animation: in .45s cubic-bezier(.2, .9, .2, 1) both; }
.alert.out { animation: out .35s ease-in both; }
@keyframes in { from { opacity: 0; transform: translateY(48px); } }
@keyframes out { to { opacity: 0; } }
}`,
  js: `// One alert at a time. view has label, name, detail, message and durationMs.
// The event itself is there too: event.kind, event.amount, event.platform.
const box = document.getElementById('alert');
const font = document.createElement('link');
font.rel = 'stylesheet';
font.href = 'https://fonts.googleapis.com/css2?family=' + encodeURIComponent(Moomu.fields.font || 'Plus Jakarta Sans') + ':wght@400;700;800&display=swap';
document.head.append(font);
const fill = (id, text) => { document.getElementById(id).textContent = text || ''; };

let fade, finish;
function stop() {
  clearTimeout(fade);
  clearTimeout(finish);
  box.hidden = true;
  box.className = 'alert';
}
Moomu.on('stop', stop);
Moomu.on('alert', ({ id, view }) => {
  stop();
  void box.offsetWidth;
  fill('label', view.label);
  fill('name', view.name);
  fill('detail', view.detail);
  fill('message', view.message);
  box.hidden = false;
  box.className = 'alert in';
  const time = view.durationMs || 5000;
  fade = setTimeout(() => { box.className = 'alert out'; }, time - 350);
  // Moomu.done() lets the next alert play.
  finish = setTimeout(() => { stop(); Moomu.done(id); }, time);
});`,
  fields: `{
  "background": { "type": "colorpicker", "label": "Background", "value": "#1129d3", "group": "Colors" },
  "text": { "type": "colorpicker", "label": "Text", "value": "#ffffff", "group": "Colors" },
  "accent": { "type": "colorpicker", "label": "Label", "value": "#bbf714", "group": "Colors" },
  "font": { "type": "googleFont", "label": "Font", "value": "Plus Jakarta Sans", "group": "Text" }
}`,
};

/** A new overlay that isn't an alert: the latest follower, to show how live events arrive. */
export const NEW_OVERLAY: Code = {
  name: 'New overlay',
  alerts: false,
  values: {},
  html: `<div class="card">
  <span class="label">Latest follower</span>
  <strong id="who">Nobody yet</strong>
</div>`,
  css: `.card {
  height: 100vh; box-sizing: border-box; padding: 0 32px;
  display: flex; flex-direction: column; justify-content: center;
  border-radius: 24px; background: {{background}}; color: {{text}};
  font: 700 40px/1.2 "Plus Jakarta Sans", sans-serif;
}
.label { font-size: 18px; color: {{accent}}; }
.pop { animation: pop .4s cubic-bezier(.2, .9, .2, 1); }
@keyframes pop { from { opacity: 0; transform: translateY(12px); } }`,
  js: `// Moomu.on('follow', fn) runs for every new follower. There's also
// 'subscriber', 'cheer', 'raid', 'tip', 'chat', 'event' for all of them,
// and 'data' with what happened recently.
const who = document.getElementById('who');
const show = (name) => {
  who.textContent = name;
  who.classList.remove('pop');
  void who.offsetWidth;
  who.classList.add('pop');
};
Moomu.on('data', (d) => {
  const last = d.latest?.find((e) => e.kind === 'follow');
  if (last) who.textContent = last.actor.displayName;
});
Moomu.on('follow', (e) => show(e.actor.displayName));`,
  fields: `{
  "background": { "type": "colorpicker", "label": "Background", "value": "#000000", "group": "Colors" },
  "text": { "type": "colorpicker", "label": "Text", "value": "#ffffff", "group": "Colors" },
  "accent": { "type": "colorpicker", "label": "Label", "value": "#bbf714", "group": "Colors" }
}`,
};

export const codeBytes = (c: Code) => new Blob([c.html, c.css, c.js, c.fields, JSON.stringify(c.values)]).size;
