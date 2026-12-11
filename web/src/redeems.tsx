// The Point redeems page: channel point rewards Moomu makes on Twitch and
// Kick, with text to speech built in. The page saves as you go; the server
// (workers/edge/src/redeems.rs) makes, changes or removes each reward on the
// platforms and keeps their ids, which the page never sends back.
//
// Text to speech is the page's centre: what a viewer types is cleaned first
// (links, banned words, filtered words, long junk), and "Hear it" plays a
// sample on the redeems overlay so the streamer hears exactly what viewers
// would. A message with nothing safe left gives the viewer their points back.
//
// Redemptions show on an overlay of their own (the alert link plus
// `&widget=redeems`), one at a time, apart from the alerts. "On stream" holds
// its link, its settings and a preview that runs the overlay's own code.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type PointRedeem, type RedeemIcon, type RedeemOverlay, type RedeemSettings, type RedeemsView, type RedeemView, type TtsRules } from './api';
import { AmountField } from './alertEditor';
import { useChannel } from './channel';
import type { Send } from './customWidget';
import { Select } from './dropdown';
import { MediaPick, Range, useMedia } from './mediaPick';
import { PageHead } from './pages';
import { allowUrl } from './permissionNotice';
import { Link } from './router';
import { BgPick, ColorPick, Stage, useStageBg } from './studio';
import { ArmedButton, Drawer, errorText, Icon, num, Row, SaveState, Sect, Seg, SkelRows, Switch, useAutosave, useToast } from './ui';
import { MOOMU_REDEEMS } from './widgets';

/** Twitch's own cooldown steps, in seconds. */
const COOLDOWNS = [0, 10, 30, 60, 120, 300, 600, 1800, 3600];

function wait(s: number): string {
  if (s === 0) return 'No cooldown';
  if (s % 3600 === 0) return s === 3600 ? '1 hour' : `${s / 3600} hours`;
  if (s % 60 === 0) return s === 60 ? '1 minute' : `${s / 60} minutes`;
  return `${s} seconds`;
}

const blank = (): PointRedeem => ({
  id: '', kind: 'plain', title: '', prompt: '', cost: 100, enabled: true, input: false, cooldown: 0,
  twitch: true, kick: true, onTwitch: { id: '', error: '' }, onKick: { id: '', error: '' }, icon: '', iconOnly: false,
});

/** The icon a redeem shows, when it has not picked one. */
const iconOf = (r: PointRedeem) => r.icon || (r.kind === 'tts' ? 'mic' : 'gem');

/** One of the overlay's icons, drawn the way the overlay draws it. */
function Glyph({ svg }: { svg: string }) {
  // The outlines come from Moomu itself (moomu_core::redeems::ICONS).
  return <svg className="rd-glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
}

/** Pick the icon a redeem shows on stream. */
function IconPick({ icons, value, label, disabled, onChange }: { icons: RedeemIcon[]; value: string; label: string; disabled?: boolean; onChange(id: string): void }) {
  return (
    <div className="rd-icons" role="radiogroup" aria-label={label}>
      {icons.map((i) => (
        <button key={i.id} type="button" role="radio" aria-checked={i.id === value} aria-label={i.name} title={i.name}
          className={'rd-icon' + (i.id === value ? ' on' : '')} disabled={disabled} onClick={() => onChange(i.id)}>
          <Glyph svg={i.svg} />
        </button>
      ))}
    </div>
  );
}

const SAMPLE_TTS = 'that clutch was unreal, how did you even pull that off in ranked';
let sampleId = 2_000_000;

