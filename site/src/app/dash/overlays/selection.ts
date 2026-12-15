import type { Overlay } from './model';

// The autosave provider stays mounted across routes. Keep it independent of the editor and widget sources.
export const isAlert = (o: Overlay) => o.builtin === 'alerts' || o.builtin === 'spotlight' || !!o.code?.alerts;
export const makeActive = (list: Overlay[], id: string) => list.map((o) => ({ ...o, active: o.id === id && isAlert(o) }));
