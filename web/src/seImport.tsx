// Bring in a StreamElements custom widget: its HTML, CSS, JavaScript, Fields
// and Data, the five boxes StreamElements' own editor has. Drop the widget's
// .zip (a bundle of several widgets works too) or its files, or paste each
// part. The code then runs in Moomu's sandboxed frame, which speaks
// StreamElements' events (workers/edge/overlay/frame.html), so it works as it
// is. Nothing is uploaded until the streamer saves.

import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import type { CustomCode } from './api';
import { parseFields } from './customWidget';
import { Icon, Switch } from './ui';

export type Part = 'html' | 'css' | 'js' | 'fields' | 'data';
export const PARTS: Part[] = ['html', 'css', 'js', 'fields', 'data'];
export const PART_NAMES: Record<Part, string> = { html: 'HTML', css: 'CSS', js: 'JavaScript', fields: 'Fields', data: 'Data' };
/** The most a widget may be, as in the code editor. */
export const MAX_WIDGET_BYTES = 100_000;

type Parts = Record<Part, string>;
const EMPTY: Parts = { html: '', css: '', js: '', fields: '', data: '' };
interface Found { name: string; parts: Parts }
interface Raw { path: string; bytes: Uint8Array }

const TEXT = /\.(txt|html?|css|js|json)$/i;
const MAX_FILE = 2_000_000;

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The text files in a zip, and those in zips inside it. */
export async function unzip(buf: ArrayBuffer, prefix = '', depth = 0): Promise<Raw[]> {
  const u8 = new Uint8Array(buf);
  const v = new DataView(buf);
  let end = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65_557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('That file isn’t a zip.');
  const count = v.getUint16(end + 10, true);
  let p = v.getUint32(end + 16, true);
  const names = new TextDecoder();
  const out: Raw[] = [];
  for (let n = 0; n < count && p + 46 <= u8.length; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true);
    const size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true);
    const skip = nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = names.decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + skip;
    const nested = /\.zip$/i.test(name);
    if (name.endsWith('/') || /(^|\/)(__MACOSX|\.)/.test(name) || (!TEXT.test(name) && !nested) || size > MAX_FILE * 4) continue;
    if (local + 30 > u8.length) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = u8.subarray(start, start + size);
    let bytes: Uint8Array | null = null;
    try { bytes = method === 0 ? raw : method === 8 ? await inflate(raw) : null; } catch { bytes = null; }
    if (!bytes) continue;
    if (nested) {
      if (depth < 2) {
        const copy = bytes.slice().buffer as ArrayBuffer;
        out.push(...await unzip(copy, prefix + name.replace(/\.zip$/i, '') + '/', depth + 1).catch(() => []));
      }
    } else if (bytes.length <= MAX_FILE) out.push({ path: prefix + name, bytes });
  }
  return out;
}

/** Which of the five boxes a file is, from its name (1-HTML.txt, widget.css, fields.json). */
export function partOf(path: string, text: string): Part | null {
  const base = path.split('/').pop()!.toLowerCase();
  if (/demo|preview|readme|licen[cs]e|changelog/.test(base)) return null;
  const ext = base.includes('.') ? base.split('.').pop()! : '';
  const words = base.replace(/\.[^.]+$/, '').split(/[^a-z0-9]+/);
  if (words.some((w) => w.startsWith('field'))) return 'fields';
  if (words.includes('data')) return 'data';
  if (words.includes('html') || ext === 'html' || ext === 'htm') return 'html';
  if (words.includes('css') || ext === 'css') return 'css';
  if (words.includes('js') || words.includes('javascript') || words.includes('script') || ext === 'js') return 'js';
  if (ext === 'json') {
    try {
      const vals = Object.values(JSON.parse(text) as Record<string, unknown>);
      return vals.length && vals.every((x) => !!x && typeof x === 'object' && 'type' in (x as object)) ? 'fields' : 'data';
    } catch { return null; }
  }
  return null;
}

const nice = (s: string) => s.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();

