// Pieces the Alerts and Overlays pages and the editor share: which code an
// overlay runs, which alert is Moomu's built-in one, the starting code for a
// new alert, the settings form built from StreamElements-style fields, and
// the overlay's name.

import { useEffect, useMemo, useState } from 'react';
import { mediaUrl, type CustomCode, type OverlayDesign, type MediaFile, type Overlay } from './api';
import { useChannel } from './channel';
import { STARTER, type Field } from './customWidget';
import { Select } from './dropdown';
import { MediaPick } from './mediaPick';
import { ColorPick, FontRow, SRow, Slider, type Values } from './studio';
import { Switch } from './ui';
import { SPOTLIGHT, TWITCH_CHAT } from './widgets';

/**
 * Moomu's own code for each built-in kind. `alerts` was the older Pill
 * design; Pill is gone, so those overlays show Spotlight now, as they do on
 * stream (workers/edge/src/lib.rs).
 */
export const BUILTIN: Record<OverlayDesign, CustomCode> = { alerts: SPOTLIGHT, spotlight: SPOTLIGHT, chat: TWITCH_CHAT };

/** Only the words carry over from Pill's settings: its other keys mean something else to Spotlight. */
export const fromPill = (v: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(v ?? {}).filter(([k]) => k.startsWith('text')));

/**
 * The code an overlay runs: Moomu's for the built-in kinds, with the
 * streamer's values; for an alerts overlay given its own code, that code.
 */
export function codeOf(o: Overlay): CustomCode {
  if (o.builtin === 'alerts' && o.code) return { ...o.code, alerts: true };
  if (o.builtin) {
    const base = BUILTIN[o.builtin];
    const own = o.builtin === 'alerts' ? fromPill(o.values) : o.values ?? {};
    return { ...base, values: { ...base.values, ...own } };
  }
  return o.code ?? STARTER;
}

/** Whether an overlay plays alerts from the queue. These live on the Alerts page. */
export const isAlertOverlay = (o: Overlay) => o.builtin === 'alerts' || o.builtin === 'spotlight' || !!o.code?.alerts;

/**
 * The alert every alert link shows, as the server picks it
 * (workers/edge/src/overlays.rs, with_active): the marked one, else the one
 * with the id "alerts", else the first.
 */
export function activeAlert(list: Overlay[]): Overlay | undefined {
  const alerts = list.filter(isAlertOverlay);
  return alerts.find((o) => o.active) ?? alerts.find((o) => o.id === 'alerts') ?? alerts[0];
}

/** The list with `id` as the one active alert. */
export const withActive = (list: Overlay[], id: string): Overlay[] =>
  list.map((o) => ({ ...o, active: o.id === id && isAlertOverlay(o) }));

/** Moomu's own alert design (Spotlight, `alerts` in older lists), not code the streamer brought. */
export const isMoomuAlert = (o: Overlay) => o.builtin === 'spotlight' || (o.builtin === 'alerts' && !o.code);

/**
 * The built-in alert every channel keeps: Moomu's own Spotlight, which the
 * server puts back whenever it's missing (workers/edge/src/overlays.rs,
 * with_spotlight). It sits first on Alerts and can't be deleted from there.
 */
export function builtinAlert(list: Overlay[]): Overlay | undefined {
  const mine = list.filter((o) => o.builtin === 'spotlight');
  return mine.find((o) => o.id === 'spotlight') ?? mine.find((o) => o.id === 'moomu-spotlight') ?? mine[0];
}

/** What an overlay is, in a few words, for lists and the editor's bar. */
export function kindText(o: Overlay, pinned: boolean): string {
  if (pinned) return 'Built in';
  if (isMoomuAlert(o)) return 'Moomu design';
  if (o.builtin === 'chat') return 'Chat';
  return 'Your code';
}

/**
 * A new alert from scratch: the smallest alert that works, filling the
 * canvas, written to be read and changed. Each alert arrives through
 * Moomu.on('alert'); Moomu.done() lets the next one play.
 */
