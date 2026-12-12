// Discord: Moomu posts to the streamer's Discord when they go live on any
// platform, turns that post grey with how long the stream ran when it ends,
// and follows it with a recap. The page's settings sit beside a preview of
// the post, which can be flipped through the stream's life: live, ended,
// recap. The server side is workers/edge/src/discord.rs and the post itself
// is built by crates/moomu-core/src/discord.rs, which this preview follows.

import { useEffect, useState } from 'react';
import { api, type DiscordPlatform, type DiscordSettings, type DiscordView } from './api';
import { useChannel } from './channel';
import { Select } from './dropdown';
import { PageHead } from './pages';
import { ArmedButton, Avatar, errorText, Gate, Icon, SaveState, Sect, Seg, Skel, Switch, timeOf, useAutosave, useToast } from './ui';
import './discord.css';

const PLATFORMS: { id: DiscordPlatform; label: string }[] = [
  { id: 'twitch', label: 'Twitch' }, { id: 'kick', label: 'Kick' }, { id: 'youtube', label: 'YouTube' },
];
const PLACEHOLDERS = ['{name}', '{title}', '{category}', '{platforms}', '{link}'];
const ENDED_PLACEHOLDERS = [...PLACEHOLDERS, '{duration}'];

function Placeholders({ list }: { list: string[] }) {
  return <p className="field-hint">You can use {list.map((p, i) => <span key={p}><code>{p}</code>{i < list.length - 2 ? ', ' : i === list.length - 2 ? (list.length > 2 ? ', and ' : ' and ') : ''}</span>)}.</p>;
}

/** What the go-live post opens with, as Discord shows it. */
function pingOf(view: DiscordView, s: DiscordSettings) {
  if (s.mention === 'here' || s.mention === 'everyone') return `@${s.mention}`;
  if (s.mention === 'role' && s.mentionRole) return '@' + (view.roles.find((r) => r.id === s.mentionRole)?.name ?? 'role');
  if (s.mention === 'custom') {
    return s.mentionCustom.trim()
      .replace(/<@&(\d+)>/g, (_, id: string) => '@' + (view.roles.find((r) => r.id === id)?.name ?? 'role'))
      .replace(/<@!?(\d+)>/g, '@someone');
  }
  return '';
}
/** What the preview shows for the parts only a real stream knows. */
const EXAMPLE = { title: 'Your stream title', category: 'Just Chatting', minutes: 134 };

type Stage = 'live' | 'ended' | 'recap';

export function DiscordPage() {
  const ch = useChannel();
  const toast = useToast();
  const [view, setView] = useState<DiscordView | null>(null);
  const [failed, setFailed] = useState(false);
  const s = useAutosave<DiscordSettings>((v) => api.saveDiscord(ch.key, v).then((r) => { setView(r); return r.settings; }));

  useEffect(() => {
    setFailed(false);
    api.discord(ch.key).then((v) => { setView(v); s.reset(v.settings); }).catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key]);

  // Back from Discord's own page.
  useEffect(() => {
    const u = new URL(location.href);
    const r = u.searchParams.get('discord');
    if (!r) return;
    if (r === 'connected') toast('Discord connected');
    else if (r === 'expired') toast('That Discord sign in took too long. Try again.', true);
    else if (r !== 'cancelled') toast('Discord did not connect. Try again.', true);
    u.searchParams.delete('discord');
    history.replaceState(null, '', u.pathname + u.search);
  }, [toast]);

  const settings = s.value;
  return (
    <div className="page discord-page">
      <PageHead title="Discord" desc="A post in your server when you go live on Twitch, Kick or YouTube, and a recap when you finish.">
        {view?.connected && <SaveState saving={s.saving} savedAt={s.savedAt} canUndo={s.canUndo} onUndo={s.undo} />}
      </PageHead>
      {failed && !view && <div className="notice danger" role="alert">Could not load your Discord settings. Refresh to try again.</div>}
      {!view || !settings ? (
        <div className="dc-layout"><div className="stack"><Skel w="100%" h={120} /><Skel w="100%" h={240} /></div><Skel w="100%" h={320} /></div>
      ) : (
        <div className="dc-layout">
          <div className="stack">
            <Connection view={view} onView={setView} />
            <Gate on={ch.can.edit && view.connected} className="stack">
              <LivePost view={view} settings={settings} onChange={(v, now) => s.set(v, now)} />
              <Ended view={view} settings={settings} onChange={(v, now) => s.set(v, now)} />
              <Recap view={view} settings={settings} onChange={(v, now) => s.set(v, now)} />
            </Gate>
          </div>
          <Preview view={view} settings={settings} />
        </div>
      )}
    </div>
  );
}

