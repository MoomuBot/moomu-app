import type { Platform } from '@/app/api';

import type { TimerPlatform } from './commands/types';

export interface ConnectionCheck {
  platform: Platform;
  name: string;
  login: string;
  enabled: boolean;
  live: boolean;
  state: 'connected' | 'off' | 'relink' | 'paused' | 'attention' | 'unavailable';
  detail: string;
  retryAt: number | null;
  action: 'relink' | 'refresh' | null;
}

export interface Checks {
  at: number;
  connections: ConnectionCheck[];
  bot: { enabled: boolean; commands: number; timers: number; timerPlatforms: TimerPlatform[] };
  alerts: { enabled: number; queued: number; connected: number; paused: boolean; muted: boolean };
  hasActivity: boolean;
}

const completionKey = (key: string) => 'moomu.setup.complete.' + key;
export function setupComplete(key: string) {
  try { return localStorage.getItem(completionKey(key)) === '1'; } catch { return false; }
}
export function setSetupComplete(key: string, complete: boolean) {
  try {
    if (complete) localStorage.setItem(completionKey(key), '1');
    else localStorage.removeItem(completionKey(key));
  } catch { /* The setup guide is still usable without local storage. */ }
}
