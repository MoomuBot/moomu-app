import {OwnerTips} from '../tips/Tips';
import { RequestSave } from './requestDraft';
import { useUnsavedChanges } from '../unsaved';
import { StatefulButton, type ButtonState } from '@/components/motion/button/stateful';
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Headphones, Radio, RefreshCw } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { A, go, useQuery } from '@/app/router';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { BrowserLink, Choice, Setting, Settings, Slide, ToggleSetting, useView } from '../kit';
import { Loading, Page, Section } from '../page';
import { ChipList } from './Moderation';
import './speech.css';

const tabs = [
  { id: 'playback', label: 'Playback' },
  { id: 'sources', label: 'Sources' },
  { id: 'tips', label: 'Tips' },
  { id: 'filters', label: 'Filters' },
] as const;

const events = [
  ['subscriptions', 'Subscriptions and memberships', 'New subscriptions, renewals and member milestones'],
  ['giftSubs', 'Gift subscriptions and memberships', 'One announcement per gift batch'],
  ['kicks', 'Kick gifts', 'Messages sent with Kicks'],
  ['bits', 'Twitch Bits', 'Cheer messages'],
  ['charity', 'Twitch charity donations', 'Messages on charity campaigns'],
  ['youtubeSupers', 'YouTube Supers', 'Super Chats and Super Stickers'],
  ['youtubeGifts', 'YouTube gifts', 'Gifts purchased with Jewels'],
] as const;

interface TtsRules extends Record<typeof events[number][0], boolean> {
  separate: boolean;
  maxChars: number;
  readName: boolean;
  volume: number;
  delayMs: number;
  alertSound: boolean;
  words: string[];
  wordMode: 'remove' | 'skip';
}
interface SpeechView {
  settings: TtsRules & { guard: boolean };
  ready: boolean;
  connected: number;
  alertOverlays: number;
  redeemOverlays: number;
  paused: boolean;
  muted: boolean;
  rewardsEnabled: boolean;
  rewardSound: boolean;
  rewardEnabled: boolean;
  storeEnabled: boolean;
  tipsEnabled: boolean;
}
interface Controls {
  view: SpeechView;
  disabled: boolean;
  change: (patch: Partial<TtsRules>) => void;
}

