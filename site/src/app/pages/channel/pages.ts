import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';
import { call, Problem } from '@/app/api';
import type { ChannelTab, Profile } from './Channel';
import type { Stats } from './ChatStats';
import type { Commands } from './Commands';
import type { Store } from './Leaderboard';
import type { Songs } from './Songs';
import { ready, type Load } from './shared';

// One copy per mounted channel. Only the public, non-personalized reads belong
// here. Never share game state or viewer lookups between visits to a tab.
function page<T>(request: () => Promise<T>, ttl: number) {
  let data: Load<T> = null;
  let pending: Promise<Load<T>> | undefined;
  let until = 0;
  const readers = new Set<() => void>();
  const publish = (next: Load<T>) => {
    data = next;
    for (const notify of readers) notify();
    return next;
  };
  function load(force = false) {
    if (pending) return pending;
    if (!force && Date.now() < until) return Promise.resolve(data);
    if (!ready(data) && data !== null) publish(null);
    pending = request().then(value => {
      until = Date.now() + ttl;
      return publish(value);
    }, error => {
      until = Date.now() + 1500;
      if (error instanceof Problem && error.status === 404) return publish('missing');
      // A failed background refresh must not displace a previously loaded panel.
      return ready(data) ? data : publish('failed');
    }).finally(() => { pending = undefined; });
    return pending;
  }
  return {
    read: () => data, load,
    retry: () => { void load(true); },
    subscribe: (notify: () => void) => {
      readers.add(notify);
      void load();
      return () => { readers.delete(notify); };
    },
  };
}

export function usePage<T>(source: ReturnType<typeof page<T>>, poll?: number) {
  const data = useSyncExternalStore(source.subscribe, source.read);
  useEffect(() => {
    if (!poll) return;
    const timer = window.setInterval(source.retry, poll);
    return () => clearInterval(timer);
  }, [source, poll]);
  return [data, source.retry] as const;
}

export function channelPages(login: string, entry: ChannelTab) {
  const url = '/v1/public/' + encodeURIComponent(login).replace('%40', '@');
  const combined = entry === 'store' || entry === 'leaderboard';
  const store = page(() => call<Store>('GET', url + (combined ? '?profile=1' : '')), 15_000);
  const stats = page(() => call<Stats>('GET', url + '/chatstats'), 15_000);
  const commands = page(() => call<Commands>('GET', url + '/commands'), 30_000);
  const songs = page(() => call<Songs>('GET', url + '/songs'), 5_000);
  const profile = page(async () => {
    // Direct links already include the cover. Older responses, or a disabled
    // section, can still fall back to the regular channel endpoint.
    if (combined) {
      const data = await store.load();
      if (ready(data) && typeof data.profile?.description === 'string') return data.profile;
    } else if (entry === 'stats') {
      const data = await stats.load();
      if (ready(data) && typeof data.channel?.description === 'string') return data.channel;
    } else if (entry === 'commands' || entry === 'songs') {
      void (entry === 'commands' ? commands : songs).load();
    }
    return call<Profile>('GET', url + '/profile');
  }, 30_000);
  return {profile, store, leaderboard:store, stats, commands, songs};
}

export const ChannelPages = createContext<ReturnType<typeof channelPages> | null>(null);
export function usePages() {
  const pages = useContext(ChannelPages);
  if (!pages) throw new Error('Missing channel');
  return pages;
}