function Connection({ view, onView }: { view: DiscordView; onView(v: DiscordView): void }) {
  const ch = useChannel();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [pasting, setPasting] = useState(!view.ready);
  const [link, setLink] = useState('');

  const run = async (p: Promise<DiscordView>, done?: string) => {
    setBusy(true);
    try { onView(await p); if (done) toast(done); } catch (x) { toast(errorText(x), true); } finally { setBusy(false); }
  };
  const connect = async () => {
    setBusy(true);
    try { location.href = (await api.discordConnect(ch.key)).url; } catch (x) { toast(errorText(x), true); setBusy(false); }
  };

  if (view.connected) {
    const last = view.last;
    return (
      <Sect title="Where Moomu posts" foot={last ? `Last ${last.kind === 'recap' ? 'recap' : last.kind === 'test' ? 'test post' : 'go-live post'} at ${timeOf(last.at)}.` : undefined}>
        <div className="gr dc-where">
          <span className="dc-mark" aria-hidden="true"><Icon id="discord" /></span>
          <div className="gr-main">
            <div className="t1">{view.name ? `Posting as ${view.name}` : 'Discord is connected'}</div>
            <div className="t2">{view.channelUrl ? <a href={view.channelUrl} target="_blank" rel="noreferrer">Open the channel in Discord</a> : 'Posts go to the channel you picked.'}</div>
          </div>
          <div className="gr-ctl">
            {ch.can.edit && <button className="btn sm" type="button" disabled={busy} onClick={() => void run(api.discordTest(ch.key), 'Test post sent')}>Send a test post</button>}
            {ch.can.own && <ArmedButton className="sm ghost" armedText="Press again to disconnect" disabled={busy} onConfirm={() => void run(api.discordDisconnect(ch.key), 'Discord disconnected')}>Disconnect</ArmedButton>}
          </div>
        </div>
        {view.error && <div className="gr"><div className="notice danger" role="alert"><span>{view.error}</span></div></div>}
      </Sect>
    );
  }

  if (!ch.can.own) {
    return <div className="notice"><span>{ch.name} can connect Discord on this page.</span></div>;
  }
  return (
    <section className="dc-connect" aria-labelledby="dc-connect-title">
      <span className="dc-mark lg" aria-hidden="true"><Icon id="discord" /></span>
      <h2 id="dc-connect-title">Connect your Discord</h2>
      <p>Pick a server and channel on Discord's own page. Moomu only gets to post in that one channel.</p>
      {view.ready && (
        <button className="btn primary" type="button" disabled={busy} onClick={() => void connect()}>
          <Icon id="discord" />{busy && !pasting ? 'Opening Discord' : 'Connect Discord'}
        </button>
      )}
      {view.ready && !pasting && (
        <button className="btn ghost sm" type="button" onClick={() => setPasting(true)}>Use a webhook link instead</button>
      )}
      {pasting && (
        <form className="dc-paste" onSubmit={(e) => { e.preventDefault(); void run(api.discordWebhook(ch.key, link.trim()), 'Discord connected'); }}>
          <label className="t1" htmlFor="dc-link">Webhook link</label>
          <div className="dc-paste-row">
            <input id="dc-link" className="input mono" type="url" inputMode="url" autoComplete="off" spellCheck={false} required
              placeholder="https://discord.com/api/webhooks/..." value={link} onChange={(e) => setLink(e.target.value)} />
            <button className="btn" type="submit" disabled={busy || !link.trim()}>Use this link</button>
          </div>
          <p className="field-hint">In Discord, open the channel's settings, then Integrations, Webhooks, New Webhook, and Copy Webhook URL.</p>
        </form>
      )}
    </section>
  );
}

type Change = (v: DiscordSettings, now?: boolean) => void;

/** A short line of the card's own words, empty meaning Moomu's. */
function TextField({ id, label, value, on, onChange, hint }: { id: string; label: string; value: string; on: boolean; onChange(v: string): void; hint?: string }) {
  return (
    <div className="dc-text">
      <label className="t1" htmlFor={id}>{label}</label>
      <input id={id} className="input" maxLength={100} disabled={!on} value={value} onChange={(e) => onChange(e.target.value)} />
      {hint && <p className="field-hint">{hint}</p>}
    </div>
  );
}

