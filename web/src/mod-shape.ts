// Moderation settings as the dashboard expects them, whatever shape arrived.
// Settings saved before a field existed, or a page served by a newer build
// than the server it talks to (for a moment during a deploy), can leave fields
// out. Each missing one takes the value the server would give it.

import type { ModSettings, ModView } from './api';

/** Messages Moomu has to have seen before a chatter counts as a regular. */
export const DEFAULT_REGULARS = 50;

type Loose<T> = { [K in keyof T]?: T[K] | null };

export function modSettings(s: Loose<ModSettings>): ModSettings {
  return {
    ...(s as ModSettings),
    words: s.words ?? [],
    allowedLinks: s.allowedLinks ?? [],
    notice: s.notice ?? true,
    tuning: s.tuning ?? {},
    regulars: s.regulars ?? DEFAULT_REGULARS,
  };
}

export function modView(v: ModView): ModView {
  return {
    ...v,
    settings: modSettings(v.settings),
    presets: (v.presets ?? []).map(([id, p]) => [id, { ...p, tuning: p.tuning ?? {} }]),
  };
}
