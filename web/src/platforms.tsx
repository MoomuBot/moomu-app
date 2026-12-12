// The Platforms page: link Kick, Twitch and YouTube to the channel, switch
// any of them off without unlinking, and see what Moomu can do on each. None
// of them is the main one: the channel was made with whichever the streamer
// signed in with, and that link stays while the account does. Linking runs
// through each platform's own sign in; Moomu keeps the tokens and never shows
// them.

import { useCallback, useEffect, useState } from 'react';
import { api, PLATFORM_NAMES, type LinkPlatform, type PlatformCaps, type PlatformView } from './api';
import { useChannel } from './channel';
import { PageHead } from './pages';
import { Avatar, errorText, Icon, num, Row, Sect, SkelRows, Switch, useToast } from './ui';

/** The capability rows of the matrix, in the order a streamer thinks of them. */
const ROWS: { key: keyof PlatformCaps; label: string; hint?: string }[] = [
  { key: 'chatRead', label: 'Chat in the feed and overlays' },
  { key: 'chatSend', label: 'Commands, timers and !ask answer' },
  { key: 'moderation', label: 'Moderation deletes and times out' },
  { key: 'follows', label: 'Follow alerts' },
  { key: 'subs', label: 'Sub and membership alerts' },
  { key: 'tips', label: 'Bits, Kicks and Super Chats' },
  { key: 'raids', label: 'Raid alerts' },
  { key: 'redemptions', label: 'Channel point rewards' },
  { key: 'liveStatus', label: 'Knows when you go live' },
];

/** One line on what linking each platform gives, and who answers there. */
const ABOUT: Record<LinkPlatform, string> = {
  kick: 'Kick chat, follows, subs and Kicks come into Moomu. Your commands, timers and moderation work in Kick chat too.',
  twitch: 'Twitch chat, follows, subs, bits, raids and channel points come into Moomu. Your commands, timers and moderation work in Twitch chat too.',
  youtube: 'Your live chat, memberships and Super Chats come into Moomu while you stream. Replies post as your YouTube channel.',
};

const FAIL: Record<string, string> = {
  off: 'is not set up on this Moomu server yet.',
  token: 'did not finish signing in. Try again.',
  // The token endpoint's own reason (OAuth error codes), read by the server.
  client: 'did not accept Moomu’s client id and secret together. Check that the client secret saved in Cloudflare belongs to the same OAuth client, then link again.',
  redirect: 'did not accept the return address. Add the redirect address from the setup steps to the OAuth client, then link again.',
  grant: 'sign in expired or was already used. Link again.',
  profile: 'signed in, but Moomu could not read the account. Try again.',
  channel: 'did not link because the channel was not found. Try again.',
  events: 'is linked, but its events did not start. Press Refresh to try again.',
  signin: 'did not finish signing in. Try again.',
  scopes: 'did not give Moomu every permission it needs. Link again and allow all of them.',
  taken: 'account already has its own Moomu account, so it cannot be linked here.',
  // YouTube: why Google gave no channel, from the server's read of its error.
  yt_api_off: 'signed in, but the YouTube Data API v3 is off in the Google Cloud project behind Moomu. Turn it on under APIs & Services, then Library, and link again.',
  yt_scope: 'signed in without letting Moomu manage your YouTube. Link again and leave the YouTube box ticked on Google’s page.',
  yt_quota: 'signed in, but the Google project’s YouTube quota for today is used up. Try again after midnight Pacific.',
  yt_no_channel: 'signed in, but that Google account has no YouTube channel. Link again and pick the account or Brand Account that owns your channel.',
};

/** `?connect=` from Moomu Chat or Moomu Control: the row to point at, and
 * whether the app wants to change the Kick title too. */
function connectAsk(): { platform: LinkPlatform | null; edits: boolean } {
  const c = new URL(location.href).searchParams.get('connect');
  if (c === 'kick' || c === 'twitch' || c === 'youtube') return { platform: c, edits: false };
  if (c === 'kick-edits') return { platform: 'kick', edits: true };
  return { platform: null, edits: false };
}