export function Speech() {
  const { can } = useChannel();
  const requested = useQuery().get('tab');
  const tab = requested==='tips' && !can.own ? 'playback' : tabs.find(t => t.id === requested)?.id ?? 'playback';
  const { api, view, set, reload, error } = useView<SpeechView>('speech', 15_000);
  type Settings = SpeechView['settings'];
  const [changes, edit] = useState<Partial<Settings>>({});
  const [state, setState] = useState<ButtonState>('idle');
  const saving = state === 'loading';
  const [problem, setProblem] = useState('');
  const dirty = !!view && (Object.keys(changes) as (keyof Settings)[]).some(key =>
    JSON.stringify(changes[key]) !== JSON.stringify(view.settings[key]));
  useUnsavedChanges(dirty || saving);

  function update(patch: Partial<Settings>) {
    if (!view || !can.edit || ('guard' in patch && !can.own)) return;
    setProblem('');
    if (!saving) setState('idle');
    edit(previous => {
      const next = { ...previous, ...patch };
      // An edit back to the original value during a save is still a new edit.
      if (!saving) for (const key of Object.keys(patch) as (keyof Settings)[]) {
        if (JSON.stringify(next[key]) === JSON.stringify(view.settings[key])) delete next[key];
      }
      return next;
    });
  }

  async function save() {
    if (!view || !can.edit || saving || !dirty) return;
    const { guard, ...patch } = changes;
    const { guard: currentGuard, ...rules } = view.settings;
    // Playback and the owner-only filter are separate operations. Acknowledge
    // only the fields actually sent, preserving edits made during each request.
    function acknowledge(sent: Partial<Settings>) {
      edit(previous => {
        const next = { ...previous };
        for (const key of Object.keys(sent) as (keyof Settings)[]) {
          if (previous[key] === sent[key]) delete next[key];
        }
        return next;
      });
    }
    setState('loading');
    setProblem('');
    try {
      if (Object.keys(patch).length) {
        set(await api.post<SpeechView>('speech', { ...rules, ...patch }));
        acknowledge(patch);
      }
      if (guard !== undefined && can.own) {
        if (guard !== currentGuard) {
          const saved = await api.post<{ guard: boolean }>('speech/guard', { guard });
          set(current => current && { ...current, settings: { ...current.settings, guard: saved.guard } });
        }
        acknowledge({ guard });
      }
      setState('success');
    } catch (e) {
      setProblem((e as Error).message);
      setState('error');
    }
  }

  return (
    <Page title="Text to speech">
      <Tabs value={tab} variant="underline" className="page-tabs"
        onValueChange={id => go(id === 'playback' ? '/app/tts' : '/app/tts?tab=' + id, { replace: true })}>
        <TabsList aria-label="Text to speech">
          {tabs.filter(t=>can.own || t.id!=="tips").map(t => <TabsTrigger key={t.id} value={t.id}>{t.label}</TabsTrigger>)}
        </TabsList>
      </Tabs>
      {can.own && <TipSpeech active={tab==="tips"} />}
      {tab!=="tips" && <Loading data={view} error={error} retry={reload}>
        {data => {
          const current = { ...data, settings: { ...data.settings, ...changes } };
          const controls = { view: current, disabled: !can.edit, change: update };
          return <div className="tts-panel">
            {problem && <Notice tone="error">Some TTS settings couldn’t be saved. {problem}</Notice>}
            {error && <Notice tone="error">Couldn’t refresh TTS settings. <Button variant="plain" className="underline" onClick={reload}>Try again</Button></Notice>}
            {!data.ready && <Notice>TTS is temporarily unavailable. Alerts can still appear without speech.</Notice>}
            {tab === 'filters'
              ? <Filters {...controls} setGuard={guard => update({ guard })} />
              : tab === 'sources' ? <Sources {...controls} />
                : <Playback {...controls} previewLocked={dirty || saving} reload={reload} />}
          </div>;
        }}
      </Loading>}
      {tab!=="tips" && can.edit && view && <RequestSave dirty={dirty} state={state} save={save}
        discard={() => { edit({}); setProblem(''); setState('idle'); }} />}
    </Page>
  );
}

