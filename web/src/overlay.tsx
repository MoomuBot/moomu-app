// The Overlays page. Each overlay is one element that fills its own OBS
// Browser Source; the streamer sizes and places it in OBS, not here. Alerts
// and Chat are built in: Alerts is edited on the Alerts page, where its
// events are, and every other overlay opens in the editor below, the same
// studio layout with a live preview that stays in view. Saved as you go
// (workers/edge/src/overlays.rs).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type CustomCode, type Overlay } from './api';
import { useChannel } from './channel';
import { useWidth } from './charts';
import { CodeDialog, CustomFrame, parseFields, sampleEvent, STARTER, testEvent, VIEW, type Field, type Send } from './customWidget';
import { Floating, Select } from './dropdown';
import { SoundRules, useMedia } from './mediaPick';
import { Card, PageHead, remember } from './pages';
import { Link, navigate } from './router';
import {
  BgPick, CanvasPanel, ColorPick, ColorsPanel, FontRow, LookPanel, MotionPanel, ResetRow, SRow, Slider, Stage, StudioTabs, useStageBg, useTab,
  type TabDef, type Values,
} from './studio';
import { ArmedButton, errorText, Icon, num, SaveState, Skel, Switch, useAutosave, useToast } from './ui';
import { PILL_ALERTS, TWITCH_CHAT } from './widgets';

const BUILTIN: Record<'alerts' | 'chat', CustomCode> = { alerts: PILL_ALERTS, chat: TWITCH_CHAT };
const MAX = 24;
const HOLD_MS = 3_600_000;

/** The code an overlay runs: Moomu's for the built-ins, with the streamer's values. */
export function codeOf(o: Overlay): CustomCode {
  if (o.builtin) {
    const base = BUILTIN[o.builtin];
    return { ...base, values: { ...base.values, ...(o.values ?? {}) } };
  }
  return o.code ?? STARTER;
}

const newId = () => 'o' + Math.random().toString(36).slice(2, 9);
const resOf = (o: Overlay) => o.resolution || 1080;
const resName = (h: number) => (h === 2160 ? '4K' : `${h}p`);

export function OverlayPage() {
  const ch = useChannel();
  if (ch.can.edit) return <Overlays />;
  return (
    <div className="page">
      <PageHead title="Overlays" desc="What shows on stream." />
      <Card id="overlay-locked" title="Only the owner and editors change overlays">
        <div className="card-body">
          <p className="card-text">
            Overlay links show this channel&apos;s alerts to anyone who has them, so they stay with the owner and editors.
            You can still pause, mute, skip and test alerts from <Link href="/app/alerts">Alerts</Link>.
          </p>
        </div>
      </Card>
    </div>
  );
}

