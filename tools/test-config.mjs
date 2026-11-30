// Writes workers/edge/wrangler.test.toml: wrangler.toml without the Workers
// AI binding, for `npm run dev:test`. Wrangler always reaches AI remotely,
// which needs a Cloudflare API token, so without this the Worker cannot start
// in CI. Tip speech falls back as it does when AI fails, and nothing else in
// the tests uses AI.
import { readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../workers/edge/', import.meta.url);
const config = readFileSync(new URL('wrangler.toml', dir), 'utf8');
const without = config.replace(/^\[ai\]\r?\n(?:[^\[\r\n].*\r?\n)*/m, '');
if (without === config) throw new Error('No [ai] section found in workers/edge/wrangler.toml');
writeFileSync(
  new URL('wrangler.test.toml', dir),
  '# Made by tools/test-config.mjs for npm run dev:test. Do not edit.\n' + without,
);