function Playback({ view, disabled, change, reload, previewLocked }: Controls & { previewLocked: boolean; reload: () => Promise<void> }) {
  const { can } = useChannel();
  const [refreshing, setRefreshing] = useState(false);
  const t = view.settings;
  const status = (count: number) => !count ? 'Disconnected' : count === 1 ? 'Connected' : count + ' connections';
  return <>
    {can.edit && <Preview view={view} disabled={disabled || previewLocked} />}
    <Section title="Stream audio" actions={
      <StatefulButton state={refreshing ? 'loading' : 'idle'} loadingText="Checking…" className="min-w-40" size="sm" variant="secondary" disabled={refreshing} onClick={async () => {
        setRefreshing(true);
        try { await reload(); } finally { setRefreshing(false); }
      }}><RefreshCw className="size-4" aria-hidden />{'Check connection'}</StatefulButton>
    }>
      <Settings>
        <ToggleSetting title="Use a separate TTS source" on={t.separate} disabled={disabled} onChange={separate => change({ separate })}
          desc={t.separate
            ? 'All speech goes to one mixer track. Keep your overlays for visuals and sound effects.'
            : 'Your alert overlay reads tips and events. The rewards overlay reads redemptions and !tts messages. Add the audio source below before switching.'} />
      </Settings>
      <div className="tts-routes">
        {t.separate ? <span>Audio-only source <strong>{status(view.connected)}</strong></span> : <>
          <A href="/app/alerts">Alerts <strong>{status(view.alertOverlays)}</strong><ChevronRight aria-hidden /></A>
          <A href="/app/redeems?tab=overlay">Rewards <strong>{view.rewardsEnabled ? status(view.redeemOverlays) : 'Off'}</strong><ChevronRight aria-hidden /></A>
          {view.connected > 0 && <span>Audio-only source <strong>Connected, on standby</strong></span>}
        </>}
      </div>
      {t.separate && !view.connected && <Notice>Speech stays silent until the audio source connects. Turn off separate TTS to use your overlays again.</Notice>}
      {t.separate && view.connected > 1 && <Notice>Check for duplicate sources. Use the same source across scenes.</Notice>}
      <BrowserLink widget="speech" title="Add the TTS source to OBS or Meld Studio" open={t.separate && !view.connected}
        key={String(t.separate)}
        steps={<li>{t.separate ? 'Check the mixer with “Play on stream” before going live.' : 'Turn on “Use a separate TTS source” when the source is ready.'}</li>} />
    </Section>
    <Section title="Alerts and rewards" lead={can.own ? <>Tips have their own <A className="tts-link" href="/app/tts?tab=tips">script, timing and volume</A>.</> : undefined}>
      <Settings>
        <Setting title="Speech volume">
          <Slide label="Speech volume" value={t.volume} min={0} max={100} step={5} unit="%" disabled={disabled} onCommit={volume => change({ volume })} />
        </Setting>
        <ToggleSetting title="Read viewer names" desc={t.readName ? '“Sam says, thanks for the stream.”' : '“Thanks for the stream.”'}
          on={t.readName} disabled={disabled} onChange={readName => change({ readName })} />
        <Setting title="Message length" desc="Stop at the last whole word within this many characters.">
          <Slide label="Maximum message characters" value={t.maxChars} min={20} max={300} step={10} disabled={disabled} onCommit={maxChars => change({ maxChars })} />
        </Setting>
        <ToggleSetting title="Play the reward sound before speech" on={t.alertSound} disabled={disabled} onChange={alertSound => change({ alertSound })}
          desc={!view.rewardSound ? <>Choose a sound in the <A className="tts-link" href="/app/redeems?tab=overlay">rewards overlay</A> to hear it.</> : undefined} />
        {((view.rewardSound && t.alertSound) || events.some(([key]) => t[key])) &&
          <Setting title="Delay after sound">
            <Slide label="Delay after sound" value={t.delayMs / 1000} min={0} max={10} step={0.5} unit=" s" disabled={disabled} onCommit={n => change({ delayMs: Math.round(n * 1000) })} />
          </Setting>}
      </Settings>
    </Section>
  </>;
}

function Sources({ view, disabled, change }: Controls) {
  const { can } = useChannel();
  const destinations = [
    ...(can.own ? [{ label: 'Tips', href: '/app/tts?tab=tips', detail: 'Set a minimum amount and choose what gets read.', enabled: view.tipsEnabled }] : []),
    { label: 'Platform rewards', href: '/app/redeems', detail: 'Set the price in Kick or Twitch channel points.', enabled: view.rewardEnabled },
    { label: 'Loyalty store · !tts', href: '/app/points?tab=rewards', detail: 'Let viewers spend Moomu points on a spoken message in any connected chat.', enabled: view.storeEnabled },
  ];
  return <>
    <Section title={can.own ? 'Tips and rewards' : 'Rewards'} lead="Open a source to change its rules.">
      <div className="tts-destinations">
        {destinations.map(d =>
          <A key={d.href} href={d.href}>
            <span><strong>{d.label}</strong><small>{d.detail}</small></span>
            <span>{d.enabled ? 'Enabled' : 'Set up'}</span><ChevronRight aria-hidden />
          </A>)}
      </div>
      {!view.settings.separate && !view.rewardsEnabled && <Notice>Turn on <A className="tts-link" href="/app/redeems?tab=overlay">Show on stream</A> for rewards or <A className="tts-link" href="/app/tts">use a separate TTS source</A>.</Notice>}
    </Section>
    <Section title="Stream alerts" lead="Read the viewer’s message, or announce the event when there’s no message. Your alert minimums still apply."
      actions={<A className="tts-link text-sm" href="/app/alerts">Manage alerts</A>}>
      <Settings>
        {events.map(([key, title, desc]) =>
          <ToggleSetting key={key} title={title} desc={desc} on={view.settings[key]} disabled={disabled} onChange={on => change({ [key]: on })} />)}
      </Settings>
    </Section>
  </>;
}

