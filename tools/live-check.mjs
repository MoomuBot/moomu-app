// After a deploy: checks that the live site answers the public pages' API,
// so a release whose Worker or channel code did not take is caught by the
// deploy run instead of by a streamer. Reads public data only.
//
//   node tools/live-check.mjs https://moomu.live haruxee

import { readFileSync } from 'node:fs';

// Check the same versioned URLs the homepage uses, including both dashboard sizes.
const screenshots = JSON.parse(readFileSync(new URL('../web/src/screenshots.json', import.meta.url), 'utf8'));
const captures = Object.values(screenshots).map(path => ({
  path, expected: readFileSync(new URL('../web/public' + path.split('?')[0], import.meta.url)),
}));

const [site = 'https://moomu.live', login = 'haruxee'] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path, init) {
  const res = await fetch(`${site}${path}`, { ...init, headers: { 'User-Agent': 'moomu-live-check', ...(init?.headers ?? {}) } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text: text.slice(0, 300) };
}

async function once() {
  const problems = [];
  await Promise.all(captures.map(async ({ path, expected }) => {
    const res = await fetch(site + path, { headers: { 'User-Agent': 'moomu-live-check' } });
    if (!res.ok || !expected.equals(new Uint8Array(await res.arrayBuffer()))) {
      problems.push(`screenshot differs from this release: ${path} (HTTP ${res.status})`);
    }
  }));
  const profile = await get(`/v1/public/${login}/profile`);
  if (profile.status !== 200 || !profile.json) problems.push(`profile answered ${profile.status}: ${profile.text}`);
  else if (typeof profile.json.games !== 'boolean') problems.push('profile has no games flag, so the channel code is not the new one yet');
  const games = await get(`/v1/public/${login}/games`);
  if (games.status !== 200 || !games.json) problems.push(`games page answered ${games.status}: ${games.text}`);
  else if (typeof games.json.on !== 'boolean' || !games.json.key) problems.push(`games page answered without its fields: ${games.text}`);
  else {
    // Signed out, a play is refused before it reaches the channel.
    const play = await get(`/v1/games/${encodeURIComponent(games.json.key)}/slots`, {
      method: 'POST', headers: { Origin: site, 'Content-Type': 'application/json' }, body: '{"bet":10}',
    });
    if (play.status !== 401) problems.push(`a signed out play answered ${play.status}, not 401: ${play.text}`);
  }
  return { problems, games: games.json && { on: games.json.on, slots: games.json.slots?.on, blackjack: games.json.blackjack?.on, pointsName: games.json.pointsName }, profileGames: profile.json?.games };
}

let last;
for (let i = 0; i < 12; i++) {
  last = await once().catch((e) => ({ problems: [String(e)] }));
  if (last.problems.length === 0) {
    console.log(`live check passed: ${captures.length} screenshots matched, games page ${JSON.stringify(last.games)}, profile games ${last.profileGames}`);
    process.exit(0);
  }
  console.log(`try ${i + 1}: ${last.problems.join(' | ')}`);
  await wait(10_000);
}
console.log('::error::The live site does not match this release.');
process.exit(1);
