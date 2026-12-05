// Alerts: one place for everything that plays on stream when something
// happens. A large live preview of the real alert stays in view on the left;
// on the right, each event's switch and its settings (smallest amount, time
// on screen, words, sound, image), then the design shared by every alert
// (look, colors, motion) and the source itself (position, resolution, link).
//
// The per-event settings are crates/moomu-core/src/alerts.rs; the design is
// the built in Alerts overlay's values (web/src/widgets/pill-alerts.*), so
// every OBS link that shows alerts picks a change up. What MoomuBot says in
// chat is its own page, Chat announcements.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, mediaUrl, type AlertSettings, type AlertState, type Kind, type KindSettings, type MediaFile, type Overlay, type TipSettings } from './api';
import { useChannel } from './channel';
import { sampleEvent, VIEW, type Send } from './customWidget';
import { MediaPick, playSound, Range, SoundRules, useMedia } from './mediaPick';
import { codeOf } from './overlay';
import { PageHead, remember, sendTest, TESTS } from './pages';
import { Link, navigate } from './router';
import {
  BgPick, CanvasPanel, ColorsPanel, LookPanel, LOOK_KEYS, MotionPanel, ResetRow, SRow, Slider, Stage, StudioTabs, useStageBg, useTab, type Values,
} from './studio';
import { errorText, EventBox, Gate, Icon, num, SaveState, Skel, Switch, useAutosave, useToast } from './ui';
import { PILL_ALERTS } from './widgets';

/** `ev` is the event's icon; `hue` its square's colour, the platform it comes from (Moomu's own blue for tips). */
interface Meta { name: string; short: string; ev: string; hue: string; unit?: string; smallest?: string; words?: string; said?: string; message?: boolean }
const META: Partial<Record<Kind, Meta>> = {
  follow: { name: 'Follow', short: 'Follow', ev: 'ev-follow', hue: 'pf-twitch', words: 'textFollow', said: 'just followed' },
  subscriber: { name: 'Subscription', short: 'Sub', ev: 'ev-sub', hue: 'pf-twitch', words: 'textSub', said: 'subscribed', message: true },
  communityGift: { name: 'Gifted subs', short: 'Gift', ev: 'ev-gift', hue: 'pf-twitch', unit: 'subs', smallest: 'Fewest gifted subs', words: 'textGift', said: 'gifted' },
  cheer: { name: 'Bits', short: 'Bits', ev: 'ev-bits', hue: 'pf-twitch', unit: 'bits', smallest: 'Fewest bits', words: 'textCheer', said: 'cheered', message: true },
  raid: { name: 'Raid', short: 'Raid', ev: 'ev-raid', hue: 'pf-twitch', unit: 'viewers', smallest: 'Fewest raiders', words: 'textRaid', said: 'is raiding' },
  tip: { name: 'Tip', short: 'Tip', ev: 'ev-tip', hue: 'pf-moomu', unit: '', smallest: 'Smallest tip', words: 'textTip', said: 'sent a tip', message: true },
  redemption: { name: 'Points reward', short: 'Reward', ev: 'ev-redeem', hue: 'pf-twitch', words: 'textRedemption', said: 'redeemed' },
};
const ORDER = Object.keys(META) as Kind[];
const HOLD_MS = 3_600_000;
const TABS = [
  { id: 'events', label: 'Events' }, { id: 'look', label: 'Look' }, { id: 'colors', label: 'Colors' },
  { id: 'motion', label: 'Motion' }, { id: 'canvas', label: 'Canvas' },
] as const;
type Tab = (typeof TABS)[number]['id'];
const TAB_IDS = TABS.map((t) => t.id);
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