/** A redemption as the overlay would draw it, for the preview. */
function sampleView(r: PointRedeem | undefined, o: RedeemOverlay, icons: RedeemIcon[], speak: boolean): RedeemView {
  const icon = r ? iconOf(r) : 'gem';
  const message = speak ? SAMPLE_TTS : r?.input && !r.iconOnly ? 'Hollow Knight please' : undefined;
  const reading = speak ? message!.length * 65 : 0;
  return {
    name: 'Willow', reward: r?.title || 'Hydrate', cost: o.showCost && r ? num(r.cost) : undefined, platform: 'twitch', message,
    icon, iconSvg: icons.find((i) => i.id === icon)?.svg ?? '', iconOnly: !!r?.iconOnly, accent: o.accent,
    durationMs: Math.min(30_000, speak ? Math.max(o.durationMs, reading + 1900) : Math.max(o.durationMs, (message?.length ?? 0) * 65 + 2000)),
    volume: o.volume, tts: speak ? 'preview' : undefined, ttsDelayMs: 0, ttsMs: reading, ttsLead: 0,
  };
}

/** Where a redeem stands on the platforms, in one line. */
function where(r: PointRedeem, view: RedeemsView): { text: string; bad: boolean } {
  const errs = [r.twitch && view.twitch.linked ? r.onTwitch.error : '', r.kick && view.kick.linked ? r.onKick.error : ''].filter(Boolean);
  if (errs.length) return { text: errs.join(' '), bad: true };
  if (!r.enabled) return { text: 'Off. Viewers do not see it.', bad: false };
  const on = [
    r.twitch && view.twitch.linked && r.onTwitch.id ? 'Twitch' : '',
    r.kick && view.kick.linked && r.onKick.id ? 'Kick' : '',
  ].filter(Boolean);
  if (on.length) return { text: `Live on ${on.join(' and ')}`, bad: false };
  return { text: 'Not on a platform yet', bad: false };
}

