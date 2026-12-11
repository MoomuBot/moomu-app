// The studio for an overlay that plays alerts. A large live preview of the
// real alert stays in view on the left; on the right, each event's switch
// and its settings (smallest amount, time on screen, words, sound, image),
// then the overlay's design, its code, and the source itself.
//
// The per-event settings are crates/moomu-core/src/alerts.rs and every alert
// overlay shares them. The design is this overlay's own: Moomu's (values on
// web/src/widgets/pill-alerts.*) or code the streamer brought, such as a
// StreamElements custom widget. What MoomuBot says in chat is its own page,
// Chat announcements.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl, type AlertSettings, type AlertState, type CustomCode, type Kind, type KindSettings, type MediaFile, type Overlay, type TipSettings } from './api';
import { useChannel } from './channel';
import { CodeDialog, parseFields, sampleEvent, VIEW, type Send } from './customWidget';
import { MediaPick, playSound, Range, SoundRules, useMedia } from './mediaPick';
import { codeOf, FieldGroups, groupsOf, NameField, PILL_KEYS, type MediaKit } from './overlayParts';
import { PageHead, sendTest, TESTS } from './pages';
import { Link } from './router';
import { ImportDialog } from './seImport';
import {
  BgPick, CanvasPanel, ColorsPanel, LookPanel, LOOK_KEYS, MotionPanel, ResetRow, SRow, Slider, Stage, StudioTabs, useStageBg, useTab, type TabDef, type Values,
} from './studio';
import { ArmedButton, errorText, EventBox, Gate, Icon, num, SaveState, Skel, Switch, useAutosave, useToast } from './ui';

