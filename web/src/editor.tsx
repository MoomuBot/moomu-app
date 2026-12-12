// The editor for one alert or overlay. It fills the window under the top bar
// with no page around it: a slim bar (back, the name, save state, the link),
// the live canvas on the left, as large as the window lets it be, and one
// inspector on the right with a tab for each kind of setting. Code is edited
// in place in the inspector, beside the canvas it changes. Saved as you go.
//
// The canvas runs the overlay's real code (studio.tsx, Stage). When it's the
// active alert, the header identifies it independently of the preview.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl, type AlertSettings, type CustomCode, type Kind, type KindSettings, type Overlay } from './api';
import { EventItem, HOLD_MS, META, ORDER, PREVIEW_KEY, readPref, VARIANTS, writePref } from './alertEditor';
import { useChannel } from './channel';
import { Select } from './dropdown';
import { CodePane } from './codePane';
import { parseFields, sampleEvent, testEvent, VIEW, type Field, type Send } from './customWidget';
import { playSound, SoundRules, useMedia } from './mediaPick';
import { codeOf, FieldGroups, fromPill, isAlertOverlay, kindText, NameField, type MediaKit } from './overlayParts';
import { Link } from './router';
import { ImportDialog } from './seImport';
import { BgPick, CanvasPanel, ResetRow, SRow, Stage, StudioTabs, useStageBg, useTab, type TabDef, type Values } from './studio';
import { ArmedButton, Icon, SaveState, Skel, Switch, useAutosave, useToast } from './ui';

type Tab = 'events' | 'design' | 'sounds' | 'code' | 'source';

/** Samples to play on an overlay that isn't an alert: each one arrives as a live event. */
const EVENT_SAMPLES = [
  { kind: 'follow', label: 'Follow' }, { kind: 'subscriber', label: 'Sub' }, { kind: 'communityGift', label: 'Gift' },
  { kind: 'cheer', label: 'Bits' }, { kind: 'raid', label: 'Raid' }, { kind: 'tip', label: 'Tip' }, { kind: 'chat', label: 'Chat' },
];

export interface EditorProps {
  o: Overlay;
  link: string | null;
  /** Moomu's own alert, which can't be deleted. */
  pinned: boolean;
  /** The alert on stream now. */
  active: boolean;
  saving: boolean;
  savedAt: number | null;
  canUndo: boolean;
  onUndo(): void;
  onBack(): void;
  onCopy(): void;
  onChange(o: Overlay, now?: boolean): void;
  onDelete(): void;
  onActivate(): void;
  /** Start a new overlay of the same kind from this code, and open it. */
  onFork(c: CustomCode, name: string): void;
}

