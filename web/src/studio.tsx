// Pieces of the overlay editor (editor.tsx) and the Alerts and Overlays
// pages: the live preview of an overlay, the inspector's tabs, and the rows
// and controls its settings are made of.
//
// The preview runs the overlay's real code in the sandboxed frame. Settings
// that only change values go to the running overlay ('fields' in
// workers/edge/overlay/frame.html), so what is on screen stays put. Code that
// cannot take them in place gets a fresh frame, loaded behind the old one and
// swapped in once it is ready, so the preview never blinks empty.

import { CopyLink } from './actions';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { CustomCode } from './api';
import { useWidth } from './charts';
import { SAMPLE_DATA, type Send } from './customWidget';
import { Select } from './dropdown';
import { ArmedButton, Icon, Seg } from './ui';

/* ---------------------------------------------------------------- Stage */

export type StageBg = 'checker' | 'dark' | 'light';
const BG_KEY = 'moomu.stageBg';
const BGS: { id: StageBg; label: string }[] = [{ id: 'checker', label: 'Clear' }, { id: 'dark', label: 'Dark' }, { id: 'light', label: 'Light' }];

/** What the preview sits on, kept in this browser. */
export function useStageBg(kind = '', fallback: StageBg = 'checker') {
  const key = BG_KEY + (kind ? '.' + kind : '');
  const [bg, setBg] = useState<StageBg>(() => {
    try { const v = localStorage.getItem(key); return v === 'dark' || v === 'light' || v === 'checker' ? v : fallback; } catch { return fallback; }
  });
  const set = useCallback((v: StageBg) => {
    setBg(v);
    try { localStorage.setItem(key, v); } catch { /* private window */ }
  }, [key]);
  return [bg, set] as const;
}

export function BgPick({ value, onChange }: { value: StageBg; onChange(v: StageBg): void }) {
  return <Seg small label="Preview background" options={BGS} value={value} onChange={onChange} />;
}

interface Slot { id: number; code: CustomCode }
let slotSeq = 0;
const structOf = (c: CustomCode) => JSON.stringify([c.html, c.css, c.js, c.fields, c.alerts]);

/**
 * The overlay at 1920 by 1080, scaled to the width it is given. `onActive`
 * runs each time a frame starts showing, with the way to talk to it, so the
 * page can play a sample on it.
 */
export function Stage({ code, bg, label, onActive }: { code: CustomCode; bg: StageBg; label: string; onActive(send: Send): void }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const scale = width / 1920;
  const [slots, setSlots] = useState<Slot[]>(() => [{ id: ++slotSeq, code }]);
  const [shown, setShown] = useState<number | null>(null);
  const slotsRef = useRef(slots);
  slotsRef.current = slots;
  const latest = useRef(code);
  latest.current = code;
  const active = useRef<{ id: number; send: Send; values: string } | null>(null);
  const onActiveRef = useRef(onActive);
  onActiveRef.current = onActive;
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const struct = structOf(code);
  const values = JSON.stringify(code.values);

  /** Load the latest code in a new frame behind the one showing. */
  const reload = useCallback(() => {
    clearTimeout(reloadTimer.current);
    setSlots((s) => {
      const keep = s.find((x) => x.id === active.current?.id);
      return [...(keep ? [keep] : []), { id: ++slotSeq, code: latest.current }];
    });
  }, []);

  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    reload();
  }, [struct, reload]);

  // Only values changed: the running overlay takes them in place.
  useEffect(() => {
    const a = active.current;
    if (!a || a.values === values) return;
    a.values = values;
    a.send({ type: 'fields', values: latest.current.values });
  }, [values]);

  useEffect(() => () => clearTimeout(reloadTimer.current), []);

  const loaded = useCallback((id: number, send: Send, slotValues: string) => {
    const s = slotsRef.current;
    const last = s[s.length - 1];
    if (!last || last.id !== id) return;
    active.current = { id, send, values: slotValues };
    setSlots([last]);
    setShown(id);
    const now = JSON.stringify(latest.current.values);
    if (now !== slotValues) {
      active.current.values = now;
      send({ type: 'fields', values: latest.current.values });
    }
    onActiveRef.current(send);
  }, []);

  const fields = useCallback((id: number, ok: boolean) => {
    if (ok || active.current?.id !== id) return;
    clearTimeout(reloadTimer.current);
    reloadTimer.current = setTimeout(reload, 250);
  }, [reload]);

  return (
    <div className={'stage-box bg-' + bg} ref={box} role="img" aria-label={label}>
      <div className="preview-canvas" style={{ transform: `scale(${scale || 0.0001})` }}>
        {slots.map((s) => (
          <StageFrame key={s.id} slot={s} hidden={shown !== null && s.id !== shown} title={label} onLoaded={loaded} onFields={fields} />
        ))}
      </div>
    </div>
  );
}