/** `ev` is the event's icon; `hue` its square's colour, the platform it comes from (Moomu's own blue for tips). */
interface Meta { name: string; short: string; ev: string; hue: string; unit?: string; smallest?: string; words?: string; said?: string; message?: boolean }
const META: Partial<Record<Kind, Meta>> = {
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
const VARIANTS: { id: string; short: string; kind: Kind; event: Record<string, unknown>; view?: Record<string, unknown> }[] = [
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
const ORDER = (Object.keys(META) as Kind[]).filter((k) => k !== 'redemption');
const HOLD_MS = 3_600_000;
type Tab = 'events' | 'look' | 'colors' | 'motion' | 'settings' | 'code' | 'overlay';
const PREVIEW_KEY = 'moomu.alertPreview';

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

function readPref(key: string, fallback: boolean): boolean {
  try { const v = localStorage.getItem(key); return v === null ? fallback : v === '1'; } catch { return fallback; }
}
function writePref(key: string, on: boolean) {
  try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* private window */ }
}
const kb = (c: CustomCode) => `${Math.max(1, Math.round(new Blob([c.html, c.css, c.js, c.fields, JSON.stringify(c.values)]).size / 1000))} KB`;

/**
 * The studio for an overlay that plays alerts: a large live preview of the
 * real alert on the left; on the right, each event's switch and settings
 * (shared by every alert overlay), the overlay's design, its code and the
 * source itself.
 */
export function AlertEditor({ o, link, active, saving, savedAt, canUndo, onUndo, onBack, onCopy, onChange, onDelete, onActivate }: {
  o: Overlay; others: Overlay[]; link: string | null; active: boolean; saving: boolean; savedAt: number | null; canUndo: boolean; onUndo(): void;
  onBack(): void; onCopy(): void; onChange(o: Overlay, now?: boolean): void; onDelete(): void; onActivate(): void;
}) {
  const ch = useChannel();
  const toast = useToast();
  const kinds = useAutosave<AlertSettings>((v) => api.saveAlertSettings(ch.key, v));
  const { media, upload, remove } = useMedia();
  const kit: MediaKit = { files: media, upload, remove };
  const [failed, setFailed] = useState(false);
  const [currency, setCurrency] = useState('USD');
  const [open, setOpen] = useState<Kind | null>(null);
  const [preview, setPreview] = useState<Kind>(() => {
    try { const k = localStorage.getItem(PREVIEW_KEY) as Kind | null; return k && META[k] ? k : 'subscriber'; } catch { return 'subscriber'; }
  });
  const [bg, setBg] = useStageBg();
  const [hold, setHold] = useState(() => readPref('moomu.alertHold', true));
  const [sound, setSound] = useState(() => readPref('moomu.alertSound', false));
  const [importing, setImporting] = useState(false);
  const [variant, setVariant] = useState<string | null>(null);
  const [editing, setEditing] = useState<CustomCode | null>(null);
  const send = useRef<Send | null>(null);
  const shownId = useRef<number | null>(null);

  useEffect(() => {
    setFailed(false);
    api.alertSettings(ch.key).then(kinds.reset).catch(() => setFailed(true));
    api.tips(ch.key).then((t) => setCurrency(t.settings.currency || 'USD')).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key]);

  const money = useMemo(() => {
    const f = new Intl.NumberFormat(undefined, { style: 'currency', currency });
    return (n: number) => f.format(n);
  }, [currency]);

  const code = codeOf(o);
  const own = !!o.code;
  const { fields, error } = parseFields(code.fields);
  const pill = PILL_KEYS.every((k) => k in fields);
  const values: Values = code.values;
  const buttons = Object.entries(fields).filter(([, f]) => f && f.type === 'button');
  const settingsGroups = pill ? [] : groupsOf(fields);

  const tabs: TabDef<Tab>[] = [
    { id: 'events', label: 'Events' },
    ...(pill ? [{ id: 'look' as const, label: 'Look' }, { id: 'colors' as const, label: 'Colors' }, { id: 'motion' as const, label: 'Motion' }] : [{ id: 'settings' as const, label: 'Settings' }]),
    { id: 'code', label: 'Code' },
    { id: 'overlay', label: 'Source' },
  ];
  const ids = tabs.map((t) => t.id);
  const [tab, setTab] = useTab<Tab>(ids, 'events');
  const shown: Tab = ids.includes(tab) ? tab : 'events';

  const put = useCallback((patch: Values, now = false) => {
    if (o.code) onChange({ ...o, code: { ...o.code, values: { ...o.code.values, ...patch } } }, now);
    else onChange({ ...o, values: { ...(o.values ?? {}), ...patch } }, now);
  }, [o, onChange]);
  const setKind = useCallback((next: KindSettings, now = false) =>
    kinds.set((s) => ({ kinds: s.kinds.map((k) => (k.kind === next.kind ? next : k)) }), now), [kinds]);

  // The preview runs the real alert code with these values. Its own sound
  // stays quiet: the preview plays the event's sound itself when asked to.
  const stageCode = useMemo(() => ({ ...code, values: { ...code.values, alertSound: '' } }), [code]);

  const settingsOf = (kind: Kind) => kinds.value?.kinds.find((k) => k.kind === kind);
  // Designs that wait for the alert's time, so the preview can keep one up.
  const holds = pill || o.builtin === 'spotlight';
  const latest = useRef({ settingsOf, hold, sound, key: ch.key, holds });
  latest.current = { settingsOf, hold, sound, key: ch.key, holds };

  /** Play one sample of an event on the preview, as it will look on stream. */
  const fire = useCallback((kind: Kind, variant?: typeof VARIANTS[number]) => {
    const s = send.current;
    if (!s) return;
    const { settingsOf: get, hold: h, sound: withSound, key, holds: design } = latest.current;
    const k = get(kind);
    const e = { ...sampleEvent(kind), ...(variant?.event ?? {}) };
    const base = { ...(VIEW[kind] ?? { label: kind, name: 'Maple', detail: '' }), ...(k?.label ? { label: k.label } : {}), ...(variant?.view ?? {}) };
    if (shownId.current !== null) s({ type: 'stop', id: shownId.current });
    shownId.current = e.seq;
    s({
      type: 'alert', id: e.seq, event: e, view: {
        ...base,
        message: k && !k.showMessage ? '' : (e as { message?: string }).message ?? '',
        durationMs: h && design ? HOLD_MS : k?.durationMs ?? 5000,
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
    setTimeout(() => fire(latestPreview.current), 250);
  }, [fire]);
  useEffect(() => { send.current?.({ type: 'mute', muted: !sound }); }, [sound]);

  // Settings that only an alert's own data carries (message, image, time)
  // show on the next play: play it again shortly after a change.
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

  const useCode = (c: CustomCode, how: string) => {
    // Only Pill keeps its place as a built-in when it takes code; any other
    // design becomes the streamer's own code.
    if (o.builtin && o.builtin !== 'alerts') onChange({ ...o, builtin: undefined, values: undefined, code: { ...c, alerts: true } }, true);
    else onChange({ ...o, code: { ...c, alerts: true } }, true);
    toast(how);
  };

  const anySaving = kinds.saving || saving;
  const lastAt = Math.max(kinds.savedAt ?? 0, savedAt ?? 0) || null;
  const kindsLast = (kinds.savedAt ?? 0) >= (savedAt ?? 0);
  const extSound = !own && typeof o.values?.alertSound === 'string' && o.values.alertSound ? String(o.values.alertSound) : '';

  return (
    <div className="page page-wide studio-page">
      <div className="editor-head">
        <button className="btn ghost" type="button" onClick={onBack}><Icon id="chevron-left" />All alerts</button>
      </div>
      <PageHead title={o.name || 'Alerts'}>
        <SaveState saving={anySaving} savedAt={lastAt} canUndo={kindsLast ? kinds.canUndo : canUndo} onUndo={kindsLast ? kinds.undo : onUndo} />
        {active
          ? <span className="on-badge"><span className="queue-dot on" aria-hidden="true" />On stream</span>
          : <button className="btn" type="button" onClick={onActivate}><Icon id="play" />Show on stream</button>}
        <button className="btn primary" type="button" disabled={!link} onClick={onCopy}><Icon id="copy" />Copy alert link</button>
      </PageHead>

      <QueueBar />

      {failed && !kinds.value && <div className="notice danger" role="alert">Could not load your alert settings. Refresh to try again.</div>}

      <div className="studio">
        <div className="studio-stage">
          <Stage code={stageCode} bg={bg} label={`Preview of a ${META[preview]?.name.toLowerCase() ?? 'test'} alert`} onActive={onActive} />
          <div className="stage-bar" role="group" aria-label="Play a test alert in the preview">
            {/* Pill has no look for a hype train, so it lets that alert pass. */}
            {ORDER.filter((k) => !(pill && k === 'hypeTrain')).map((k) => (
              <button key={k} type="button" className="chip" aria-pressed={preview === k && !variant} onClick={() => show(k)}>{META[k]!.short}</button>
            ))}
            {o.builtin === 'spotlight' && !own && VARIANTS.map((v) => (
              <button key={v.id} type="button" className="chip" aria-pressed={variant === v.id} onClick={() => { setVariant(v.id); fire(v.kind, v); }}>{v.short}</button>
            ))}
            {buttons.map(([k, f]) => (
              <button key={k} className="chip" type="button" onClick={() => send.current?.({ type: 'button', field: k, value: f.value })}>{f.label || k}</button>
            ))}
          </div>
          <div className="stage-bar stage-foot">
            <button className="btn sm" type="button" onClick={() => { const v = VARIANTS.find((x) => x.id === variant); fire(v ? v.kind : preview, v); }}><Icon id="replay" />Play again</button>
            {holds && (
              <label className="stage-toggle">
                <Switch label="Keep on screen" on={hold} onChange={(v) => { setHold(v); writePref('moomu.alertHold', v); }} />
                <span>Keep on screen</span>
              </label>
            )}
            <label className="stage-toggle">
              <Switch label="Play sounds in the preview" on={sound} onChange={(v) => { setSound(v); writePref('moomu.alertSound', v); }} />
              <span>Sound</span>
            </label>
            <BgPick value={bg} onChange={setBg} />
          </div>
        </div>

        <div className="studio-panel">
          <StudioTabs label={`${o.name} settings`} tabs={tabs} value={shown} onChange={setTab} />
          <div id="studio-panel" role="tabpanel" aria-labelledby={'tab-' + shown} className="studio-body">
            {error && <div className="notice danger" role="alert">{error}</div>}
            {shown === 'events' && (
              <>
                <p className="studio-lead">Which events play, and each one’s sound and image. Every alert shares these. Channel point redemptions have their own overlay on <Link href="/app/redeems">Point redeems</Link>.</p>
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
                  <section className="sect studio-sect" aria-labelledby="more-sounds">
                    <div className="sect-head"><div><h2 id="more-sounds">More sounds</h2><p>Kept from your earlier setup. Each alert's own sound is above, under its event.</p></div></div>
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
                <p className="sect-foot">
                  Turned off, an event still shows in Activity. What MoomuBot says in chat for these is on <Link href="/app/announcements">Chat announcements</Link>.
                </p>
              </>
            )}

            {shown === 'look' && <LookPanel v={values} put={put} />}
            {shown === 'colors' && <ColorsPanel v={values} put={put} />}
            {shown === 'motion' && <MotionPanel v={values} put={put} onReplay={() => fire(latestPreview.current)} />}
            {shown === 'settings' && (
              settingsGroups.length
                ? <FieldGroups fields={fields} values={values} media={kit} put={put} />
                : <p className="studio-lead">This code has no settings. Add some under Fields when you edit the code, and they show here.</p>
            )}

            {shown === 'code' && (own ? (
              <div className="grp">
                <SRow title={code.name || 'Your code'} desc={`${kb(code)} of HTML, CSS, JavaScript, fields and data. It runs in a sandbox, so it can’t reach your Moomu account.`}>
                  <button className="btn sm" type="button" onClick={() => setEditing(code)}><Icon id="code" />Edit code</button>
                </SRow>
                <SRow title="Import a StreamElements widget" desc="Replaces this code with the widget’s">
                  <button className="btn sm" type="button" onClick={() => setImporting(true)}><Icon id="import" />Import</button>
                </SRow>
                <ResetRow title="Use Moomu’s design" desc="Your code is removed. The events and sounds stay." label="Use Moomu’s design"
                  onReset={() => { onChange({ ...o, builtin: 'alerts', code: undefined, values: {} }, true); toast(`${o.name} uses Moomu’s design again`); }} />
              </div>
            ) : (
              <>
                <p className="studio-lead">
                  Swap Moomu’s design for your own. A StreamElements custom widget pastes straight in, fields and data included. The events, sounds and test buttons keep working.
                </p>
                <div className="grp">
                  <SRow title="Import a StreamElements widget" desc="Drop its .zip or files, or paste its HTML, CSS, JavaScript, Fields and Data">
                    <button className="btn sm" type="button" onClick={() => setImporting(true)}><Icon id="import" />Import</button>
                  </SRow>
                  <SRow title="Start from Moomu’s code" desc="This design as HTML, CSS and JavaScript, ready to change">
                    <button className="btn sm" type="button" onClick={() => setEditing({ ...code, name: `${o.name} code` })}><Icon id="code" />Open the code</button>
                  </SRow>
                </div>
              </>
            ))}

            {shown === 'overlay' && (
              <>
                <div className="grp">
                  <SRow title="Name" htmlFor="ov-name">
                    <NameField value={o.name} onChange={(name) => onChange({ ...o, name })} />
                  </SRow>
                  <SRow title="On stream" desc={active ? 'The alert link shows this alert' : 'The alert link shows another alert now'}>
                    {active
                      ? <span className="on-badge"><span className="queue-dot on" aria-hidden="true" />On stream</span>
                      : <button className="btn sm" type="button" onClick={onActivate}><Icon id="play" />Show on stream</button>}
                  </SRow>
                </div>
                <CanvasPanel
                  position={pill ? String(values.position || 'middle-center') : undefined}
                  onPosition={pill ? (p) => put({ position: p }, true) : undefined}
                  resolution={o.resolution || 1080}
                  onResolution={(h) => onChange({ ...o, resolution: h === 1080 ? undefined : h }, true)}
                  link={link}
                  linkTitle="Alert link"
                  linkDesc="The same link for every alert. It shows the one that is on stream, so switching needs no change in OBS. Keep it private."
                  onCopy={onCopy}
                >
                  {o.builtin && !own && (
                    <ResetRow title="Start the design over" desc="Look, colors, motion and position go back to Moomu's. Your events, words and sounds stay."
                      label="Reset design"
                      onReset={() => {
                        // Words written on Events stay; the rest is the design.
                        const kept = Object.fromEntries(Object.entries(o.values ?? {}).filter(([key]) => (pill ? !LOOK_KEYS.includes(key) : key.startsWith('text'))));
                        onChange({ ...o, values: kept }, true);
                        toast('Alert design is back to the default');
                      }} />
                  )}
                  <SRow title="Delete this alert" desc={active ? 'Your next alert goes on stream in its place. Make another from New alert.' : 'Make another from New alert on Alerts.'}>
                    <ArmedButton className="sm danger" armedText="Click again to delete" icon="trash" onConfirm={onDelete}>Delete</ArmedButton>
                  </SRow>
                </CanvasPanel>
              </>
            )}
          </div>
        </div>
      </div>

      {importing && (
        <ImportDialog prefer="alert" alerts onClose={() => setImporting(false)}
          onUse={(c) => { setImporting(false); useCode(c, `${c.name} is now this overlay’s design`); setTab(groupsOf(parseFields(c.fields).fields).length ? 'settings' : 'events'); }} />
      )}
      {editing && (
        <CodeDialog initial={editing} width={1920} height={1080} canPlayAlerts alertsOnly
          onClose={() => setEditing(null)}
          onSave={(c) => { setEditing(null); useCode(c, own ? 'Code saved' : `${o.name} now runs your code`); }} />
      )}
    </div>
  );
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

function EventItem({ k, meta, open, money, currency, media, words, onWords, onToggle, onKind, onUpload, onDelete }: {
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
