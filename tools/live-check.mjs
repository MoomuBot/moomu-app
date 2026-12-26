// After a deploy: checks that the live site answers the public pages' API,
// so a release whose Worker or channel code did not take is caught by the
// deploy run instead of by a streamer. Reads public data only.
//
//   node tools/live-check.mjs https://moomu.live haruxee

import { readFileSync, readdirSync } from 'node:fs';

// The homepage must link this release's script, so a deploy whose Worker did
// not take is caught. The build writes it to site/dist before deploying.
const dir = new URL('../site/dist/assets/chunks/', import.meta.url);
const chunks = readdirSync(dir);
const version = chunks.find(name => /^app-[\w-]+\.js$/.test(name));
const dashboard = chunks.find(name => /^Dashboard-[\w-]+\.js$/.test(name));
if (!version || !dashboard) throw Error('Build the site before verifying the deployment.');

const [site = 'https://moomu.live', login = 'haruxee'] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path, init) {
  const res = await fetch(`${site}${path}`, { ...init, headers: { 'User-Agent': 'moomu-live-check', ...(init?.headers ?? {}) } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text: text.slice(0, 300) };
}

// Check each board against its own metric without logging viewer details.
function ranked(rows, metric) {
  return Array.isArray(rows) && rows.every((row, i) =>
    ['twitch', 'kick', 'youtube'].includes(row?.platform) &&
    !Object.hasOwn(row, 'imported') &&
    Number.isSafeInteger(row[metric]) && row[metric] >= 0 &&
    (!i || rows[i - 1][metric] >= row[metric]));
}

async function once() {
  const problems = [];
  const home = await fetch(site + '/', { headers: { 'User-Agent': 'moomu-live-check' } });
  const page = await home.text();
  if (!home.ok) problems.push(`homepage answered ${home.status}`);
  else if (!page.includes('/assets/chunks/' + version)) problems.push('homepage does not link this release\'s script yet');
  else await Promise.all([version, dashboard].map(async name => {
    const res = await fetch(site + '/assets/chunks/' + name);
    if (!res.ok || !res.headers.get('content-type')?.includes('javascript')
        || !Buffer.from(await res.arrayBuffer()).equals(readFileSync(new URL(name,dir)))) {
      problems.push(name + ' does not match this release');
    }
  }));
  const unlink = await get('/auth/viewer/kick/unlink', {
    method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json' }, body: '{}',
  });
  if (unlink.status !== 401) problems.push(`viewer unlink needs a browser session, got ${unlink.status}`);
  const profile = await get(`/v1/public/${login}/profile`);
  if (profile.status !== 200 || !profile.json) problems.push(`profile answered ${profile.status}: ${profile.text}`);
  else if (typeof profile.json.games !== 'boolean') problems.push('profile has no games flag, so the channel code is not the new one yet');
  const chat = await get(`/v1/public/${login}/chatstats`);
  if (chat.status !== 200 || !ranked(chat.json?.chatters, 'messages') || Object.hasOwn(chat.json, 'imported')) {
    problems.push(`Chat leaderboard failed the platform and message order check (HTTP ${chat.status})`);
  }
  if (profile.json?.points) {
    const points = await get(`/v1/public/${login}`);
    const top = points.json?.top;
    if (points.status !== 200 || !ranked(top, 'balance') ||
        top.some(row => row.rank !== 1 + top.findIndex(other => other.balance === row.balance))) {
      problems.push(`Points leaderboard failed the platform, balance and rank check (HTTP ${points.status})`);
    }
  }
  // Check the raw HTML seen by link previews, without running client scripts.
  const share = '/assets/moomu-share.jpg?v=cut-glass-1';
  const hero = '/assets/moomu-glass.webp?v=cut-glass-1';
  const head = page.split('</head>')[0];
  const social = Object.fromEntries([...head.matchAll(/<meta\s+(?:name|property)="((?:og|twitter):[^"]+)"\s+content="([^"]*)"/gi)]
    .map(([, name, content]) => [name, content]));
  if (!social['og:title'] || !social['og:description'] || social['og:url'] !== site + '/' ||
      social['og:image'] !== site + share || social['og:image:secure_url'] !== site + share ||
      social['twitter:image'] !== site + share ||
      social['twitter:card'] !== 'summary_large_image') problems.push('Homepage social preview is missing or stale');
  const [statsPage, stats, inter, mono, image, glass] = await Promise.all([
    fetch(site + '/app/site-stats'),
    fetch(site + '/v1/operator/stats'),
    fetch(site + '/fonts/inter-latin-wght.woff2'),
    fetch(site + '/fonts/jetbrains-mono-wght.woff2'),
    fetch(site + share),
    fetch(site + hero),
  ]);
  if (!statsPage.ok || !(await statsPage.text()).includes('/assets/chunks/' + version)) problems.push('Site stats route is missing the current build');
  if (stats.status !== 401 || !stats.headers.get('cache-control')?.includes('no-store')) problems.push('Site stats must reject anonymous access without caching');
  for (const [name, font] of [['Inter', inter], ['JetBrains Mono', mono]]) {
    if (!font.ok || !font.headers.get('content-type')?.includes('font/woff2') ||
        Buffer.from(await font.arrayBuffer()).toString('ascii', 0, 4) !== 'wOF2') problems.push(name + ' failed to load');
  }
  if (!image.ok || !image.headers.get('content-type')?.includes('image/jpeg') ||
      !Buffer.from(await image.arrayBuffer()).equals(readFileSync(new URL('../site/dist' + share, import.meta.url)))) {
    problems.push('Social preview image does not match this release');
  }
  if (!glass.ok || !glass.headers.get('content-type')?.includes('image/webp') ||
      !Buffer.from(await glass.arrayBuffer()).equals(readFileSync(new URL('../site/dist' + hero, import.meta.url)))) {
    problems.push('Homepage glass image does not match this release');
  }
  const names = ['crash', 'mines', 'plinko', 'slide'];
  const games = await get(`/v1/public/${login}/games`);
  if (games.status !== 200 || !games.json) problems.push(`games page answered ${games.status}: ${games.text}`);
  else if (typeof games.json.on !== 'boolean' || !games.json.key) problems.push(`games page answered without its fields: ${games.text}`);
  else {
    for (const name of names) {
      if (typeof games.json[name]?.on !== 'boolean') problems.push(name + ' is missing from the games page');
    }
    if (games.json.plinko?.maxBalls !== 10) problems.push('multi-ball Plinko is not available yet');
    if ('slots' in games.json || 'blackjack' in games.json) problems.push('retired games are still present');
    // Signed out, a play is refused before it reaches the channel.
    const play = await get(`/v1/games/${encodeURIComponent(games.json.key)}/plinko`, {
      method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json' }, body: '{"bet":10,"rows":8}',
    });
    if (play.status !== 401) problems.push(`a signed out play answered ${play.status}, not 401: ${play.text}`);
  }
  return { problems, boards: profile.json?.points ? 'chat and points' : 'chat (points disabled)', games: games.json && { on: games.json.on, ...Object.fromEntries(names.map(name => [name, games.json[name]?.on])), pointsName: games.json.pointsName }, profileGames: profile.json?.games };
}

// An active channel's Durable Object can keep the previous version for five
// minutes even when the new site is already live. Allow that window without
// forcing a reconnect for active chat or overlay clients.
// https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/
const deadline = Date.now() + 6 * 60_000;
for (let i = 0; ; i++) {
  const last = await once().catch((e) => ({ problems: [String(e)] }));
  if (last.problems.length === 0) {
    console.log(`live check passed: site script ${version} matched, checked ${last.boards} rankings, Site stats route and access checks passed, homepage glass and social preview verified, Inter and JetBrains Mono served, games page ${JSON.stringify(last.games)}, profile games ${last.profileGames}`);
    process.exit(0);
  }
  console.log(`try ${i + 1}: ${last.problems.join(' | ')}`);
  if (Date.now() >= deadline) break;
  await wait(10_000);
}
console.log('::error::The live site does not match this release.');
process.exit(1);
