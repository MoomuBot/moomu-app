// Discord: Moomu posts to the streamer's Discord when they go live on any
// platform, turns that post grey with how long the stream ran when it ends,
// and follows it with a recap. The page's settings sit beside a preview of
// the post, which can be flipped through the stream's life: live, ended,
// recap. The server side is workers/edge/src/discord.rs and the post itself
// is built by crates/moomu-core/src/discord.rs, which this preview follows.

import { useEffect, useState } from 'react';
import { api, type DiscordPlatform, type DiscordSettings, type DiscordView } from './api';
import { useChannel } from './channel';
import { PageHead } from './pages';
import { ArmedButton, Avatar, errorText, Gate, Icon, SaveState, Sect, Seg, Skel, Switch, timeOf, useAutosave, useToast } from './ui';
import './discord.css';

const PLATFORMS: { id: DiscordPlatform; label: string }[] = [
  { id: 'twitch', label: 'Twitch' }, { id: 'kick', label: 'Kick' }, { id: 'youtube', label: 'YouTube' },
];
const PLACEHOLDERS = ['{name}', '{title}', '{category}', '{platforms}', '{link}'];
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
              <Recap settings={settings} onChange={(v) => s.set(v, true)} />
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

function LivePost({ view, settings, onChange }: { view: DiscordView; settings: DiscordSettings; onChange(v: DiscordSettings, now?: boolean): void }) {
  const toggle = (p: DiscordPlatform) => {
    const on = settings.platforms.includes(p);
    if (on && settings.platforms.length === 1) return;
    onChange({ ...settings, platforms: on ? settings.platforms.filter((x) => x !== p) : PLATFORMS.map((x) => x.id).filter((x) => x === p || settings.platforms.includes(x)) }, true);
  };
  return (
    <Sect title="When you go live" action={<Switch label="Post when you go live" on={settings.live} onChange={(v) => onChange({ ...settings, live: v }, true)} />}>
      <div className={'gr dc-field' + (settings.live ? '' : ' dc-off')}>
        <label className="t1" htmlFor="dc-message">Message</label>
        <textarea id="dc-message" className="input" rows={2} maxLength={view.messageMax} disabled={!settings.live}
          value={settings.message} onChange={(e) => onChange({ ...settings, message: e.target.value })} />
        <p className="field-hint">You can use {PLACEHOLDERS.map((p, i) => <span key={p}><code>{p}</code>{i < PLACEHOLDERS.length - 2 ? ', ' : i === PLACEHOLDERS.length - 2 ? ' and ' : ''}</span>)}.</p>
      </div>
      <div className={'gr dc-field' + (settings.live ? '' : ' dc-off')}>
        <div className="t1">Ping</div>
        <Seg<DiscordSettings['mention']> small label="Who the post pings" disabled={!settings.live} value={settings.mention}
          options={[{ id: 'none', label: 'Nobody' }, { id: 'here', label: '@here' }, { id: 'everyone', label: '@everyone' }]}
          onChange={(v) => onChange({ ...settings, mention: v }, true)} />
      </div>
      <div className={'gr dc-field' + (settings.live ? '' : ' dc-off')}>
        <div className="t1" id="dc-platforms">Announce going live on</div>
        <div className="dc-chips" role="group" aria-labelledby="dc-platforms">
          {PLATFORMS.map((p) => (
            <button key={p.id} type="button" className="chip" aria-pressed={settings.platforms.includes(p.id)} disabled={!settings.live} onClick={() => toggle(p.id)}>
              <Icon id={p.id} />{p.label}
            </button>
          ))}
        </div>
        <p className="field-hint">Going live on a second platform during the same stream adds it to the post rather than posting again.</p>
      </div>
    </Sect>
  );
}