function Overlays() {
  const ch = useChannel();
  const toast = useToast();
  const list = useAutosave<Overlay[]>((v) => api.saveOverlays(ch.key, v));
  const [url, setUrl] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(location.search).get('o'));
  const [armed, setArmed] = useState(false);
  const [adding, setAdding] = useState(false);
  const addBtn = useRef<HTMLButtonElement>(null);
  const closeAdding = useCallback(() => setAdding(false), []);
  const disarm = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Alerts are edited where their events are.
  useEffect(() => { if (open === 'alerts') navigate('/app/alerts', true); }, [open]);

  useEffect(() => {
    api.overlay(ch.key).then((r) => setUrl(r.url)).catch((x) => toast('Could not load your overlay links: ' + errorText(x), true));
    api.overlays(ch.key).then(list.reset).catch((x) => toast('Could not load your overlays: ' + errorText(x), true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key, toast]);
  useEffect(() => () => clearTimeout(disarm.current), []);

  // Keep the open overlay in the address, so a reload comes back to it.
  useEffect(() => {
    if (open === 'alerts') return;
    const u = new URL(location.href);
    if (open) u.searchParams.set('o', open);
    else { u.searchParams.delete('o'); u.searchParams.delete('tab'); }
    history.replaceState(history.state, '', u.pathname + u.search);
  }, [open]);

  const linkOf = (o: Overlay) => (url ? (o.id === 'alerts' ? url : o.id === 'chat' ? url + '&widget=chat' : `${url}&overlay=${o.id}`) : null);
  const copy = async (o: Overlay) => {
    const link = linkOf(o);
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      if (o.id === 'alerts') remember('moomu.overlayCopied');
      toast(`${o.name} link copied. Paste it into a Browser Source in OBS.`);
    } catch {
      toast('Your browser blocked copying. Use Open and copy its address instead.', true);
    }
  };
  const add = (code: CustomCode, name: string) => {
    if (!list.value) return;
    const o: Overlay = { id: newId(), name, code: { ...code, values: { ...code.values } }, sounds: [] };
    list.set((l) => [...l, o], true);
    setAdding(false);
    setOpen(o.id);
  };
  const remove = (o: Overlay) => {
    list.set((l) => l.filter((x) => x.id !== o.id), true);
    if (open === o.id) setOpen(null);
    toast(`${o.name} deleted`);
  };
  const replace = async () => {
    if (!armed) {
      setArmed(true);
      clearTimeout(disarm.current);
      disarm.current = setTimeout(() => setArmed(false), 4000);
      return;
    }
    setArmed(false);
    try {
      setUrl((await api.rotateOverlay(ch.key)).url);
      toast('New links made. The old ones stopped working, so update them in OBS.');
    } catch (x) {
      toast(errorText(x), true);
    }
  };
  const edit = (o: Overlay) => (o.builtin === 'alerts' ? navigate('/app/alerts') : setOpen(o.id));

  const current = list.value?.find((o) => o.id === open && o.builtin !== 'alerts');
  if (list.value && current) {
    return (
      <OverlayEditor
        key={current.id}
        o={current}
        link={linkOf(current)}
        saving={list.saving}
        savedAt={list.savedAt}
        canUndo={list.canUndo}
        onUndo={list.undo}
        onBack={() => setOpen(null)}
        onCopy={() => void copy(current)}
        onChange={(next, now) => list.set((l) => l.map((x) => (x.id === next.id ? next : x)), now)}
        onDelete={() => remove(current)}
      />
    );
  }

  const connected = ch.alerts?.overlaysConnected ?? 0;
  const items = list.value;
  return (
    <div className="page">
      <PageHead
        title="Overlays"
        desc={<>Each overlay is one link. Add it to OBS as a browser source, then size and place it there.{connected > 0 && <> Alerts are on screen in {num(connected)} {connected === 1 ? 'place' : 'places'} now.</>}</>}
      >
        {ch.can.own && (
          <button className={'btn' + (armed ? ' armed' : '')} type="button" disabled={!url} onClick={replace} title="Make new links and stop the old ones">
            <Icon id="refresh" />{armed ? 'Click again to replace' : 'New links'}
          </button>
        )}
        <div className="filter-wrap">
          <button ref={addBtn} className="btn primary" type="button" disabled={!items || items.length >= MAX} aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <Icon id="plus" />New overlay
          </button>
          {adding && (
            <Floating anchor={addBtn} onClose={closeAdding}>
              <div className="filter-pop add-pop">
                <button className="filter-opt" type="button" onClick={() => add(PILL_ALERTS, 'Alerts copy')}><Icon id="bell" />Alerts<span className="count">A second design</span></button>
                <button className="filter-opt" type="button" onClick={() => add(TWITCH_CHAT, 'Chat copy')}><Icon id="message" />Chat<span className="count">Twitch style</span></button>
                <button className="filter-opt" type="button" onClick={() => add(STARTER, 'My overlay')}><Icon id="code" />Your own code<span className="count">HTML, CSS, JS</span></button>
              </div>
            </Floating>
          )}
        </div>
      </PageHead>

      {!items && <div className="overlay-grid">{[0, 1, 2].map((i) => <div key={i} className="grp overlay-card"><div className="checker overlay-thumb" /><div className="overlay-meta"><Skel w={90} h={16} /><Skel w={160} h={12} /></div><div className="overlay-actions"><Skel w="100%" h={30} round /></div></div>)}</div>}
      {items && (
        <div className="overlay-grid">
          {items.map((o) => (
            <article key={o.id} className="grp overlay-card">
              <button className="checker overlay-thumb" type="button" onClick={() => edit(o)} aria-label={`Edit ${o.name}`}>
                <Preview code={codeOf(o)} />
              </button>
              <div className="overlay-meta">
                <h2 className="t1">{o.name}</h2>
                <p className="t2">
                  {o.builtin === 'alerts' ? 'Every alert. Its events and design are on Alerts' : o.builtin === 'chat' ? 'Your chat, with emotes and badges' : codeOf(o).alerts ? 'Plays alerts in its own design' : 'Your own code'}
                  {o.sounds.length ? `, ${o.sounds.length} sound${o.sounds.length === 1 ? '' : 's'}` : ''}
                  {resOf(o) !== 1080 && `, ${resName(resOf(o))}`}
                </p>
              </div>
              <div className="overlay-actions">
                <button className="btn sm primary" type="button" disabled={!url} onClick={() => void copy(o)}><Icon id="copy" />Copy OBS link</button>
                <button className="btn sm" type="button" onClick={() => edit(o)}><Icon id="edit" />Edit</button>
                <MoreMenu link={linkOf(o)} name={o.name} onDelete={o.builtin ? undefined : () => remove(o)} />
              </div>
            </article>
          ))}
        </div>
      )}
      <section className="sect overlay-steps" aria-labelledby="obs-steps">
        <div className="sect-head"><div><h2 id="obs-steps">Adding an overlay to OBS</h2></div></div>
        <ol className="grp steps">
          <li className="gr"><span className="mono faint">1</span><span className="t1">Copy the overlay link</span></li>
          <li className="gr"><span className="mono faint">2</span><span className="t1">In OBS, add a Browser source and paste the link</span></li>
          <li className="gr"><span className="mono faint">3</span><span className="t1">Set it to its overlay's size, 1920 by 1080 unless you picked another resolution, then drag and resize it where you want it</span></li>
        </ol>
        <p className="sect-foot">Links work without signing in, so keep them private. If one leaks, use New links at the top of this page.</p>
      </section>
    </div>
  );
}

