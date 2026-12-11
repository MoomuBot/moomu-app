// The Alerts and Overlays pages. Both list the channel's overlays, each one
// element that fills its own OBS Browser Source, and save them as one list
// (workers/edge/src/overlays.rs). Alerts lists the ones that play alerts:
// one of them is active, and one link shows whichever is active, so the
// streamer adds it to OBS once and switches alerts here. Overlays lists the
// rest, each with its own link. An alert opens in the alert studio
// (alertEditor.tsx), where its events are; every other overlay opens in the
// editor below, the same studio layout with a live preview that stays in
// view. Saved as you go.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type CustomCode, type Overlay } from './api';
import { AlertEditor, QueueBar } from './alertEditor';
import { useChannel } from './channel';
import { useWidth } from './charts';
import { CodeDialog, CustomFrame, parseFields, sampleEvent, STARTER, testEvent, VIEW, type Send } from './customWidget';
import { Floating } from './dropdown';
import { SoundRules, useMedia } from './mediaPick';
import { activeAlert, BUILTIN, codeOf, FieldGroups, FieldRow, groupsOf, isAlertOverlay, NameField, PILL_GROUPS, PILL_KEYS, withActive } from './overlayParts';
import { Card, PageHead, remember, sendTest, TESTS } from './pages';
import { Link, navigate } from './router';
import { ImportDialog } from './seImport';
import {
  BgPick, CanvasPanel, ColorsPanel, LookPanel, MotionPanel, ResetRow, SRow, sizeText, Stage, StudioTabs, useStageBg, useTab,
  type TabDef, type Values,
} from './studio';
import { ArmedButton, errorText, Icon, num, SaveState, Skel, useAutosave, useToast } from './ui';

export { codeOf } from './overlayParts';

const MAX = 24;
const HOLD_MS = 3_600_000;

const newId = () => 'o' + Math.random().toString(36).slice(2, 9);
const resOf = (o: Overlay) => o.resolution || 1080;
const resName = (h: number) => (h === 2160 ? '4K' : `${h}p`);

type Section = 'alerts' | 'overlays';

export function OverlayPage() {
  return <Section section="overlays" />;
}

export function AlertsPage() {
  return <Section section="alerts" />;
}

function Section({ section }: { section: Section }) {
  const ch = useChannel();
  const alerts = section === 'alerts';
  if (ch.can.edit) return <OverlayList key={section} section={section} />;
  return (
    <div className="page">
      <PageHead title={alerts ? 'Alerts' : 'Overlays'} desc={alerts ? 'What plays on stream when something happens.' : 'What shows on stream.'} />
      <QueueBar />
      <Card id="overlay-locked" title={alerts ? 'Only the owner and editors change alerts' : 'Only the owner and editors change overlays'}>
        <div className="card-body">
          <p className="card-text">
            Overlay links show this channel&apos;s alerts to anyone who has them, so they stay with the owner and editors.
            You can still pause, mute and skip alerts above, and send a test alert to OBS.
          </p>
          {ch.can.moderate && <TestAlerts />}
        </div>
      </Card>
    </div>
  );
}

/** Send a test event, which plays in OBS like a real one. */
function TestAlerts() {
  const ch = useChannel();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <div className="stage-bar test-row" role="group" aria-label="Send a test alert to OBS">
      {TESTS.map((t) => (
        <button key={t.kind} className="chip" type="button" disabled={busy === t.kind} onClick={async () => {
          setBusy(t.kind);
          try {
            const r = await sendTest(ch.key, t);
            toast(r.alert ? `Test ${t.label.toLowerCase()} sent to OBS` : `Test ${t.label.toLowerCase()} added to Activity. Its alert is off, so OBS shows nothing.`);
          } catch (x) { toast(errorText(x), true); } finally { setBusy(null); }
        }}>{t.label}</button>
      ))}
    </div>
  );
}