export function RedeemsPage() {
  const ch = useChannel();
  const toast = useToast();
  const [view, setView] = useState<RedeemsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const store = useAutosave<RedeemSettings>((s) => api.saveRedeems(ch.key, s).then((v) => { setView(v); return v.settings; }));

  useEffect(() => {
    api.redeems(ch.key).then((v) => { setView(v); store.reset(v.settings); setFailed(false); }).catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key]);

  // Back from Kick after allowing rewards.
  useEffect(() => {
    const u = new URL(location.href);
    if (u.searchParams.get('link') === 'done') {
      toast('Kick rewards allowed');
      history.replaceState(null, '', u.pathname);
    }
  }, [toast]);

  const s = store.value;
  const tts = s?.redeems.find((r) => r.kind === 'tts');
  const others = s?.redeems.filter((r) => r.kind !== 'tts') ?? [];
  const put = (r: PointRedeem, now = true) => store.set((cur) => ({
    ...cur,
    redeems: r.id && cur.redeems.some((x) => x.id === r.id) ? cur.redeems.map((x) => (x.id === r.id ? r : x)) : [...cur.redeems, r],
  }), now);
  const remove = (r: PointRedeem) => {
    store.set((cur) => ({ ...cur, redeems: cur.redeems.filter((x) => x.id !== r.id) }), true);
    setEditing(null);
    toast(`${r.title} removed`);
  };
  const allowKick = async () => {
    setBusy(true);
    try { location.href = (await api.linkPlatform(ch.key, 'kick', false, true)).url; } catch (x) { toast(errorText(x), true); setBusy(false); }
  };
  const current = editing === 'new' ? blank() : others.find((r) => r.id === editing);

  return (
    <div className="page redeems-page">
      <PageHead title="Point redeems" desc="Rewards viewers buy with channel points. Moomu makes them on Twitch and Kick for you and shows each one on your redeems overlay, with text to speech read aloud.">
        <SaveState saving={store.saving} savedAt={store.savedAt} canUndo={store.canUndo} onUndo={store.undo} />
      </PageHead>
      {failed && !view && <div className="notice danger" role="alert">Could not load your redeems. Refresh to try again.</div>}
      <div className="stack">
        <Platforms view={view} own={ch.can.own} busy={busy} onAllowKick={() => void allowKick()} />
        {s && view ? (
          <OnStream overlay={s.overlay} redeems={s.redeems} icons={view.icons} canEdit={ch.can.edit}
            onChange={(o, now) => store.set((cur) => ({ ...cur, overlay: o }), now)} />
        ) : !failed && <Sect title="On stream"><SkelRows n={4} /></Sect>}
        {s && tts && view ? (
          <TtsSection redeem={tts} rules={s.tts} overlay={s.overlay} view={view} canEdit={ch.can.edit}
            onRedeem={(r, now) => put(r, now)} onRules={(t, now) => store.set((cur) => ({ ...cur, tts: t }), now)} />
        ) : !failed && <Sect title="Text to speech"><SkelRows n={4} /></Sect>}
        <Sect title="Other redeems" desc="Rewards that show on your redeems overlay when someone redeems them, like Hydrate or Pick my next game."
          action={<button className="btn sm" type="button" disabled={!s || !ch.can.edit || (s?.redeems.length ?? 0) >= 50} onClick={() => setEditing('new')}><Icon id="plus" />New redeem</button>}
          foot={<>Redemptions also show in <Link href="/app/activity">Activity</Link>. Rewards you made on Twitch or Kick yourself show on the redeems overlay with the gem icon.</>}>
          {!s && <SkelRows n={2} />}
          {s && others.length === 0 && <div className="empty">No other redeems yet.</div>}
          {view && others.map((r) => {
            const w = where(r, view);
            return (
              <div key={r.id} className={'gr rd-row' + (r.enabled ? '' : ' off')}>
                <span className="rd-row-icon"><Glyph svg={view.icons.find((i) => i.id === iconOf(r))?.svg ?? ''} /></span>
                <button className="rw-name" type="button" onClick={() => setEditing(r.id)}>
                  <span className="t1">{r.title}</span>
                  <span className={'t2' + (w.bad ? ' rd-bad' : '')}>{w.text}</span>
                </button>
                <span className="mono rd-cost">{num(r.cost)}</span>
                <Switch label={`${r.title} on`} on={r.enabled} disabled={!ch.can.edit} onChange={(v) => put({ ...r, enabled: v })} />
              </div>
            );
          })}
        </Sect>
      </div>
      {current && (
        <RedeemDrawer key={editing} redeem={current} isNew={editing === 'new'} icons={view?.icons ?? []} canTry={ch.can.edit && (s?.overlay.enabled ?? false)}
          onClose={() => setEditing(null)}
          onSave={(r) => { put(r); setEditing(null); toast(editing === 'new' ? `${r.title} added` : `${r.title} saved`); }}
          onDelete={editing !== 'new' ? () => remove(current) : undefined} />
      )}
    </div>
  );
}

/** Where redeems can go, and the one step each platform needs. */
function Platforms({ view, own, busy, onAllowKick }: { view: RedeemsView | null; own: boolean; busy: boolean; onAllowKick(): void }) {
  if (!view) return <Sect title="Where viewers redeem"><SkelRows n={3} /></Sect>;
  const t = view.twitch;
  const k = view.kick;
  const twitch = !t.linked
    ? { desc: 'Not linked.', act: <Link className="btn sm" href="/app/platforms">Link Twitch</Link> }
    : t.permission === 'ok'
      ? { desc: 'Ready. Twitch channel points need an affiliate or partner channel.', act: null }
      : {
          desc: t.permission === 'expired' ? 'Twitch stopped accepting Moomu’s permission for channel points. Allow it again.' : 'Allow Moomu to make your channel point rewards.',
          act: own ? <a className="btn sm primary" href={allowUrl(['redeems'])}><Icon id="twitch" />Allow on Twitch</a> : null,
        };
  const kick = !k.linked
    ? { desc: 'Not linked.', act: <Link className="btn sm" href="/app/platforms">Link Kick</Link> }
    : k.allowed
      ? { desc: 'Ready.', act: null }
      : { desc: 'Allow Moomu to make your Kick channel rewards.', act: own ? <button className="btn sm primary" type="button" disabled={busy} onClick={onAllowKick}><Icon id="kick" />Allow on Kick</button> : null };
  return (
    <Sect title="Where viewers redeem" desc={own ? undefined : 'Only the channel owner can allow Moomu on a platform.'}>
      <Row title={<span className="rd-pf"><span className="pf-mark pf-twitch"><Icon id="twitch" /></span>Twitch</span>} desc={twitch.desc}>{twitch.act}</Row>
      <Row title={<span className="rd-pf"><span className="pf-mark pf-kick"><Icon id="kick" /></span>Kick</span>} desc={kick.desc}>{kick.act}</Row>
      <Row title={<span className="rd-pf"><span className="pf-mark pf-youtube"><Icon id="youtube" /></span>YouTube</span>}
        desc="YouTube has no channel points, so these redeems are not on YouTube. Your Moomu points store works there with !redeem." />
    </Sect>
  );
}

