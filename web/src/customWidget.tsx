// Custom code widgets: the streamer's own HTML, CSS and JavaScript, run in a
// sandboxed frame (/overlay-frame) on stream and in the editor alike. The
// frame takes the code and live data by postMessage; see
// workers/edge/overlay/frame.html for the API the code gets. This file holds
// the starting code, the samples the previews play and the fields parser;
// the editor's code pane is codePane.tsx.

import type { CustomCode } from './api';

export const STARTER: CustomCode = {
  name: 'My widget',
  html: '<div class="box">\n  <span class="label">Latest follower</span>\n  <b id="who">Nobody yet</b>\n</div>',
  css: '.box {\n  display: flex; flex-direction: column; justify-content: center; height: 100vh;\n  padding: 0 24px; box-sizing: border-box; border-radius: 12px;\n  font: 600 28px/1.3 Inter, system-ui, sans-serif; color: #fff;\n  background: {{background}};\n}\n.label { font-size: 13px; letter-spacing: .06em; text-transform: uppercase; color: {{accent}}; }\n.pop { animation: pop .5s cubic-bezier(.2, .8, .2, 1); }\n@keyframes pop { from { opacity: 0; transform: translateY(10px) scale(.97); } }',
  js: "// Moomu.on('follow', fn) runs for each new follower. Also 'subscriber',\n// 'cheer', 'raid', 'chat', 'event' (all of them) and 'data'.\nconst who = document.getElementById('who');\nconst show = (name) => {\n  who.textContent = name;\n  who.classList.remove('pop');\n  void who.offsetWidth;\n  who.classList.add('pop');\n};\nMoomu.on('data', (d) => {\n  const f = d.latest.find((e) => e.kind === 'follow');\n  if (f) who.textContent = f.actor.displayName;\n});\nMoomu.on('follow', (e) => show(e.actor.displayName));",
  fields: '{\n  "accent": { "type": "colorpicker", "label": "Accent", "value": "#3ecf74" },\n  "background": { "type": "colorpicker", "label": "Background", "value": "rgba(22, 22, 24, 0.85)" }\n}',
  values: {},
  alerts: false,
};

const actor = (name: string, id: string) => ({ id, login: name.toLowerCase(), displayName: name });
let seq = 1_000_000;
const SAMPLE_LINES = [['Willow', 'hello chat!'], ['Maple', 'that was so clean'], ['Juniper', 'GG everyone'], ['Hazel', 'what game is next?']];
export const sampleEvent = (kind: string) => {
  const base = { seq: ++seq, receivedAt: Date.now(), kind };
  switch (kind) {
    case 'follow': return { ...base, actor: actor('Maple', '1') };
    case 'subscriber': return { ...base, actor: actor('Juniper', '2'), amount: 3, message: 'Three months!' };
    case 'communityGift': return { ...base, actor: actor('Aspen', '3'), amount: 5 };
    case 'cheer': return { ...base, actor: actor('Rowan', '4'), amount: 500, message: 'Cheer500 great stream' };
    case 'raid': return { ...base, actor: actor('Hazel', '5'), amount: 42 };
    case 'tip': return { ...base, actor: actor('Willow', '6'), amount: 10, currency: 'USD', message: 'That clutch was unreal' };
    case 'redemption': return { ...base, actor: actor('Birch', '7'), redemption: 'Hydrate' };
    case 'charity': return { ...base, actor: actor('Linden', '8'), amount: 25, currency: 'USD', raw: { charity_name: 'Good Trees' } };
    case 'hypeTrain': return { ...base, amount: 2 };
    default: {
      const [who, message] = SAMPLE_LINES[seq % SAMPLE_LINES.length];
      return { ...base, kind: 'chat', actor: actor(who, String(10 + (seq % SAMPLE_LINES.length))), message };
    }
  }
};
export const SAMPLE_DATA = {
  recent: [sampleEvent('raid'), sampleEvent('cheer'), sampleEvent('subscriber'), sampleEvent('follow')],
  latest: ['follow', 'subscriber', 'communityGift', 'cheer', 'raid'].map(sampleEvent),
  top: [{ kind: 'cheer', name: 'Rowan', amount: 500 }],
  chat: [sampleEvent('chat')],
  goal: null,
};
export const VIEW: Record<string, { label: string; name: string; detail: string }> = {
  follow: { label: 'New follower', name: 'Maple', detail: '' },
  subscriber: { label: 'New subscriber', name: 'Juniper', detail: '3 months' },
  communityGift: { label: 'Gifted subs', name: 'Aspen', detail: 'gave 5 subs' },
  cheer: { label: 'Cheer', name: 'Rowan', detail: '500 bits' },
  raid: { label: 'Raid', name: 'Hazel', detail: 'with 42 viewers' },
  tip: { label: 'Tip', name: 'Willow', detail: '$10.00' },
  redemption: { label: 'Reward', name: 'Birch', detail: 'Hydrate' },
  charity: { label: 'Charity', name: 'Linden', detail: 'Donated 25 USD to Good Trees' },
  hypeTrain: { label: 'Hype train', name: 'Hype train', detail: 'Level 2 and climbing' },
};

export type Send = (m: Record<string, unknown>) => void;

/** Send a test event (or, in alert mode, a test alert) to a preview. */
export function testEvent(send: Send, kind: string, alerts: boolean, durationMs = 5000) {
  const e = sampleEvent(kind);
  if (alerts && kind !== 'chat') {
    send({ type: 'alert', id: e.seq, event: e, view: { ...VIEW[kind], message: (e as { message?: string }).message, durationMs } });
  } else {
    send({ type: 'event', event: e });
  }
}

export interface Field {
  type?: string; label?: string; value?: unknown; options?: Record<string, string>;
  min?: number; max?: number; step?: number; group?: string;
}

export function parseFields(text: string): { fields: Record<string, Field>; error: string | null } {
  if (!text.trim()) return { fields: {}, error: null };
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { fields: {}, error: 'Fields must be a JSON object.' };
    return { fields: v as Record<string, Field>, error: null };
  } catch (x) {
    return { fields: {}, error: `Fields are not valid JSON: ${(x as Error).message}` };
  }
}