function Recap({ settings, onChange }: { settings: DiscordSettings; onChange(v: DiscordSettings): void }) {
  return (
    <Sect title="When you finish" action={<Switch label="Post a recap" on={settings.recap} onChange={(v) => onChange({ ...settings, recap: v })} />}
      foot="The go-live post turns grey with how long you streamed. A recap with your numbers follows it, five minutes after the stream ends, so a dropped connection is not an end.">
      <div className={'gr dc-field' + (settings.recap ? '' : ' dc-off')}>
        <div className="t1">Skip the recap for streams under</div>
        <Seg<number> small label="Shortest stream that gets a recap" disabled={!settings.recap} value={settings.recapMinMinutes}
          options={[{ id: 0, label: 'No limit' }, { id: 10, label: '10 min' }, { id: 30, label: '30 min' }, { id: 60, label: '1 hour' }]}
          onChange={(v) => onChange({ ...settings, recapMinMinutes: v })} />
      </div>
    </Sect>
  );
}

/** The same filling as moomu_core::discord::fill. */
function fill(template: string, name: string, platforms: string[]) {
  const list = platforms.length < 2 ? platforms.join('') : `${platforms.slice(0, -1).join(', ')} and ${platforms[platforms.length - 1]}`;
  return template
    .replaceAll('{name}', name).replaceAll('{title}', EXAMPLE.title).replaceAll('{category}', EXAMPLE.category)
    .replaceAll('{platforms}', list).replaceAll('{link}', 'twitch.tv/…')
    .split(/\s+/).filter(Boolean).join(' ');
}

function Preview({ view, settings }: { view: DiscordView; settings: DiscordSettings }) {
  const ch = useChannel();
  const [stage, setStage] = useState<Stage>('live');
  const names = PLATFORMS.filter((p) => settings.platforms.includes(p.id));
  const labels = names.map((p) => p.label);
  const mention = settings.mention === 'none' ? '' : `@${settings.mention} `;
  const poster = view.name || 'Moomu';
  const time = timeOf(Date.now());
  const ended = stage !== 'live';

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
        <span className="dc-bot" aria-hidden="true"><Icon id="discord" /></span>
        <div className="dc-body">
          <div className="dc-who"><b>{poster}</b><span className="dc-app">App</span><span className="dc-time">Today at {time}</span></div>
          {stage === 'recap' ? (
            <div className="dc-embed">
              <div className="dc-author"><Avatar name={ch.name} url={ch.avatar} /><span>{ch.name}</span></div>
              <div className="dc-title">Stream recap</div>
              <p className="dc-desc">2h 14m on {labels.join(' and ') || 'Twitch'} · {EXAMPLE.category}</p>
              <div className="dc-fields">
                {[['Peak viewers', '128'], ['New followers', '24'], ['New subs', '6'], ['Chat messages', '1,912'], ['Chatters', '87'], ['Raids', '1 (32 raiders)']].map(([k, v]) => (
                  <div key={k}><span className="dc-k">{k}</span><span className="dc-v">{v}</span></div>
                ))}
              </div>
              <div className="dc-k">Thanks to</div>
              <p className="dc-v">Most chat: <b>a regular</b> (214 messages)</p>
              <p className="dc-foot">{EXAMPLE.title} · Today at {time}</p>
            </div>
          ) : (
            <>
              {ended
                ? <p className="dc-content">{ch.name} was live.</p>
                : <p className="dc-content">{mention && <span className="dc-ping">{mention}</span>}{fill(settings.message, ch.name, labels)}</p>}
              <div className={'dc-embed' + (ended ? ' ended' : '')}>
                <div className="dc-author"><Avatar name={ch.name} url={ch.avatar} /><span>{ch.name}</span></div>
                <div className="dc-title link">{EXAMPLE.title}</div>
                {ended
                  ? <p className="dc-desc">Streamed for 2h 14m on {labels.join(' and ') || 'Twitch'}</p>
                  : <>
                    <p className="dc-desc">{EXAMPLE.category}</p>
                    <span className="dc-k">Watch on</span>
                    <p className="dc-v">{names.map((p, i) => <span key={p.id}>{i > 0 && '  ·  '}<span className="dc-a">{p.label}</span></span>)}</p>
                  </>}
                <p className="dc-foot">{ended ? 'Stream ended' : 'Live now'} · Today at {time}</p>
              </div>
            </>
          )}
        </div>
      </div>
      )}
      <p className="field-hint">Your title and numbers fill in from the real stream.</p>
    </aside>
  );
}