function TtsSection({ redeem: r, rules, overlay, view, canEdit, onRedeem, onRules }: {
  redeem: PointRedeem; rules: TtsRules; overlay: RedeemOverlay; view: RedeemsView; canEdit: boolean;
  onRedeem(r: PointRedeem, now: boolean): void; onRules(t: TtsRules, now: boolean): void;
}) {
  const ch = useChannel();
  const toast = useToast();
  const [title, setTitle] = useState(r.title);
  const [prompt, setPrompt] = useState(r.prompt);
  const [words, setWords] = useState(rules.words.join(', '));
  const [sample, setSample] = useState('');
  const [heard, setHeard] = useState<{ text: string; ok: boolean } | null>(null);
  const [trying, setTrying] = useState(false);
  useEffect(() => setTitle(r.title), [r.title]);
  useEffect(() => setPrompt(r.prompt), [r.prompt]);
  useEffect(() => setWords(rules.words.join(', ')), [rules.words]);

  const w = where(r, view);
  const cooldowns = COOLDOWNS.includes(r.cooldown) ? COOLDOWNS : [...COOLDOWNS, r.cooldown].sort((a, b) => a - b);
  const commitTitle = () => {
    const v = title.trim().replace(/\s+/g, ' ').slice(0, 45);
    if (!v) { setTitle(r.title); return; }
    if (v !== r.title) onRedeem({ ...r, title: v }, true);
  };
  const commitPrompt = () => { const v = prompt.trim().slice(0, 200); if (v !== r.prompt) onRedeem({ ...r, prompt: v }, true); };
  const commitWords = () => {
    const list = [...new Set(words.split(/[,\n]/).map((x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean))];
    if (list.join() !== rules.words.join()) onRules({ ...rules, words: list }, true);
    else setWords(rules.words.join(', '));
  };
  const hear = async () => {
    const m = sample.trim();
    if (!m) return;
    setTrying(true);
    try {
      const v = await api.tryRedeemTts(ch.key, m);
      setHeard({ text: v.text, ok: true });
      toast('Playing on your redeems overlay');
    } catch (x) {
      setHeard({ text: errorText(x), ok: false });
    } finally {
      setTrying(false);
    }
  };

  return (
    <Sect title="Text to speech" id="tts"
      desc="Viewers type a message when they redeem it, and Moomu reads it aloud on your redeems overlay while the words show on screen."
      foot="Links, your banned words from Moderation, filtered words, symbols and long nonsense words are never read. When nothing is left, the viewer gets their points back.">
      <Row title="Text to speech redeem" desc={<span className={w.bad ? 'rd-bad' : undefined}>{r.enabled ? w.text : 'Off. Switch it on to make it on your platforms.'}</span>}>
        <Switch label="Text to speech redeem" on={r.enabled} disabled={!canEdit} onChange={(v) => onRedeem({ ...r, enabled: v }, true)} />
      </Row>
      <div className="rd-hear gr">
        <div className="gr-main">
          <label className="t1" htmlFor="rd-sample">Hear it</label>
          <div className="t2">Type what a viewer might send. Moomu cleans it the same way and plays it on your redeems overlay.</div>
          <form className="rd-hear-form" onSubmit={(e) => { e.preventDefault(); void hear(); }}>
            <input id="rd-sample" className="input" maxLength={500} placeholder="hello chat, check out my site example.com" value={sample}
              onChange={(e) => { setSample(e.target.value); setHeard(null); }} />
            <button className="btn sm" type="submit" disabled={!canEdit || trying || !sample.trim() || !overlay.enabled}><Icon id="vol" />{trying ? 'Playing…' : 'Play'}</button>
          </form>
          {!overlay.enabled && <p className="rd-heard rd-bad">Switch on Show on stream to hear it.</p>}
          {heard && (
            <p className={'rd-heard' + (heard.ok ? '' : ' rd-bad')} role="status">
              {heard.ok ? <>Reads: <q>{heard.text}</q></> : heard.text}
            </p>
          )}
        </div>
      </div>
      <Row title="Name" htmlFor="rd-tts-title" desc="Up to 45 characters">
        <input id="rd-tts-title" className="input rd-text" maxLength={45} value={title} disabled={!canEdit}
          onChange={(e) => setTitle(e.target.value)} onBlur={commitTitle} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitTitle(); } }} />
      </Row>
      <Row title="Description" htmlFor="rd-tts-prompt" desc="Shown to viewers when they redeem it">
        <input id="rd-tts-prompt" className="input rd-text" maxLength={200} value={prompt} disabled={!canEdit}
          onChange={(e) => setPrompt(e.target.value)} onBlur={commitPrompt} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commitPrompt(); } }} />
      </Row>
      <Row title="Cost" htmlFor="rd-tts-cost" desc="In channel points">
        <AmountField id="rd-tts-cost" value={r.cost} max={1_000_000} onChange={(n) => onRedeem({ ...r, cost: Math.max(1, n) }, false)} />
      </Row>
      <Row title="Cooldown" htmlFor="rd-tts-cool" desc="Before anyone can redeem it again">
        <Select<number> id="rd-tts-cool" className="sm" value={r.cooldown} disabled={!canEdit} onChange={(v) => onRedeem({ ...r, cooldown: v }, true)}
          options={cooldowns.map((s) => ({ value: s, label: wait(s) }))} />
      </Row>
      <PlatformSwitches r={r} canEdit={canEdit} onChange={(p) => onRedeem({ ...r, ...p }, true)} />
      <Row title="Icon" desc="Shown beside the message on stream">
        <IconPick icons={view.icons} value={iconOf(r)} label="Text to speech icon" disabled={!canEdit} onChange={(id) => onRedeem({ ...r, icon: id }, true)} />
      </Row>
      <Row title="Say who sent it" desc={rules.readName ? '“Mia says: hello chat”' : '“hello chat”'}>
        <Switch label="Say who sent it" on={rules.readName} disabled={!canEdit} onChange={(v) => onRules({ ...rules, readName: v }, true)} />
      </Row>
      <Row title="Longest message read" desc="Longer messages stop at the last whole word">
        <span className="ta-range rd-range">
          <input type="range" min={20} max={300} step={10} value={rules.maxChars} disabled={!canEdit} aria-label="Longest message read"
            onChange={(e) => onRules({ ...rules, maxChars: Number(e.target.value) }, false)} />
          <span className="ta-value">{rules.maxChars} chars</span>
        </span>
      </Row>
      <Row title="Voice volume" desc="Separate from the alert sound">
        <span className="ta-range rd-range">
          <input type="range" min={0} max={100} step={5} value={rules.volume} disabled={!canEdit} aria-label="Voice volume"
            onChange={(e) => onRules({ ...rules, volume: Number(e.target.value) }, false)} />
          <span className="ta-value">{rules.volume}%</span>
        </span>
      </Row>
      <Row title="Play the redeem sound" desc={!overlay.sound ? 'Pick a sound under On stream first. Until then the message is read straight away.' : rules.alertSound ? 'Your redeem sound plays, then the message' : 'The message is read straight away, with no sound first'}>
        <Switch label="Play the redeem sound" on={rules.alertSound} disabled={!canEdit} onChange={(v) => onRules({ ...rules, alertSound: v }, true)} />
      </Row>
      {rules.alertSound && overlay.sound && (
        <Row title="Wait after the sound">
          <span className="ta-range rd-range">
            <input type="range" min={0} max={10000} step={500} value={rules.delayMs} disabled={!canEdit} aria-label="Wait after the sound"
              onChange={(e) => onRules({ ...rules, delayMs: Number(e.target.value) }, false)} />
            <span className="ta-value">{(rules.delayMs / 1000).toFixed(1)} s</span>
          </span>
        </Row>
      )}
      <div className="gr stack-sm">
        <div className="gr-main">
          <label className="t1" htmlFor="rd-words">Filtered words</label>
          <div className="t2">Never read aloud, on top of your banned words. Parts of words count. Separate them with commas. Slurs and their usual misspellings are always blocked.</div>
        </div>
        <div className="gr-ctl rd-words">
          <textarea id="rd-words" className="input" rows={3} value={words} placeholder="word, another word" disabled={!canEdit}
            onChange={(e) => setWords(e.target.value)} onBlur={commitWords} />
          <Seg<'remove' | 'skip'> label="When a message has one" small disabled={!canEdit} value={rules.wordMode}
            onChange={(v) => onRules({ ...rules, wordMode: v }, true)}
            options={[{ id: 'remove', label: 'Leave the word out' }, { id: 'skip', label: 'Give the points back' }]} />
        </div>
      </div>
    </Sect>
  );
}

