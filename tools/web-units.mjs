// Unit checks for dashboard code that has no DOM, run with
// `node --experimental-strip-types tools/web-units.mjs`.
import assert from 'node:assert/strict';
import { modSettings, modView, DEFAULT_REGULARS } from '../web/src/mod-shape.ts';
import { dataCodewords, formatBits, qrModules, qrPath, rsRemainder, versionBits } from '../web/src/qr.ts';

// Moderation settings saved before per-filter tuning and regulars existed.
const old = {
  preset: 'custom',
  rules: { links: true, caps: { on: true, min: 20, percent: 80 }, symbols: { on: true, min: 15, percent: 60 },
    emotes: { on: true, max: 15 }, length: { on: true, max: 400 }, repeats: { on: true, max: 20 }, zalgo: true },
  exempt: 'vip', steps: [0, 300, 1800],
};
const s = modSettings(old);
assert.deepEqual(s.tuning, {});
assert.equal(s.tuning.links, undefined, 'reading a filter of old settings does not throw');
assert.equal(s.regulars, DEFAULT_REGULARS);
assert.deepEqual(s.words, []);
assert.deepEqual(s.allowedLinks, []);
assert.equal(s.notice, true);
assert.equal(s.exempt, 'vip', 'what was saved is kept');

// Saved fields win over the defaults.
const tuned = modSettings({ ...old, tuning: { links: { skip: 'regular', action: { kind: 'ban' } } }, regulars: 5, notice: false });
assert.equal(tuned.tuning.links.action.kind, 'ban');
assert.equal(tuned.regulars, 5);
assert.equal(tuned.notice, false);

// A whole view from an older server: no tuning on the settings or the presets.
const v = modView({ settings: old, permission: 'ok', operator: false, presets: [['standard', { rules: old.rules, exempt: 'vip', steps: [0, 300, 1800] }]] });
assert.deepEqual(v.settings.tuning, {});
assert.deepEqual(v.presets[0][1].tuning, {});

// QR codes (Settings > Two-factor). Known values from the QR Code standard
// and the worked "HELLO WORLD" 1-M example.
assert.deepEqual(rsRemainder([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10),
  [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map((m) => formatBits(m).toString(2).padStart(15, '0')), [
  '101010000010010', '101000100100101', '101111001111100', '101101101001011',
  '100010111111001', '100000011001110', '100111110010111', '100101010100000']);
assert.equal(versionBits(7), 0b000111110010010100);
assert.deepEqual([1, 5, 10].map(dataCodewords), [16, 86, 216]);
{
  const uri = 'otpauth://totp/Moomu:keymaster?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Moomu';
  const m = qrModules(uri);
  const size = m.length;
  assert.equal(size, 37, 'version 5 for an 82 byte link');
  // Finder patterns in three corners, with the dark module beside the lower one.
  for (const [x, y] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    assert.ok(m[y][x] && m[y + 6][x + 6] && !m[y + 1][x + 1] && m[y + 3][x + 3]);
  }
  assert.ok(m[size - 8][8]);
  // Both copies of the format bits agree and name level M.
  const read = (cells) => cells.reduce((a, [x, y], i) => a | ((m[y][x] ? 1 : 0) << i), 0);
  const first = read([[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]]);
  const second = read([...Array.from({ length: 8 }, (_, i) => [size - 1 - i, 8]), ...Array.from({ length: 7 }, (_, i) => [8, size - 7 + i])]);
  assert.equal(first, second);
  const mask = [0, 1, 2, 3, 4, 5, 6, 7].find((k) => formatBits(k) === first);
  assert.ok(mask !== undefined, 'the format bits are a level M pattern');
  assert.deepEqual(qrModules(uri, mask), m, 'the chosen mask is the one drawn');
  assert.match(qrPath(uri).d, /^M\d+ \d+h1v1h-1z/);
  assert.equal(qrPath(uri).size, 45);
}

console.log('web units: ok');
