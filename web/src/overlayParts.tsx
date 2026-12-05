// Pieces the overlay studios share: which code an overlay runs, its settings
// form built from StreamElements-style fields, its name and its tags.

import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { mediaUrl, type CustomCode, type MediaFile, type Overlay } from './api';
import { useChannel } from './channel';
import { STARTER, type Field } from './customWidget';
import { Select } from './dropdown';
import { MediaPick } from './mediaPick';
import { ColorPick, FontRow, SRow, Slider, type Values } from './studio';
import { Icon, Switch } from './ui';
import { PILL_ALERTS, TWITCH_CHAT } from './widgets';

export const BUILTIN: Record<'alerts' | 'chat', CustomCode> = { alerts: PILL_ALERTS, chat: TWITCH_CHAT };

/**
 * The code an overlay runs: Moomu's for the built-in kinds, with the
 * streamer's values; for an alerts overlay given its own code, that code.
 */
export function codeOf(o: Overlay): CustomCode {
  if (o.builtin === 'alerts' && o.code) return { ...o.code, alerts: true };
  if (o.builtin) {
    const base = BUILTIN[o.builtin];
    return { ...base, values: { ...base.values, ...(o.values ?? {}) } };
  }
  return o.code ?? STARTER;
}

/** Whether an overlay plays alerts from the queue. */
export const isAlertOverlay = (o: Overlay) => o.builtin === 'alerts' || !!o.code?.alerts;

/** The fields that make an overlay Moomu's alert design, edited with the Look, Colors and Motion panels. */
export const PILL_KEYS = ['layout', 'cardColor', 'animIn'];
/** The alert design's field groups those panels cover. */
export const PILL_GROUPS = new Set(['Look', 'Style', 'Animation', 'Position']);

export interface MediaKit { files: MediaFile[] | null; upload(f: File): Promise<MediaFile | null>; remove(id: string): Promise<unknown> }

/** An overlay's name, saved when you leave the box or press Enter. */
export function NameField({ value, onChange }: { value: string; onChange(v: string): void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const t = text.trim().slice(0, 60);
    if (!t) setText(value);
    else if (t !== value) onChange(t);
  };
  return (
    <input id="ov-name" className="input name-field" value={text} maxLength={60}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
  );
}

export const MAX_TAGS = 8;
const tidyTag = (t: string) => t.trim().replace(/\s+/g, ' ').slice(0, 24);

/** An overlay's tags: type one and press Enter or a comma. `known` are the tags on other overlays. */
export function TagsField({ tags, known, onChange }: { tags: string[]; known: string[]; onChange(t: string[]): void }) {
  const [text, setText] = useState('');
  const has = (t: string) => tags.some((x) => x.toLowerCase() === t.toLowerCase());
  const add = (raw: string) => {
    const next = [...tags];
    for (const part of raw.split(',')) {
      const t = tidyTag(part);
      if (t && next.length < MAX_TAGS && !next.some((x) => x.toLowerCase() === t.toLowerCase())) next.push(t);
    }
    setText('');
    if (next.length !== tags.length) onChange(next);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(text); }
    else if (e.key === 'Backspace' && !text && tags.length) onChange(tags.slice(0, -1));
  };
  const ideas = known.filter((t) => !has(t)).slice(0, 6);
  const full = tags.length >= MAX_TAGS;
  return (
    <div className="tags-field">
      {tags.length > 0 && (
        <ul className="tag-list" aria-label="Tags">
          {tags.map((t) => (
            <li key={t} className="alias tag">
              {t}
              <button type="button" aria-label={`Remove the tag ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}><Icon id="x" /></button>
            </li>
          ))}
        </ul>
      )}
      <input id="ov-tags" className="input tag-input" value={text} maxLength={24} disabled={full}
        placeholder={full ? `Up to ${MAX_TAGS} tags` : 'Add a tag, then press Enter'}
        onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onBlur={() => text.trim() && add(text)} />
      {ideas.length > 0 && !full && (
        <div className="tag-ideas" role="group" aria-label="Tags on your other overlays">
          {ideas.map((t) => <button key={t} type="button" className="chip" onClick={() => add(t)}><Icon id="plus" />{t}</button>)}
        </div>
      )}
    </div>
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
