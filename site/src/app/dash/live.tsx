// The dashboard's live line to its channel: recent events, then each new one
// as it lands, and the state of the alert queue. One socket per open channel,
// shared by every page. It reconnects by itself, waiting longer each time.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useChannel } from './channel';
import type { SongsView } from './pages/Songs';

export type Kind =
  | 'follow' | 'subscriber' | 'giftedSub' | 'communityGift' | 'cheer'
  | 'tip' | 'redemption' | 'raid' | 'charity' | 'hypeTrain' | 'chat' | 'other';

export interface StreamEvent {
  seq: number;
  id: string;
  platform: string;
  kind: Kind;
  rawType: string;
  createdAt: string;
  actor?: { id: string; login: string; displayName: string };
  amount?: number;
  currency?: string;
  message?: string;
  tier?: string;
  gifted: boolean;
  sender?: string;
  redemption?: string;
  raw: Record<string, unknown> | null;
}

export interface AlertQueue {
  paused: boolean;
  muted: boolean;
  playing: number | null;
  queued: number;
  overlaysConnected: number;
  redeemPlaying?: number | null;
  redeemsQueued?: number;
  redeemOverlaysConnected?: number;
}

const PAGE = 50;

interface Live {
  songs?: SongsView;
  events: StreamEvent[];
  queue: AlertQueue | null;
  connected: boolean;
  loaded: boolean;
  /** Events above this seq arrived after the page opened. */
  freshFrom: number;
  more: boolean;
  loadingMore: boolean;
  loadMore: () => Promise<void>;
  setQueue: (q: AlertQueue) => void;
}

const Ctx = createContext<Live | null>(null);

export function LiveProvider({ active, children }: { active: boolean | 'songs'; children: ReactNode }) {
  const { channel, api } = useChannel();
  const [songs, setSongs] = useState<SongsView>();
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [queue, setQueue] = useState<AlertQueue | null>(null);
  const [connected, setConnected] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [freshFrom, setFreshFrom] = useState(Number.MAX_SAFE_INTEGER);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let stopped = false;
    let ws: WebSocket | null = null;
    let wait = 500;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let seen = 0;
    setSongs(undefined);
    setEvents([]);
    setQueue(null);
    setLoaded(false);
    setConnected(false);
    setMore(false);
    setFreshFrom(Number.MAX_SAFE_INTEGER);
    if (!active) return;

    const open = () => {
      if (stopped) return;
      ws = new WebSocket(api.socket());
      ws.onopen = () => ws?.send(JSON.stringify({ type: 'hello', role: 'feed', lastSeq: active === 'songs' ? undefined : seen }));
      ws.onmessage = (m) => {
        if (stopped) return;
        const f = JSON.parse(String(m.data));
        if (active === 'songs') {
          if (f.type === 'ready') wait = 500;
          if (f.type === 'songs') setSongs(f as SongsView);
          return;
        }
        if (f.type === 'event' && f.kind !== 'chat') {
          if (f.seq <= seen) return;
          seen = f.seq;
          setEvents((list) => [f as StreamEvent, ...list]);
        } else if (f.type === 'updated') {
          setEvents((list) => list.map((e) => (e.seq === f.seq ? (f as StreamEvent) : e)));
        } else if (f.type === 'ready') {
          wait = 500;
          setConnected(true);
          setQueue(f.state);
        } else if (f.type === 'state') {
          setQueue(f as AlertQueue);
        }
      };
      ws.onclose = (event) => {
        if (stopped) return;
        if (event.code === 4003 && event.reason === 'access changed') {
          // Check membership again without silently switching an open editor.
          const here = new URL(location.href);
          here.searchParams.set('channel', channel.key);
          location.replace(here.href);
          return;
        }
        setConnected(false);
        retry = setTimeout(open, wait);
        wait = Math.min(wait * 2, 10_000);
      };
    };

    // Song requests already load their own snapshot. Skip activity and replay.
    if (active === 'songs') open();
    else api
      .get<{ headSeq: number; events: StreamEvent[] }>(`history?filter=alerts&limit=${PAGE}`)
      .then((h) => {
        if (stopped) return;
        seen = h.headSeq;
        setFreshFrom(h.headSeq);
        setEvents(h.events);
        setMore(h.events.length === PAGE);
      })
      .catch(() => {})
      .finally(() => {
        if (stopped) return;
        setLoaded(true);
        open();
      });

    const ping = setInterval(() => {
      if (ws?.readyState === WebSocket.OPEN) ws.send('{"type":"ping"}');
    }, 30_000);

    return () => {
      stopped = true;
      clearTimeout(retry);
      clearInterval(ping);
      ws?.close(1000);
    };
  }, [active, api, channel.key]);

  const loadMore = useCallback(async () => {
    const last = events[events.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const h = await api.get<{ events: StreamEvent[] }>(`history?filter=alerts&limit=${PAGE}&before=${last.seq}`);
      setEvents((list) => [...list, ...h.events]);
      setMore(h.events.length === PAGE);
    } finally {
      setLoadingMore(false);
    }
  }, [api, events]);

  const value = useMemo(
    () => ({ songs, events, queue, connected, loaded, freshFrom, more, loadingMore, loadMore, setQueue }),
    [songs, events, queue, connected, loaded, freshFrom, more, loadingMore, loadMore],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLive() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLive outside LiveProvider');
  return v;
}