function PlatformSwitches({ r, canEdit, onChange }: { r: PointRedeem; canEdit: boolean; onChange(p: Partial<PointRedeem>): void }) {
  return <>
    <Row title="On Twitch">
      <Switch label="On Twitch" on={r.twitch} disabled={!canEdit} onChange={(v) => onChange({ twitch: v })} />
    </Row>
    <Row title="On Kick">
      <Switch label="On Kick" on={r.kick} disabled={!canEdit} onChange={(v) => onChange({ kick: v })} />
    </Row>
  </>;
}

function RedeemDrawer({ redeem, isNew, icons, canTry, onSave, onClose, onDelete }: {
  redeem: PointRedeem; isNew: boolean; icons: RedeemIcon[]; canTry: boolean; onSave(r: PointRedeem): void; onClose(): void; onDelete?(): void;
}) {
  const ch = useChannel();
  const toast = useToast();
  const [trying, setTrying] = useState(false);
  const [d, setD] = useState(redeem);
  const set = (p: Partial<PointRedeem>) => setD((x) => ({ ...x, ...p }));
  const changed = isNew || JSON.stringify(d) !== JSON.stringify(redeem);
  const cooldowns = COOLDOWNS.includes(d.cooldown) ? COOLDOWNS : [...COOLDOWNS, d.cooldown].sort((a, b) => a - b);
  const ok = !!d.title.trim();
  const tryIt = async () => {
    setTrying(true);
    try {
      await api.tryRedeem(ch.key, redeem.id, redeem.input ? 'Hollow Knight please' : '');
      toast('Showing on your redeems overlay');
    } catch (x) {
      toast(errorText(x), true);
    } finally {
      setTrying(false);
    }
  };
  return (
    <Drawer title={isNew ? 'New redeem' : redeem.title} icon="ev-redeem" onClose={onClose}
      foot={<>
        {onDelete && <ArmedButton className="sm danger" armedText="Click again to delete" icon="trash" onConfirm={onDelete}>Delete</ArmedButton>}
        {!isNew && (
          <button className="btn sm" type="button" disabled={!canTry || changed || trying} onClick={() => void tryIt()}
            title={changed ? 'Save first, then try it' : canTry ? 'Shows a test on your redeems overlay' : 'Switch on Show on stream first'}>
            <Icon id="send" />{trying ? 'Sending…' : 'Try on stream'}
          </button>
        )}
        <span className="spacer" />
        <button className="btn sm" type="button" onClick={onClose}>Cancel</button>
        <button className="btn sm primary" type="submit" form="redeem-form" disabled={!changed || !ok}>{isNew ? 'Add redeem' : 'Save'}</button>
      </>}>
      <form id="redeem-form" className="stack" onSubmit={(e) => { e.preventDefault(); if (ok) onSave({ ...d, title: d.title.trim().replace(/\s+/g, ' ') }); }}>
        <label className="field" htmlFor="rd-name">Name
          <input id="rd-name" className="input" maxLength={45} required autoFocus={isNew} placeholder="Hydrate" value={d.title} onChange={(e) => set({ title: e.target.value })} />
        </label>
        <label className="field" htmlFor="rd-desc">Description
          <input id="rd-desc" className="input" maxLength={200} placeholder="I take a drink of water on stream" value={d.prompt} onChange={(e) => set({ prompt: e.target.value })} />
        </label>
        <div className="grp">
          <Row title="Cost" htmlFor="rd-cost" desc="In channel points">
            <AmountField id="rd-cost" value={d.cost} max={1_000_000} onChange={(n) => set({ cost: Math.max(1, n) })} />
          </Row>
          <Row title="Cooldown" htmlFor="rd-cool">
            <Select<number> id="rd-cool" className="sm" value={d.cooldown} onChange={(v) => set({ cooldown: v })}
              options={cooldowns.map((s) => ({ value: s, label: wait(s) }))} />
          </Row>
          <Row title="Viewer adds a message" desc="Such as a song name">
            <Switch label="Viewer adds a message" on={d.input} onChange={(v) => set({ input: v })} />
          </Row>
          <Row title="Show only the icon" desc="On stream: the icon, who redeemed it and the reward, with no message or cost. Good for Hydrate or Stretch.">
            <Switch label="Show only the icon" on={d.iconOnly} onChange={(v) => set({ iconOnly: v })} />
          </Row>
          <PlatformSwitches r={d} canEdit onChange={set} />
          <Row title="On">
            <Switch label="On" on={d.enabled} onChange={(v) => set({ enabled: v })} />
          </Row>
        </div>
        {icons.length > 0 && (
          <div className="field">
            <span id="rd-icon-label">Icon on stream</span>
            <IconPick icons={icons} value={iconOf(d)} label="Icon on stream" onChange={(id) => set({ icon: id })} />
          </div>
        )}
      </form>
    </Drawer>
  );
}