export const ALERT_STARTER: CustomCode = {
  name: 'New alert',
  alerts: true,
  values: {},
  html: `<main id="alert" class="alert" hidden>
  <p id="label" class="label"></p>
  <h1 id="name" class="name"></h1>
  <p id="detail" class="detail"></p>
  <p id="message" class="message"></p>
</main>`,
  css: `/* The alert fills the whole canvas. */
.alert {
  position: fixed; inset: 0; box-sizing: border-box;
  display: grid; align-content: center; gap: 16px; padding: 0 160px;
  background: {{background}}; color: {{text}};
  font-family: "{{font}}", system-ui, sans-serif;
}
.label { margin: 0; font-size: 32px; font-weight: 600; color: {{accent}}; }
.name { margin: 0; font-size: 160px; line-height: 1; font-weight: 800; }
.detail { margin: 0; font-size: 48px; opacity: .8; }
.message { margin: 0; font-size: 40px; max-width: 1400px; }
.detail:empty, .message:empty { display: none; }

.alert.in { animation: in .5s cubic-bezier(.2, .8, .2, 1) both; }
.alert.out { animation: out .4s ease-in both; }
@keyframes in { from { opacity: 0; transform: translateY(40px); } }
@keyframes out { to { opacity: 0; } }`,
  js: `// One alert at a time. Each has view.label (what happened), view.name,
// view.detail (the amount), view.message and view.durationMs.
// The raw event is there too: event.kind, event.amount, event.platform.
const box = document.getElementById('alert');
const font = document.createElement('link');
font.rel = 'stylesheet';
font.href = 'https://fonts.googleapis.com/css?family=' + encodeURIComponent(Moomu.fields.font || 'Inter') + ':400,600,800&display=swap';
document.head.append(font);
const put = (id, text) => { document.getElementById(id).textContent = text || ''; };

Moomu.on('alert', ({ view }) => {
  put('label', view.label);
  put('name', view.name);
  put('detail', view.detail);
  put('message', view.message);
  box.hidden = false;
  box.className = 'alert in';
  const time = view.durationMs || 5000;
  setTimeout(() => { box.className = 'alert out'; }, time - 400);
  // Tell Moomu it's over, so the next alert can play.
  setTimeout(() => { box.hidden = true; Moomu.done(); }, time);
});`,
  fields: `{
  "background": { "type": "colorpicker", "label": "Background", "value": "#141516", "group": "Colors" },
  "text": { "type": "colorpicker", "label": "Text", "value": "#ececed", "group": "Colors" },
  "accent": { "type": "colorpicker", "label": "Accent", "value": "#7d9bff", "group": "Colors" },
  "font": { "type": "googleFont", "label": "Font", "value": "Inter", "group": "Text" }
}`,
};

export interface MediaKit { files: MediaFile[] | null; upload(f: File): Promise<MediaFile | null>; remove(id: string): Promise<unknown> }