export function PlatformsPage() {
  const ch = useChannel();
  const toast = useToast();
  const [ask] = useState(connectAsk);
  const [view, setView] = useState<PlatformView[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    api.platforms(ch.key).then((v) => { setView(v); setFailed(false); }).catch(() => setFailed(true));
  }, [ch.key]);
  useEffect(load, [load]);

  // The platform sends the streamer back here with how the link went.
  useEffect(() => {
    const u = new URL(location.href);
    const r = u.searchParams.get('link');
    if (!r) return;
    const name = PLATFORM_NAMES[u.searchParams.get('platform') as LinkPlatform] ?? 'The account';
    if (r === 'done') toast(`${name} linked`);
    else if (r === 'expired') toast('That sign in took too long or started in another browser. Try again.', true);
    else {
      // Google's own reason code, for a failure without words of its own.
      const detail = (u.searchParams.get('detail') ?? '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 40);
      const why = FAIL[u.searchParams.get('why') ?? ''] ?? 'did not link. Try again.';
      toast(`${name} ${why}${detail ? ` (${detail})` : ''}`, true);
    }
    history.replaceState(null, '', u.pathname);
  }, [toast]);

  // Bring the row the app asked about into view once it is drawn.
  useEffect(() => {
    if (view && ask.platform) document.getElementById(`pf-${ask.platform}`)?.scrollIntoView({ block: 'center' });
  }, [view, ask.platform]);

  const link = async (p: LinkPlatform, edits = false) => {
    setBusy(edits ? `${p}:edits` : p);
    try {
      location.href = (await api.linkPlatform(ch.key, p, edits)).url;
    } catch (x) {
      toast(errorText(x), true);
      setBusy(null);
    }
  };
  const run = async (p: LinkPlatform, call: Promise<PlatformView[]>, done: string) => {
    setBusy(p);
    try {
      setView(await call);
      toast(done);
    } catch (x) {
      toast(errorText(x), true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page networks">
      <PageHead title="Platforms" desc={view ? view.filter(v => v.account && !v.account.needsRelink && v.enabled !== false).length + ' active across ' + view.length + ' platforms' : undefined} />
      <div className="stack">
        <Sect boxClass="network-grid" title="Channel connections" desc={ch.can.own ? undefined : 'Only the channel owner can link or unlink accounts.'}>
          {failed && !view && <Row title="Could not load your platforms" desc="Refresh to try again." />}
          {!view && !failed && <SkelRows n={3} />}
          {view?.map((v) => (
            <PlatformRow key={v.platform} v={v} own={ch.can.own} busy={busy}
              focus={ask.platform === v.platform} wantsEdits={ask.platform === v.platform && ask.edits}
              onLink={() => void link(v.platform, ask.platform === v.platform && ask.edits)}
              onAllowEdits={() => void link(v.platform, true)}
              onRefresh={() => void run(v.platform, api.refreshPlatform(ch.key, v.platform), `${v.label} is up to date`)}
              onSwitch={(on) => void run(v.platform, api.switchPlatform(ch.key, v.platform, on), `${v.label} switched ${on ? 'on' : 'off'}`)}
              onUnlink={() => void run(v.platform, api.unlinkPlatform(ch.key, v.platform), `${v.label} unlinked`)} />
          ))}
        </Sect>
        {view && <details className="capabilities">
          <summary>Compare platform support <Icon id="chevron-down" /></summary>
          <Matrix view={view} />
        </details>}
      </div>
    </div>
  );
}

function PlatformRow({ v, own, busy, focus, wantsEdits, onLink, onAllowEdits, onRefresh, onUnlink, onSwitch }: {
  v: PlatformView; own: boolean; busy: string | null; focus: boolean; wantsEdits: boolean;
  onLink(): void; onAllowEdits(): void; onRefresh(): void; onUnlink(): void; onSwitch(on: boolean): void;
}) {
  const a = v.account;
  const mine = busy === v.platform;
  // Kick: Moomu Chat and Moomu Control can change the title only once Kick allows it.
  const canAllowEdits = v.platform === 'kick' && !!a && !a.needsRelink && v.ready && !v.canEditTitle;
  let status: string;
  const off = !!a && v.enabled === false;
  if (off) status = `Switched off. Moomu ignores ${v.label} and posts nothing there until you switch it on.`;
  else if (a?.needsRelink) status = `${v.label} signed Moomu out. Link it again to keep it working.`;
  else if (focus && wantsEdits && canAllowEdits) status = 'Allow title edits so Moomu Control can change your Kick title and category.';
  else if (focus && !a && v.ready) status = `Link ${v.label} here once, and Moomu Chat and Moomu Control stay signed in to it through Moomu.`;
  else if (a) {
    status = [a.login ? '@' + a.login : a.name, a.live ? 'Live now' : '', a.followers != null ? `${num(a.followers)} followers` : '',
      v.home ? 'Your channel was made with this account' : '']
      .filter(Boolean).join(' · ');
  } else if (!v.ready) status = `This connection is not available yet.`;
  else status = ABOUT[v.platform];

  return (
    <div id={`pf-${v.platform}`} className={'gr tall pf-row' + (a?.needsRelink && !off ? ' pf-warn' : '') + (focus ? ' pf-focus' : '') + (off ? ' pf-off' : '')}>
      <div className="network-state">
        <span className={`pf-mark pf-${v.platform}`}><Icon id={v.platform} /></span>
        <strong>{v.label}</strong>
        <small>{off ? 'Paused' : a?.needsRelink ? 'Reconnect' : a ? 'Connected' : v.ready ? 'Not linked' : 'Unavailable'}</small>
      </div>
      {a && a.avatar ? <Avatar name={a.name} url={a.avatar} /> : null}
      <div className="gr-main">
        <div className="t1">
          {a ? <a href={a.url} target="_blank" rel="noreferrer">{a.name || v.label}</a> : null}
        </div>
        <div className="t2">{status}</div>
      </div>
      {own && (
        <div className="gr-ctl">
          {a && !a.needsRelink && v.platform !== 'twitch' && !off && (
            <button className="btn sm" type="button" disabled={busy !== null} onClick={onRefresh}>
              {mine ? 'Checking' : 'Refresh'}
            </button>
          )}
          {canAllowEdits && !off && (
            <button className={'btn sm' + (wantsEdits ? ' primary' : '')} type="button" disabled={busy !== null} onClick={onAllowEdits}>
              {busy === 'kick:edits' ? 'Opening Kick' : 'Allow title edits'}
            </button>
          )}
          {a?.needsRelink && v.ready && (
            <button className="btn sm primary" type="button" disabled={busy !== null} onClick={onLink}>Link again</button>
          )}
          {a && !v.home && (
            <button className="btn sm danger" type="button" disabled={busy !== null} aria-label={`Unlink ${v.label}`} onClick={onUnlink}>
              Unlink
            </button>
          )}
          {!a && v.ready && (
            <button className={'btn sm' + (focus ? ' primary' : '')} type="button" disabled={busy !== null} onClick={onLink}>
              {mine ? `Opening ${v.label}` : `Link ${v.label}`}
            </button>
          )}
          {a && <Switch on={v.enabled !== false} label={`Use ${v.label}`} disabled={busy !== null} onChange={onSwitch} />}
        </div>
      )}
    </div>
  );
}

/** What works where: the page's one honest table, read straight from each
 * platform's API as Moomu uses it. */
function Matrix({ view }: { view: PlatformView[] }) {
  const cols = view.map((v) => ({ id: v.platform, label: v.label, caps: v.capabilities }));
  return (
    <Sect title="What works where" desc="Each platform decides what apps may do. A dash means its API does not offer it yet." boxClass="pf-matrix-box">
      <div className="pf-scroll">
        <table className="data-table pf-matrix">
          <thead>
            <tr>
              <th scope="col"><span className="sr-only">Feature</span></th>
              {cols.map((c) => <th key={c.id} scope="col"><span className={`pf-head pf-${c.id}`}><Icon id={c.id} />{c.label}</span></th>)}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.key}>
                <th scope="row">{r.label}</th>
                {cols.map((c) => (
                  <td key={c.id}>
                    {c.caps[r.key]
                      ? <span className="pf-yes"><Icon id="check" /><span className="sr-only">Yes</span></span>
                      : <span className="pf-no" aria-label="No">–</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Sect>
  );
}