function LivePost({ view, settings, onChange }: { view: DiscordView; settings: DiscordSettings; onChange: Change }) {
  const on = settings.live;
  const toggle = (p: DiscordPlatform) => {
    const has = settings.platforms.includes(p);
    if (has && settings.platforms.length === 1) return;
    onChange({ ...settings, platforms: has ? settings.platforms.filter((x) => x !== p) : PLATFORMS.map((x) => x.id).filter((x) => x === p || settings.platforms.includes(x)) }, true);
  };
  const field = 'gr dc-field' + (on ? '' : ' dc-off');
  return (
    <Sect title="When you go live" action={<Switch label="Post when you go live" on={on} onChange={(v) => onChange({ ...settings, live: v }, true)} />}>
      <div className={field}>
        <label className="t1" htmlFor="dc-message">Message</label>
        <textarea id="dc-message" className="input" rows={2} maxLength={view.messageMax} disabled={!on}
          value={settings.message} onChange={(e) => onChange({ ...settings, message: e.target.value })} />
        <Placeholders list={PLACEHOLDERS} />
      </div>
      <div className={field}>
        <div className="t1">Ping</div>
        <Seg<DiscordSettings['mention']> small label="Who the post pings" disabled={!on} value={settings.mention}
          options={[{ id: 'none', label: 'Nobody' }, { id: 'here', label: '@here' }, { id: 'everyone', label: '@everyone' }, { id: 'role', label: 'A role' }, { id: 'custom', label: 'Custom' }]}
          onChange={(v) => onChange({ ...settings, mention: v, mentionRole: v === 'role' ? settings.mentionRole || view.roles[0]?.id || '' : settings.mentionRole }, v !== 'custom')} />
        {settings.mention === 'role' && <RolePicker view={view} settings={settings} onChange={onChange} />}
        {settings.mention === 'custom' && (
          <>
            <input className="input" aria-label="Custom ping" maxLength={200} disabled={!on} placeholder="@Stream pings"
              value={settings.mentionCustom} onChange={(e) => onChange({ ...settings, mentionCustom: e.target.value })} />
            <p className="field-hint">Type one or more: @here, @everyone, or a role by its name, like @Stream pings. For a person, use &lt;@their user ID&gt;.</p>
          </>
        )}
      </div>
      <div className={field}>
        <div className="t1">Headline</div>
        <Seg<DiscordSettings['headline']> small label="The post's headline" disabled={!on} value={settings.headline}
          options={[{ id: 'title', label: 'Stream title' }, { id: 'custom', label: 'Your own' }, { id: 'none', label: 'None' }]}
          onChange={(v) => onChange({ ...settings, headline: v }, v !== 'custom')} />
        {settings.headline === 'custom' && (
          <input className="input" aria-label="Headline text" maxLength={100} disabled={!on} placeholder="{name} is live"
            value={settings.headlineText} onChange={(e) => onChange({ ...settings, headlineText: e.target.value })} />
        )}
        <p className="field-hint">{settings.headline === 'title' ? 'Long titles are shortened to fit, at a word.' : settings.headline === 'custom' ? 'The same placeholders work here.' : 'The card starts with your name and category.'}</p>
      </div>
      <div className={field}>
        <div className="t1" id="dc-platforms">Announce going live on</div>
        <div className="dc-chips" role="group" aria-labelledby="dc-platforms">
          {PLATFORMS.map((p) => (
            <button key={p.id} type="button" className="chip" aria-pressed={settings.platforms.includes(p.id)} disabled={!on} onClick={() => toggle(p.id)}>
              <Icon id={p.id} />{p.label}
            </button>
          ))}
        </div>
        <p className="field-hint">Going live on a second platform during the same stream adds it to the post rather than posting again.</p>
      </div>
      <div className={field + ' dc-texts'}>
        <TextField id="dc-watch" label="Links label" value={settings.watchLabel} on={on} onChange={(v) => onChange({ ...settings, watchLabel: v })} />
        <TextField id="dc-live-foot" label="Footer" value={settings.liveFooter} on={on} onChange={(v) => onChange({ ...settings, liveFooter: v })} />
      </div>
    </Sect>
  );
}