function Filters({ view: { settings: t }, disabled, change, setGuard }: Controls & { setGuard: (guard: boolean) => void }) {
  const { can } = useChannel();
  return <>
    <Section title="Slur protection" lead="Moomu always blocks explicit severe slurs in names and messages across all TTS, including tips, alerts, rewards, !tts and previews.">
      <Settings>
        <ToggleSetting title="Block disguised slurs" on={t.guard ?? true} disabled={disabled || !can.own} onChange={setGuard}
          desc="Catch coded spellings and sound-alikes of those same slurs. Some real names can match. This filter leaves general profanity and slogans alone." />
      </Settings>
      {!can.own && <p className="text-sm text-muted-foreground">Only the channel owner can change slur protection.</p>}
    </Section>
    <Section title="Extra words for alerts and rewards" lead={<>Partial matches count. Messages containing <A className="tts-link" href="/app/moderation?tab=lists">banned chat words</A> are skipped.
      {can.own && <> Tips have a <A className="tts-link" href="/app/tts?tab=tips">separate list</A>.</>}</>}>
      <ChipList label="Filtered words" hint={t.words.length + ' of 200'} items={t.words} max={200} disabled={disabled}
        placeholder="Add a word, then press Enter" onChange={words => change({ words })}
        clean={raw => {
          const value = raw.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
          if (Array.from(value).length > 40) return { error: 'Use up to 40 characters per word.' };
          return value ? { value } : { error: 'Letters and numbers only.' };
        }} />
      <Setting title="When a listed word matches">
        <Choice<'remove' | 'skip'> label="When a listed word matches" value={t.wordMode} disabled={disabled} onChange={wordMode => change({ wordMode })}
          options={[{ value: 'remove', label: 'Omit matching words' }, { value: 'skip', label: 'Skip the message' }]} />
      </Setting>
    </Section>
  </>;
}

