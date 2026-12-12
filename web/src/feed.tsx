// The activity feed: one plain sentence per event with a solid tile for its
// kind, the details on a quiet second line, and Replay on hover.

import { useEffect, useState, type ReactNode } from 'react';
import { PLATFORM_NAMES, type Kind, type LinkPlatform, type MoomuEvent } from './api';
import { ago, EventBox, Icon, num, SkelRows, timeOf } from './ui';

/** `ev` is the event's icon. Its square takes the colour of the platform it came from (`platformHue`). */
export interface Group { id: string; label: string; color: string; icon: string; ev: string; kinds: Kind[] }

export const GROUPS: Group[] = [
  { id: 'follow', label: 'Follows', color: 'c-follow', icon: 'heart', ev: 'ev-follow', kinds: ['follow'] },
  { id: 'sub', label: 'Subs', color: 'c-sub', icon: 'star', ev: 'ev-sub', kinds: ['subscriber'] },
  { id: 'gift', label: 'Gifts', color: 'c-gift', icon: 'gift', ev: 'ev-gift', kinds: ['giftedSub', 'communityGift'] },
  { id: 'cheer', label: 'Bits', color: 'c-bits', icon: 'zap', ev: 'ev-bits', kinds: ['cheer'] },
  { id: 'raid', label: 'Raids', color: 'c-raid', icon: 'raid', ev: 'ev-raid', kinds: ['raid'] },
  { id: 'tip', label: 'Tips', color: 'c-tip', icon: 'tip', ev: 'ev-tip', kinds: ['tip'] },
  { id: 'redemption', label: 'Redemptions', color: 'c-reward', icon: 'gem', ev: 'ev-redeem', kinds: ['redemption'] },
  { id: 'other', label: 'Other', color: 'c-other', icon: 'sparkles', ev: 'ev-other', kinds: ['other'] },
];

const KNOWN = new Set<Kind>(GROUPS.flatMap((g) => g.kinds));
const DAY = 86_400_000;

export const groupOf = (kind: Kind) => GROUPS.find((g) => g.kinds.includes(kind)) ?? GROUPS[GROUPS.length - 1];

/** Kinds that play as alerts, so they can be replayed. Matches EventKind::is_alert. */
export const ALERT_KINDS = new Set<Kind>(['follow', 'subscriber', 'communityGift', 'cheer', 'tip', 'redemption', 'raid', 'charity', 'hypeTrain']);

const TIERS: Record<string, string> = { '1000': 'Tier 1', '2000': 'Tier 2', '3000': 'Tier 3', prime: 'Prime' };

function rawText(e: MoomuEvent, key: string): string | null {
  const v = e.raw?.[key];
  return typeof v === 'string' && v ? v : null;
}

function rawNum(e: MoomuEvent, key: string): number | null {
  const v = e.raw?.[key];
  return typeof v === 'number' && isFinite(v) ? v : null;
}

/** "90 seconds" as "1:30", or "30 seconds". */
function seconds(n: number): string {
  if (n < 60) return `${n} seconds`;
  const m = Math.floor(n / 60);
  const r = n % 60;
  return r ? `${m}:${String(r).padStart(2, '0')}` : `${m} ${m === 1 ? 'minute' : 'minutes'}`;
}

/** The option with the most votes or points, from a poll's choices or a prediction's outcomes. */
function winner(list: unknown, id?: string | null): string | null {
  if (!Array.isArray(list)) return null;
  const opts = list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  const named = (o: Record<string, unknown> | undefined) => (o && typeof o.title === 'string' ? o.title : null);
  if (id) return named(opts.find((o) => o.id === id));
  const score = (o: Record<string, unknown>) => Number(o.votes ?? o.channel_points ?? 0) || 0;
  const best = opts.reduce<Record<string, unknown> | undefined>((b, o) => (!b || score(o) > score(b) ? o : b), undefined);
  return best && score(best) > 0 ? named(best) : null;
}

