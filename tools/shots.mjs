// Temporary: before and after pictures of the public pages for review.
// Removed before merge. Serves two builds of the dashboard with `vite preview`
// (BEFORE_URL and AFTER_URL) and answers their API calls with made up data.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const out = new URL('../shots/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const names = ['Maplewood', 'juniper_rae', 'RowanPlays', 'hazelnut', 'Quill', 'ollie_the_otter', 'Sable', 'pixelpine', 'Tamsin', 'birchbark42'];
const profile = {
  login: 'haruxee', name: 'Haruxee', avatar: '', banner: '', description: 'Variety streamer. Cozy games, late nights, and a dog named Ginger.',
  bot: true, points: true, tips: true, live: true,
  platforms: [{ platform: 'youtube', label: 'YouTube', url: 'https://youtube.com/@haruxee', live: false }],
};
const store = {
  channel: 'Haruxee', pointsName: 'moos', storeOn: true,
  items: [
    { number: 1, name: 'Hydrate', description: 'Haruxee takes a sip of water.', cost: 500, stock: null, cooldown: 5, input: false },
    { number: 2, name: 'Pick the next game', description: 'Choose from the list on screen.', cost: 25000, stock: 3, cooldown: 1440, input: true },
  ],
  top: names.map((name, i) => ({ name, rank: i + 1, balance: Math.round(184230 / (1 + i * 0.62)) })),
};
const cmd = (name, text, extra = {}) => ({ name, aliases: [], text, usage: `!${name}`, level: 'everyone', cooldown: 0, builtin: false, ...extra });
const commands = {
  channel: 'Haruxee', login: 'haruxee',
  commands: [
    cmd('ask', 'Ask the AI a question and it answers in chat.', { builtin: true, usage: '!ask <question>', cooldown: 30 }),
    cmd('discord', 'Join the community: discord.gg/[PLACEHOLDER]'),
    cmd('lurk', '${user} is lurking. Enjoy the stream!', { aliases: ['afk'] }),
    cmd('socials', 'YouTube, TikTok and X are all @haruxee.'),
    cmd('specs', 'Ryzen 7 7800X3D, RTX 4070 Super, 32 GB of RAM.'),
    cmd('followage', 'How long you have followed the channel.', { builtin: true, usage: '!followage [name]' }),
    cmd('uptime', 'How long the stream has been live.', { builtin: true }),
    cmd('translate', 'Reply to a message with !translate to see it in English, or name a language.', { builtin: true, aliases: ['tr', 'english'], usage: '!translate [language]' }),
    cmd('sr', 'Request a song by name or Spotify link.', { builtin: true, usage: '!sr <song>', aliases: ['songrequest'] }),
    cmd('so', 'Shout out another streamer.', { builtin: true, level: 'moderator', usage: '!so <name>' }),
    cmd('settitle', 'Change the stream title.', { builtin: true, level: 'moderator', usage: '!settitle <title>' }),
    cmd('vipnight', 'VIP night starts at 9 PM. Bring snacks.', { level: 'vip', cooldown: 300 }),
    cmd('subgoal', 'At 50 subs Haruxee plays a horror game blindfolded.', { level: 'subscriber' }),
  ],
  counters: [{ name: 'deaths', label: 'Deaths', value: 47 }, { name: 'hugs', label: 'Hugs given', value: 1203 }],
};
const emote = (id, name, uses) => ({ id, name, uses, url: '' });
const stats = {
  channel: { login: 'haruxee', name: 'Haruxee', avatar: '', banner: '' },
  since: Date.UTC(2026, 10, 2), total: 482913, perSecond: 0.74, live: true,
  chatters: names.map((name, i) => ({ login: name.toLowerCase(), name, messages: Math.round(9312 / (1 + i * 0.5)) })),
  emotes: {
    twitch: [emote('1', 'LUL', 3201), emote('2', 'Kappa', 2210), emote('3', 'PogChamp', 1802), emote('4', 'BibleThump', 640)],
    '7tv': [emote('5', 'catJAM', 1902), emote('6', 'Clueless', 1203)], bttv: [], ffz: [],
  },
  commands: [{ name: 'lurk', uses: 812 }, { name: 'sr', uses: 640 }, { name: 'ask', uses: 233 }],
  hashtags: [{ name: 'cozy', uses: 88 }],
  imported: null,
};
const songs = {
  enabled: true, who: 'everyone', playing: true, positionMs: 64000, at: Date.now(),
  current: { title: 'Sunset Drive', author: 'Lofi Fields', track: 'x', videoId: '', durationS: 182, by: 'juniper_rae' },
  queue: [{ title: 'Night Bus', author: 'Pale Harbor', track: 'y', videoId: '', durationS: 201, by: 'Quill' }],
};
const top = names.slice(0, 8).map((name, i) => ({ login: name.toLowerCase(), name, total: Math.round(902341 / (1 + i * 0.7)) }));

function api(url) {
  const p = new URL(url).pathname;
  if (p === '/v1/me') return [401, { error: 'signed out' }];
  if (p.endsWith('/profile')) return [200, profile];
  if (p.endsWith('/commands')) return [200, commands];
  if (p.endsWith('/chatstats')) return [200, stats];
  if (p.endsWith('/songs')) return [200, songs];
  if (p === '/v1/chatstats/top') return [200, top];
  if (/^\/v1\/public\/[^/]+$/.test(p)) return [200, url.includes('viewer=') ? { ...store, viewer: { name: 'Quill', rank: 5, balance: 47237 } } : store];
  return [404, { error: 'none' }];
}

const pages = [
  ['leaderboard', '/haruxee/leaderboard'],
  ['commands', '/haruxee/commands'],
  ['chatstats', '/c/haruxee'],
  ['profile', '/haruxee'],
  ['songs', '/haruxee/songs'],
  ['chathome', '/c'],
  ['store', '/s/haruxee'],
  ['privacy', '/privacy'],
  ['device', '/device'],
];
const only = (process.env.SHOTS || '').split(',').filter(Boolean);

const browser = await chromium.launch();
for (const [label, base] of [['before', process.env.BEFORE_URL], ['after', process.env.AFTER_URL]]) {
  if (!base) continue;
  for (const [vw, vh, tag] of [[1280, 900, 'desk'], [390, 844, 'phone']]) {
    for (const theme of ['light', 'dark']) {
      if (tag === 'phone' && theme === 'dark') continue;
      const ctx = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1, colorScheme: theme });
      await ctx.addInitScript((t) => { try { localStorage.setItem('moomu.theme', t); } catch {} }, theme);
      await ctx.route('**/v1/**', (route) => {
        const [status, body] = api(route.request().url());
        return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      });
      const page = await ctx.newPage();
      for (const [name, path] of pages) {
        if (only.length && !only.includes(name)) continue;
        if (tag === 'phone' && !['leaderboard', 'commands', 'chatstats'].includes(name)) continue;
        await page.goto(base + path);
        await page.waitForTimeout(1200);
        const file = `${label}-${name}-${tag}-${theme}.png`;
        await page.screenshot({ path: out + file, fullPage: true });
        const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        console.log(`saved ${file}${wide ? '  (scrolls sideways)' : ''}`);
      }
      await ctx.close();
    }
  }
}
await browser.close();
