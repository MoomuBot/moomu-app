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

function tips() {
  const min = 60000;
  const tip = (id, name, amount, status, ago, extra = {}) => ({
    id, name, message: '', amount, currency: 'USD', base: amount, email: '', method: 'card', status, verified: true,
    needsApproval: false, createdAt: now - ago * min, paidAt: now - ago * min, country: 'US', evidenceSent: false, blocked: false, ...extra,
  });
  return {
    platformReady: true, testMode: false, pageUrl: 'https://moomu.live/maplestream/tip', testTips: 2,
    account: { id: 'acct_1Pdemo', country: 'US', chargesEnabled: true, detailsSubmitted: true, due: 0, domain: 'moomu.live' },
    currencies: ['USD', 'EUR', 'GBP', 'CAD', 'AUD'], countries: ['US', 'CA', 'GB', 'DE', 'AU'], brianReady: true,
    settings: {
      enabled: true, currency: 'USD', min: 2, max: 500, suggested: [3, 5, 10, 25], hold: 'delay', holdOver: 100, holdFirst: true,
      holdUnverified: true, delaySeconds: 60, mismatch: 'hold', refundOnWarning: true, autoEvidence: true, tts: true, ttsMin: 3,
      ttsTemplate: '{name} tipped {amount}. {message}', ttsDelayMs: 1500, ttsVolume: 80, ttsMaxChars: 200, ttsWords: ['darn', 'heck'],
      ttsWordMode: 'remove', note: 'Every tip goes toward a new mic. Thank you for hanging out!', avatar: '', banner: '', background: '',
      bgColor: '#eef2ee', bgTile: false, tileSize: 96,
    },
    tips: [
      tip('t1', 'quietfox', 150, 'held', 2, { message: 'For the mic fund, you deserve it', holdReason: 'over 100 USD', needsApproval: true, email: 'quietfox@example.com', risk: 'elevated' }),
      tip('t2', 'saffron', 5, 'held', 1, { message: 'first time here!', holdReason: 'first tip', releaseAt: now + 30000, method: 'apple_pay' }),
      tip('t3', 'nightowl_88', 10, 'shown', 25, { message: 'That boss fight was unreal', country: 'CA', method: 'google_pay' }),
      tip('t4', 'pebble', 3, 'shown', 80, { message: 'Hydrate!' }),
      tip('t5', 'gusto', 20, 'refunded', 300, { message: '', verified: false, cardCountry: 'BR', note: 'Refunded: Stripe warned of fraud.' }),
      tip('t6', 'mossy_moss', 25, 'shown', 1500, { message: 'Happy one year of streaming', method: 'link' }),
    ],
  };
}

