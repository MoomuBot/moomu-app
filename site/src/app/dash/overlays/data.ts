// The channel's alerts and overlays, how each event plays, and the overlay
// link, loaded once and saved as they change.
import { createContext, createElement, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/app/toasts';
import { useChannel } from '../channel';
import type { EventSetting, Overlay } from './model';
import { makeActive } from './selection';

type Status = 'saved' | 'saving' | 'error';

// Each endpoint saves a complete snapshot. Invalidate an old response as soon
// as typing starts, then serialize requests so the newest write also wins on disk.
function useSaveQueue(tail: { current: Promise<void> }) {
  const showToast = useToast();
  const [status, setStatus] = useState<Status>('saved');
  const [error, setError] = useState<string>();
  const version = useRef(0);
  const timer = useRef(0);
  const pending = useRef<() => void>(undefined);
  const failed = useRef<() => void>(undefined);
  const mounted = useRef(false);

  const reset = useCallback(() => {
    window.clearTimeout(timer.current);
    pending.current = failed.current = undefined;
    setError(undefined);
    version.current++;
  }, []);
  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    pending.current?.();
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      // Switching workspaces unmounts the provider. Dispatch the final edit
      // through its original channel API, even inside the debounce window.
      flush();
      mounted.current = false;
    };
  }, [flush]);

  const save = useCallback(<T,>(write: () => Promise<T>, accept: (saved: T) => void, now = false) => {
    reset();
    const mine = version.current;
    const send = () => {
      if (mine !== version.current) return;
      pending.current = failed.current = undefined;
      setError(undefined);
      setStatus('saving');
      tail.current = tail.current.then(async () => {
        if (mine !== version.current) return;
        try {
          const result = await write();
          if (mine !== version.current || !mounted.current) return;
          accept(result);
          setStatus('saved');
        } catch (x) {
          if (mine !== version.current) return;
          const message = x instanceof Error ? x.message : 'Couldn’t save your changes.';
          if (!mounted.current) {
            showToast({ title: 'The previous channel’s edits didn’t save', description: message, status: 'error' });
            return;
          }
          failed.current = send;
          setError(message);
          setStatus('error');
        }
      });
    };
    if (now) send();
    else {
      pending.current = send;
      setStatus('saving');
      timer.current = window.setTimeout(send, 700);
    }
  }, [reset, showToast, tail]);
  const clear = useCallback(() => {
    reset();
    setStatus('saved');
  }, [reset]);
  const retry = useCallback(() => failed.current?.(), []);
  return { status, error, save, clear, retry, flush };
}

