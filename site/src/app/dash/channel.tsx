// Which channel the dashboard is showing, and what this account may do there.
import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useState } from 'react';
import { channel as callsFor, type ChannelRef, type Me, type ProfileUpdate } from '@/app/api';
import { A, confirmLeavingEditor, go, useQuery } from '@/app/router';

const STORE = 'moomu.channel';

function remember(key: string) {
  try { sessionStorage.setItem(STORE, key); } catch { /* Storage is optional. */ }
  try { localStorage.setItem(STORE, key); } catch { /* Current tab still works. */ }
}

export interface Can {
  /** Owner only: money, team, deleting. */
  own: boolean;
  /** Owner or editor: change settings and designs. */
  edit: boolean;
  /** Anyone but a viewer: act on the live stream (skip, pause, moderate). */
  moderate: boolean;
}

interface Value {
  me: Me;
  channel: ChannelRef;
  can: Can;
  api: ReturnType<typeof callsFor>;
  updateProfile: ProfileUpdate;
  switchTo: (key: string) => void;
}

const Ctx = createContext<Value | null>(null);

export function ChannelProvider({ me, children, updateProfile }: { me: Me; children: ReactNode; updateProfile: ProfileUpdate }) {
  const targets = useQuery().getAll('channel');
  const requested = targets.length > 1 ? '' : targets[0];
  const [chosen, setKey] = useState(() => {
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(STORE) || localStorage.getItem(STORE); } catch { /* Defaults below. */ }
    return me.channels.find(c => c.key === saved)?.key ?? me.channels.find(c => c.role === 'owner')?.key ?? me.channels[0]?.key;
  });
  // Resolve explicit links before mounting any page that could act on a channel.
  const key = requested ?? chosen;
  useLayoutEffect(() => {
    if (!requested || !me.channels.some(c => c.key === requested)) return;
    remember(requested);
    setKey(requested);
  }, [me, requested]);
  const api = useMemo(() => callsFor(key), [key]);
  const value = useMemo<Value | null>(() => {
    const channel = me.channels.find((c) => c.key === key);
    if (!channel) return null;
    const r = channel.role;
    return {
      me,
      channel: channel.profile ? { ...channel, name: channel.profile.name } : channel,
      updateProfile,
      can: { own: r === 'owner', edit: r === 'owner' || r === 'editor', moderate: r !== 'viewer' },
      api,
      switchTo: (k: string) => {
        if (k === key || !me.channels.some(c => c.key === k) || !confirmLeavingEditor()) return;
        remember(k);
        setKey(k);
        // A connection or action selected for another channel must not be carried across.
        if (new URLSearchParams(location.search).has('channel')) go(location.pathname, { replace: true });
      },
    };
  }, [me, key, updateProfile, api]);
  if (!value) return <main className="mx-auto flex min-h-dvh max-w-lg flex-col justify-center gap-5 px-6">
    <h1 className="text-3xl font-semibold tracking-tight">This channel isn’t available</h1>
    <p className="text-muted-foreground">The link is for a channel this account can’t open. Check which account you’re using in the desktop app and in this browser.</p>
    <A className="font-medium text-brand-ink" href="/app">Open my dashboard</A>
    <A className="font-medium text-brand-ink" href={'/signin?next=' + encodeURIComponent(location.pathname + location.search)}>Sign in with another account</A>
  </main>;
  return <Ctx.Provider key={value.channel.key} value={value}>{children}</Ctx.Provider>;
}

export function useChannel() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useChannel outside the dashboard');
  return v;
}
