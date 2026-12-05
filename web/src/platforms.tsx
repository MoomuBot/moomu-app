// The Platforms page: link Kick, YouTube and TikTok to the channel, and see
// what Moomu can do on each. Linking runs through each platform's own sign
// in; Moomu keeps the tokens in the channel and never shows them.

import { useCallback, useEffect, useState } from 'react';
import { api, PLATFORM_NAMES, type LinkPlatform, type PlatformCaps, type PlatformView } from './api';
import { useChannel } from './channel';
import { PageHead } from './pages';
import { Avatar, errorText, Icon, num, Row, Sect, SkelRows, useToast } from './ui';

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

const TWITCH: PlatformCaps = {
  platform: 'twitch', chatRead: true, chatSend: true, follows: true, subs: true, tips: true,
  raids: true, redemptions: true, moderation: true, liveStatus: true,
};

/** One line on what linking each platform gives, and who answers there. */
const ABOUT: Record<LinkPlatform, string> = {
  kick: 'Kick chat, follows, subs and Kicks come into Moomu. Your commands, timers and moderation work in Kick chat too.',
  youtube: 'Your live chat, memberships and Super Chats come into Moomu while you stream. Replies post as your YouTube channel.',
  tiktok: 'TikTok gives apps no access to LIVE chat or gifts, so Moomu shows your TikTok on your channel page.',
};

const FAIL: Record<string, string> = {
  off: 'is not set up on this Moomu server yet.',
  token: 'did not finish signing in. Try again.',
  profile: 'signed in, but Moomu could not read the account. Try again.',
  channel: 'did not link because the channel was not found. Try again.',
  events: 'is linked, but its events did not start. Press Refresh to try again.',
  // YouTube: why Google gave no channel, from the server's read of its error.
  yt_api_off: 'signed in, but the YouTube Data API v3 is off in the Google Cloud project behind Moomu. Turn it on under APIs & Services, then Library, and link again.',
  yt_scope: 'signed in without letting Moomu manage your YouTube. Link again and leave the YouTube box ticked on Google’s page.',
  yt_quota: 'signed in, but the Google project’s YouTube quota for today is used up. Try again after midnight Pacific.',
  yt_no_channel: 'signed in, but that Google account has no YouTube channel. Link again and pick the account or Brand Account that owns your channel.',
};

export function PlatformsPage() {
  const ch = useChannel();
  const toast = useToast();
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

  const link = async (p: LinkPlatform) => {
    setBusy(p);
    try {
      location.href = (await api.linkPlatform(ch.key, p)).url;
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
    <div className="page">
      <PageHead title="Platforms" desc="Twitch is your home. Link Kick, YouTube and TikTok so your chat, alerts and commands follow you there." />
      <div className="stack">
        <Sect title="Accounts" desc={ch.can.own ? undefined : 'Only the channel owner can link or unlink accounts.'}>
          {failed && !view && <Row title="Could not load your platforms" desc="Refresh to try again." />}
          {!view && !failed && <SkelRows n={3} />}
          {view?.map((v) => (
            <PlatformRow key={v.platform} v={v} own={ch.can.own} busy={busy}
              onLink={() => void link(v.platform)}
              onRefresh={() => void run(v.platform, api.refreshPlatform(ch.key, v.platform), `${v.label} is up to date`)}
              onUnlink={() => void run(v.platform, api.unlinkPlatform(ch.key, v.platform), `${v.label} unlinked`)} />
          ))}
        </Sect>
        {view && <Matrix view={view} />}
      </div>
    </div>
  );
}

function PlatformRow({ v, own, busy, onLink, onRefresh, onUnlink }: {
  v: PlatformView; own: boolean; busy: string | null; onLink(): void; onRefresh(): void; onUnlink(): void;
}) {
  const a = v.account;
  const mine = busy === v.platform;
  let status: string;
  if (a?.needsRelink) status = `${v.label} signed Moomu out. Link it again to keep it working.`;
  else if (a) {
    status = [a.login ? '@' + a.login : a.name, a.live ? 'Live now' : '', a.followers != null ? `${num(a.followers)} followers` : '']
      .filter(Boolean).join(' · ');
  } else if (!v.ready) status = `Not set up on this Moomu server yet.`;
  else status = ABOUT[v.platform];

  return (
    <div className={'gr tall pf-row' + (a?.needsRelink ? ' pf-warn' : '')}>
      {a && a.avatar ? <Avatar name={a.name} url={a.avatar} /> : <span className={`pf-mark pf-${v.platform}`}><Icon id={v.platform} /></span>}
      <div className="gr-main">
        <div className="t1">
          {a ? <a href={a.url} target="_blank" rel="noreferrer">{a.name || v.label}</a> : v.label}
          {a && <span className={`pf-chip pf-${v.platform}`}><Icon id={v.platform} />{v.label}</span>}
        </div>
        <div className="t2">{status}</div>
      </div>
      {own && (
        <div className="gr-ctl">
          {a && !a.needsRelink && (
            <button className="btn sm" type="button" disabled={busy !== null} onClick={onRefresh}>
              {mine ? 'Checking' : 'Refresh'}
            </button>
          )}
          {a?.needsRelink && v.ready && (
            <button className="btn sm primary" type="button" disabled={busy !== null} onClick={onLink}>Link again</button>
          )}
          {a && (
            <button className="btn sm danger" type="button" disabled={busy !== null} aria-label={`Unlink ${v.label}`} onClick={onUnlink}>
              Unlink
            </button>
          )}
          {!a && v.ready && (
            <button className="btn sm" type="button" disabled={busy !== null} onClick={onLink}>
              {mine ? `Opening ${v.label}` : `Link ${v.label}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** What works where: the page's one honest table, read straight from each
 * platform's API as Moomu uses it. */
function Matrix({ view }: { view: PlatformView[] }) {
  const cols: { id: string; label: string; caps: PlatformCaps }[] = [
    { id: 'twitch', label: 'Twitch', caps: TWITCH },
    ...view.map((v) => ({ id: v.platform, label: v.label, caps: v.capabilities })),
  ];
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
