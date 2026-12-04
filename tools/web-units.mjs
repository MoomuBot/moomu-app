// Unit checks for dashboard code that has no DOM, run with
// `node --experimental-strip-types tools/web-units.mjs`.
import assert from 'node:assert/strict';
import { modSettings, modView, DEFAULT_REGULARS } from '../web/src/mod-shape.ts';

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

console.log('web units: ok');