/** Open an overlay in a new tab, or delete one of your own. */
function MoreMenu({ link, name, onDelete }: { link: string | null; name: string; onDelete?(): void }) {
  const [open, setOpen] = useState(false);
  const [armed, setArmed] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => { if (!open) setArmed(false); }, [open]);
  return (
    <div className="more-wrap">
      <button ref={btn} className="btn sm icon" type="button" aria-label={`More for ${name}`} aria-expanded={open} onClick={() => setOpen(!open)}><Icon id="dots" /></button>
      {open && (
        <Floating anchor={btn} onClose={close}>
          <div className="menu more-menu" role="menu">
            <a className="menu-item" role="menuitem" href={link ? link + '&debug' : undefined} target="_blank" rel="noopener noreferrer" aria-disabled={!link} onClick={() => setOpen(false)}>
              <Icon id="external" />Open in a new tab
            </a>
            {onDelete && (
              <button className={'menu-item' + (armed ? ' danger' : '')} role="menuitem" type="button" onClick={() => { if (armed) { setOpen(false); onDelete(); } else setArmed(true); }}>
                <Icon id="trash" />{armed ? 'Click again to delete' : 'Delete'}
              </button>
            )}
          </div>
        </Floating>
      )}
    </div>
  );
}

/** A small live thumbnail at 1920 by 1080, with a sample so it isn't blank. */
function Preview({ code }: { code: CustomCode }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const scale = width / 1920 || 0;
  const quiet = useMemo(() => ({ ...code, values: { ...code.values, alertSound: '' } }), [code]);
  const onBind = (send: Send | null) => {
    if (!send) return;
    if (code.alerts) setTimeout(() => testEvent(send, 'subscriber', true), 600);
    else for (let i = 0; i < 4; i++) testEvent(send, 'chat', false);
  };
  return (
    <div className="preview-box" ref={ref}>
      {scale > 0 && (
        <div className="preview-canvas" style={{ transform: `scale(${scale})` }}>
          <CustomFrame code={quiet} bind={onBind} />
        </div>
      )}
    </div>
  );
}

const ALERT_TESTS = [
  { kind: 'follow', label: 'Follow' }, { kind: 'subscriber', label: 'Sub' }, { kind: 'communityGift', label: 'Gift' },
  { kind: 'cheer', label: 'Bits' }, { kind: 'raid', label: 'Raid' }, { kind: 'tip', label: 'Tip' },
];
/** The fields that make an overlay a copy of Moomu's alerts, edited with the Alerts panels. */
const PILL_KEYS = ['layout', 'cardColor', 'animIn'];
/** The Alerts field groups the panels cover. */
const PILL_GROUPS = new Set(['Look', 'Style', 'Animation', 'Position']);

const slug = (s: string) => 'f-' + s.toLowerCase().replace(/\W+/g, '-');