function RolePicker({ view, settings, onChange }: { view: DiscordView; settings: DiscordSettings; onChange: Change }) {
  if (view.roles.length > 0) {
    return (
      <Select<string> label="Role to ping" value={settings.mentionRole} disabled={!settings.live} placeholder="Pick a role"
        options={view.roles.map((r) => ({ value: r.id, label: r.name }))}
        onChange={(v) => onChange({ ...settings, mentionRole: v }, true)} />
    );
  }
  return (
    <>
      <label className="t1" htmlFor="dc-role">Role ID</label>
      <input id="dc-role" className="input" inputMode="numeric" disabled={!settings.live} value={settings.mentionRole}
        onChange={(e) => onChange({ ...settings, mentionRole: e.target.value.replace(/\D/g, '') })} />
      <p className="field-hint">
        {view.addBotUrl
          ? <><a href={view.addBotUrl} target="_blank" rel="noreferrer">Add Moomu to your server</a> to pick from your roles, or paste a role ID. </>
          : null}
        In Discord, turn on Developer Mode in Advanced settings, then right-click the role and choose Copy Role ID.
      </p>
    </>
  );
}

function Ended({ view, settings, onChange }: { view: DiscordView; settings: DiscordSettings; onChange: Change }) {
  const on = settings.ended && settings.live;
  const field = 'gr dc-field' + (on ? '' : ' dc-off');
  return (
    <Sect title="When the stream ends" action={<Switch label="Update the post when the stream ends" on={settings.ended} disabled={!settings.live} onChange={(v) => onChange({ ...settings, ended: v }, true)} />}
      foot="The go-live post turns grey five minutes after the stream ends, so a dropped connection is not an end. Off leaves the post as it was.">
      <div className={field}>
        <label className="t1" htmlFor="dc-ended">Message</label>
        <textarea id="dc-ended" className="input" rows={2} maxLength={view.messageMax} disabled={!on}
          value={settings.endedMessage} onChange={(e) => onChange({ ...settings, endedMessage: e.target.value })} />
        <Placeholders list={ENDED_PLACEHOLDERS} />
      </div>
      <div className={field + ' dc-texts'}>
        <TextField id="dc-ended-desc" label="Card text" value={settings.endedDescription} on={on} onChange={(v) => onChange({ ...settings, endedDescription: v })} />
        <TextField id="dc-ended-foot" label="Footer" value={settings.endedFooter} on={on} onChange={(v) => onChange({ ...settings, endedFooter: v })} />
      </div>
    </Sect>
  );
}

function Recap({ view, settings, onChange }: { view: DiscordView; settings: DiscordSettings; onChange: Change }) {
  const on = settings.recap;
  const field = 'gr dc-field' + (on ? '' : ' dc-off');
  return (
    <Sect title="Recap" action={<Switch label="Post a recap" on={on} onChange={(v) => onChange({ ...settings, recap: v }, true)} />}
      foot="A new post with your numbers and who to thank, five minutes after the stream ends.">
      <div className={field}>
        <label className="t1" htmlFor="dc-recap">Message</label>
        <textarea id="dc-recap" className="input" rows={2} maxLength={view.messageMax} disabled={!on}
          value={settings.recapMessage} onChange={(e) => onChange({ ...settings, recapMessage: e.target.value })} />
        <Placeholders list={ENDED_PLACEHOLDERS} />
      </div>
      <div className={field + ' dc-texts'}>
        <TextField id="dc-recap-title" label="Title" value={settings.recapTitle} on={on} onChange={(v) => onChange({ ...settings, recapTitle: v })} />
        <TextField id="dc-thanks" label="Thanks label" value={settings.thanksLabel} on={on} onChange={(v) => onChange({ ...settings, thanksLabel: v })} />
      </div>
      <div className={field}>
        <div className="t1">Skip the recap for streams under</div>
        <Seg<number> small label="Shortest stream that gets a recap" disabled={!on} value={settings.recapMinMinutes}
          options={[{ id: 0, label: 'No limit' }, { id: 10, label: '10 min' }, { id: 30, label: '30 min' }, { id: 60, label: '1 hour' }]}
          onChange={(v) => onChange({ ...settings, recapMinMinutes: v }, true)} />
      </div>
    </Sect>
  );
}

