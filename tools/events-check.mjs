// After a deploy: checks that Twitch is delivering events (chat, follows,
// subs) to Moomu, and that the old workers.dev address still reaches Moomu
// for overlays already pasted into OBS. Reads public data only.
//
//   node tools/events-check.mjs https://moomu.live https://sylva-edge.haruxe.workers.dev

const [site = 'https://moomu.live', old = 'https://sylva-edge.haruxe.workers.dev'] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function status(base) {
  try {
    const res = await fetch(`${base}/v1/status/twitch`, { headers: { 'User-Agent': 'moomu-events-check' } });
    const text = await res.text();
    try { return { code: res.status, ...JSON.parse(text) }; } catch { return { code: res.status, text: text.slice(0, 200) }; }
  } catch (e) {
    return { code: 0, text: String(e) };
  }
}

let last = {};
let oldLast = {};
for (let i = 0; i < 24; i++) {
  last = await status(site);
  oldLast = await status(old);
  console.log(`try ${i + 1}: ${site} -> ${JSON.stringify(last)}; ${old} -> ${JSON.stringify(oldLast)}`);
  if (last.twitchEvents === 'enabled' && oldLast.code === 200) break;
  await wait(10000);
}
const problems = [];
if (last.twitchEvents !== 'enabled') problems.push(`Twitch events are ${last.twitchEvents ?? 'unknown'} (${JSON.stringify(last)})`);
if (oldLast.code !== 200) problems.push(`the old address did not answer (${JSON.stringify(oldLast)})`);
if (problems.length) {
  console.error(`events check failed: ${problems.join('; ')}`);
  process.exit(1);
}
console.log('events check passed: Twitch delivers to Moomu, and the old address answers');