/** A Twitch event type nobody wrote words for yet, readable: "channel.shoutout.create" as "Shoutout create". */
function humanType(t: string): string {
  const s = t.replace(/^channel\./, '').replace(/[._]+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : 'Event';
}

function money(n: number, currency?: string): string {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD' }).format(n); } catch { return num(n); }
}

const NAMES: Record<string, string> = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' };

/** "Twitch, Kick and YouTube". */
function listOf(xs: string[]): string {
  return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

/** What Moomu worked out about a title or category change (`raw.moomuInfo`):
 * which parts changed, and every platform the same change reached. */
interface StreamInfoNote {
  changed?: string[]; title?: string; category?: string; platforms?: string[];
  categories?: { platform: string; name: string }[];
}

/** A stream info change as the feed says it: "Title", "Category" or "Title and
 * category" changed, the new words, and the platforms it was made on. */
export function streamChange(e: MoomuEvent): { subject: string; message?: string; platforms: string[] } {
  const raw = e.raw as Record<string, unknown> | null;
  const n = (raw?.moomuInfo ?? null) as StreamInfoNote | null;
  const meta = (raw?.metadata ?? {}) as Record<string, unknown>;
  const kickCat = (meta.category ?? {}) as Record<string, unknown>;
  const title = n?.title || rawText(e, 'title') || (typeof meta.title === 'string' ? meta.title : '') || '';
  const category = n?.category || rawText(e, 'category_name') || rawText(e, 'category')
    || (typeof kickCat.name === 'string' ? kickCat.name : '') || '';
  const changed = (n?.changed ?? []).filter((f) => ['title', 'category', 'language', 'labels'].includes(f));
  const words: Record<string, string> = { title: 'title', category: 'category', language: 'language', labels: 'content labels' };
  const subject = changed.length ? listOf(changed.map((f) => words[f])) : 'Stream info';
  const platforms = n?.platforms?.length ? n.platforms : [e.platform];
  // Platforms that name the same game differently show each name.
  const cats = n?.categories?.length
    ? n.categories.map((c) => `${c.name} on ${NAMES[c.platform] ?? c.platform}`).join(', ')
    : category;
  const showTitle = !changed.length || changed.includes('title');
  const showCat = !changed.length || changed.includes('category');
  const message = [showTitle ? title : '', showCat ? cats : ''].filter(Boolean).join(' · ') || undefined;
  return { subject: subject[0].toUpperCase() + subject.slice(1), message, platforms };
}

/** One sentence that says what happened, names in bold, plus pills for details. */
export function describe(e: MoomuEvent): { title: ReactNode; pills: string[]; message?: string } {
  const name = e.actor?.displayName || 'Anonymous';
  const n = e.amount;
  const has = n !== undefined && n !== null;
  const plural = (one: string, many: string) => (n === 1 ? one : many);
  const tier = e.tier ? TIERS[e.tier] : undefined;
  const pills: string[] = [];
  let message = e.message;
  let title: ReactNode;
  switch (e.kind) {
    case 'follow':
      title = <><b>{name}</b> followed</>;
      break;
    case 'subscriber':
      title = <><b>{name}</b> {has && n > 1 ? `resubscribed for ${num(n)} months` : 'subscribed'}</>;
      if (tier && tier !== 'Tier 1') pills.push(tier);
      break;
    case 'giftedSub':
      // Twitch does not say who gave it here; the matching gift event does.
      title = e.sender
        ? <><b>{e.sender}</b> gifted a sub to <b>{name}</b></>
        : <><b>{name}</b> got a gifted sub</>;
      if (tier && tier !== 'Tier 1') pills.push(tier);
      break;
    case 'communityGift':
      title = <><b>{name}</b> {has && n !== 1 ? `gifted ${num(n)} subs` : 'gifted a sub'}</>;
      if (tier && tier !== 'Tier 1') pills.push(tier);
      break;
    case 'cheer': {
      const unit = e.currency === 'kicks' ? ['Kick', 'Kicks'] : e.currency === 'jewels' ? ['Jewel', 'Jewels'] : null;
      title = unit
        ? <><b>{name}</b> {has ? `sent ${num(n)} ${plural(unit[0], unit[1])}` : `sent ${unit[1]}`}</>
        : <><b>{name}</b> {has ? `cheered ${num(n)} ${plural('bit', 'bits')}` : 'cheered'}</>;
      break;
    }
    case 'tip':
      title = <><b>{name}</b> tipped{has ? ' ' + money(n, e.currency) : ''}</>;
      break;
    case 'redemption':
      title = <><b>{name}</b> redeemed <b>{e.redemption || 'a reward'}</b></>;
      break;
    case 'raid':
      title = <><b>{name}</b> {has ? `raided with ${num(n)} ${plural('viewer', 'viewers')}` : 'raided'}</>;
      break;
    default:
      switch (e.rawType) {
        case 'stream.online': title = <><b>You</b> went live</>; break;
        case 'stream.offline': title = <><b>Stream</b> ended</>; break;
        case 'kick.stream.online': case 'youtube.stream.online': title = <><b>You</b> went live</>; break;
        case 'kick.stream.offline': case 'youtube.stream.offline': title = <><b>Stream</b> ended</>; break;
        case 'channel.update': case 'kick.livestream.metadata.updated': case 'youtube.channel.update': {
          const c = streamChange(e);
          title = <><b>{c.subject}</b> changed</>;
          message = c.message;
          if (c.platforms.length > 1) {
            pills.push(listOf(c.platforms.map((p) => NAMES[p] ?? p)));
            return { title, pills, message };
          }
          break;
        }
        case 'channel.raid':
          title = <><b>You</b> raided <b>{rawText(e, 'to_broadcaster_user_name') || 'a channel'}</b></>;
          if (has) pills.push(num(n) + ' ' + plural('viewer', 'viewers'));
          break;
        case 'channel.ad_break.begin': {
          const len = rawNum(e, 'duration_seconds');
          title = <><b>Ad break</b> started</>;
          if (len) pills.push(seconds(len));
          if (e.raw?.is_automatic === true) pills.push('Automatic');
          else if (rawText(e, 'requester_user_name')) pills.push('Started by ' + rawText(e, 'requester_user_name'));
          break;
        }
        case 'channel.hype_train.begin':
        case 'channel.hype_train.progress':
        case 'channel.hype_train.end': {
          const level = rawNum(e, 'level');
          const verb = e.rawType.endsWith('begin') ? 'started' : e.rawType.endsWith('end') ? 'ended' : 'is going';
          title = <><b>Hype train</b> {verb}</>;
          if (level) pills.push('Level ' + num(level));
          if (rawNum(e, 'total')) pills.push(num(rawNum(e, 'total') as number) + ' points');
          break;
        }
        case 'channel.prediction.begin':
        case 'channel.prediction.lock':
        case 'channel.prediction.end': {
          const verb = e.rawType.endsWith('begin') ? 'started' : e.rawType.endsWith('lock') ? 'locked' : 'ended';
          title = <><b>Prediction</b> {verb}</>;
          message = rawText(e, 'title') || undefined;
          if (e.rawType.endsWith('end')) {
            const won = winner(e.raw?.outcomes, rawText(e, 'winning_outcome_id'));
            pills.push(won ? 'Won: ' + won : 'Canceled');
          }
          break;
        }
        case 'channel.poll.begin':
        case 'channel.poll.end': {
          title = <><b>Poll</b> {e.rawType.endsWith('begin') ? 'started' : 'ended'}</>;
          message = rawText(e, 'title') || undefined;
          const top = e.rawType.endsWith('end') ? winner(e.raw?.choices) : null;
          if (top) pills.push('Top: ' + top);
          break;
        }
        case 'channel.charity_campaign.donate': {
          const who = rawText(e, 'user_name') || name;
          const charity = rawText(e, 'charity_name');
          title = charity ? <><b>{who}</b> donated to <b>{charity}</b></> : <><b>{who}</b> donated to charity</>;
          const amt = e.raw?.amount as { value?: number; decimal_places?: number; currency?: string } | undefined;
          if (amt && typeof amt.value === 'number') {
            const v = amt.value / 10 ** (amt.decimal_places || 0);
            try {
              pills.push(new Intl.NumberFormat(undefined, { style: 'currency', currency: amt.currency || 'USD' }).format(v));
            } catch {
              pills.push(num(v));
            }
          }
          break;
        }
        default:
          title = e.actor ? <><b>{name}</b> {humanType(e.rawType).toLowerCase()}</> : <b>{humanType(e.rawType)}</b>;
      }
  }
  if (e.platform in PLATFORM_NAMES) pills.unshift(PLATFORM_NAMES[e.platform as LinkPlatform]);
  if (e.platform === 'moomu' || e.id.startsWith('moomu:test:')) pills.push('Test');
  return { title, pills, message };
}

/** An event's square colour: its platform's own (Twitch, Kick, YouTube), or Moomu's blue for
 * tips and Moomu's own test alerts. */
export function platformHue(p: string): string {
  return p === 'kick' ? 'pf-kick' : p === 'youtube' ? 'pf-youtube' : p === 'twitch' ? 'pf-twitch' : 'pf-moomu';
}

/** An event's square colour, Moomu's own for one change made on several platforms. */
export function eventHue(e: MoomuEvent): string {
  const n = (e.raw as Record<string, unknown> | null)?.moomuInfo as StreamInfoNote | undefined;
  return (n?.platforms?.length ?? 0) > 1 ? 'pf-moomu' : platformHue(e.platform);
}

export function FeedRow({ e, fresh, onReplay, clock, actions }: {
  e: MoomuEvent; fresh: boolean; onReplay?(e: MoomuEvent): Promise<void>; clock?: boolean; actions?: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const g = groupOf(e.kind);
  const d = describe(e);
  const kind = KNOWN.has(e.kind) ? e.kind : 'other';
  const second = [d.message, d.pills.join(', ')].filter(Boolean);
  const at = Date.parse(e.createdAt);
  return (
    <li className={`item k-${kind}${fresh ? ' fresh' : ''}`}>
      <EventBox icon={g.ev} hue={eventHue(e)} />
      <div className="item-main">
        <div className="item-title">{d.title}</div>
        {second.length > 0 && <p className="item-msg">{d.message}{d.message && d.pills.length > 0 ? ' · ' : ''}{d.pills.join(', ')}</p>}
      </div>
      {actions}
      {ALERT_KINDS.has(e.kind) && onReplay && (
        <button
          className="replay"
          type="button"
          title="Play this alert again"
          aria-label="Replay this alert"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try { await onReplay(e); } finally { setBusy(false); }
          }}
        >
          <Icon id="replay" />
        </button>
      )}
      <time dateTime={e.createdAt} title={new Date(at).toLocaleString()}>{clock ? timeOf(at) : ago(e.createdAt)}</time>
    </li>
  );
}

/** Counts per group for events in the last 24 hours. */
export function lastDay(events: MoomuEvent[]): { counts: Record<string, number>; total: number } {
  const counts: Record<string, number> = Object.fromEntries(GROUPS.map((g) => [g.id, 0]));
  let total = 0;
  const now = Date.now();
  for (const e of events) {
    // Test alerts never count toward real numbers.
    if (e.platform === 'moomu' || now - Date.parse(e.createdAt) >= DAY) continue;
    counts[groupOf(e.kind).id]++;
    total++;
  }
  return { counts, total };
}

/** Re-render every 30 s so "5m ago" stays true. */
export function useTick() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 30000);
    return () => clearInterval(t);
  }, []);
}

export const matchesShown = (shown: string) => (e: MoomuEvent) => shown === 'all' || groupOf(e.kind).id === shown;

/** A list of events in a filled box, gray rows while the first ones load. */
export function FeedList(props: {
  events: MoomuEvent[];
  freshFrom: number;
  /** Left out when the viewer's role cannot replay alerts. */
  onReplay?(e: MoomuEvent): Promise<void>;
  empty: ReactNode;
  /** Still waiting for the first events: rows in gray instead of the empty note. */
  loading?: boolean;
  clock?: boolean;
  actions?(e: MoomuEvent): ReactNode;
}) {
  if (!props.events.length && props.loading) return <SkelRows n={6} />;
  if (!props.events.length) return <div className="empty"><Icon id="activity" />{props.empty}</div>;
  return (
    <ol className="feed" aria-live="polite">
      {props.events.map((e) => (
        <FeedRow key={e.seq} e={e} fresh={e.seq > props.freshFrom} onReplay={props.onReplay} clock={props.clock} actions={props.actions?.(e)} />
      ))}
    </ol>
  );
}