function OverlayList({ section }: { section: Section }) {
  const ch = useChannel();
  const toast = useToast();
  const alertsPage = section === 'alerts';
  const list = useAutosave<Overlay[]>((v) => api.saveOverlays(ch.key, v));
  const [url, setUrl] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(() => new URLSearchParams(location.search).get('o'));
  const [armed, setArmed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const addBtn = useRef<HTMLButtonElement>(null);
  const closeAdding = useCallback(() => setAdding(false), []);
  const disarm = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    api.overlay(ch.key).then((r) => setUrl(r.url)).catch((x) => toast('Could not load your overlay links: ' + errorText(x), true));
    api.overlays(ch.key).then(list.reset).catch((x) => toast('Could not load your overlays: ' + errorText(x), true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key, toast]);
  useEffect(() => () => clearTimeout(disarm.current), []);

  const items = list.value;
  const active = items ? activeAlert(items) : undefined;
  // The open overlay. "alerts" in an older link opens the active alert.
  const found = items ? items.find((o) => o.id === open) ?? (open === 'alerts' ? active : undefined) : undefined;
  const current = found && isAlertOverlay(found) === alertsPage ? found : undefined;

  // An alert opened from Overlays (an older link) moves to Alerts, and the
  // other way round, on the same tab.
  useEffect(() => {
    if (!found || current) return;
    const q = new URLSearchParams(location.search);
    q.set('o', found.id);
    navigate((alertsPage ? '/app/overlays?' : '/app/alerts?') + q.toString(), true);
  }, [found, current, alertsPage]);

  // Keep the open overlay in the address, so a reload comes back to it.
  useEffect(() => {
    if (!items || (found && !current)) return;
    const u = new URL(location.href);
    if (current) u.searchParams.set('o', current.id);
    else { u.searchParams.delete('o'); u.searchParams.delete('tab'); }
    history.replaceState(history.state, '', u.pathname + u.search);
  }, [items, current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Every alert shares the one alert link; other overlays have their own. */
  const linkOf = (o: Overlay) => (url ? (isAlertOverlay(o) ? url : o.id === 'chat' ? url + '&widget=chat' : `${url}&overlay=${o.id}`) : null);
  const copyLink = async (link: string | null, done: string, alert: boolean) => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      if (alert) remember('moomu.overlayCopied');
      toast(done);
    } catch {
      toast('Your browser blocked copying. Use Open and copy its address instead.', true);
    }
  };
  const copy = (o: Overlay) => isAlertOverlay(o)
    ? copyLink(url, 'Alert link copied. Paste it into a Browser Source in OBS.', true)
    : copyLink(linkOf(o), `${o.name} link copied. Paste it into a Browser Source in OBS.`, false);
  /** A name no other overlay has: "Alerts", then "Alerts 2". */
  const nameFor = (base: string) => {
    const taken = new Set((items ?? []).map((o) => o.name.toLowerCase()));
    if (!taken.has(base.toLowerCase())) return base;
    let n = 2;
    while (taken.has(`${base} ${n}`.toLowerCase())) n++;
    return `${base} ${n}`;
  };
  /** Moomu's own Alerts and Chat take back their first ids when free, so the oldest OBS links work again. */
  const idFor = (kind?: 'alerts' | 'chat') => (kind && !(items ?? []).some((o) => o.id === kind) ? kind : newId());
  const addOverlay = (o: Overlay) => {
    // A first alert is the active one; later ones wait until you pick them.
    list.set((l) => [...l, { ...o, active: isAlertOverlay(o) && !l.some(isAlertOverlay) }], true);
    setAdding(false);
    setImporting(false);
    setOpen(o.id);
  };
  const addBuiltin = (kind: 'alerts' | 'chat') =>
    addOverlay({ id: idFor(kind), builtin: kind, name: nameFor(kind === 'alerts' ? 'Alerts' : 'Chat'), sounds: [] });
  const addSpotlight = () => addOverlay({ id: newId(), builtin: 'spotlight', name: nameFor('Spotlight'), sounds: [] });
  const addCode = (code: CustomCode, name: string) =>
    addOverlay({ id: newId(), name: nameFor(name), code: { ...code, values: { ...code.values } }, sounds: [] });
  const makeActive = (o: Overlay) => {
    list.set((l) => withActive(l, o.id), true);
    toast(`${o.name} is on stream now`);
  };
  const remove = (o: Overlay) => {
    const next = activeAlert((items ?? []).filter((x) => x.id !== o.id));
    list.set((l) => {
      const rest = l.filter((x) => x.id !== o.id);
      const now = activeAlert(rest);
      return now ? withActive(rest, now.id) : rest;
    }, true);
    if (current?.id === o.id) setOpen(null);
    if (!isAlertOverlay(o)) toast(`${o.name} deleted. Make another from New overlay.`);
    else if (o.id === active?.id && next) toast(`${o.name} deleted. ${next.name} is on stream now.`);
    else if (o.id === active?.id) toast(`${o.name} deleted. Make another alert to show alerts on stream again.`);
    else toast(`${o.name} deleted`);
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

  if (items && current) {
    const props = {
      o: current,
      others: items,
      link: linkOf(current),
      saving: list.saving,
      savedAt: list.savedAt,
      canUndo: list.canUndo,
      onUndo: list.undo,
      onBack: () => setOpen(null),
      onCopy: () => void copy(current),
      onChange: (next: Overlay, now?: boolean) => list.set((l) => l.map((x) => (x.id === next.id ? next : x)), now),
      onDelete: () => remove(current),
    };
    return isAlertOverlay(current)
      ? <AlertEditor key={current.id} {...props} active={current.id === active?.id} onActivate={() => makeActive(current)} />
      : <OverlayEditor key={current.id} {...props} />;
  }

  const connected = ch.alerts?.overlaysConnected ?? 0;
  const shown = items?.filter((o) => isAlertOverlay(o) === alertsPage);
  const full = !items || items.length >= MAX;
  const newLinks = ch.can.own && (
    <button className={'btn' + (armed ? ' armed' : '')} type="button" disabled={!url} onClick={replace} title="Make new links and stop the old ones">
      <Icon id="refresh" />{armed ? 'Click again to replace' : 'New links'}
    </button>
  );
  const addMenu = (
    <div className="filter-wrap">
      <button ref={addBtn} className={'btn' + (alertsPage ? '' : ' primary')} type="button" disabled={full} aria-expanded={adding} onClick={() => setAdding(!adding)}>
        <Icon id="plus" />{alertsPage ? 'New alert' : 'New overlay'}
      </button>
      {adding && (
        <Floating anchor={addBtn} onClose={closeAdding}>
          <div className="filter-pop add-pop">
            {alertsPage ? (
              <>
                <button className="filter-opt" type="button" onClick={addSpotlight}><Icon id="sparkles" />Spotlight<span className="count">Every event, many animations</span></button>
                <button className="filter-opt" type="button" onClick={() => addBuiltin('alerts')}><Icon id="bell" />Pill<span className="count">Moomu’s simple design</span></button>
                <button className="filter-opt" type="button" onClick={() => { setAdding(false); setImporting(true); }}><Icon id="import" />Import<span className="count">StreamElements widget</span></button>
                <button className="filter-opt" type="button" onClick={() => addCode({ ...BUILTIN.alerts, name: 'My alerts', alerts: true }, 'My alerts')}><Icon id="code" />Your own code<span className="count">HTML, CSS, JS</span></button>
              </>
            ) : (
              <>
                <button className="filter-opt" type="button" onClick={() => addBuiltin('chat')}><Icon id="message" />Chat<span className="count">Twitch style</span></button>
                <button className="filter-opt" type="button" onClick={() => { setAdding(false); setImporting(true); }}><Icon id="import" />Import<span className="count">StreamElements widget</span></button>
                <button className="filter-opt" type="button" onClick={() => addCode(STARTER, 'My overlay')}><Icon id="code" />Your own code<span className="count">HTML, CSS, JS</span></button>
              </>
            )}
          </div>
        </Floating>
      )}
    </div>
  );

  return (
    <div className="page">
      {alertsPage ? (
        <PageHead
          title="Alerts"
          desc={<>One link shows your active alert. Add it to OBS once, then switch alerts here.{connected > 0 && <> Alerts are on screen in {num(connected)} {connected === 1 ? 'place' : 'places'} now.</>}</>}
        >
          {newLinks}
          {addMenu}
        </PageHead>
      ) : (
        <PageHead title="Overlays" desc={<>Each overlay is one link. Add it to OBS as a browser source, then size and place it there. Alerts are on <Link href="/app/alerts">Alerts</Link>.</>}>
          {newLinks}
          {addMenu}
        </PageHead>
      )}

      {alertsPage && <QueueBar />}

      {alertsPage && (
        <div className="grp alert-link">
          <SRow title="Alert link" desc={active ? <>Now showing {active.name}. Paste it into a Browser Source in OBS, {sizeText(resOf(active))}. Keep it private.</> : 'Make an alert first, then paste this into a Browser Source in OBS.'}>
            <a className="btn sm" href={url ? url + '&debug' : undefined} target="_blank" rel="noopener noreferrer" aria-disabled={!url}><Icon id="external" />Open</a>
            <button className="btn sm primary" type="button" disabled={!url} onClick={() => void copyLink(url, 'Alert link copied. Paste it into a Browser Source in OBS.', true)}><Icon id="copy" />Copy alert link</button>
          </SRow>
        </div>
      )}

      {!items && <div className="overlay-grid">{[0, 1, 2].map((i) => <div key={i} className="grp overlay-card"><div className="checker overlay-thumb" /><div className="overlay-meta"><Skel w={90} h={16} /><Skel w={160} h={12} /></div><div className="overlay-actions"><Skel w="100%" h={30} round /></div></div>)}</div>}
      {shown && shown.length === 0 && (
        <div className="grp empty-overlays">
          <p className="t1">{alertsPage ? 'No alerts yet' : 'No overlays yet'}</p>
          <p className="t2">{alertsPage
            ? 'Make one from New alert: Spotlight or Pill from Moomu, a StreamElements widget, or your own code.'
            : 'Make one from New overlay: Moomu’s chat, a StreamElements widget, or your own code.'}</p>
        </div>
      )}
      {shown && shown.length > 0 && (
        <div className="overlay-grid">
          {shown.map((o) => {
            const on = alertsPage && o.id === active?.id;
            return (
              <article key={o.id} className="grp overlay-card">
                <button className="checker overlay-thumb" type="button" onClick={() => setOpen(o.id)} aria-label={`Edit ${o.name}`}>
                  <Preview code={codeOf(o)} />
                </button>
                <div className="overlay-meta">
                  <h2 className="t1">{o.name}</h2>
                  <p className="t2">
                    {o.builtin === 'alerts' && !o.code ? 'Moomu’s design' : o.builtin === 'spotlight' ? 'Spotlight, by Moomu' : o.builtin === 'chat' ? 'Your chat, with emotes and badges' : 'Your own code'}
                    {o.sounds.length ? `, ${o.sounds.length} sound${o.sounds.length === 1 ? '' : 's'}` : ''}
                    {resOf(o) !== 1080 && `, ${resName(resOf(o))}`}
                  </p>
                </div>
                <div className="overlay-actions">
                  {alertsPage ? (
                    on
                      ? <span className="on-badge"><span className="queue-dot on" aria-hidden="true" />On stream</span>
                      : <button className="btn sm" type="button" onClick={() => makeActive(o)}><Icon id="play" />Show on stream</button>
                  ) : (
                    <button className="btn sm primary" type="button" disabled={!url} onClick={() => void copy(o)}><Icon id="copy" />Copy OBS link</button>
                  )}
                  <button className="btn sm" type="button" onClick={() => setOpen(o.id)}><Icon id="edit" />Edit</button>
                  <MoreMenu link={alertsPage ? null : linkOf(o)} name={o.name} onDelete={() => remove(o)} />
                </div>
              </article>
            );
          })}
        </div>
      )}
      <section className="sect overlay-steps" aria-labelledby="obs-steps">
        <div className="sect-head"><div><h2 id="obs-steps">{alertsPage ? 'Adding alerts to OBS' : 'Adding an overlay to OBS'}</h2></div></div>
        <ol className="grp steps">
          <li className="gr"><span className="mono faint">1</span><span className="t1">{alertsPage ? 'Copy the alert link' : 'Copy the overlay link'}</span></li>
          <li className="gr"><span className="mono faint">2</span><span className="t1">In OBS, add a Browser source and paste the link</span></li>
          <li className="gr"><span className="mono faint">3</span><span className="t1">{alertsPage
            ? 'Set it to 1920 by 1080 unless your alert uses another resolution. Switching alerts here needs no change in OBS.'
            : 'Set it to its overlay\'s size, 1920 by 1080 unless you picked another resolution, then drag and resize it where you want it'}</span></li>
        </ol>
        <p className="sect-foot">Links work without signing in, so keep them private. If one leaks, use New links at the top of this page.</p>
      </section>

      {importing && (alertsPage
        ? <ImportDialog prefer="alert" alerts onClose={() => setImporting(false)} onUse={(c) => addCode({ ...c, alerts: true }, c.name || 'Imported alerts')} />
        : <ImportDialog alerts={false} onClose={() => setImporting(false)} onUse={(c) => addCode({ ...c, alerts: false }, c.name || 'Imported widget')} />)}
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
            {link && (
              <a className="menu-item" role="menuitem" href={link + '&debug'} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
                <Icon id="external" />Open in a new tab
              </a>
            )}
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
    // Alerts stay up in the thumbnail, so the card shows the design.
    if (code.alerts) setTimeout(() => testEvent(send, 'subscriber', true, 3_600_000), 600);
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

const slug = (s: string) => 'f-' + s.toLowerCase().replace(/\W+/g, '-');

/** The studio for an overlay that doesn't play alerts: chat, or anything else from code. */
function OverlayEditor({ o, link, saving, savedAt, canUndo, onUndo, onBack, onCopy, onChange, onDelete }: {
  o: Overlay; others: Overlay[]; link: string | null; saving: boolean; savedAt: number | null; canUndo: boolean; onUndo(): void;
  onBack(): void; onCopy(): void; onChange(o: Overlay, now?: boolean): void; onDelete(): void;
}) {
  const toast = useToast();
  const { media, upload, remove } = useMedia();
  const kit = { files: media, upload, remove };
  // Chat is light text made for game footage, so it previews on dark.
  const [bg, setBg] = useStageBg(o.builtin === 'chat' ? 'chat' : '', o.builtin === 'chat' ? 'dark' : 'checker');
  const [codeOpen, setCodeOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const code = codeOf(o);
  const { fields, error } = parseFields(code.fields);
  const values: Values = code.values;
  const pill = PILL_KEYS.every((k) => k in fields);
  const isChat = o.builtin === 'chat';
  const send = useRef<Send | null>(null);
  const shownId = useRef<number | null>(null);
  const lastKind = useRef('subscriber');

  const buttons = Object.entries(fields).filter(([, f]) => f && f.type === 'button');
  const skip = pill ? PILL_GROUPS : undefined;
  const groups = useMemo(() => groupsOf(fields, skip), [fields, skip]);
  // A few groups get a tab each; a widget with many gets one Settings tab with its own picker.
  const oneTab = groups.length > 3;

  const tabs: TabDef<string>[] = [
    ...(pill ? [{ id: 'look', label: 'Look' }, { id: 'colors', label: 'Colors' }, { id: 'motion', label: 'Motion' }] : []),
    ...(oneTab ? [{ id: 'settings', label: 'Settings' }] : groups.map(([g]) => ({ id: slug(g), label: g }))),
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

  /** Play a sample on the preview. */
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
    s({ type: 'mute', muted: true });
    setTimeout(() => { for (let i = 0; i < 4; i++) testEvent(s, 'chat', false); }, 250);
  }, []);

  const tests = isChat ? [] : [...ALERT_TESTS, { kind: 'chat', label: 'Chat' }];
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
            {shownTab === 'settings' && <FieldGroups fields={fields} values={values} media={kit} skip={skip} put={put} />}
            {!oneTab && groups.map(([g, items]) => shownTab === slug(g) && (
              <div className="grp" key={g}>
                {items.map(([k, f]) => <FieldRow key={k} k={k} f={f} value={k in values ? values[k] : f.value} media={kit} onChange={(v, now) => put({ [k]: v }, now)} />)}
              </div>
            ))}
            {shownTab === 'sounds' && (
              <>
                <p className="studio-lead">
                  Sounds this overlay plays in OBS when something happens, each with its own volume. They stay quiet while alerts are muted.
                </p>
                <SoundRules sounds={o.sounds} alerts={false} files={media} onUpload={upload} onChange={(s) => onChange({ ...o, sounds: s }, true)} />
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
                  link={link}
                  onCopy={onCopy}
                >
                  {o.builtin ? (
                    <ResetRow title="Start over" desc="Every setting goes back to Moomu's. Its sounds and link stay." label="Reset settings"
                      onReset={() => { onChange({ ...o, values: {} }, true); toast(`${o.name} is back to the default`); }} />
                  ) : (
                    <>
                      <SRow title="Code" desc="HTML, CSS, JavaScript, fields and data. It runs in a sandbox, so it can't reach your Moomu account.">
                        <button className="btn sm" type="button" onClick={() => setCodeOpen(true)}><Icon id="code" />Edit code</button>
                      </SRow>
                      <SRow title="Import a StreamElements widget" desc="Replaces this code with the widget’s">
                        <button className="btn sm" type="button" onClick={() => setImporting(true)}><Icon id="import" />Import</button>
                      </SRow>
                    </>
                  )}
                  <SRow title="Delete this overlay" desc="Its link stops working in OBS. Make another from New overlay on Overlays.">
                    <ArmedButton className="sm danger" armedText="Click again to delete" icon="trash" onConfirm={onDelete}>Delete</ArmedButton>
                  </SRow>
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
          canPlayAlerts={false}
          onClose={() => setCodeOpen(false)}
          onSave={(c) => { onChange({ ...o, code: c }, true); setCodeOpen(false); }}
        />
      )}
      {importing && (
        <ImportDialog alerts={false} onClose={() => setImporting(false)}
          onUse={(c) => { setImporting(false); onChange({ ...o, code: { ...c, alerts: false } }, true); toast(`${o.name} now runs ${c.name}`); }} />
      )}
    </div>
  );
}