function StageFrame({ slot, hidden, title, onLoaded, onFields }: {
  slot: Slot; hidden: boolean; title: string; onLoaded(id: number, send: Send, values: string): void; onFields(id: number, ok: boolean): void;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let ready = false;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const c = slot.code;
    const send: Send = (m) => frame.contentWindow?.postMessage({ moomu: true, ...m }, '*');
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      onLoaded(slot.id, send, JSON.stringify(c.values));
    };
    const onMessage = (m: MessageEvent) => {
      if (m.source !== frame.contentWindow || !m.data || m.data.moomuFrame !== true) return;
      if (m.data.type === 'ready' && !ready) {
        ready = true;
        send({ type: 'load', html: c.html, css: c.css, js: c.js, fields: c.fields, values: c.values, alerts: c.alerts, data: SAMPLE_DATA, channel: '', site: location.origin, preview: true });
        // Code that never finishes loading still gets shown.
        timer = setTimeout(finish, 4000);
      } else if (m.data.type === 'loaded') finish();
      else if (m.data.type === 'fields') onFields(slot.id, !!m.data.ok);
    };
    addEventListener('message', onMessage);
    return () => { removeEventListener('message', onMessage); clearTimeout(timer); };
  }, [slot, onLoaded, onFields]);
  return (
    <iframe ref={ref} className={'custom-frame stage-frame' + (hidden ? ' pending' : '')} src="/overlay-frame" sandbox="allow-scripts"
      title={title} tabIndex={-1} aria-hidden={hidden || undefined} />
  );
}

/* ---------------------------------------------------------------- Tabs */

export interface TabDef<T extends string> { id: T; label: string; count?: number }

