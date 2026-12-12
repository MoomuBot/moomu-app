// Made-up answers for screenshots of the dashboard. Never shipped.
const DAY = 86400000;
const now = Date.UTC(2026, 11, 12, 20);
const wave = (i, base, amp) => Math.max(0, Math.round(base + amp * Math.sin(i / 2.3) + (i % 3) * amp * 0.3));

const totals = (i) => ({
  follows: wave(i, 14, 9), subs: wave(i, 3, 2), gifted: wave(i, 2, 3), bits: wave(i, 400, 300), raids: i % 4 === 0 ? 1 : 0,
  raiders: i % 4 === 0 ? 37 : 0, tips: wave(i, 12, 10), redemptions: wave(i, 20, 10), chat: wave(i, 1800, 900), chatters: wave(i, 140, 60),
});
const sum = (list) => list.reduce((a, t) => Object.fromEntries(Object.keys(t).map((k) => [k, (a[k] ?? 0) + t[k]])), {});

export function stats(days) {
  const n = days || 120;
  const series = Array.from({ length: n }, (_, i) => ({ start: now - (n - i) * DAY, ...totals(i) }));
  const previousSeries = Array.from({ length: n }, (_, i) => ({ start: now - (2 * n - i) * DAY, ...totals(i + 5) }));
  const strip = ({ start, ...t }) => t;
  return {
    days, from: now - n * DAY, series, previousSeries,
    totals: sum(series.map(strip)), previous: sum(previousSeries.map(strip)),
    topChatters: ['quietfox', 'pixelpanda', 'tomatojam', 'nightowl_88', 'brisk', 'lemonade', 'mothman'].map((name, i) => ({ name, amount: 900 - i * 110 })),
    topCheerers: [{ name: 'pixelpanda', amount: 5000 }, { name: 'brisk', amount: 1200 }],
    topGifters: [{ name: 'tomatojam', amount: 25 }],
    topRaiders: [],
    commands: [], heatmap: [], viewers: [],
    streams: Array.from({ length: 6 }, (_, i) => ({
      startedAt: now - (i * 2 + 1) * DAY, endedAt: now - (i * 2 + 1) * DAY + (3 + (i % 3)) * 3600000,
      follows: 20 + i * 3, subs: 4, gifted: 2, bits: 300, raids: 0, raiders: 0, tips: 15, redemptions: 30,
      chatLines: 2400, chatters: 160 - i * 9, peakViewers: 210 - i * 12, avgViewers: 150,
    })),
    newChatters: 312,
  };
}

export const me = {
  accountId: 'acct_demo',
  identities: [{ platform: 'twitch', id: '1', login: 'maplestream', displayName: 'Maple', avatar: '', scopes: [] }],
  channels: [
    { key: 'demo', role: 'owner', name: 'Maple', login: 'maplestream', avatar: '' },
    { key: 'demo2', role: 'moderator', name: 'Tomato Jam', login: 'tomatojam', avatar: '' },
  ],
};

/** Answers for /v1/... paths the dashboard asks for; undefined means 404. */
export function answer(path) {
  const u = new URL(path, 'http://x');
  const p = u.pathname;
  if (p === '/v1/me') return me;
  const m = p.match(/^\/v1\/channels\/[^/]+\/(.+)$/);
  if (!m) return undefined;
  const rest = m[1];
  if (rest === 'stats') return stats(Number(u.searchParams.get('days') ?? 30));
  if (rest === 'streams') return { live: { startedAt: now - 2 * 3600000, endedAt: null, follows: 12, subs: 2, gifted: 0, bits: 0, raids: 0, raiders: 0, tips: 0, redemptions: 4, chatLines: 900, chatters: 132, peakViewers: 188 }, past: [] };
  if (rest === 'tips') return { settings: { currency: 'USD' } };
  if (rest === 'history') return u.searchParams.get('q') ? { headSeq: 500, events: events().slice(0, 3) } : { headSeq: 500, events: events() };
  if (rest === 'loyalty/redemptions') return { redemptions: u.searchParams.get('status') === 'pending' ? redemptions.slice(0, 3) : redemptions.slice(3) };
  return undefined;
}

const actor = (n) => ({ id: n, login: n, displayName: n });
const ev = (seq, minsAgo, kind, extra = {}) => ({
  seq, id: `e${seq}`, channel: 'demo', platform: 'twitch', kind, rawType: kind, gifted: false, raw: null,
  createdAt: new Date(now - minsAgo * 60000).toISOString(), receivedAt: now - minsAgo * 60000, ...extra,
});
function events() {
  return [
    ev(500, 2, 'tip', { platform: 'stripe', actor: actor('quietfox'), amount: 5, currency: 'USD', message: 'for the cat fund. she earned it' }),
    ev(499, 6, 'follow', { platform: 'kick', actor: actor('nightowl_88') }),
    ev(498, 11, 'subscriber', { actor: actor('pixelpanda'), amount: 14, tier: '1000', message: 'fourteen months of this chaos' }),
    ev(497, 20, 'cheer', { actor: actor('brisk'), amount: 500 }),
    ev(496, 31, 'redemption', { actor: actor('lemonade'), redemption: 'Hydrate', platform: 'youtube' }),
    ev(495, 44, 'raid', { actor: actor('tomatojam'), amount: 37 }),
    ev(494, 70, 'communityGift', { actor: actor('mothman'), amount: 5, tier: '2000' }),
    ev(493, 95, 'other', { rawType: 'channel.update', raw: { moomuInfo: { changed: ['title'], title: 'cozy farming, then chaos', platforms: ['twitch', 'kick'] } } }),
    ev(492, 100, 'other', { rawType: 'stream.online' }),
    ev(491, 60 * 26, 'follow', { actor: actor('sunny_d') }),
    ev(490, 60 * 27, 'cheer', { platform: 'kick', actor: actor('kettle'), amount: 100, currency: 'kicks' }),
    ev(489, 60 * 28, 'tip', { platform: 'stripe', actor: actor('pixelpanda'), amount: 10, currency: 'USD' }),
  ];
}
const redemptions = [
  { id: 1, itemId: 'a', itemName: 'Pick the next game', cost: 5000, userId: '1', login: 'quietfox', name: 'quietfox', input: 'Stardew again please', at: now - 40 * 60000, status: 'pending' },
  { id: 2, itemId: 'b', itemName: 'Shout me out', cost: 1500, userId: '2', login: 'brisk', name: 'brisk', input: '', at: now - 25 * 60000, status: 'pending' },
  { id: 3, itemId: 'c', itemName: 'Wear the hat', cost: 3000, userId: '3', login: 'lemonade', name: 'lemonade', input: '', at: now - 10 * 60000, status: 'pending' },
  { id: 4, itemId: 'b', itemName: 'Shout me out', cost: 1500, userId: '4', login: 'kettle', name: 'kettle', input: '', at: now - 90 * 60000, status: 'done' },
  { id: 5, itemId: 'c', itemName: 'Wear the hat', cost: 3000, userId: '5', login: 'mothman', name: 'mothman', input: '', at: now - 120 * 60000, status: 'refunded' },
];