export function AlertsPage() {
  const ch = useChannel();
  const toast = useToast();
  const kinds = useAutosave<AlertSettings>((v) => api.saveAlertSettings(ch.key, v));
  const list = useAutosave<Overlay[]>((v) => api.saveOverlays(ch.key, v));
  const { media, upload, remove } = useMedia();
  const [failed, setFailed] = useState(false);
  const [noOverlays, setNoOverlays] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [currency, setCurrency] = useState('USD');
  const [tab, setTab] = useTab<Tab>(TAB_IDS, 'events');
  const shown: Tab = ch.can.edit ? tab : 'events';
  const [open, setOpen] = useState<Kind | null>(null);
  const [preview, setPreview] = useState<Kind>(() => {
    try { const k = localStorage.getItem(PREVIEW_KEY) as Kind | null; return k && META[k] ? k : 'subscriber'; } catch { return 'subscriber'; }
  });
  const [bg, setBg] = useStageBg();
  const [hold, setHold] = useState(() => readPref('moomu.alertHold', true));
  const [sound, setSound] = useState(() => readPref('moomu.alertSound', false));
  const send = useRef<Send | null>(null);
  const shownId = useRef<number | null>(null);

  // Older links: the chat alerts moved to their own page.
  useEffect(() => {
    if (new URLSearchParams(location.search).get('tab') === 'chat') navigate('/app/announcements', true);
  }, []);

  useEffect(() => {
    setFailed(false);
    setNoOverlays(false);
    api.alertSettings(ch.key).then(kinds.reset).catch(() => setFailed(true));
    if (ch.can.edit) {
      api.overlays(ch.key).then(list.reset).catch(() => setNoOverlays(true));
      api.overlay(ch.key).then((r) => setUrl(r.url)).catch(() => {});
    } else setNoOverlays(true);
    api.tips(ch.key).then((t) => setCurrency(t.settings.currency || 'USD')).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key, ch.can.edit]);

  const money = useMemo(() => {
    const f = new Intl.NumberFormat(undefined, { style: 'currency', currency });
    return (n: number) => f.format(n);
  }, [currency]);

  const alerts = list.value?.find((o) => o.builtin === 'alerts') ?? null;
  const values: Values = useMemo(() => ({ ...PILL_ALERTS.values, ...(alerts?.values ?? {}) }), [alerts]);
  const canDesign = ch.can.edit && !!alerts;
  const put = useCallback((patch: Values, now = false) => {
    list.set((l) => l.map((o) => (o.builtin === 'alerts' ? { ...o, values: { ...(o.values ?? {}), ...patch } } : o)), now);
  }, [list]);
  const setOverlay = (patch: Partial<Overlay>, now = true) => list.set((l) => l.map((o) => (o.builtin === 'alerts' ? { ...o, ...patch } : o)), now);
  const setKind = useCallback((next: KindSettings, now = false) =>
    kinds.set((s) => ({ kinds: s.kinds.map((k) => (k.kind === next.kind ? next : k)) }), now), [kinds]);

  // The preview runs the real alert code with these values. Its own sound
  // stays quiet: the preview plays the event's sound itself when asked to.
  const code = useMemo(() => {
    const c = alerts ? codeOf(alerts) : PILL_ALERTS;
    return { ...c, values: { ...c.values, ...(alerts ? {} : values), alertSound: '' } };
  }, [alerts, values]);

  const settingsOf = (kind: Kind) => kinds.value?.kinds.find((k) => k.kind === kind);
  const latest = useRef({ settingsOf, hold, sound, key: ch.key });
  latest.current = { settingsOf, hold, sound, key: ch.key };

  /** Play one sample of an event on the preview, as it will look on stream. */
  const fire = useCallback((kind: Kind) => {
    const s = send.current;
    if (!s) return;
    const { settingsOf: get, hold: h, sound: withSound, key } = latest.current;
    const k = get(kind);
    const e = sampleEvent(kind);
    const base = VIEW[kind] ?? { label: kind, name: 'Maple', detail: '' };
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
    setPreview(kind);
    try { localStorage.setItem(PREVIEW_KEY, kind); } catch { /* private window */ }
    fire(kind);
  }, [fire]);

  const onActive = useCallback((s: Send) => {
    send.current = s;
    shownId.current = null;
    setTimeout(() => fire(latestPreview.current), 250);
  }, [fire]);
  const latestPreview = useRef(preview);
  latestPreview.current = preview;

  // Settings that only an alert's own data carries (message, image, time)
  // show on the next play: play it again shortly after a change.
  const shownSettings = JSON.stringify([preview, settingsOf(preview) ?? null, hold]);
  const lastShown = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastShown.current;
    lastShown.current = shownSettings;
    // Nothing to compare yet, or a new event was just played by `show`.
    if (!kinds.value || prev === null || JSON.parse(prev)[0] !== preview) return;
    const t = setTimeout(() => fire(latestPreview.current), 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownSettings]);

  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      remember('moomu.overlayCopied');
      toast('Alerts link copied. Paste it into a Browser Source in OBS.');
    } catch { toast('Your browser blocked copying. Use Open on the Canvas tab and copy its address.', true); }
  };

  const saving = kinds.saving || list.saving;
  const savedAt = Math.max(kinds.savedAt ?? 0, list.savedAt ?? 0) || null;
  const lastUndo = (kinds.savedAt ?? 0) >= (list.savedAt ?? 0) ? kinds : list;
  const extSound = typeof values.alertSound === 'string' && alerts?.values?.alertSound ? String(alerts.values.alertSound) : '';

  return (
    <div className="page page-wide studio-page">
      <PageHead title="Alerts" desc="What plays on stream for each event, and how it looks. The preview shows every change as you make it, and it all saves on its own.">
        <SaveState saving={saving} savedAt={savedAt} canUndo={lastUndo.canUndo} onUndo={lastUndo.undo} />
      </PageHead>

      <QueueBar url={url} onCopy={() => void copy()} />

      {failed && !kinds.value && <div className="notice danger" role="alert">Could not load your alert settings. Refresh to try again.</div>}

      <div className="studio">
        <div className="studio-stage">
          <Stage code={code} bg={bg} label={`Preview of a ${META[preview]?.name.toLowerCase() ?? 'test'} alert`} onActive={onActive} />
          <div className="stage-bar" role="group" aria-label="Play a test alert in the preview">
            {ORDER.map((k) => (
              <button key={k} type="button" className="chip" aria-pressed={preview === k} onClick={() => show(k)}>{META[k]!.short}</button>
            ))}
          </div>
          <div className="stage-bar stage-foot">
            <button className="btn sm" type="button" onClick={() => fire(preview)}><Icon id="replay" />Play again</button>
            <label className="stage-toggle">
              <Switch label="Keep on screen" on={hold} onChange={(v) => { setHold(v); writePref('moomu.alertHold', v); }} />
              <span>Keep on screen</span>
            </label>
            <label className="stage-toggle">
              <Switch label="Play sounds in the preview" on={sound} onChange={(v) => { setSound(v); writePref('moomu.alertSound', v); }} />
              <span>Sound</span>
            </label>
            <BgPick value={bg} onChange={setBg} />
          </div>
        </div>

        <div className="studio-panel">
          {ch.can.edit && <StudioTabs label="Alert settings" tabs={TABS.map((t) => ({ ...t }))} value={shown} onChange={setTab} />}
          <div id="studio-panel" role={ch.can.edit ? 'tabpanel' : undefined} aria-labelledby={ch.can.edit ? 'tab-' + shown : undefined} className="studio-body">
            {shown === 'events' && (
              <>
                <div className="grp ev-acc">
                  {!kinds.value
                    ? ORDER.map((k) => (
                      <div className="gr ev-item-head" key={k}><Skel w={40} h={40} /><span className="ev-name"><Skel w={120} h={14} /></span><Skel w={40} h={22} round /></div>
                    ))
                    : ORDER.map((kind) => {
                      const k = settingsOf(kind);
                      if (!k) return null;
                      return (
                        <EventItem key={kind} k={k} meta={META[kind]!} open={open === kind} money={money} currency={currency} media={media}
                          words={canDesign ? String(values[META[kind]!.words!] ?? '') : null}
                          onWords={(w) => put({ [META[kind]!.words!]: w })}
                          onToggle={() => { const next = open === kind ? null : kind; setOpen(next); if (next) show(next); }}
                          onKind={setKind} onUpload={upload}
                          onDelete={async (id) => {
                            if (!(await remove(id))) return;
                            kinds.set((s) => ({ kinds: s.kinds.map((x) => ({ ...x, sound: x.sound === id ? undefined : x.sound, image: x.image === id ? undefined : x.image })) }), true);
                          }} />
                      );
                    })}
                </div>
                {alerts && (alerts.sounds.length > 0 || extSound) && (
                  <section className="sect studio-sect" aria-labelledby="more-sounds">
                    <div className="sect-head"><div><h2 id="more-sounds">More sounds</h2><p>Kept from your earlier setup. Each alert's own sound is above, under its event.</p></div></div>
                    <Gate on={ch.can.edit}>
                      {extSound && (
                        <div className="grp">
                          <SRow title="A sound from a link" desc={extSound}>
                            <button className="btn sm" type="button" onClick={() => put({ alertSound: '' }, true)}><Icon id="trash" />Remove</button>
                          </SRow>
                        </div>
                      )}
                      <SoundRules sounds={alerts.sounds} alerts files={media} onUpload={upload} onChange={(s) => setOverlay({ sounds: s })} />
                    </Gate>
                  </section>
                )}
                <p className="sect-foot">
                  Turned off, an event still shows in Activity. What MoomuBot says in chat for these is on <Link href="/app/announcements">Chat announcements</Link>.
                </p>
              </>
            )}

            {shown !== 'events' && !canDesign && (
              noOverlays
                ? <div className="notice danger" role="alert">Could not load your alert design. Refresh to try again.</div>
                : <div className="grp">{[0, 1, 2, 3].map((i) => <div className="gr" key={i}><span className="gr-main"><Skel w={140} h={14} /></span><Skel w={120} h={32} round /></div>)}</div>
            )}
            {shown === 'look' && canDesign && <LookPanel v={values} put={put} />}
            {shown === 'colors' && canDesign && <ColorsPanel v={values} put={put} />}
            {shown === 'motion' && canDesign && <MotionPanel v={values} put={put} onReplay={() => fire(latestPreview.current)} />}
            {shown === 'canvas' && canDesign && (
              <>
                <CanvasPanel
                  position={String(values.position || 'middle-center')}
                  onPosition={(p) => put({ position: p }, true)}
                  resolution={alerts?.resolution || 1080}
                  onResolution={(h) => setOverlay({ resolution: h === 1080 ? undefined : h })}
                  link={url}
                  onCopy={() => void copy()}
                >
                  <ResetRow title="Start the design over" desc="Look, colors, motion and position go back to Moomu's. Your events, words and sounds stay."
                    label="Reset design"
                    onReset={() => {
                      list.set((l) => l.map((o) => {
                        if (o.builtin !== 'alerts') return o;
                        const kept = Object.fromEntries(Object.entries(o.values ?? {}).filter(([key]) => !LOOK_KEYS.includes(key)));
                        return { ...o, values: kept };
                      }), true);
                      toast('Alert design is back to the default');
                    }} />
                </CanvasPanel>
                <p className="sect-foot">The same alerts show on every OBS link that plays them. For a second, different design, make a copy on <Link href="/app/overlays">Overlays</Link>.</p>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The alert queue: how it stands, pause, mute and skip, and the OBS link. */
function QueueBar({ url, onCopy }: { url: string | null; onCopy(): void }) {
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
      {ch.can.edit && <button className="btn sm primary" type="button" disabled={!url} onClick={onCopy}><Icon id="copy" />Copy OBS link</button>}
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
                <SRow title="Words" htmlFor={'words-' + k.kind} desc={`After the name. Empty says “${meta.said}”.`}>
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