/** "Twitch", "Twitch and Kick", "Twitch, Kick, and YouTube", as moomu_core::discord::platform_list. */
function listOf(names: string[]) {
  if (names.length < 3) return names.join(' and ');
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

/** The same filling as moomu_core::discord::fill. */
function fill(template: string, name: string, platforms: string[], duration = '') {
  return template
    .replaceAll('{name}', name).replaceAll('{title}', EXAMPLE.title).replaceAll('{category}', EXAMPLE.category)
    .replaceAll('{platforms}', listOf(platforms)).replaceAll('{link}', 'twitch.tv/…').replaceAll('{duration}', duration)
    .split(/\s+/).filter(Boolean).join(' ');
}

/** The card's headline, as moomu_core::discord::headline. */
function headlineOf(s: DiscordSettings, name: string, platforms: string[]) {
  if (s.headline === 'none') return '';
  if (s.headline === 'custom' && s.headlineText.trim()) return fill(s.headlineText, name, platforms);
  return EXAMPLE.title;
}

function Preview({ view, settings }: { view: DiscordView; settings: DiscordSettings }) {
  const ch = useChannel();
  const [stage, setStage] = useState<Stage>('live');
  const names = PLATFORMS.filter((p) => settings.platforms.includes(p.id));
  const labels = names.map((p) => p.label);
  const mention = pingOf(view, settings);
  const poster = view.name || 'Moomu';
  const time = timeOf(Date.now());
  // With the ended update off, the go-live post stays as it was.
  const ended = stage === 'ended' && settings.ended;
  const headline = headlineOf(settings, ch.name, labels);
  const took = '2h 14m';

  return (
    <aside className="dc-preview" aria-label="Preview of the Discord post">
      <div className="dc-preview-head">
        <span className="dc-label">Preview</span>
        <Seg<Stage> small label="Show the post" value={stage}
          options={[{ id: 'live', label: 'Live' }, { id: 'ended', label: 'Ended' }, { id: 'recap', label: 'Recap' }]} onChange={setStage} />
      </div>
      {(stage === 'recap' ? !settings.recap : !settings.live) ? (
        <p className="dc-none">{stage === 'recap' ? 'Recaps are off, so nothing is posted after the stream.' : 'Go-live posts are off, so nothing is posted when you go live.'}</p>
      ) : (
      <div className="dc-msg">
        <img className="dc-bot" src="/moomubot.png" alt="" width={40} height={40} />
        <div className="dc-body">
          <div className="dc-who"><b>{poster}</b><span className="dc-app">App</span><span className="dc-time">Today at {time}</span></div>
          {stage === 'recap' ? (
            <>
            {settings.recapMessage && <p className="dc-content">{fill(settings.recapMessage, ch.name, labels, took)}</p>}
            <div className="dc-embed">
              <div className="dc-author"><Avatar name={ch.name} url={ch.avatar} /><span>{ch.name}</span></div>
              <div className="dc-title">{settings.recapTitle || 'Stream recap'}</div>
              <p className="dc-desc">{took} on {listOf(labels) || 'Twitch'} · {EXAMPLE.category}</p>
              <div className="dc-fields">
                {[['Peak viewers', '128'], ['New followers', '24'], ['New subs', '6'], ['Chat messages', '1,912'], ['Chatters', '87'], ['Raids', '1 (32 raiders)']].map(([k, v]) => (
                  <div key={k}><span className="dc-k">{k}</span><span className="dc-v">{v}</span></div>
                ))}
              </div>
              <div className="dc-k">{settings.thanksLabel || 'Thanks to'}</div>
              <p className="dc-v">Most chat: <b>a regular</b> (214 messages)</p>
              <p className="dc-foot">{headline ? `${headline} · ` : ''}Today at {time}</p>
            </div>
            </>
          ) : (
            <>
              {ended
                ? settings.endedMessage && <p className="dc-content">{fill(settings.endedMessage, ch.name, labels, took)}</p>
                : <p className="dc-content">{mention && <span className="dc-ping">{mention}</span>}{fill(settings.message, ch.name, labels)}</p>}
              <div className={'dc-embed' + (ended ? ' ended' : '')}>
                <div className="dc-author"><Avatar name={ch.name} url={ch.avatar} /><span>{ch.name}</span></div>
                {headline && <div className={'dc-title' + (ended ? '' : ' link')}>{headline}</div>}
                {ended
                  ? <p className="dc-desc">{fill(settings.endedDescription || 'Streamed for {duration} on {platforms}', ch.name, labels.length ? labels : ['Twitch'], took)}</p>
                  : <>
                    <p className="dc-desc">{EXAMPLE.category}</p>
                    <span className="dc-k">{settings.watchLabel || 'Watch on'}</span>
                    <p className="dc-v">{names.map((p, i) => <span key={p.id}>{i > 0 && '  ·  '}<span className="dc-a">{p.label}</span></span>)}</p>
                  </>}
                <p className="dc-foot">{ended ? settings.endedFooter || 'Stream ended' : settings.liveFooter || 'Live now'} · Today at {time}</p>
              </div>
            </>
          )}
        </div>
      </div>
      )}
      <p className="field-hint">{stage === 'ended' && !settings.ended && settings.live ? 'The ended update is off, so the go-live post stays like this. ' : ''}Your title and numbers fill in from the real stream.</p>
    </aside>
  );
}