/** The widgets among some files: each folder with JavaScript, or with HTML and fields. */
export function widgetsIn(files: { path: string; text: string }[]): Found[] {
  const dirs = new Map<string, Parts>();
  for (const f of files) {
    const part = partOf(f.path, f.text);
    if (!part) continue;
    const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    const parts = dirs.get(dir) ?? { ...EMPTY };
    if (!parts[part]) parts[part] = f.text;
    dirs.set(dir, parts);
  }
  const found: Found[] = [];
  for (const [dir, parts] of dirs) {
    if (!parts.js && !(parts.html && parts.fields)) continue;
    const segs = dir.split('/').filter(Boolean);
    let name = segs.pop() ?? '';
    // A "Widget" folder is named by the folder it sits in.
    if (/^(widget|widgets|code|files|src|se|streamelements)$/i.test(name) && segs.length) name = segs.pop()!;
    found.push({ name: nice(name) || 'Imported widget', parts });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

async function readDropped(list: File[]): Promise<{ path: string; text: string }[]> {
  const out: { path: string; text: string }[] = [];
  const dec = new TextDecoder();
  for (const f of list) {
    const path = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    if (/\.zip$/i.test(f.name)) {
      for (const r of await unzip(await f.arrayBuffer(), f.name.replace(/\.zip$/i, '') + '/')) out.push({ path: r.path, text: dec.decode(r.bytes) });
    } else if (TEXT.test(f.name) && f.size <= MAX_FILE) out.push({ path, text: await f.text() });
  }
  return out;
}

/** Check the five parts. The error says what to fix; null when they are fine. */
export function problemOf(parts: Parts): string | null {
  if (!parts.html.trim() && !parts.js.trim()) return 'Add the widget’s HTML or JavaScript.';
  const f = parseFields(parts.fields);
  if (f.error) return f.error;
  if (parts.data.trim()) {
    try {
      const d = JSON.parse(parts.data);
      if (!d || typeof d !== 'object' || Array.isArray(d)) return 'Data must be a JSON object, like {"fontSize": 32}.';
    } catch (x) { return `Data is not valid JSON: ${(x as Error).message}`; }
  }
  const bytes = new Blob(PARTS.map((p) => parts[p])).size;
  if (bytes > MAX_WIDGET_BYTES) return `This widget is ${Math.round(bytes / 1000)} KB; the most is ${MAX_WIDGET_BYTES / 1000} KB.`;
  return null;
}

/** The code a widget's five parts make. Data's values sit over the fields' defaults. */
export function codeFrom(name: string, parts: Parts, alerts: boolean): CustomCode {
  let values: Record<string, unknown> = {};
  try { if (parts.data.trim()) values = JSON.parse(parts.data); } catch { values = {}; }
  return { name: name.trim().slice(0, 40) || 'Imported widget', html: parts.html, css: parts.css, js: parts.js, fields: parts.fields, values, alerts };
}

const kb = (s: string) => (s ? `${Math.max(1, Math.round(new Blob([s]).size / 1000))} KB` : 'Empty');

/**
 * The import window. `prefer` picks the likeliest widget in a bundle, such as
 * "alert". With `askAlerts`, a switch says whether the widget plays alerts,
 * on by default when its name says it's one.
 */
export function ImportDialog({ prefer, alerts, askAlerts, onUse, onClose }: {
  prefer?: string; alerts: boolean; askAlerts?: boolean; onUse(c: CustomCode): void; onClose(): void;
}) {
  const [parts, setParts] = useState<Parts>(EMPTY);
  const [name, setName] = useState('');
  const [tab, setTab] = useState<Part>('html');
  const [found, setFound] = useState<Found[]>([]);
  const [picked, setPicked] = useState<number | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const problem = useMemo(() => problemOf(parts), [parts]);
  const empty = PARTS.every((p) => !parts[p].trim());
  const [plays, setPlays] = useState<boolean | null>(null);
  const playsAlerts = askAlerts ? plays ?? /alert/i.test(name) : alerts;

  useEffect(() => {
    dialog.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [onClose]);

  const use = (w: Found, i: number, of: number) => {
    setParts(w.parts);
    setName(w.name);
    setPicked(i);
    const missing = PARTS.filter((p) => !w.parts[p].trim()).map((p) => PART_NAMES[p]);
    setNote({ text: `${of > 1 ? `Picked ${w.name}. ` : `Found ${w.name}. `}${missing.length ? `No ${missing.join(' or ')} in it, which is fine if the widget has none.` : 'All five parts are in.'}`, bad: false });
    setTab('html');
  };

  const take = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    try {
      const all = await readDropped(files);
      const list = widgetsIn(all);
      setFound(list);
      if (!list.length) {
        setNote({ text: 'No widget in those files. Pick the folder’s HTML, CSS, JS, Fields and Data files, or the .zip they came in.', bad: true });
        return;
      }
      const want = prefer ? list.findIndex((w) => w.name.toLowerCase().includes(prefer)) : -1;
      const i = want >= 0 ? want : 0;
      use(list[i], i, list.length);
    } catch (x) {
      setNote({ text: (x as Error).message || 'Those files could not be read.', bad: true });
    } finally { setBusy(false); }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    void take(Array.from(e.dataTransfer.files));
  };

  return (
    <div className="code-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="code-dialog import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-title" tabIndex={-1} ref={dialog}>
        <div className="import-head">
          <div>
            <h2 id="import-title">Import a StreamElements widget</h2>
            <p className="t2">It runs the way it does on StreamElements, in a sandbox that can’t reach your Moomu account.</p>
          </div>
          <button className="icon-btn" type="button" aria-label="Close" onClick={onClose}><Icon id="x" /></button>
        </div>

        <div
          className={'drop-zone' + (over ? ' over' : '')}
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
        >
          <Icon id="upload" />
          <div className="drop-text">
            <span className="t1">Drop the widget’s .zip or its files here</span>
            <span className="t2">A bundle with several widgets works too. Or paste each part below.</span>
          </div>
          <button className="btn sm" type="button" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Reading' : 'Choose files'}</button>
          <input ref={input} type="file" multiple hidden accept=".zip,.txt,.html,.htm,.css,.js,.json"
            onChange={(e) => { void take(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
        </div>

        {found.length > 1 && (
          <div className="import-pick" role="group" aria-label="Widgets in this bundle">
            <span className="t2">{found.length} widgets in it:</span>
            {found.map((w, i) => (
              <button key={w.name + i} className="chip" type="button" aria-pressed={picked === i} onClick={() => use(w, i, found.length)}>{w.name}</button>
            ))}
          </div>
        )}
        {note && <p className={'import-note' + (note.bad ? ' bad-text' : '')} role={note.bad ? 'alert' : 'status'}>{note.text}</p>}

        <label className="field import-name" htmlFor="import-name">
          <span>Name</span>
          <input id="import-name" className="input" maxLength={40} value={name} placeholder="Imported widget" onChange={(e) => setName(e.target.value)} />
        </label>

        <div className="code-edit">
          <div className="code-tabs" role="tablist" aria-label="Widget parts">
            {PARTS.map((p) => (
              <button key={p} id={'import-tab-' + p} type="button" role="tab" aria-selected={tab === p} aria-controls="import-area"
                className={'code-tab' + (tab === p ? ' on' : '')} onClick={() => setTab(p)}>
                {PART_NAMES[p]}<span className="tab-size">{kb(parts[p])}</span>
              </button>
            ))}
          </div>
          <textarea
            id="import-area"
            className="code-area import-area"
            aria-labelledby={'import-tab-' + tab}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            placeholder={`Paste the widget’s ${PART_NAMES[tab]} from StreamElements`}
            value={parts[tab]}
            onChange={(e) => setParts({ ...parts, [tab]: e.target.value })}
          />
          <p className={'field-hint' + (problem && !empty ? ' bad-text' : '')}>
            {problem && !empty ? problem : tab === 'fields'
              ? 'The settings form, as JSON. Each one shows as a control you can change.'
              : tab === 'data' ? 'Your saved settings, as JSON. They start where you left them.'
                : 'Exactly as it is in StreamElements. Nothing needs changing.'}
          </p>
        </div>

        <div className="import-foot">
          {askAlerts && (
            <label className="stage-toggle import-alerts">
              <Switch label="Plays alerts" on={playsAlerts} onChange={setPlays} />
              <span>Plays alerts from your events</span>
            </label>
          )}
          <button className="btn ghost" type="button" onClick={onClose}>Cancel</button>
          <button className="btn primary" type="button" disabled={!!problem} onClick={() => onUse(codeFrom(name, parts, playsAlerts))}>Use this widget</button>
        </div>
      </div>
    </div>
  );
}
