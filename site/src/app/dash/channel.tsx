// Which channel the dashboard is showing, and what this account may do there.
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { channel as callsFor, type ChannelRef, type Me, type ProfileUpdate } from '@/app/api';

const STORE = 'moomu.channel';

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
  const [key, setKey] = useState(() => {
    const saved = localStorage.getItem(STORE);
    return me.channels.some((c) => c.key === saved) ? saved! : me.channels[0]?.key;
  });
  const value = useMemo<Value | null>(() => {
    const channel = me.channels.find((c) => c.key === key) ?? me.channels[0];
    if (!channel) return null;
    const r = channel.role;
    return {
      me,
      channel: channel.profile ? { ...channel, name: channel.profile.name } : channel,
      updateProfile,
      can: { own: r === 'owner', edit: r === 'owner' || r === 'editor', moderate: r !== 'viewer' },
      api: callsFor(channel.key),
      switchTo: (k: string) => {
        localStorage.setItem(STORE, k);
        setKey(k);
      },
    };
  }, [me, key, updateProfile]);
  if (!value) return <>{children}</>;
  return <Ctx.Provider key={value.channel.key} value={value}>{children}</Ctx.Provider>;
}

export function useChannel() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useChannel outside the dashboard');
  return v;
}