/** An overlay's name, saved when you leave the box or press Enter. */
export function NameField({ value, label, className = '', onChange }: { value: string; label?: string; className?: string; onChange(v: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const t = text.trim().slice(0, 60);
    if (!t) setText(value);
    else if (t !== value) onChange(t);
  };
  return (
    <input id="ov-name" className={'input name-field ' + className} aria-label={label} value={text} maxLength={60} spellCheck={false}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A sound or image field: pick an upload, which the code gets as a link. */
function MediaField({ id, title, desc, what, value, media, onChange }: {
  id: string; title: string; desc?: string; what: 'sound' | 'image'; value: unknown; media: MediaKit; onChange(v: unknown, now?: boolean): void;
}) {
  const ch = useChannel();
  const url = String(value ?? '');
  const prefix = location.origin + mediaUrl(ch.key, '');
  const mine = url.startsWith(prefix) ? decodeURIComponent(url.slice(prefix.length)) : undefined;
  const other = url && !mine ? url : '';
  return (
    <SRow title={title} desc={other ? `From a link: ${other}` : desc} htmlFor={id} wide>
      <MediaPick what={what} id={id} value={mine} files={media.files} volume={70}
        onPick={(v) => onChange(v ? location.origin + mediaUrl(ch.key, v) : '', true)} onUpload={media.upload}
        onDelete={async (fid) => { const ok = await media.remove(fid); if (ok && fid === mine) onChange('', true); return ok; }} />
    </SRow>
  );
}

/** One field of an overlay's settings, as a row with the right control. */
export function FieldRow({ k, f, value, media, onChange }: { k: string; f: Field; value: unknown; media?: MediaKit; onChange(v: unknown, now?: boolean): void }) {
  const full = f.label || k;
  const m = full.match(/^(.*?)\s*\((.+)\)$/);
  const title = m ? m[1] : full;
  const desc = m ? cap(m[2]) : undefined;
  const id = 'field-' + k;
  switch (f.type) {
    case 'hidden':
    case 'button':
      return null;
    case 'checkbox':
      return <SRow title={title} desc={desc}><Switch label={title} on={!!value} onChange={(v) => onChange(v, true)} /></SRow>;
    case 'dropdown':
      return (
        <SRow title={title} desc={desc} htmlFor={id}>
          <Select id={id} className="sm" value={String(value ?? '')} onChange={(v) => onChange(v, true)}
            options={Object.entries(f.options ?? {}).map(([v, name]) => ({ value: v, label: String(name) }))} />
        </SRow>
      );
    case 'slider':
      return (
        <SRow title={title} desc={desc}>
          <Slider label={title} value={Number(value ?? 0)} min={f.min ?? 0} max={f.max ?? 100} step={f.step ?? 1} unit="" onChange={(n) => onChange(n)} />
        </SRow>
      );
    case 'number':
      return <SRow title={title} desc={desc} htmlFor={id}><NumberField id={id} value={Number(value ?? 0)} min={f.min} max={f.max} step={f.step} onChange={(n) => onChange(n)} /></SRow>;
    case 'colorpicker':
      return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
        ? <SRow title={title} desc={desc}><ColorPick label={title} value={value} onChange={(c) => onChange(c)} /></SRow>
        : <SRow title={title} desc={desc} htmlFor={id}><input id={id} className="input" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} /></SRow>;
    case 'googleFont':
      return <FontRow id={id} font={String(value || 'Inter')} onChange={(v) => onChange(v, true)} />;
    case 'sound-input':
    case 'image-input':
      if (media) return <MediaField id={id} title={title} desc={desc} what={f.type === 'sound-input' ? 'sound' : 'image'} value={value} media={media} onChange={onChange} />;
      return <TextRow id={id} title={title} desc={desc ?? 'A link to the file'} value={value} onChange={onChange} />;
    default:
      return <TextRow id={id} title={title} desc={desc} value={value} onChange={onChange} />;
  }
}

function TextRow({ id, title, desc, value, onChange }: { id: string; title: string; desc?: string; value: unknown; onChange(v: unknown): void }) {
  return (
    <SRow title={title} desc={desc} htmlFor={id}>
      <input id={id} className="input text-field" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />
    </SRow>
  );
}

/** A number box that keeps what you type and saves it once it's a number in range. */
export function NumberField({ id, value, min, max, step, onChange }: { id: string; value: number; min?: number; max?: number; step?: number; onChange(n: number): void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const clamp = (n: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
  const commit = () => {
    const n = Number(text);
    if (text.trim() === '' || !Number.isFinite(n)) { setText(String(value)); return; }
    const v = clamp(n);
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <input id={id} className="input amount" type="number" inputMode="decimal" min={min} max={max} step={step} value={text}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isFinite(n) && n === clamp(n) && n !== value) onChange(n);
      }}
      onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
  );
}

/** The groups a code's settings fall in, in order, leaving out buttons and hidden ones. */
export function groupsOf(fields: Record<string, Field>, skip?: Set<string>): [string, [string, Field][]][] {
  const g = new Map<string, [string, Field][]>();
  for (const [k, f] of Object.entries(fields)) {
    if (!f || typeof f !== 'object' || f.type === 'button' || f.type === 'hidden') continue;
    const name = f.group || 'Settings';
    if (skip?.has(name)) continue;
    g.set(name, [...(g.get(name) ?? []), [k, f]]);
  }
  return [...g];
}

/**
 * A code's whole settings form. With several groups (a StreamElements widget
 * often has ten), a row of chips picks the group, so the list stays short.
 */
export function FieldGroups({ fields, values, media, skip, put }: {
  fields: Record<string, Field>; values: Values; media?: MediaKit; skip?: Set<string>; put(patch: Values, now?: boolean): void;
}) {
  const groups = useMemo(() => groupsOf(fields, skip), [fields, skip]);
  const [group, setGroup] = useState<string | null>(null);
  const shown = groups.find(([g]) => g === group) ?? groups[0];
  if (!shown) {
    return <p className="studio-lead">This code has no settings. Add some under Fields when you edit the code, and they show here.</p>;
  }
  const valueOf = (k: string, f: Field) => (k in values ? values[k] : f.value);
  return (
    <>
      {groups.length > 1 && (
        <div className="grp-nav" role="group" aria-label="Settings sections">
          {groups.map(([g, items]) => (
            <button key={g} type="button" className="chip" aria-pressed={shown[0] === g} onClick={() => setGroup(g)}>
              {g}<span className="chip-count">{items.length}</span>
            </button>
          ))}
        </div>
      )}
      <div className="grp" aria-label={shown[0]} role="group">
        {shown[1].map(([k, f]) => <FieldRow key={k} k={k} f={f} value={valueOf(k, f)} media={media} onChange={(v, now) => put({ [k]: v }, now)} />)}
      </div>
    </>
  );
}