function OverlayEditor({ o, link, saving, savedAt, canUndo, onUndo, onBack, onCopy, onChange, onDelete }: {
  o: Overlay; link: string | null; saving: boolean; savedAt: number | null; canUndo: boolean; onUndo(): void;
  onBack(): void; onCopy(): void; onChange(o: Overlay, now?: boolean): void; onDelete(): void;
}) {
  const toast = useToast();
  const { media, upload } = useMedia();
  // Chat is light text made for game footage, so it previews on dark.
  const [bg, setBg] = useStageBg(o.builtin === 'chat' ? 'chat' : '', o.builtin === 'chat' ? 'dark' : 'checker');
  const [codeOpen, setCodeOpen] = useState(false);
  const code = codeOf(o);
  const { fields, error } = parseFields(code.fields);
  const values: Values = code.values;
  const pill = PILL_KEYS.every((k) => k in fields);
  const isChat = o.builtin === 'chat';
  const send = useRef<Send | null>(null);
  const shownId = useRef<number | null>(null);
  const lastKind = useRef('subscriber');

  const buttons = Object.entries(fields).filter(([, f]) => f.type === 'button');
  const groups = useMemo(() => {
    const g = new Map<string, [string, Field][]>();
    for (const [k, f] of Object.entries(fields)) {
      if (f.type === 'button') continue;
      const name = f.group || 'Settings';
      if (pill && PILL_GROUPS.has(name)) continue;
      g.set(name, [...(g.get(name) ?? []), [k, f]]);
    }
    return [...g];
  }, [fields, pill]);

  const tabs: TabDef<string>[] = [
    ...(pill ? [{ id: 'look', label: 'Look' }, { id: 'colors', label: 'Colors' }, { id: 'motion', label: 'Motion' }] : []),
    ...groups.map(([g]) => ({ id: slug(g), label: g === 'Text' && pill ? 'Words' : g })),
    { id: 'sounds', label: 'Sounds', count: o.sounds.length || undefined },
    { id: 'overlay', label: 'Overlay' },
  ];
  const ids = tabs.map((t) => t.id);
  const [tab, setTab] = useTab<string>(ids, ids[0]);
  const shownTab = ids.includes(tab) ? tab : ids[0];

  const put = useCallback((patch: Values, now = false) => {
    if (o.builtin) onChange({ ...o, values: { ...(o.values ?? {}), ...patch } }, now);
    else onChange({ ...o, code: { ...code, values: { ...code.values, ...patch } } }, now);
  }, [o, code, onChange]);
  const valueOf = (k: string, f: Field) => (k in values ? values[k] : f.value);

  /** Play a sample on the preview. Alerts stay on screen until the next one. */
  const fire = useCallback((kind: string) => {
    const s = send.current;
    if (!s) return;
    if (code.alerts && kind !== 'chat') {
      lastKind.current = kind;
      const e = sampleEvent(kind);
      if (shownId.current !== null) s({ type: 'stop', id: shownId.current });
      shownId.current = e.seq;
      s({ type: 'alert', id: e.seq, event: e, view: { ...VIEW[kind], message: (e as { message?: string }).message ?? '', durationMs: HOLD_MS } });
    } else testEvent(s, kind, false);
  }, [code.alerts]);

  const onActive = useCallback((s: Send) => {
    send.current = s;
    shownId.current = null;
    setTimeout(() => {
      if (code.alerts) fire(lastKind.current);
      else for (let i = 0; i < 4; i++) testEvent(s, 'chat', false);
    }, 250);
  }, [code.alerts, fire]);

  const tests = code.alerts ? ALERT_TESTS : isChat ? [] : [...ALERT_TESTS, { kind: 'chat', label: 'Chat' }];
  const quiet = useMemo(() => ({ ...code, values: { ...code.values, alertSound: '' } }), [code]);

  return (
    <div className="page page-wide studio-page">
      <div className="editor-head">
        <button className="btn ghost" type="button" onClick={onBack}><Icon id="chevron-left" />All overlays</button>
      </div>
      <PageHead title={o.name || 'Untitled overlay'}>
        <SaveState saving={saving} savedAt={savedAt} canUndo={canUndo} onUndo={onUndo} />
        <button className="btn primary" type="button" disabled={!link} onClick={onCopy}><Icon id="copy" />Copy OBS link</button>
      </PageHead>

      <div className="studio">
        <div className="studio-stage">
          <Stage code={quiet} bg={bg} label={`Preview of ${o.name || 'this overlay'}`} onActive={onActive} />
          {(tests.length > 0 || buttons.length > 0 || isChat) && (
            <div className="stage-bar" role="group" aria-label="Try it in the preview">
              {tests.map((t) => <button key={t.kind} className="chip" type="button" onClick={() => fire(t.kind)}>{t.label}</button>)}
              {isChat && <button className="chip" type="button" onClick={() => fire('chat')}>Chat message</button>}
              {buttons.map(([k, f]) => (
                <button key={k} className="chip" type="button" onClick={() => send.current?.({ type: 'button', field: k, value: f.value })}>{f.label || k}</button>
              ))}
            </div>
          )}
          <div className="stage-bar stage-foot">
            {code.alerts && <button className="btn sm" type="button" onClick={() => fire(lastKind.current)}><Icon id="replay" />Play again</button>}
            <span className="stage-note">The whole Browser Source, {resOf(o) === 1080 ? '1920 by 1080' : `drawn at 1920 by 1080 for ${resName(resOf(o))}`}</span>
            <BgPick value={bg} onChange={setBg} />
          </div>
        </div>

        <div className="studio-panel">
          <StudioTabs label={`${o.name} settings`} tabs={tabs} value={shownTab} onChange={setTab} />
          <div id="studio-panel" role="tabpanel" aria-labelledby={'tab-' + shownTab} className="studio-body">
            {error && <div className="notice danger" role="alert">{error}</div>}
            {shownTab === 'look' && <LookPanel v={values} put={put} />}
            {shownTab === 'colors' && <ColorsPanel v={values} put={put} />}
            {shownTab === 'motion' && <MotionPanel v={values} put={put} onReplay={() => fire(lastKind.current)} />}
            {groups.map(([g, items]) => shownTab === slug(g) && (
              <div className="grp" key={g}>
                {items.map(([k, f]) => <FieldRow key={k} k={k} f={f} value={valueOf(k, f)} onChange={(v, now) => put({ [k]: v }, now)} />)}
              </div>
            ))}
            {shownTab === 'sounds' && (
              <>
                <p className="studio-lead">
                  Sounds this overlay plays in OBS when something happens, each with its own volume. They stay quiet while alerts are muted.
                </p>
                <SoundRules sounds={o.sounds} alerts={!!code.alerts} files={media} onUpload={upload} onChange={(s) => onChange({ ...o, sounds: s }, true)} />
              </>
            )}
            {shownTab === 'overlay' && (
              <>
                <div className="grp">
                  <SRow title="Name" htmlFor="ov-name">
                    <NameField value={o.name} onChange={(name) => onChange({ ...o, name })} />
                  </SRow>
                </div>
                <CanvasPanel
                  resolution={resOf(o)}
                  onResolution={(h) => onChange({ ...o, resolution: h === 1080 ? undefined : h }, true)}
                  position={pill ? String(values.position || 'middle-center') : undefined}
                  onPosition={pill ? (p) => put({ position: p }, true) : undefined}
                  link={link}
                  onCopy={onCopy}
                >
                  {o.builtin ? (
                    <ResetRow title="Start over" desc="Every setting goes back to Moomu's. Its sounds and link stay." label="Reset settings"
                      onReset={() => { onChange({ ...o, values: {} }, true); toast(`${o.name} is back to the default`); }} />
                  ) : (
                    <>
                      <SRow title="Code" desc="HTML, CSS, JavaScript and fields. It runs in a sandbox, so it can't reach your Moomu account.">
                        <button className="btn sm" type="button" onClick={() => setCodeOpen(true)}><Icon id="code" />Edit code</button>
                      </SRow>
                      <SRow title="Delete this overlay" desc="Its link stops working in OBS">
                        <ArmedButton className="sm danger" armedText="Click again to delete" icon="trash" onConfirm={onDelete}>Delete</ArmedButton>
                      </SRow>
                    </>
                  )}
                </CanvasPanel>
              </>
            )}
          </div>
        </div>
      </div>

      {codeOpen && !o.builtin && (
        <CodeDialog
          initial={code}
          width={1920}
          height={1080}
          canPlayAlerts
          onClose={() => setCodeOpen(false)}
          onSave={(c) => { onChange({ ...o, code: c }, true); setCodeOpen(false); }}
        />
      )}
    </div>
  );
}

function NameField({ value, onChange }: { value: string; onChange(v: string): void }) {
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

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** One field of an overlay's settings, as a row with the right control. */
function FieldRow({ k, f, value, onChange }: { k: string; f: Field; value: unknown; onChange(v: unknown, now?: boolean): void }) {
  const full = f.label || k;
  const m = full.match(/^(.*?)\s*\((.+)\)$/);
  const title = m ? m[1] : full;
  const desc = m ? cap(m[2]) : undefined;
  const id = 'field-' + k;
  switch (f.type) {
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
    default:
      return (
        <SRow title={title} desc={desc} htmlFor={id}>
          <input id={id} className="input text-field" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} />
        </SRow>
      );
  }
}

/** A number box that keeps what you type and saves it once it's a number in range. */
function NumberField({ id, value, min, max, step, onChange }: { id: string; value: number; min?: number; max?: number; step?: number; onChange(n: number): void }) {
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