export function Editor({ o, link, pinned, active, saving, savedAt, canUndo, onUndo, onBack, onCopy, onChange, onDelete, onActivate, onFork }: EditorProps) {
  const ch = useChannel();
  const toast = useToast();
  const alert = isAlertOverlay(o);
  const moomu = !!o.builtin && !o.code;
  const isChat = o.builtin === 'chat';
  const kinds = useAutosave<AlertSettings>((v) => api.saveAlertSettings(ch.key, v));
  const { media, upload, remove } = useMedia();
  const kit: MediaKit = { files: media, upload, remove };
  const [failed, setFailed] = useState(false);
  const [currency, setCurrency] = useState('USD');
  const [open, setOpen] = useState<Kind | null>(null);
  const [preview, setPreview] = useState<Kind>(() => {
    try { const k = localStorage.getItem(PREVIEW_KEY) as Kind | null; return k && META[k] ? k : 'subscriber'; } catch { return 'subscriber'; }
  });
  const [variant, setVariant] = useState<string | null>(null);
  // Chat is light text made for game footage, so it previews on dark.
  const [bg, setBg] = useStageBg(isChat ? 'chat' : '', isChat ? 'dark' : 'checker');
  const [hold, setHold] = useState(() => readPref('moomu.alertHold', true));
  const [sound, setSound] = useState(() => readPref('moomu.alertSound', false));
  const [importing, setImporting] = useState(false);
  const send = useRef<Send | null>(null);
  const shownId = useRef<number | null>(null);

  useEffect(() => {
    if (!alert) return;
    setFailed(false);
    api.alertSettings(ch.key).then(kinds.reset).catch(() => setFailed(true));
    api.tips(ch.key).then((t) => setCurrency(t.settings.currency || 'USD')).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key, alert]);

  const money = useMemo(() => {
    const f = new Intl.NumberFormat(undefined, { style: 'currency', currency });
    return (n: number) => f.format(n);
  }, [currency]);

  const code = codeOf(o);
  const { fields, error } = parseFields(code.fields);
  const values: Values = code.values;
  const buttons = Object.entries(fields).filter(([, f]) => f && f.type === 'button');
  // An alert's words are under each event, so Design leaves their group out.
  const skip = useMemo(() => (alert ? wordsGroups(fields) : undefined), [alert, fields]);

  const tabs: TabDef<Tab>[] = [
    ...(alert ? [{ id: 'events' as const, label: 'Events' }] : []),
    { id: 'design', label: 'Design' },
    ...(alert ? [] : [{ id: 'sounds' as const, label: 'Sounds', count: o.sounds.length || undefined }]),
    { id: 'code', label: 'Code' },
    { id: 'source', label: 'Source' },
  ];
  const ids = tabs.map((t) => t.id);
  const [tab, setTab] = useTab<Tab>(ids, ids[0]);
  const shown: Tab = ids.includes(tab) ? tab : ids[0];

  const put = useCallback((patch: Values, now = false) => {
    if (o.code) onChange({ ...o, code: { ...o.code, values: { ...o.code.values, ...patch } } }, now);
    // The older Pill alert becomes Spotlight, which it already shows, the first time it changes.
    else if (o.builtin === 'alerts') onChange({ ...o, builtin: 'spotlight', values: { ...fromPill(o.values), ...patch } }, now);
    else onChange({ ...o, values: { ...(o.values ?? {}), ...patch } }, now);
  }, [o, onChange]);
  const setKind = useCallback((next: KindSettings, now = false) =>
    kinds.set((s) => ({ kinds: s.kinds.map((k) => (k.kind === next.kind ? next : k)) }), now), [kinds]);
  const setCode = (c: CustomCode, now = false) => onChange({ ...o, code: { ...c, alerts: alert } }, now);

  // The canvas runs the real code with these values. Its own sound stays
  // quiet: the canvas plays the event's sound itself when asked to.
  const stageCode = useMemo(() => ({ ...code, values: { ...code.values, alertSound: '' } }), [code]);

  const settingsOf = (kind: Kind) => kinds.value?.kinds.find((k) => k.kind === kind);
  const latest = useRef({ settingsOf, hold, sound, key: ch.key, alert });
  latest.current = { settingsOf, hold, sound, key: ch.key, alert };

  /** Play one sample: an alert as it will look on stream, or a live event. */
  const fire = useCallback((kind: string, v?: typeof VARIANTS[number]) => {
    const s = send.current;
    if (!s) return;
    const { settingsOf: get, hold: h, sound: withSound, key, alert: isAlert } = latest.current;
    if (!isAlert || kind === 'chat') { testEvent(s, kind, false); return; }
    const k = get(kind as Kind);
    const e = { ...sampleEvent(kind), ...(v?.event ?? {}) };
    const base = { ...(VIEW[kind] ?? { label: kind, name: 'Maple', detail: '' }), ...(k?.label ? { label: k.label } : {}), ...(v?.view ?? {}) };
    if (shownId.current !== null) s({ type: 'stop', id: shownId.current });
    shownId.current = e.seq;
    s({
      type: 'alert', id: e.seq, event: e, view: {
        ...base,
        message: k && !k.showMessage ? '' : (e as { message?: string }).message ?? '',
        durationMs: h ? HOLD_MS : k?.durationMs ?? 5000,
        imageUrl: k?.image ? mediaUrl(key, k.image) : undefined,
        soundUrl: k?.sound ? mediaUrl(key, k.sound) : undefined,
        volume: k?.volume ?? 70,
      },
    });
    if (withSound && k?.sound) {
      const id = k.sound;
      setTimeout(() => playSound(key, id, (k.volume ?? 70) / 100), 380);
    }
  }, []);

  const show = useCallback((kind: Kind) => {
    setVariant(null);
    setPreview(kind);
    try { localStorage.setItem(PREVIEW_KEY, kind); } catch { /* private window */ }
    fire(kind);
  }, [fire]);

  const latestPreview = useRef(preview);
  latestPreview.current = preview;
  const onActive = useCallback((s: Send) => {
    send.current = s;
    shownId.current = null;
    // Code that plays its own sounds (StreamElements widgets) follows the Sound switch.
    s({ type: 'mute', muted: !latest.current.sound });
    setTimeout(() => {
      if (latest.current.alert) fire(latestPreview.current);
      else for (let i = 0; i < 4; i++) testEvent(s, 'chat', false);
    }, 250);
  }, [fire]);
  useEffect(() => { send.current?.({ type: 'mute', muted: !sound }); }, [sound]);

  // Settings only an alert's own data carries (message, image, time) show
  // on the next play, so play it again shortly after one changes.
  const shownSettings = JSON.stringify([preview, settingsOf(preview) ?? null, hold]);
  const lastShown = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastShown.current;
    lastShown.current = shownSettings;
    if (!kinds.value || prev === null || JSON.parse(prev)[0] !== preview) return;
    const t = setTimeout(() => fire(latestPreview.current), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownSettings]);

  const replay = () => {
    const v = VARIANTS.find((x) => x.id === variant);
    fire(v ? v.kind : preview, v);
  };

  const anySaving = kinds.saving || saving;
  const lastAt = Math.max(kinds.savedAt ?? 0, savedAt ?? 0) || null;
  const kindsLast = alert && (kinds.savedAt ?? 0) >= (savedAt ?? 0);
  const extSound = moomu && typeof o.values?.alertSound === 'string' && o.values.alertSound ? String(o.values.alertSound) : '';
  const back = alert ? 'All alerts' : 'All overlays';

  return (
    <div className={'ed' + (shown === 'code' ? ' coding' : '')}>
      <header className="ed-bar">
        <button className="btn icon ed-back" type="button" onClick={onBack} aria-label={back} title={back}><Icon id="chevron-left" /></button>
        <div className="ed-title">
          <NameField value={o.name} label="Name" className="ed-name" onChange={(name) => onChange({ ...o, name })} />
          <span className="ed-kind">{kindText(o, pinned)}</span>
        </div>
        <div className="ed-tools">
          <SaveState saving={anySaving} savedAt={lastAt} canUndo={kindsLast ? kinds.canUndo : canUndo} onUndo={kindsLast ? kinds.undo : onUndo} />
          {alert && (active
            ? <span className="tally-tag"><Icon id="check" />Active design</span>
            : <button className="btn" type="button" onClick={onActivate}><Icon id="play" />Show on stream</button>)}
          <button className="btn primary" type="button" disabled={!link} onClick={onCopy}><Icon id="copy" />{alert ? 'Copy alert link' : 'Copy OBS link'}</button>
        </div>
      </header>

      <div className="ed-body">
        <section className="ed-canvas" aria-label="Preview">
          <div className={'ed-stage' + (alert && active ? ' live' : '')}>
            <Stage code={stageCode} bg={bg} label={`Preview of ${o.name || 'this overlay'}`} onActive={onActive} />
          </div>
          <div className="ed-dock">
            <div className="ed-samples" role="group" aria-label="Play a sample in the preview">
              {alert && <>
                <Select<string> label="Preview event" value={variant ? 'variant-' + variant : preview}
                  options={[
                    ...ORDER.map(k => ({ value: k, label: META[k]!.short })),
                    ...(moomu ? VARIANTS.map(v => ({ value: 'variant-' + v.id, label: v.short })) : []),
                  ]}
                  onChange={value => {
                    const v = VARIANTS.find(item => 'variant-' + item.id === value);
                    if (v) { setVariant(v.id); fire(v.kind, v); }
                    else show(value as Kind);
                  }} />
                <button className="btn sm" type="button" onClick={replay}><Icon id="replay" />Replay</button>
              </>}
              {!alert && (isChat
                ? <button className="chip" type="button" onClick={() => fire('chat')}>Chat message</button>
                : EVENT_SAMPLES.map((t) => <button key={t.kind} className="chip" type="button" onClick={() => fire(t.kind)}>{t.label}</button>))}
              {buttons.map(([k, f]) => (
                <button key={k} className="chip" type="button" onClick={() => send.current?.({ type: 'button', field: k, value: f.value })}>{f.label || k}</button>
              ))}
            </div>
            <div className="ed-view">
              {alert && (
                <label className="ed-toggle">
                  <Switch label="Keep on screen" on={hold} onChange={(v) => { setHold(v); writePref('moomu.alertHold', v); }} />
                  <span>Keep on screen</span>
                </label>
              )}
              <label className="ed-toggle">
                <Switch label="Play sounds in the preview" on={sound} onChange={(v) => { setSound(v); writePref('moomu.alertSound', v); }} />
                <span>Sound</span>
              </label>
              <BgPick value={bg} onChange={setBg} />
            </div>
          </div>
        </section>

        <aside className="ed-side" aria-label={`${o.name} settings`}>
          <StudioTabs label={`${o.name} settings`} tabs={tabs} value={shown} onChange={setTab} />
          <div id="studio-panel" role="tabpanel" aria-labelledby={'tab-' + shown} className={'ed-panel' + (shown === 'code' ? ' code' : '')}>
            {error && shown !== 'code' && <div className="notice danger" role="alert">{error}</div>}

            {shown === 'events' && (
              <>
                {failed && !kinds.value && <div className="notice danger" role="alert">Could not load your alert settings. Refresh to try again.</div>}
                <p className="ed-lead">Which events play, and each one’s words, sound and image. Every alert shares these. Point redemptions have their own overlay on <Link href="/app/redeems">Point redeems</Link>.</p>
                <div className="grp ev-acc">
                  {!kinds.value
                    ? ORDER.map((k) => (
                      <div className="gr ev-item-head" key={k}><Skel w={40} h={40} /><span className="ev-name"><Skel w={120} h={14} /></span><Skel w={40} h={22} round /></div>
                    ))
                    : ORDER.map((kind) => {
                      const k = settingsOf(kind);
                      if (!k) return null;
                      const words = META[kind]!.words!;
                      return (
                        <EventItem key={kind} k={k} meta={META[kind]!} open={open === kind} money={money} currency={currency} media={media}
                          words={words in fields ? String(values[words] ?? '') : null}
                          onWords={(w) => put({ [words]: w })}
                          onToggle={() => { const next = open === kind ? null : kind; setOpen(next); if (next) show(next); }}
                          onKind={setKind} onUpload={upload}
                          onDelete={async (id) => {
                            if (!(await remove(id))) return;
                            kinds.set((s) => ({ kinds: s.kinds.map((x) => ({ ...x, sound: x.sound === id ? undefined : x.sound, image: x.image === id ? undefined : x.image })) }), true);
                          }} />
                      );
                    })}
                </div>
                {(o.sounds.length > 0 || extSound) && (
                  <section className="ed-sect" aria-labelledby="more-sounds">
                    <h2 id="more-sounds" className="ed-h">More sounds</h2>
                    <p className="ed-lead">Kept from your earlier setup. Each event’s own sound is above.</p>
                    {extSound && (
                      <div className="grp">
                        <SRow title="A sound from a link" desc={extSound}>
                          <button className="btn sm" type="button" onClick={() => put({ alertSound: '' }, true)}><Icon id="trash" />Remove</button>
                        </SRow>
                      </div>
                    )}
                    <SoundRules sounds={o.sounds} alerts files={media} onUpload={upload} onChange={(s) => onChange({ ...o, sounds: s }, true)} />
                  </section>
                )}
                <p className="ed-foot">
                  Turned off, an event still shows in Activity. What MoomuBot says in chat for these is on <Link href="/app/announcements">Chat announcements</Link>.
                </p>
              </>
            )}

            {shown === 'design' && <FieldGroups fields={fields} values={values} media={kit} skip={skip} put={put} />}

            {shown === 'sounds' && (
              <>
                <p className="ed-lead">Sounds this overlay plays in OBS when something happens, each with its own volume. They stay quiet while alerts are muted.</p>
                <SoundRules sounds={o.sounds} alerts={false} files={media} onUpload={upload} onChange={(s) => onChange({ ...o, sounds: s }, true)} />
              </>
            )}

            {shown === 'code' && (moomu ? (
              <div className="ed-own">
                <h2 className="ed-h">Moomu’s design</h2>
                <p className="ed-lead">
                  {pinned ? 'This alert always stays in your list, so its code stays Moomu’s. Change how it looks under Design.' : 'Its code is Moomu’s, kept up to date for you. Change how it looks under Design.'}
                  {' '}To write your own, start from this code or bring a StreamElements widget. Either one opens as {alert ? 'a new alert' : 'a new overlay'}, and this one stays as it is.
                </p>
                <div className="ed-own-actions">
                  <button className="btn" type="button" onClick={() => onFork({ ...code, values: { ...code.values } }, `${o.name} code`)}><Icon id="code" />Start from this code</button>
                  <button className="btn" type="button" onClick={() => setImporting(true)}><Icon id="import" />Import a widget</button>
                </div>
              </div>
            ) : (
              <CodePane code={code} onChange={(c) => setCode(c)} onImport={() => setImporting(true)} />
            ))}

            {shown === 'source' && (
              <>
                {alert && (
                  <div className="grp">
                    <SRow title="On stream" desc={active ? 'The alert link shows this alert now.' : 'The alert link shows another alert now.'}>
                      {active
                        ? <span className="tally-tag"><Icon id="check" />Active design</span>
                        : <button className="btn sm" type="button" onClick={onActivate}><Icon id="play" />Show on stream</button>}
                    </SRow>
                  </div>
                )}
                <CanvasPanel
                  resolution={o.resolution || 1080}
                  onResolution={(h) => onChange({ ...o, resolution: h === 1080 ? undefined : h }, true)}
                  link={link}
                  linkTitle={alert ? 'Alert link' : 'OBS link'}
                  linkDesc={alert ? 'The same link for every alert. It shows the one on stream, so switching needs no change in OBS. Keep it private.' : undefined}
                  onCopy={onCopy}
                >
                  {moomu && (
                    <ResetRow title="Start the design over" desc={alert ? 'Everything under Design goes back to Moomu’s. Events, words and sounds stay.' : 'Every setting goes back to Moomu’s. Sounds and the link stay.'}
                      label="Reset design"
                      onReset={() => {
                        const kept = alert ? fromPill(o.values) : {};
                        onChange({ ...o, ...(o.builtin === 'alerts' ? { builtin: 'spotlight' as const } : {}), values: kept }, true);
                        toast(`${o.name} is back to Moomu’s design`);
                      }} />
                  )}
                  {!pinned && (
                    <SRow title={alert ? 'Delete this alert' : 'Delete this overlay'} desc={alert ? (active ? 'Moomu’s own alert goes on stream in its place.' : 'Its events and sounds stay for your other alerts.') : 'Its link stops working in OBS.'}>
                      <ArmedButton className="sm danger" armedText="Click again to delete" icon="trash" onConfirm={onDelete}>Delete</ArmedButton>
                    </SRow>
                  )}
                </CanvasPanel>
              </>
            )}
          </div>
        </aside>
      </div>

      {importing && (
        <ImportDialog prefer={alert ? 'alert' : undefined} alerts={alert} onClose={() => setImporting(false)}
          onUse={(c) => {
            setImporting(false);
            if (moomu) { onFork({ ...c, alerts: alert }, c.name || (alert ? 'Imported alert' : 'Imported widget')); return; }
            setCode(c, true);
            toast(`${o.name} now runs ${c.name || 'the widget'}`);
          }} />
      )}
    </div>
  );
}

/** Groups that hold only an alert's words, which the Events tab already shows. */
function wordsGroups(fields: Record<string, Field>): Set<string> {
  const words = new Set(Object.values(META).map((m) => m?.words).filter(Boolean) as string[]);
  const by = new Map<string, boolean>();
  for (const [k, f] of Object.entries(fields)) {
    if (!f || typeof f !== 'object') continue;
    const g = f.group || 'Settings';
    by.set(g, (by.get(g) ?? true) && words.has(k));
  }
  return new Set([...by].filter(([, only]) => only).map(([g]) => g));
}