/** The settings' tabs. Arrow keys move between them; on a phone they scroll sideways. */
export function StudioTabs<T extends string>({ tabs, value, onChange, label }: { tabs: TabDef<T>[]; value: T; onChange(v: T): void; label: string }) {
  const list = useRef<HTMLDivElement>(null);
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = tabs.findIndex((t) => t.id === value);
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const t = tabs[(to + tabs.length) % tabs.length];
    onChange(t.id);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-tab="${t.id}"]`)?.focus());
  };
  return (
    <div className="studio-tabs" role="tablist" aria-label={label} ref={list} onKeyDown={key}>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" id={'tab-' + t.id} data-tab={t.id} aria-selected={t.id === value} aria-controls="studio-panel"
          tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}>
          {t.label}{t.count ? <span className="tab-count">{t.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** The open tab, kept in the address as ?tab= so a reload or a link comes back to it. */
export function useTab<T extends string>(ids: readonly T[], fallback: T) {
  const [tab, setTab] = useState<T>(() => {
    const t = new URLSearchParams(location.search).get('tab') as T | null;
    return t && ids.includes(t) ? t : fallback;
  });
  const set = useCallback((t: T) => {
    setTab(t);
    const u = new URL(location.href);
    if (t === fallback) u.searchParams.delete('tab'); else u.searchParams.set('tab', t);
    history.replaceState(history.state, '', u.pathname + u.search);
  }, [fallback]);
  return [tab, set] as const;
}

/* ---------------------------------------------------------------- Rows and controls */

/** One setting: its name (and a note) on the left, the control on the right. */
export function SRow({ title, desc, htmlFor, children, wide }: { title: ReactNode; desc?: ReactNode; htmlFor?: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={'gr srow' + (wide ? ' wide' : '')}>
      <div className="gr-main">
        {htmlFor ? <label className="t1" htmlFor={htmlFor}>{title}</label> : <div className="t1">{title}</div>}
        {desc && <div className="t2">{desc}</div>}
      </div>
      <div className="gr-ctl">{children}</div>
    </div>
  );
}

/** A range slider with its value beside it. */
export function Slider({ label, value, min, max, step = 1, unit = 'px', disabled, onChange }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; disabled?: boolean; onChange(n: number): void;
}) {
  const v = Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
  const pct = ((v - min) / (max - min)) * 100;
  return (
    <span className="slider">
      <input type="range" aria-label={label} min={min} max={max} step={step} value={v} disabled={disabled}
        style={{ '--p': pct + '%' } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="mono faint">{v}{unit}</span>
    </span>
  );
}

const HEX = /^#[0-9a-f]{6}$/i;
/** A swatch and its hex code. Click to pick, or type a code. */
export function ColorPick({ label, value, disabled, onChange }: { label: string; value: string; disabled?: boolean; onChange(c: string): void }) {
  const hex = HEX.test(value) ? value.toUpperCase() : '#000000';
  const [text, setText] = useState(hex);
  useEffect(() => setText(hex), [hex]);
  const commit = () => {
    const t = text.trim().replace(/^([0-9a-f]{6})$/i, '#$1').toUpperCase();
    if (HEX.test(t)) { if (t !== hex) onChange(t); } else setText(hex);
  };
  return (
    <span className={'color-pick studio-color' + (disabled ? ' off' : '')}>
      <label className="swatch-btn">
        <span className="swatch" style={{ background: hex }} />
        <input type="color" className="sr-only" aria-label={`${label}, pick a color`} value={hex.toLowerCase()} disabled={disabled} onChange={(e) => onChange(e.target.value.toUpperCase())} />
      </label>
      <input className="hex" aria-label={`${label}, hex code`} value={text} maxLength={7} spellCheck={false} disabled={disabled}
        onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
    </span>
  );
}

/* ---------------------------------------------------------------- Fonts and the source */

export type Values = Record<string, unknown>;

const FONTS = [
  'Inter', 'Poppins', 'Montserrat', 'Nunito', 'Rubik', 'Outfit', 'Manrope', 'DM Sans', 'Lexend', 'Figtree',
  'Fredoka', 'Baloo 2', 'Oswald', 'Bebas Neue', 'Bricolage Grotesque', 'Press Start 2P', 'Roboto Mono',
];
const OTHER_FONT = '__other';

/** A Google font from a short list, or any other by name. */
export function FontRow({ id = 'look-font', font, disabled, onChange }: { id?: string; font: string; disabled?: boolean; onChange(f: string): void }) {
  const listed = FONTS.includes(font);
  const [other, setOther] = useState(!listed);
  const [text, setText] = useState(listed ? '' : font);
  useEffect(() => { if (!FONTS.includes(font)) { setOther(true); setText(font); } }, [font]);
  const commit = () => {
    const t = text.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (t && /^[\w ]+$/.test(t) && t !== font) onChange(t);
    else if (!t) setText(font);
  };
  return (
    <>
      <SRow title="Font" htmlFor={id} desc="From Google Fonts">
        <Select<string> id={id} className="sm" disabled={disabled} value={other ? OTHER_FONT : font}
          onChange={(f) => { if (f === OTHER_FONT) { setOther(true); setText(listed ? '' : font); } else { setOther(false); onChange(f); } }}
          options={[...FONTS.map((f) => ({ value: f, label: f })), { value: OTHER_FONT, label: 'Another Google font' }]} />
      </SRow>
      {other && (
        <SRow title="Font name" htmlFor={id + '-name'} desc="Exactly as Google Fonts spells it">
          <input id={id + '-name'} className="input font-name" value={text} placeholder="Space Grotesk" maxLength={60} disabled={disabled}
            onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }} />
        </SRow>
      )}
    </>
  );
}

/** Resolutions an overlay can be made for: the height of the OBS canvas, 16:9. */
export const RESOLUTIONS = [{ id: 720, label: '720p' }, { id: 1080, label: '1080p' }, { id: 1440, label: '1440p' }, { id: 2160, label: '4K' }] as const;
export const sizeText = (h: number) => `${Math.round((h * 16) / 9)} by ${h}`;

/** The source itself: its size and its link. */
export function CanvasPanel({ resolution, onResolution, link, linkTitle = 'OBS link', linkDesc, alert, disabled, children }: {
  resolution: number; onResolution(h: number): void;
  link: string | null; linkTitle?: string; linkDesc?: string; alert: boolean; disabled?: boolean; children?: ReactNode;
}) {
  return (
    <div className="grp">
      <SRow title="Resolution" desc={`Match your OBS canvas. Set the Browser Source to ${sizeText(resolution)}.`}>
        <Seg label="Resolution" disabled={disabled} options={RESOLUTIONS} value={resolution} onChange={onResolution} />
      </SRow>
      <SRow title={linkTitle} desc={linkDesc ?? 'Add it to OBS as a Browser Source. Anyone with it sees your overlay, so keep it private.'}>
        <a className="btn sm" href={link ? link + '&debug' : undefined} target="_blank" rel="noopener noreferrer" aria-disabled={!link}><Icon id="external" />Open</a>
        <CopyLink link={link} className="sm" label="Copy" kind={alert ? 'alert' : 'obs'} />
      </SRow>
      {children}
    </div>
  );
}

/** A reset that asks once more. */
export function ResetRow({ title, desc, label, disabled, onReset }: { title: string; desc: string; label: string; disabled?: boolean; onReset(): void }) {
  return (
    <SRow title={title} desc={desc}>
      <ArmedButton className="sm" armedText="Click again to reset" disabled={disabled} onConfirm={onReset} icon="undo">{label}</ArmedButton>
    </SRow>
  );
}
