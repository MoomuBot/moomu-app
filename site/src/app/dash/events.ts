// Turning a stream event into words: who did it, what happened, and the
// small facts worth a second look.
import { PLATFORM } from '@/app/api';
import type { Kind, StreamEvent } from './live';

export interface Said {
  /** The person, or the thing, the line is about. */
  who: string;
  /** What they did, after their name. */
  did: string;
  /** Their own words, if they sent any. */
  message?: string;
  /** Short extra facts: tier, length, test status. */
  facts: string[];
}

export const PLATFORMS: Record<string, string> = { ...PLATFORM, stripe: 'Moomu tips', moomu: 'Moomu' };

const STREAM_EDITS = new Set(['channel.update', 'kick.livestream.metadata.updated', 'youtube.channel.update']);

/** Control edits can be merged into a single activity after the first event. */
export function eventSources(e: StreamEvent): string[] {
  if (!STREAM_EDITS.has(e.rawType)) return [e.platform];
  const platforms = (e.raw?.moomuInfo as { platforms?: unknown } | undefined)?.platforms;
  if (!Array.isArray(platforms)) return [e.platform];
  const known = [e.platform, ...platforms].filter((p): p is string =>
    typeof p === 'string' && Object.hasOwn(PLATFORM, p));
  return known.length ? [...new Set(known)].sort() : [e.platform];
}

/** Kinds that play on the alerts overlay, so they can be played again. */
export const PLAYABLE = new Set<Kind>(['follow', 'subscriber', 'communityGift', 'cheer', 'tip', 'redemption', 'raid', 'charity', 'hypeTrain']);

export const FILTERS = [
  { id: 'all', label: 'Everything', kinds: [] as Kind[] },
  { id: 'follow', label: 'Follows', kinds: ['follow'] as Kind[] },
  { id: 'sub', label: 'Subs & memberships', kinds: ['subscriber'] as Kind[] },
  { id: 'gift', label: 'Gifted subs & memberships', kinds: ['giftedSub', 'communityGift'] as Kind[] },
  { id: 'cheer', label: 'Bits, Kicks and Jewels', kinds: ['cheer'] as Kind[] },
  { id: 'raid', label: 'Raids', kinds: ['raid'] as Kind[] },
  { id: 'tip', label: 'Tips & Super Chats', kinds: ['tip'] as Kind[] },
  { id: 'redemption', label: 'Redeems', kinds: ['redemption'] as Kind[] },
];

const TIER: Record<string, string> = { '2000': 'Tier 2', '3000': 'Tier 3', prime: 'Prime' };

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function money(n: number, currency = 'USD') {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n);
  } catch {
    return n.toLocaleString();
  }
}

const text = (e: StreamEvent, k: string) => {
  const v = e.raw?.[k];
  return typeof v === 'string' && v ? v : undefined;
};
const number = (e: StreamEvent, k: string) => {
  const v = e.raw?.[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
};

export function say(e: StreamEvent): Said {
  const who = e.actor?.displayName || 'Someone';
  const n = e.amount;
  const facts: string[] = [];
  const tier = e.tier && TIER[e.tier];
  if (tier) facts.push(tier);
  let message = e.message || undefined;
  let line: [string, string];

  switch (e.kind) {
    case 'follow':
      line = [who, 'followed you'];
      break;
    case 'subscriber':
      line = [who, e.platform === 'youtube' ? (n && n > 1 ? `renewed a membership, month ${n.toLocaleString()}` : 'became a member') : n && n > 1 ? `subscribed, month ${n.toLocaleString()}` : 'subscribed'];
      break;
    case 'giftedSub':
      line = e.platform === 'youtube' ? [who, 'received a gift membership'] : e.sender ? [e.sender, `gave ${who} a sub`] : [who, 'was gifted a sub'];
      break;
    case 'communityGift':
      line = [who, `gifted ${count(n || 1, e.platform === 'youtube' ? 'membership' : 'sub')}`];
      break;
    case 'cheer': {
      const unit = e.platform === 'kick' || e.currency === 'kicks' ? 'Kick' : e.platform === 'youtube' || e.currency === 'jewels' ? 'Jewel' : 'Bit';
      line = [who, n ? `sent ${count(n, unit)}` : `sent ${unit}s`];
      break;
    }
    case 'tip':
      if (e.platform === 'youtube') {
        const kind = e.rawType === 'youtube.superStickerEvent' ? 'Super Sticker' : 'Super Chat';
        line = [who, n ? `sent a ${money(n, e.currency)} ${kind}` : `sent a ${kind}`];
      } else line = [who, n ? `tipped ${money(n, e.currency)}` : 'sent a tip'];
      break;
    case 'redemption':
      line = [who, `redeemed ${e.redemption || 'a reward'}`];
      break;
    case 'raid':
      line = [who, n ? `raided with ${count(n, 'viewer')}` : 'raided you'];
      break;
    default:
      line = other(e, who, facts, (m) => (message = m));
  }

  if (e.id.startsWith('moomu:test:')) facts.push('Test');
  return { who: line[0], did: line[1], message, facts };
}

function other(e: StreamEvent, who: string, facts: string[], setMessage: (m?: string) => void): [string, string] {
  const t = e.rawType;
  if (/(^|\.)stream\.online$/.test(t)) return ['You', 'went live'];
  if (/(^|\.)stream\.offline$/.test(t)) return ['Your stream', 'ended'];
  if (STREAM_EDITS.has(t)) {
    const note = (e.raw?.moomuInfo ?? {}) as { changed?: string[]; title?: string; category?: string };
    const parts = (note.changed ?? []).filter((c) => c === 'title' || c === 'category');
    const title = note.title || text(e, 'title');
    const category = note.category || text(e, 'category_name');
    const all = parts.length === 0;
    setMessage([all || parts.includes('title') ? title : '', all || parts.includes('category') ? category : ''].filter(Boolean).join(' · ') || undefined);
    return ['You', parts.length === 1 ? `changed the ${parts[0]}` : 'changed the stream info'];
  }
  if (t === 'channel.raid') {
    if (e.amount) facts.push(count(e.amount, 'viewer'));
    return ['You', `raided ${text(e, 'to_broadcaster_user_name') ?? 'another channel'}`];
  }
  if (t === 'channel.ad_break.begin') {
    const secs = number(e, 'duration_seconds');
    if (secs) facts.push(secs < 60 ? `${secs} seconds` : `${Math.round(secs / 60)} min`);
    if (e.raw?.is_automatic === true) facts.push('Scheduled');
    return ['An ad break', 'started'];
  }
  if (t.startsWith('channel.hype_train.')) {
    const level = number(e, 'level');
    if (level) facts.push(`Level ${level}`);
    return ['A hype train', t.endsWith('begin') ? 'started' : t.endsWith('end') ? 'finished' : 'is rolling'];
  }
  if (t.startsWith('channel.prediction.')) {
    setMessage(text(e, 'title'));
    return ['A prediction', t.endsWith('begin') ? 'opened' : t.endsWith('lock') ? 'closed for bets' : 'was settled'];
  }
  if (t.startsWith('channel.poll.')) {
    setMessage(text(e, 'title'));
    return ['A poll', t.endsWith('begin') ? 'opened' : 'closed'];
  }
  if (t === 'channel.charity_campaign.donate') {
    return [text(e, 'user_name') ?? who, `gave to ${text(e, 'charity_name') ?? 'charity'}`];
  }
  const plain = t.replace(/^channel\./, '').replace(/[._]+/g, ' ').trim() || 'something happened';
  return e.actor ? [who, plain] : [plain[0].toUpperCase() + plain.slice(1), ''];
}