function useStore(active: boolean) {
  const { api, can } = useChannel();
  const [list, setList] = useState<Overlay[] | undefined>(undefined);
  const [kinds, setKinds] = useState<EventSetting[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const tail = useRef(Promise.resolve());
  const designs = useSaveQueue(tail);
  const settings = useSaveQueue(tail);
  const status: Status = designs.status === 'error' || settings.status === 'error' ? 'error'
    : designs.status === 'saving' || settings.status === 'saving' ? 'saving' : 'saved';
  const saveError = designs.error ?? settings.error;
  const needsConfirmation = useRef(false);
  const latest = useRef<Overlay[] | undefined>(undefined);
  const latestKinds = useRef<EventSetting[] | undefined>(undefined);
  const past = useRef<{ id: string; list: Overlay[] }[]>([]);
  const generation = useRef(0);

  const flush = useCallback(() => {
    designs.flush();
    settings.flush();
  }, [designs.flush, settings.flush]);
  useEffect(() => {
    if (!active) flush();
  }, [active, flush]);
  useEffect(() => {
    if (status === 'saved') return;
    const hidden = () => { if (document.hidden) flush(); };
    const warn = (event: BeforeUnloadEvent) => {
      flush();
      event.preventDefault();
      event.returnValue = true;
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('beforeunload', warn);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('beforeunload', warn);
    };
  }, [status, flush]);

  const load = useCallback(() => {
    const mine = ++generation.current;
    setError(null);
    Promise.all([api.get<Overlay[]>('overlays'), api.get<{ kinds: EventSetting[] }>('alert-settings')]).then(
      ([o, s]) => {
        if (generation.current !== mine) return;
        latest.current = o;
        latestKinds.current = s.kinds;
        setList(o);
        setKinds(s.kinds);
      },
      (x: Error) => { if (generation.current === mine) setError(x.message); },
    );
    if (can.edit) api.get<{ url: string }>('overlay').then((r) => { if (generation.current === mine) setUrl(r.url); }, () => {});
  }, [api, can.edit]);

  // Loaded the first time a page needs it, and again for another channel.
  const [wanted, setWanted] = useState(active);
  useEffect(() => { if (active) setWanted(true); }, [active]);
  useEffect(() => {
    designs.clear();
    settings.clear();
    setUrl(null);
    latest.current = undefined;
    latestKinds.current = undefined;
    setList(undefined);
    setKinds(undefined);
    past.current = [];
    if (wanted) load();
    return () => { generation.current++; };
  }, [load, wanted, designs.clear, settings.clear]);

  const saveList = (next: Overlay[], now?: boolean, confirmedOnly = false) => {
    // An edit made during installation must build on the pending snapshot.
    // Only show a new marketplace item in the library after the POST succeeds.
    const previous = latest.current;
    needsConfirmation.current = false;
    latest.current = next;
    if (!confirmedOnly) setList(next);
    designs.save(async () => {
      try {
        return await api.post<Overlay[]>('overlays', next);
      } catch (error) {
        if (confirmedOnly && latest.current === next) {
          latest.current = previous;
          needsConfirmation.current = true;
        }
        throw error;
      }
    }, saved => {
      latest.current = saved;
      setList(saved);
    }, now);
  };

  const change = (fn: (l: Overlay[]) => Overlay[], opts: { now?: boolean; confirmedOnly?: boolean } = {}) => {
    const cur = latest.current;
    if (!cur || !can.edit) return;
    const next = fn(cur);
    if (next === cur) return;
    // Undo is local to the design being edited. Don't undo a create, delete
    // or switch of the active alert from another design's editor.
    const changed = cur.filter((o, i) => o !== next[i]);
    if (cur.length === next.length && changed.length === 1 && next.some(o => o.id === changed[0].id && o.active === changed[0].active)) {
      past.current = [...past.current.slice(-29), { id: changed[0].id, list: cur }];
    } else past.current = [];
    saveList(next, opts.now, opts.confirmedOnly);
  };
  const canUndo = (id: string) => past.current.at(-1)?.id === id;
  const undo = (id: string) => {
    if (can.edit && canUndo(id)) saveList(past.current.pop()!.list, true);
  };

  const setKind = (k: EventSetting, opts: { now?: boolean } = {}) => {
    if (!latestKinds.current || !can.edit) return;
    const next = latestKinds.current.map(x => x.kind === k.kind ? k : x);
    latestKinds.current = next;
    setKinds(next);
    settings.save(() => api.post('alert-settings', { kinds: next }), () => {}, opts.now);
  };

  const showOnStream = (id: string) => change((l) => makeActive(l, id), { now: true });

  const rotate = useCallback(async () => {
    const r = await api.post<{ url: string }>('overlay/rotate');
    setUrl(r.url);
    return r.url;
  }, [api]);

  // A failed marketplace write may have reached the server. Re-read its
  // snapshot before retrying. Never discard unrelated pending changes.
  const reload = () => {
    if (settings.status !== 'saved' || designs.status === 'saving' || (designs.status === 'error' && !needsConfirmation.current)) return;
    needsConfirmation.current = false;
    designs.clear();
    settings.clear();
    latest.current = undefined;
    latestKinds.current = undefined;
    past.current = [];
    setList(undefined);
    setKinds(undefined);
    load();
  };
  const retry = () => {
    settings.retry();
    if (needsConfirmation.current) reload();
    else designs.retry();
  };
  const showToast = useToast();
  const warned = useRef(false);
  useEffect(() => {
    if (!saveError) { warned.current = false; return; }
    // Pages within the editor have a persistent retry control. Only notify
    // once if a background write fails after leaving the overlay workspace.
    if (!active && !warned.current) {
      warned.current = true;
      showToast({ title: 'Overlay changes didn’t save', description: saveError, status: 'error' });
    }
  }, [active, saveError, showToast]);
  return { list, kinds, error, reload, url, status, saveError, retry, change, undo, canUndo, setKind, showOnStream, rotate };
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
    return o.id === 'chat' ? `${url}&widget=chat` : `${url}&overlay=${encodeURIComponent(o.id)}`;
  }, [url]);
}