/** Where redemptions show: their own overlay, its link and how it looks. */
function OnStream({ overlay: o, redeems, icons, canEdit, onChange }: {
  overlay: RedeemOverlay; redeems: PointRedeem[]; icons: RedeemIcon[]; canEdit: boolean; onChange(o: RedeemOverlay, now: boolean): void;
}) {
  const ch = useChannel();
  const toast = useToast();
  const { media, upload, remove } = useMedia();
  const [url, setUrl] = useState<string | null>(null);
  const [bg, setBg] = useStageBg('redeems', 'dark');
  const send = useRef<Send | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    api.overlay(ch.key).then((r) => setUrl(r.url + '&widget=redeems')).catch(() => setUrl(null));
  }, [ch.key]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const tts = redeems.find((r) => r.kind === 'tts');
  const plain = redeems.find((r) => r.kind !== 'tts');
  const latest = useRef({ o, tts, plain, icons });
  latest.current = { o, tts, plain, icons };
  const play = useCallback((speak: boolean) => {
    const s = send.current;
    if (!s) return;
    const { o: ov, tts: t, plain: p, icons: list } = latest.current;
    const id = ++sampleId;
    s({ type: 'alert', id, event: { seq: id, kind: 'redemption', receivedAt: Date.now() }, view: sampleView(speak ? t : p, ov, list, speak) });
    clearTimeout(timer.current);
    if (speak) timer.current = setTimeout(() => s({ type: 'speaking', id }), 900);
  }, []);
  const onActive = useCallback((s: Send) => { send.current = s; play(true); }, [play]);
  const set = (p: Partial<RedeemOverlay>, now = true) => onChange({ ...o, ...p }, now);
  const copy = async () => {
    if (!url) return;
    try { await navigator.clipboard.writeText(url); toast('Redeems link copied. Paste it into a Browser Source in OBS.'); } catch { toast('Your browser blocked copying. Use Open and copy its address instead.', true); }
  };
  const secs = Math.round(o.durationMs / 1000);

  return (
    <Sect title="On stream" id="on-stream"
      desc="Redemptions and text to speech show on an overlay of their own, one at a time, so they never cover your alerts."
      foot="Long messages get smaller to fit, and stay up while they are read, up to 30 seconds. Redemptions wait their turn, and ones still waiting after 15 minutes are dropped.">
      <div className="gr rd-preview">
        <div className="rd-stage">
          <Stage code={MOOMU_REDEEMS} bg={bg} label="Redeems overlay preview" onActive={onActive} />
        </div>
        <div className="rd-preview-bar">
          <button className="btn sm" type="button" onClick={() => play(true)}><Icon id="play" />Text to speech</button>
          <button className="btn sm" type="button" onClick={() => play(false)}><Icon id="play" />{plain ? plain.title : 'A redeem'}</button>
          <span className="spacer" />
          <BgPick value={bg} onChange={setBg} />
        </div>
      </div>
      <Row title="Redeems overlay link" desc="Add it to OBS as a Browser Source, 1920 by 1080, above your game. It stays clear until someone redeems. Keep it private: anyone with the link can see your redemptions.">
        <span className="rd-link-btns">
          <button className="btn sm primary" type="button" disabled={!url} onClick={() => void copy()}><Icon id="copy" />Copy link</button>
          {url && <a className="btn sm" href={url + '&debug'} target="_blank" rel="noopener noreferrer"><Icon id="external" />Open</a>}
        </span>
      </Row>
      <Row title="Show on stream" desc={o.enabled ? 'Every redemption shows, and text to speech is read aloud' : 'Off. Nothing shows, and viewers who redeem text to speech get their points back.'}>
        <Switch label="Show on stream" on={o.enabled} disabled={!canEdit} onChange={(v) => set({ enabled: v })} />
      </Row>
      <Row title="Sound" htmlFor="rd-sound" desc="Plays as each redemption shows">
        <MediaPick what="sound" id="rd-sound" value={o.sound ?? undefined} files={media} volume={o.volume} disabled={!canEdit}
          onPick={(v) => set({ sound: v ?? null })} onUpload={upload}
          onDelete={async (id) => { if ((await remove(id)) && o.sound === id) set({ sound: null }); }} />
      </Row>
      {o.sound && (
        <Row title="Sound volume">
          <Range label="Redeem sound volume" value={o.volume} disabled={!canEdit} onChange={(v) => set({ volume: v }, false)} />
        </Row>
      )}
      <Row title="Time on screen" desc="For a redemption with no message">
        <span className="ta-range rd-range">
          <input type="range" min={3} max={15} step={1} value={secs} disabled={!canEdit} aria-label="Time on screen"
            onChange={(e) => set({ durationMs: Number(e.target.value) * 1000 }, false)} />
          <span className="ta-value">{secs} s</span>
        </span>
      </Row>
      <Row title="Show what it cost">
        <Switch label="Show what it cost" on={o.showCost} disabled={!canEdit} onChange={(v) => set({ showCost: v })} />
      </Row>
      <Row title="Colour" desc="The icon tile and the words as they are read">
        <ColorPick label="Redeems colour" value={o.accent} disabled={!canEdit} onChange={(c) => set({ accent: c.toLowerCase() })} />
      </Row>
    </Sect>
  );
}