function Preview({ view, disabled }: Pick<Controls, 'view' | 'disabled'>) {
  const { api } = useChannel();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<'preview' | 'stream'>();
  const [confirm, setConfirm] = useState(false);
  const [result, setResult] = useState<{ note: string; text?: string; error?: boolean }>();
  const player = useRef<HTMLAudioElement>(null);
  const t = view.settings;
  const blocked = !view.ready || disabled || !!busy || !message.trim();
  const previewRules = JSON.stringify([t.guard, t.words, t.wordMode, t.maxChars, t.readName, t.separate, t.volume]);
  const generation = useRef(0);
  const reason = view.paused || view.muted
    ? <>Alerts are {view.paused ? 'paused' : 'muted'}. <A className="tts-link" href="/app/alerts">Manage playback</A></>
    : !t.separate && !view.rewardsEnabled ? <>Turn on <A className="tts-link" href="/app/redeems?tab=overlay">Show on stream</A> or use a separate TTS source.</>
    : !t.volume ? 'Raise the speech volume to play on stream.'
    : t.separate ? !view.connected && 'Connect the separate TTS source to play on stream.'
    : !view.redeemOverlays && <>Connect the <A className="tts-link" href="/app/redeems?tab=overlay">rewards overlay</A> to play on stream.</>;

  // Browser audio uses a short-lived blob. A response that arrives after the
  // creator leaves the tab must never start playing on the next page.
  function clear(audio: HTMLAudioElement | null) {
    if (!audio?.hasAttribute('src')) return;
    audio.pause();
    URL.revokeObjectURL(audio.src);
    audio.removeAttribute('src');
    audio.hidden = true;
    audio.load();
  }
  useEffect(() => {
    const audio = player.current;
    setConfirm(false);
    setResult(undefined);
    return () => {
      generation.current++;
      clear(audio);
    };
  }, [previewRules]);

  async function play(where: 'preview' | 'stream') {
    if (blocked || (where === 'stream' && (reason || !confirm))) return;
    setBusy(where);
    setResult(undefined);
    setConfirm(false);
    clear(player.current);
    const request = generation.current;
    try {
      if (where === 'stream') {
        const live = await api.post<{ text: string; overlays: number; muted: boolean }>('redeems/test', { message: message.trim() });
        setResult(live.muted || !live.overlays
          ? { error: true, note: 'The stream output changed. Check the connection and mixer.' }
          : { text: live.text, note: 'Sent to the stream queue.' });
        return;
      }

      const local = await api.post<{ text: string; audio: string }>('speech/preview', { message: message.trim() });
      const audio = player.current;
      if (!audio || request !== generation.current) return;
      const bytes = Uint8Array.from(atob(local.audio), c => c.charCodeAt(0));
      audio.src = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
      audio.volume = (t.volume || 40) / 100;
      audio.hidden = false;
      if (!t.volume) {
        setResult({ text: local.text, note: 'Stream volume is zero. Press play to listen here at 40%.' });
        return;
      }
      setResult({ text: local.text, note: 'Browser preview' });
      try { await audio.play(); }
      catch {
        if (request === generation.current) setResult({ text: local.text, note: 'Press play in the audio player to listen.' });
      }
    } catch (e) {
      setResult({ error: true, note: (e as Error).message });
    } finally {
      setBusy(undefined);
    }
  }

  return <section className="tts-preview" aria-labelledby="tts-preview-title">
    <h2 id="tts-preview-title">Preview a message</h2>
    <p>Save changes before previewing. If you’re live, check whether your stream captures desktop audio.</p>
    <div className="tts-input">
      <textarea aria-label="Message to preview" rows={3} maxLength={1000} value={message} disabled={!!busy}
        placeholder="Type a message to hear how it sounds…" onChange={e => {
          clear(player.current);
          setMessage(e.target.value);
          setConfirm(false);
          setResult(undefined);
        }} />
      <div className="tts-buttons">
        <StatefulButton state={busy === 'preview' ? 'loading' : 'idle'} loadingText="Preparing…" className="min-w-36" disabled={blocked} onClick={() => void play('preview')}>
          <Headphones className="size-4" aria-hidden />{'Preview here'}
        </StatefulButton>
        <StatefulButton state={busy === 'stream' ? 'loading' : 'idle'} loadingText="Sending…" className="min-w-40" variant="secondary" disabled={blocked || !!reason} aria-expanded={confirm && !reason}
          onClick={() => { player.current?.pause(); setConfirm(!confirm); }}>
          <Radio className="size-4" aria-hidden />{'Play on stream'}
        </StatefulButton>
      </div>
    </div>
    {reason && <p>{reason}</p>}
    {confirm && !reason && <div className="tts-send">
      <p>Anyone watching can hear this message.{view.rewardsEnabled && ' It can also appear on the rewards overlay.'}</p>
      <Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
      <Button disabled={blocked} onClick={() => void play('stream')}>Send to stream</Button>
    </div>}
    <div role="status">
      {result && <p className={result.error ? 'text-danger' : undefined}>{result.note}{result.text && <> <strong>“{result.text}”</strong></>}</p>}
    </div>
    <audio ref={player} controls hidden aria-label="Browser preview" />
  </section>;
}

function TipSpeech({active}:{active:boolean}) {
  const [opened,show]=useState(active);
  useEffect(()=>{if(active)show(true)},[active]);
  return opened || active ? <div hidden={!active}><OwnerTips speech /></div> : null;
}
