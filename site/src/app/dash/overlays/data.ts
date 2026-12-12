// The channel's alerts and overlays, how each event plays, and the overlay
// link, loaded once and saved as they change.
import { createContext, createElement, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/app/toasts';
import { useChannel } from '../channel';
import { type EventSetting, makeActive, type Overlay } from './model';

type Status = 'saved' | 'saving' | 'error';

function useStore(active: boolean) {
  const { api, can } = useChannel();
  const showToast = useToast();
  const [list, setList] = useState<Overlay[] | undefined>(undefined);
  const [kinds, setKinds] = useState<EventSetting[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('saved');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const past = useRef<Overlay[][]>([]);
  const timer = useRef(0);
  const kindTimer = useRef(0);
  const edits = useRef(0);

  const load = useCallback(() => {
    setError(null);
    Promise.all([api.get<Overlay[]>('overlays'), api.get<{ kinds: EventSetting[] }>('alert-settings')]).then(
      ([o, s]) => {
        setList(o);
        setKinds(s.kinds);
      },
      (x: Error) => setError(x.message),
    );
    if (can.edit) api.get<{ url: string }>('overlay').then((r) => setUrl(r.url), () => setUrl(null));
  }, [api, can.edit]);

  // Loaded the first time a page needs it, and again for another channel.
  const [wanted, setWanted] = useState(active);
  useEffect(() => { if (active) setWanted(true); }, [active]);
  useEffect(() => {
    setList(undefined);
    setKinds(undefined);
    past.current = [];
    if (wanted) load();
  }, [load, wanted]);
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    window.clearTimeout(kindTimer.current);
  }, []);

  const send = useCallback((next: Overlay[]) => {
    const mine = ++edits.current;
    setStatus('saving');
    api.post<Overlay[]>('overlays', next).then(
      (saved) => {
        // A newer edit is on its way; let its answer win.
        if (mine !== edits.current) return;
        setList(saved);
        setStatus('saved');
        setSavedAt(Date.now());
      },
      (x: Error) => {
        if (mine !== edits.current) return;
        setStatus('error');
        showToast({ title: 'Your change didn’t save', description: x.message, status: 'error', action: { label: 'Try again', onClick: () => send(next) } });
      },
    );
  }, [api, showToast]);

  /** Change the list. Typing waits until it stops; a click saves at once. */
  const change = useCallback((fn: (l: Overlay[]) => Overlay[], opts: { now?: boolean } = {}) => {
    setList((cur) => {
      if (!cur) return cur;
      const next = fn(cur);
      if (next === cur) return cur;
      past.current = [...past.current.slice(-29), cur];
      window.clearTimeout(timer.current);
      setStatus('saving');
      if (opts.now) send(next);
      else timer.current = window.setTimeout(() => send(next), 700);
      return next;
    });
  }, [send]);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    window.clearTimeout(timer.current);
    setList(prev);
    send(prev);
  }, [send]);

  const setKind = useCallback((k: EventSetting, opts: { now?: boolean } = {}) => {
    setKinds((cur) => {
      if (!cur) return cur;
      const next = cur.map((x) => (x.kind === k.kind ? k : x));
      window.clearTimeout(kindTimer.current);
      setStatus('saving');
      kindTimer.current = window.setTimeout(() => {
        api.post<{ kinds: EventSetting[] }>('alert-settings', { kinds: next }).then(
          () => {
            setStatus('saved');
            setSavedAt(Date.now());
          },
          (x: Error) => {
            setStatus('error');
            showToast({ title: 'That event setting didn’t save', description: x.message, status: 'error' });
          },
        );
      }, opts.now ? 0 : 700);
      return next;
    });
  }, [api, showToast]);

  const showOnStream = useCallback((id: string) => change((l) => makeActive(l, id), { now: true }), [change]);

  const rotate = useCallback(async () => {
    const r = await api.post<{ url: string }>('overlay/rotate');
    setUrl(r.url);
    return r.url;
  }, [api]);

  return { list, kinds, error, reload: load, url, status, savedAt, change, undo, canUndo: past.current.length > 0, setKind, showOnStream, rotate };
}

export type Store = ReturnType<typeof useStore>;
const Ctx = createContext<Store | null>(null);

export function OverlaysProvider({ active, children }: { active: boolean; children: ReactNode }) {
  const store = useStore(active);
  return createElement(Ctx.Provider, { value: store }, children);
}

export function useOverlays() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useOverlays needs OverlaysProvider');
  return s;
}

/** The link OBS opens for one overlay. Every alert shares the alert link. */
export function useLinkFor() {
  const { url } = useOverlays();
  return useMemo(() => (o: Overlay, isAlertOverlay: boolean) => {
    if (!url) return null;
    if (isAlertOverlay) return url;
    return o.builtin === 'chat' || o.id === 'chat' ? `${url}&widget=chat` : `${url}&overlay=${encodeURIComponent(o.id)}`;
  }, [url]);
}