/** Answers for /v1/... paths the dashboard asks for; undefined means 404. */
export function answer(path) {
  const u = new URL(path, 'http://x');
  const p = u.pathname;
  if (p === '/v1/viewer/points') return {channels:[],partial:false};
  if (p === '/v1/me') return me;
  if (p === '/v1/public/maplestream/tip') return {
    open: true, account: 'acct_demo', currency: 'USD', baseCurrency: 'USD', excluded: [], order: [], messageMax: 300, nameMax: 40,
    currencies: [{ code: 'USD', decimals: 2, min: 1, max: 500, suggested: [3, 5, 10, 25, 50], video: 10, clips: [5] }, { code: 'EUR', decimals: 2, min: 1, max: 500, suggested: [3, 5, 10, 25, 50] }],
    note: 'Every tip goes toward a better mic. Thank you for being here.', login: 'maplestream', name: 'Maple', avatar: '', banner: '', clips: ['airhorn'],
    top: [{ name: 'mossy_moss', amount: 25 }, { name: 'nightowl_88', amount: 10 }, { name: 'saffron', amount: 5 }, { name: 'pebble', amount: 3 }],
  };
  if (p === '/v1/public/maplestream/profile') return {
    login: 'maplestream', name: 'Maple', avatar: '', banner: '', description: 'Cozy games, slow mornings and too much tea. Streaming Tuesday to Saturday.',
    bot: true, points: true, tips: true, live: true, games: true,
    platforms: [
      { platform: 'twitch', label: 'Twitch', login: 'maplestream', name: 'Maple', url: 'https://twitch.tv/maplestream', live: true },
      { platform: 'kick', label: 'Kick', login: 'maplestream', name: 'Maple', url: 'https://kick.com/maplestream', live: false },
      { platform: 'youtube', label: 'YouTube', login: 'maplestream', name: 'Maple', url: 'https://youtube.com/@maplestream', live: false },
    ],
  };
  if (p === '/v1/public/maplestream') {
    const top = ['mossy_moss', 'quietfox', 'pixelpanda', 'nightowl_88', 'saffron', 'gusto', 'fig', 'pebble', 'willow', 'lumen'].map((name, i) => ({ name, balance: Math.round(48200 / (i + 1.4)), rank: i + 1 }));
    return {
      channel: 'Maple', pointsName: 'moos', storeOn: true, top,
      viewer: u.searchParams.get('viewer') ? { name: u.searchParams.get('viewer'), balance: 1840, rank: 57 } : undefined,
      items: [
        { number: 1, name: 'Hydrate', description: 'Maple drinks a full glass of water on stream.', cost: 100, stock: null, cooldown: 0, input: false },
        { number: 2, name: 'Pick the next game', description: 'Choose from the three on the shortlist.', cost: 5000, stock: 1, cooldown: 1440, input: true },
        { number: 3, name: 'Shoutout', description: '', cost: 1500, stock: null, cooldown: 60, input: false },
        { number: 4, name: 'Signed sticker', description: 'Mailed anywhere.', cost: 20000, stock: 0, cooldown: 0, input: true },
      ],
    };
  }
  if (p === '/v1/public/maplestream/commands') return {
    channel: 'Maple', login: 'maplestream',
    commands: [
      { name: 'lurk', aliases: ['afk'], text: '{user} is lurking. Enjoy the cozy vibes!', usage: '', level: 'everyone', cooldown: 5, builtin: false },
      { name: 'ask', aliases: [], text: 'Ask the bot anything about the stream.', usage: 'ask <question>', level: 'everyone', cooldown: 10, builtin: true },
      { name: 'discord', aliases: ['dc'], text: 'Join the den: discord.gg/example', usage: '', level: 'everyone', cooldown: 30, builtin: false },
      { name: 'so', aliases: ['shoutout'], text: 'Shouts out another streamer.', usage: 'so <name>', level: 'moderator', cooldown: 0, builtin: true },
      { name: 'moos', aliases: ['points'], text: 'Shows how many moos you have.', usage: '', level: 'everyone', cooldown: 0, builtin: true },
      { name: 'schedule', aliases: [], text: 'Tuesday to Saturday, 10 AM Pacific.', usage: '', level: 'subscriber', cooldown: 60, builtin: false },
    ],
    counters: [{ name: 'deaths', label: 'Deaths', value: 412, enabled: true }, { name: 'tea', label: 'Cups of tea', value: 86, enabled: true }],
  };
  if (p === '/v1/public/maplestream/songs') return {
    enabled: true, who: 'everyone', playing: true, positionMs: 74000, at: now,
    current: { title: 'Gymnopédie No. 1', author: 'Erik Satie', track: 'abc', videoId: '', durationS: 192, by: 'quietfox' },
    queue: [
      { title: 'Holocene', author: 'Bon Iver', track: 'def', videoId: '', durationS: 337, by: 'saffron' },
      { title: 'Night Owl', author: 'Galimatias', track: '', videoId: 'xyz', durationS: 214, by: 'nightowl_88' },
      { title: 'Saturn', author: 'Sleeping At Last', track: 'ghi', videoId: '', durationS: 289, by: 'pebble' },
    ],
  };
  if (p === '/v1/public/maplestream/games') return {
    key: 'demo', on: true, pointsName: 'moos', cooldown: 10,
    crash: {on:true,minBet:10,maxBet:5000}, slide:{on:true,minBet:10,maxBet:5000}, mines:{on:true,minBet:10,maxBet:5000},
    plinko: {on:true,minBet:10,maxBet:5000,maxBalls:10,payouts:{
      8:[1000,250,125,78,40,78,125,250,1000],12:[2000,700,300,150,100,75,50,75,100,150,300,700,2000],
      16:[4000,1600,600,300,200,140,100,72,40,72,100,140,200,300,600,1600,4000]}},
    me: {platforms:['kick','twitch','youtube'], balance:19800, wait:{crash:0,mines:0,plinko:0,slide:0,action:0}, crash:null, mines:null},
  };
  if (p === '/v1/chatstats/top') return ['Maple', 'Pinecone_Pat', 'lumen', 'harbor', 'quill', 'tidepool'].map((name, i) => ({ login: name.toLowerCase(), name, avatar: '', total: Math.round(2_400_000 / (i + 1.2)) }));
  if (p === '/v1/public/maplestream/chatstats') {
    const em = (pre, names) => names.map((n, i) => ({ id: `${pre}${i}`, name: n, uses: Math.round(9000 / (i + 1)), url: '' }));
    return {
      channel: { login: 'maplestream', name: 'Maple', avatar: '', banner: '' }, since: now - 220 * 864e5, total: 1_284_210, perSecond: 1.42, live: true,
      chatters: ['mossy_moss', 'quietfox', 'pixelpanda', 'nightowl_88', 'saffron', 'gusto', 'fig', 'pebble'].map((name, i) => ({ login: name, name, messages: Math.round(31000 / (i + 1.3)) })),
      emotes: { twitch: em('t', ['mapleHi', 'mapleTea', 'mapleLove', 'LUL', 'Kappa']), '7tv': em('s', ['catJAM', 'peepoHappy', 'OMEGALUL']), bttv: [], ffz: [] },
      commands: [{ name: 'lurk', uses: 4120 }, { name: 'moos', uses: 2380 }, { name: 'discord', uses: 610 }],
      hashtags: [{ name: 'cozy', uses: 210 }, { name: 'teatime', uses: 88 }],
      imported: { messages: 820_000, chatters: 6400 },
    };
  }
  if (p === '/v1/apps') return [
    { id: 'a1', name: 'moomu Control', createdAt: now - 30 * 864e5, lastUsedAt: now - 2 * 3600000 },
    { id: 'a2', name: 'Stream Deck', createdAt: now - 3 * 864e5, lastUsedAt: null },
  ];
  if (p === '/v1/account/sign-in') return {
    email: null, emailVerifiedAt: null, username: 'maplestream', password: true, passwordUpdatedAt: now - 20 * 864e5,
    totp: true, totpSince: now - 18 * 864e5, recoveryLeft: 8,
    passkeys: [{ id: 'pk1', name: 'MacBook', synced: true, createdAt: now - 18 * 864e5, lastUsedAt: now - 864e5 }],
    platforms: [{ platform: 'twitch', login: 'maplestream', displayName: 'Maple' }, { platform: 'kick', login: 'maplestream', displayName: 'Maple' }],
    emailReady: false, recentUntil: null, methods: 4, sessions: 2, operator: false, rpId: 'moomu.live',
  };
  const m = p.match(/^\/v1\/channels\/[^/]+\/(.+)$/);
  if (!m) return undefined;
  const rest = m[1];
  if (rest === 'stats') return stats(Number(u.searchParams.get('days') ?? 30));
  if (rest === 'streams') return { live: { startedAt: now - 2 * 3600000, endedAt: null, follows: 12, subs: 2, gifted: 0, bits: 0, raids: 0, raiders: 0, tips: 0, redemptions: 4, chatLines: 900, chatters: 132, peakViewers: 188 }, past: [] };
  if (rest === 'tips') return tips();
  if (rest === 'twitch') return { linked: true, features: [
    { feature: 'follows', on: true, problems: [] }, { feature: 'subs', on: true, problems: [] }, { feature: 'cheers', on: true, problems: [] },
    { feature: 'chat', on: true, problems: [] }, { feature: 'raids', on: true, problems: [] }, { feature: 'stream', on: true, problems: [] },
  ] };
  if (rest === 'team') return { max: 25, team: [
    { id: 'm1', login: 'pinecone_pat', name: 'Pinecone_Pat', avatar: '', role: 'moderator', addedAt: now - 40 * 864e5, joined: true },
    { id: 'm2', login: 'lumen', name: 'lumen', avatar: '', role: 'editor', addedAt: now - 9 * 864e5, joined: false },
  ] };
  if (rest === 'discord') return {
    ready: false, connected: true, name: 'Maple’s Den', channelUrl: 'https://discord.com/channels/1/2', error: null,
    last: { kind: 'live', at: now - 26 * 3600000 }, live: ['kick'], messageMax: 500,
    available: ['kick','youtube','twitch'],
    sources: [{platform:'kick', name:'Maple on Kick', avatar:'', title:'Cozy mornings', category:'Minecraft', url:'https://kick.com/maplestream'}, {platform:'youtube',name:'Maple',avatar:'',title:'',category:'',url:'https://youtube.com/@maplestream'}],
    roles: [{ id: '11', name: 'Stream pings', color: 0 }, { id: '12', name: 'Mods', color: 0 }], addBotUrl: null,
    videoHook: null, videoRoles: [], youtube: 'Maple', videoError: null,
    settings: {
      live: true, message: '{name} is live on {platforms}! {link}', mention: 'role', mentionRole: '11', mentionCustom: '',
      headline: 'title', headlineText: '', ended: true, endedMessage: '', recapMessage: 'Thanks for hanging out!',
      liveFooter: '', watchLabel: '', endedDescription: '', endedFooter: '', recapTitle: '', thanksLabel: '',
      platforms: ['twitch', 'kick'], recap: true, recapMinMinutes: 30, videos: false, videoOwnChannel: false,
      videoMessage: 'New video: {title} {link}', videoFooter: '', videoMention: 'none', videoMentionRole: '', videoMentionCustom: '',
    },
  };
  if (rest === 'platforms') {
    const caps = (o) => ({ chatRead: true, chatSend: true, follows: true, subs: true, tips: true, raids: false, redemptions: false, moderation: true, liveStatus: true, ...o });
    return [
      { platform: 'kick', label: 'Kick', ready: true, enabled: true, canEditTitle: false, capabilities: caps({ redemptions: true }),
        account: { id: 'k1', login: 'maplestream', name: 'Maple', avatar: '', url: 'https://kick.com/maplestream', linkedAt: now - 9e8, live: false, followers: 1204, needsRelink: false } },
      { platform: 'twitch', label: 'Twitch', ready: true, enabled: true, home: true, capabilities: caps({ raids: true, redemptions: true }),
        account: { id: 't1', login: 'maplestream', name: 'Maple', avatar: '', url: 'https://twitch.tv/maplestream', linkedAt: now - 3e9, live: true, followers: 18420, needsRelink: false } },
      { platform: 'youtube', label: 'YouTube', ready: true, enabled: true, capabilities: caps({ follows: false, moderation: true }),
        account: { id: 'y1', login: 'maplestream', name: 'Maple', avatar: '', url: 'https://youtube.com/@maplestream', linkedAt: now - 2e8, live: false, needsRelink: false } },
    ];
  }
  if (rest === 'history') return u.searchParams.get('q') ? { headSeq: 500, events: events().slice(0, 3) } : { headSeq: 500, events: events() };
  if (rest === 'overlays') return overlays;
  if (rest === 'overlay') return { url: 'https://moomu.live/overlay/demo?token=preview-only' };
  if (rest === 'alert-settings') return { kinds: alertKinds };
  if (rest === 'channel-cover') return { cover: 'auto' };
  if (rest === 'media') return [
    { id: 'chime.mp3', name: 'chime.mp3', size: 48000, at: now - 86400000 },
    { id: 'confetti.webp', name: 'confetti.webp', size: 220000, at: now - 3 * 86400000 },
  ];
  if (rest === 'songs') return songs();
  if (rest === 'bot') return bot();
  if (rest === 'chat-alerts') return chatAlerts();
  if (rest === 'moderation') return moderation();
  if (rest === 'redeems') return redeems();
  if (rest === 'giveaways') return giveaways();
  if (rest === 'redeems/test') return { text: 'hello chat, check out my site', overlays: 1 };
  if (rest === 'loyalty') return loyalty();
  if (rest === 'loyalty/store') return store();
  if (rest === 'loyalty/viewers') return pointsViewers();
  if (/^loyalty\/viewers\/[^/]+\/ledger$/.test(rest)) return { entries: [
    { id: 3, delta: 120, reason: 'Watching', at: now - 3600000 },
    { id: 2, delta: -500, reason: 'Bought Pick a song', at: now - 86400000 },
    { id: 1, delta: 1000, reason: 'Won the raffle', at: now - 3 * 86400000 },
  ] };
  if (rest === 'moderation/try') return { rule: 'links', skipped: false, steps: [0, 300, 3600] };
  if (rest === 'moderation/log') return { entries: modLog() };
  if (rest === 'bot/quotes') return { quotes: [
    { id: 1, text: 'I have never once missed a jump in my life.', by: '', game: 'Celeste', at: now - 40 * 86400000 },
    { id: 2, text: 'The frog is load-bearing.', by: 'hazelnut', game: 'Outer Wilds', at: now - 12 * 86400000 },
    { id: 3, text: 'We do not talk about the second boss.', by: '', game: 'Hollow Knight', at: now - 2 * 86400000 },
  ] };
  if (rest === 'bot/try') return { reply: 'Come hang out on Discord: discord.gg/maple' };
  if (rest === 'viewer-media') return viewerMedia();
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
    ev(498, 11, 'subscriber', { actor: actor('pixelpanda'), amount: 14, platform: 'youtube', message: 'fourteen months of this chaos' }),
    ev(497, 20, 'cheer', { actor: actor('brisk'), amount: 500 }),
    ev(496, 31, 'redemption', { actor: actor('lemonade'), redemption: 'Hydrate', platform: 'kick' }),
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

const blockAlert = {
  name: 'Lime block', alerts: true, values: {},
  html: '<section id="a" class="a" hidden><p id="l"></p><h1 id="n"></h1><p id="d"></p></section>',
  css: '.a{position:fixed;inset:0;display:grid;align-content:end;gap:8px;padding:96px 128px;background:#bbf714;color:#000;font-family:"Plus Jakarta Sans",sans-serif}#l{margin:0;font-size:40px;font-weight:700}#n{margin:0;font-size:200px;line-height:.9;font-weight:800;letter-spacing:-.04em}#d{margin:0;font-size:56px}',
  js: "const a=document.getElementById('a');Moomu.on('alert',({view})=>{for(const k of ['l','n','d'])document.getElementById(k).textContent=view[{l:'label',n:'name',d:'detail'}[k]]||'';a.hidden=false;setTimeout(()=>{a.hidden=true;Moomu.done()},view.durationMs||5000)});",
  fields: '{}',
};
const followerCard = {
  name: 'Latest follower', alerts: false, values: {},
  html: '<div class="c"><span>Latest follower</span><strong id="w">pixelpanda</strong></div>',
  css: '.c{position:fixed;left:64px;bottom:64px;padding:24px 32px;border-radius:24px;background:#000;color:#fff;font:700 48px "Plus Jakarta Sans",sans-serif;display:flex;flex-direction:column}.c span{font-size:20px;color:#bbf714}',
  js: "Moomu.on('follow',(e)=>{document.getElementById('w').textContent=e.actor.displayName})",
  fields: '{}',
};
const overlays = [
  { id: 'spotlight', name: 'Spotlight', builtin: 'spotlight', values: {}, active: true, sounds: [] },
  { id: 'o1lime', name: 'Lime block', code: blockAlert, active: false, sounds: [] },
  { id: 'chat', name: 'Chat', builtin: 'chat', values: {}, sounds: [] },
  { id: 'o2card', name: 'Latest follower', code: followerCard, sounds: [{ on: 'follow', media: 'chime.mp3', volume: 0.8 }] },
];
const kind = (kind, label, extra = {}) => ({ kind, enabled: true, minAmount: 0, durationMs: 5000, label, template: '', showMessage: true, volume: 80, ...extra });
const alertKinds = [
  kind('follow', 'New follower', { sound: 'chime.mp3' }),
  kind('subscriber', 'New subscriber'),
  kind('communityGift', 'Gifted subs', { minAmount: 5 }),
  kind('cheer', 'Cheer', { minAmount: 100 }),
  kind('raid', 'Raid', { minAmount: 10, durationMs: 8000 }),
  kind('tip', 'Tip'),
  kind('charity', 'Charity'),
  kind('hypeTrain', 'Hype train', { enabled: false }),
];

const vmItem = (id, lane, source, title, author, by, paid, minsAgo, held = false) =>
  ({ id, lane, source, title, author, by, byId: by, byLogin: by, paid, held, at: now - minsAgo * 60000 });
function viewerMedia() {
  return {
    settings: {
      videos: { enabled: true, who: 'everyone', points: 500, tip: 3, maxSeconds: 180, maxQueue: 10, perViewer: 2, approve: true },
      clips: { enabled: true, who: 'everyone', cooldownS: 30, list: [
        { name: 'airhorn', file: 'chime.mp3', points: 100, tip: 0, enabled: true },
        { name: 'confetti', file: 'confetti.webp', points: 250, tip: 1, enabled: true },
        { name: 'bonk', file: 'chime.mp3', points: 0, tip: 0, enabled: false },
      ] },
      volume: 70, liveOnly: true,
    },
    queue: [
      vmItem('v2', 'video', 'dQw4w9WgXcQ', 'Lofi cat bakes bread for an hour', 'Slow Kitchen', 'quietfox', { type: 'points', points: 500 }, 4),
      vmItem('v3', 'video', 'aqz-KE-bpKQ', 'The longest domino run in our town', 'Neighbourhood Builds', 'pixelpanda', { type: 'tip', amount: '$5.00' }, 2),
      vmItem('v4', 'video', 'jNQXAC9IVRw', 'Frog orchestra, part two', 'Pond Notes', 'nightowl_88', { type: 'free' }, 1, true),
    ],
    playing: [{ item: vmItem('v1', 'video', 'ScMzIvxBSi4', 'Ten minutes of rain on a tin roof', 'Weather Room', 'mossy_moss', { type: 'points', points: 500 }, 6), started: now - 40000, deadline: now + 140000 }],
    paused: false,
    history: [
      vmItem('h1', 'clip', 'airhorn', 'airhorn', '', 'quietfox', { type: 'points', points: 100 }, 9),
      vmItem('h2', 'video', 'M7lc1UVf-VE', 'How a mechanical keyboard is made', 'Desk Shop', 'pixelpanda', { type: 'free' }, 22),
    ],
    overlays: 1, pointsOn: true, pointsName: 'moos', currency: 'USD',
  };
}

const song = (id, track, title, author, durationS, by, minsAgo) => ({ id, track, videoId: '', title, author, durationS, by, byId: by, at: now - minsAgo * 60000 });
function songs() {
  const playing = song(40, '4uLU6hMCjMI75M1A2tKUQC', 'Paper Lanterns', 'The Low Tides', 214, 'quietfox', 12);
  return {
    settings: { enabled: true, service: 'spotify', who: 'everyone', maxQueue: 25, maxPerUser: 2, maxDurationS: 420, liveOnly: true, voteskipVotes: 4 },
    now: { track: playing.track, title: playing.title, author: playing.author, durationMs: 214000, positionMs: 81000, playing: true, requestId: 40, at: now },
    playing,
    requests: [
      song(41, '1', 'Slow Motion Weekend', 'Harbour Lights', 198, 'pixelpanda', 8),
      song(42, '2', 'Copper Sky', 'Mae Okafor', 243, 'nightowl_88', 6),
      song(43, '3', 'Fig Tree', 'Small Hours', 176, 'mossy_moss', 3),
      song(44, '4', 'Nine Lives', 'The Kettle Club', 225, 'quietfox', 1),
    ],
    skipping: 1,
    history: [song(39, '5', 'Lemon Light', 'Juno Park', 201, 'tomatojam', 20), song(38, '6', 'Overpass', 'Static Garden', 233, 'brisk', 24)],
    spotify: { ready: true, name: 'Maple', needsPremium: false, needsReconnect: false },
    banned: [{ track: '7', title: 'Ten Hours of Static', author: 'White Noise Co' }],
  };
}

function bot() {
  const b = (name, group, about, usage, extra = {}) => ({ name, aliases: [], group, about, usage, level: 'everyone', min: 'everyone', cooldown: 5, on: true, needs: 'nothing', ...extra });
  return {
    settings: {
      enabled: true,
      commands: [
        { name: 'discord', aliases: ['dc'], reply: 'Come hang out on Discord: discord.gg/maple', level: 'everyone', cooldown: 30, userCooldown: 0, enabled: true, count: 412 },
        { name: 'schedule', aliases: [], reply: 'Live Tuesday, Thursday and Saturday from 7 PM Eastern.', level: 'everyone', cooldown: 0, userCooldown: 60, enabled: true, count: 98 },
        { name: 'lurk', aliases: [], reply: '${user} is lurking. Enjoy the cozy vibes!', level: 'everyone', cooldown: 0, userCooldown: 0, enabled: true, count: 1530 },
        { name: 'setup', aliases: ['pc'], reply: 'Full gear list is in the panels below the stream.', level: 'subscriber', cooldown: 60, userCooldown: 0, enabled: false, count: 7 },
      ],
      timers: [
        { id: 't1', name: 'Discord reminder', message: 'Our Discord is where clips and schedules land first: discord.gg/maple', interval: 30, lines: 5, liveOnly: true, enabled: true },
        { id: 't2', name: 'Follow nudge', message: 'Enjoying the stream? A follow helps a ton.', interval: 15, lines: 10, liveOnly: true, enabled: false },
      ],
      counters: [{ name: 'deaths', label: 'Deaths', value: 37, enabled: true }, { name: 'wins', label: 'Wins', value: 4, enabled: true }],
      quotes: { enabled: true, addLevel: 'moderator' },
      builtins: [],
    },
    sender: { kind: 'moomu', id: '1', login: 'moomubot' },
    timers: [{ id: 't1', nextAt: now + 12 * 60000 }, { id: 't2', waiting: 'off' }],
    live: true,
    builtins: [
      b('ask', 'fun', 'Answers a question with your AI.', '!ask <question>'),
      b('commands', 'commands', 'Links to every command viewers can use.', '!commands'),
      b('so', 'stream', 'Shouts out another streamer.', '!so <name>', { level: 'moderator', min: 'moderator' }),
      b('clip', 'stream', 'Makes a clip of the last 30 seconds.', '!clip', { needs: 'commands', cooldown: 30 }),
      b('title', 'stream', 'Shows or changes the stream title.', '!title [new title]', { needs: 'commands' }),
      b('uptime', 'info', 'How long you have been live.', '!uptime'),
      b('translate', 'fun', 'Translates a message.', '!translate [language]', { aliases: ['tr'] }),
      b('quote', 'quotes', 'Shows a saved quote.', '!quote [number or word]'),
      b('sr', 'music', 'Requests a song.', '!sr <song>'),
    ],
    permissions: { commands: 'missing', moderation: 'ok' },
    ask: { settings: { provider: 'anthropic', model: '', instructions: '', answerOffline: false }, keyHint: 'x7Qa' },
    chatbot: { aliases: ['ai'], mentions: true },
    shoutout: { settings: { message: 'Go check out ${name} at ${link}! They were last playing ${game}.', native: true, onRaid: true, minRaiders: 5, streamers: ['rowan', 'ashgrove'] }, native: 'ok' },
    translate: { settings: { aliases: ['tr'], engine: 'free' } },
  };
}

function chatAlerts() {
  const info = (id, label, def, variables, platform = 'twitch') => ({ id, label, default: def, variables, platform });
  const groups = [
    { id: 'follows', title: 'Follow alerts', desc: 'When someone follows you.', alerts: [
      info('kick_follow', 'Follow', '${user} just followed the stream!', ['user'], 'kick'),
      info('follow', 'Follow', 'Thanks for the follow, ${user}!', ['user']),
    ] },
    { id: 'subs', title: 'Subscriptions and memberships', desc: '', alerts: [
      info('kick_sub', 'Subscription', '${user} just subscribed!', ['user'], 'kick'),
      info('sub_1', 'New sub', 'Welcome to the herd, ${user}!', ['user', 'tier']),
      info('sub_prime', 'Prime sub', '${user} subscribed with Prime!', ['user']),
      info('youtube_member', 'New member', 'Welcome to the channel, ${user}!', ['user'], 'youtube'),
    ] },
    { id: 'support', title: 'Kicks, Supers and Jewels', desc: '', alerts: [
      info('kicks', 'Kicks', 'Thanks for the ${amount} Kicks, ${user}!', ['user', 'amount'], 'kick'),
      info('superchat', 'Super Chat', 'Thanks for the ${amount} Super Chat, ${user}!', ['user', 'amount'], 'youtube'),
      info('jewels', 'Jewels', 'Thanks for the ${amount} Jewels, ${user}!', ['user', 'amount'], 'youtube'),
    ] },
    { id: 'raids', title: 'Raid alerts', desc: 'When another streamer sends their viewers.', alerts: [info('raid', 'Raid', '${user} is raiding with ${viewers} viewers!', ['user', 'viewers'])] },
    { id: 'bits', title: 'Bits alerts', desc: 'Cheers in chat.', alerts: [info('bits', 'Cheer', '${user} cheered ${bits} bits!', ['user', 'bits'])] },
    { id: 'hype', title: 'Hype train alerts', desc: 'When a hype train starts and ends.', alerts: [info('hypeStart', 'Starts', 'A hype train is leaving the station!', [])] },
    { id: 'ads', title: 'Ad break alerts', desc: 'Before and after an ad break.', alerts: [info('adStart', 'Starts', 'Ads for ${count} seconds. Stretch and hydrate!', ['count'])] },
  ];
  const alerts = {};
  for (const g of groups) for (const a of g.alerts) alerts[a.id] = { enabled: g.id !== 'hype' && g.id !== 'ads', message: a.default };
  alerts.follow.message = 'Welcome in, ${user}! Grab a seat by the fire.';
  return {
    settings: { alerts, raidMin: 2, bitsMin: 100, charityMin: 0, watchStreakMin: 3, adAutomatic: false },
    groups, needsGrant: ['hype', 'ads'], permission: 'missing', sender: { kind: 'moomu', login: 'moomubot' },
  };
}

const standardRules = {
  links: true, caps: { on: true, min: 20, percent: 80 }, symbols: { on: true, min: 15, percent: 60 },
  emotes: { on: true, max: 15 }, length: { on: true, max: 400 }, repeats: { on: true, max: 20 }, zalgo: true,
};
function moderation() {
  return {
    settings: {
      preset: 'standard', rules: standardRules, exempt: 'subscriber', steps: [0, 300, 3600],
      words: ['spoilers', 'free followers', 'bigfollows'], allowedLinks: ['clips.twitch.tv', 'youtube.com'], notice: true,
      tuning: { links: { skip: 'vip', action: { kind: 'remove' } } }, regulars: 50,
    },
    permission: 'ok', operator: false, botLogin: 'moomubot',
    presets: [
      ['relaxed', { rules: { ...standardRules, caps: { on: false, min: 20, percent: 80 }, symbols: { on: false, min: 15, percent: 60 }, emotes: { on: false, max: 15 }, length: { on: false, max: 400 }, repeats: { on: false, max: 20 } }, exempt: 'subscriber', steps: [0, 60, 600], tuning: {} }],
      ['standard', { rules: standardRules, exempt: 'subscriber', steps: [0, 300, 3600], tuning: {} }],
      ['strict', { rules: { ...standardRules, caps: { on: true, min: 12, percent: 60 }, symbols: { on: true, min: 10, percent: 40 }, emotes: { on: true, max: 8 }, length: { on: true, max: 250 }, repeats: { on: true, max: 12 } }, exempt: 'vip', steps: [60, 600, 3600], tuning: {} }],
    ],
  };
}
function modLog() {
  const e = (id, mins, user, rule, message, action, seconds, extra = {}) => ({ id, at: now - mins * 60000, userId: user, user, rule, message, action, seconds, result: 'done', ...extra });
  return [
    e(9, 3, 'quick_follows', 'links', 'get 500 followers now at bigfollows dot com', 'timeout', 300),
    e(8, 9, 'Rowan', 'caps', 'WHY IS THE BOSS SO HARD', 'delete', 0),
    e(7, 40, 'spamtastic', 'words', 'free followers here', 'ban', 0),
    e(6, 70, 'Birch', 'emotes', 'catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM catJAM', 'delete', 0, { result: 'failed', detail: 'MoomuBot isn’t a moderator yet' }),
  ];
}

function loyalty() {
  const rule = (level = 'everyone') => ({ level, cooldown: null, globalCooldown: 0, minBet: null, maxBet: null });
  return {
    settings: {
      enabled: true, name: 'acorns', watch: 10, active: 5, follow: 100, sub: 500, gift: 250, cheer: 50, give: true,
      games: {
        gamble: true, roulette: true, duel: true, minBet: 10, maxBet: 5000, cooldown: 30,
        rules: { gamble: rule(), roulette: rule(), duel: rule() },
        odds: { gambleWinAt: 61, gambleWin: 200, gambleJackpot: 1000, rouletteColor: 200, rouletteNumber: 3600, duelWait: 60 },
        page: true, pageCooldown: 2, arcade: { crash:true, mines:true, plinko:true, slide:true, minBet:10, maxBet:5000 },
      },
      raffle: { enabled: true, duration: 60, maxAmount: 10000, start: 'A raffle for {points} {pointsname} started. Type !join', running: '{time} left to !join', end: '{winner} won {points} {pointsname}' },
    },
    permission: 'missing', live: true, botOn: true, viewers: 184, everyMinutes: 5,
  };
}
function store() {
  return {
    settings: { enabled: true, items: [
      { id: 'r1', name: 'Hydrate', description: 'I take a drink of water on stream', cost: 100, enabled: true, stock: null, cooldown: 10, input: false },
      { id: 'r2', name: 'Pick a song', description: '', cost: 500, enabled: true, stock: null, cooldown: 0, input: true },
      { id: 'r3', name: 'Choose the next game', description: '', cost: 5000, enabled: true, stock: 1, cooldown: 1440, input: true },
      { id: 'r4', name: 'Name a pet in game', description: '', cost: 2000, enabled: false, stock: 0, cooldown: 0, input: true },
    ] },
    pointsOn: true, pointsName: 'acorns', botOn: true, login: 'maplefox', pending: 3,
  };
}
function pointsViewers() {
  const v = (id, platform, name, balance, earned) => ({ id, platform, login: name.toLowerCase(), name, balance, earned });
  return { total: 1284, viewers: [
    v('t1', 'twitch', 'hazelnut', 48210, 61200), v('k1', 'kick', 'Rowan', 30115, 31800), v('y1', 'youtube', 'Cedar Lane', 22900, 25000),
    v('t2', 'twitch', 'Birch', 18400, 40210), v('t3', 'twitch', 'quietmoss', 9050, 9050), v('k2', 'kick', 'alder_k', 4400, 7900),
  ] };
}

function redeems() {
  const r = (id, kind, title, cost, extra = {}) => ({
    id, kind, title, prompt: '', cost, enabled: true, input: false, cooldown: 0, twitch: true, kick: true,
    onTwitch: { id: `t-${id}`, error: '' }, onKick: { id: `k-${id}`, error: '' }, icon: '', iconOnly: false, ...extra,
  });
  return {
    settings: {
      redeems: [
        r('tts', 'tts', 'Text to speech', 1000, { input: true, cooldown: 30 }),
        r('r1a2b3c', 'plain', 'Hydrate', 100, { icon: 'drop', iconOnly: true }),
        r('r4d5e6f', 'plain', 'Pick the next song', 1500, { icon: 'note', input: true, cooldown: 300 }),
        r('r7a8b9c', 'plain', 'Posture check', 250, { enabled: false, onKick: { id: '', error: 'Kick says that name is taken.' } }),
      ],
      tts: { maxChars: 150, words: ['spoiler', 'cringe'], wordMode: 'remove', readName: true, volume: 80, delayMs: 1000, alertSound: true },
      overlay: { enabled: true, sound: 'chime.mp3', volume: 60, durationMs: 6000, showCost: true, accent: '#1129d3' },
    },
    icons: [
      { id: 'gem', name: 'Gem', svg: '<path d="M7 4h10l4 5-9 11L3 9z"/><path d="M3 9h18M9.5 4 8 9l4 11 4-11-1.5-5"/>' },
      { id: 'mic', name: 'Microphone', svg: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/>' },
      { id: 'drop', name: 'Water', svg: '<path d="M12 3.5s-6.5 7-6.5 11.5a6.5 6.5 0 0 0 13 0C18.5 10.5 12 3.5 12 3.5z"/><path d="M9 15.5a3 3 0 0 0 3 3"/>' },
      { id: 'note', name: 'Music', svg: '<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>' },
    ],
    twitch: { linked: true, permission: 'ok' },
    kick: { linked: true, allowed: false },
    youtubeLinked: true,
  };
}

function giveaways() {
  const g = (id, prize, status, at, winners, entries, extra = {}) => ({
    id, settings: { prize, keyword: 'enter', level: 'everyone', cost: 0, subLuck: 2 }, status, openedAt: at,
    seedHash: '9f2c4e7a1b3d5f60718293a4b5c6d7e8f9012a3b4c5d6e7f8091a2b3c4d5e6f7',
    seed: winners.length ? '4b1e9d2a7c6f3e8b' : undefined, winners, entries, tickets: entries + 6, ...extra,
  });
  const w = (userId, name, round, at) => ({ userId, name, round, at });
  return {
    current: g(7, 'A Steam key for Hollow Knight', 'closed', now - 40 * 60000, [w('u3', 'pixelpanda', 1, now - 2 * 60000)], 23),
    entries: ['mossy_moss', 'quietfox', 'pixelpanda', 'nightowl_88', 'saffron', 'gusto', 'fig', 'pebble'].map((name, i) => ({ userId: `u${i + 1}`, name, tickets: i % 3 === 0 ? 2 : 1, at: now - i * 60000 })),
    past: [
      g(6, 'Signed poster', 'ended', now - 6 * 86400000, [w('u9', 'willow', 1, now - 6 * 86400000)], 41),
      g(5, 'Discord Nitro', 'cancelled', now - 13 * 86400000, [], 3),
    ],
    pointsOn: true, pointsName: 'moos', botOn: true,
  };
}
