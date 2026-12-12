// The notice at the top of every dashboard page when Twitch stopped accepting
// one of the extra permissions a streamer gave Moomu (clips and title,
// moderation, the chat list, announcements). One button sends the owner to
// Twitch for just those and back to the page they were on, where the notice
// is gone. Chat replies link to /app/reconnect, which does the same in one
// tap from chat.

import { useCallback, useEffect, useState } from 'react';
import { api, type Grant, type GrantStates } from './api';
import { useChannel } from './channel';
import { Icon } from './ui';

/** What each permission lets Moomu do, as the notice names it. */
const WHAT: Record<Grant, string> = {
  commands: 'clips and title changes',
  moderation: 'moderation',
  loyalty: 'points for viewers who only watch',
  alerts: 'charity, hype train, poll and ad break announcements',
  apps: 'Moomu Chat, Moomu Control and Stream Deck',
  redeems: 'channel point redeems',
};
const ORDER: Grant[] = ['commands', 'moderation', 'alerts', 'loyalty', 'redeems', 'apps'];

function list(items: string[]): string {
  if (items.length < 2) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** Where Twitch sends the streamer back to: this page, marked so it can
 * say the permission is back. */
function backHere(): string {
  const q = new URLSearchParams(location.search);
  q.delete('allowed');
  q.set('allowed', '1');
  return `${location.pathname}?${q.toString()}`;
}

export function allowUrl(grants: Grant[]): string {
  return `/auth/twitch/start?scopes=${grants.join(',')}&next=${encodeURIComponent(backHere())}`;
}

export function PermissionNotice({ path }: { path: string }) {
  const ch = useChannel();
  const [states, setStates] = useState<GrantStates | null>(null);
  // Back from Twitch, and on which page: the note goes with the next page.
  const [back, setBack] = useState<{ kind: '1' | 'already'; at: string } | null>(null);

  const load = useCallback(() => {
    api.permissions(ch.key).then(setStates).catch(() => { /* the pages say what failed */ });
  }, [ch.key]);

  useEffect(() => {
    load();
    // Coming back from Twitch in another tab, or after a while away.
    const onShow = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [load]);

  // Back from Twitch: say so once, and take the mark out of the address.
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    const a = q.get('allowed');
    if (a !== '1' && a !== 'already') return;
    setBack({ kind: a, at: path });
    q.delete('allowed');
    const rest = q.toString();
    history.replaceState(history.state, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  }, [path]);

  const lost = states ? ORDER.filter((g) => states[g] === 'expired') : [];

  if (lost.length) {
    const what = list(lost.map((g) => WHAT[g]));
    if (path !== '/app' && path !== '/app/') {
      return (
        <div className="notice warn perm-note access-warning">
          <details>
            <summary>Twitch access expired</summary>
            <p>{ch.can.own ? 'Renew access' : ch.name + ' needs to renew access'} for {what}.</p>
          </details>
          {ch.can.own && <a className="btn sm" href={allowUrl(lost)}><Icon id="twitch" />Reconnect</a>}
        </div>
      );
    }
    return (
      <div className="notice warn perm-note" role="status">
        {ch.can.own
          ? <span>Twitch stopped accepting Moomu’s permission for {what}. Allow it again and they work right away.</span>
          : <span>Twitch stopped accepting Moomu’s permission for {what} on {ch.name}’s channel. Only {ch.name} can allow it again.</span>}
        {ch.can.own && <a className="btn primary sm" href={allowUrl(lost)}><Icon id="twitch" />Allow again on Twitch</a>}
      </div>
    );
  }
  if (back && back.at === path && states) {
    return (
      <div className="notice perm-note" role="status">
        <span>{back.kind === '1' ? 'Twitch permission is back. Everything that needed it works again.' : 'Moomu already has every Twitch permission it needs. Nothing to fix.'}</span>
        <button className="btn ghost sm" type="button" onClick={() => setBack(null)}>Dismiss</button>
      </div>
    );
  }
  return null;
}
