import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/motion/button/base';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { useChannel } from './channel';
import { useUnsavedChanges } from './unsaved';

type Api = ReturnType<typeof useChannel>['api'];
type Draft<S> = { value: S; invalid?: string; error?: string };
type Options<S> = {
  delay?: number;
  validate?: (draft: S) => string | undefined;
  reconcile?: (current: S, sent: S, saved: S) => S;
};

// One writer per channel endpoint, also when the creator quickly leaves and
// reopens the page. A channel switch gets a different API object. Never store
// drafts (which can include private settings) in persistent browser storage.
const writers = new WeakMap<Api, Map<string, unknown>>();

function writer<V, S>(api: Api, path: string, pick: (view: V) => S, toast: ReturnType<typeof useToast>) {
  let draft: Draft<S> | undefined;
  let sending = false;
  let timer: number | undefined;
  let reconcile: Options<S>['reconcile'];
  const receivers = new Map<(view: V, sent: S) => void, (pending?: Draft<S>) => void>();
  const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
  function notify() {
    if (draft && !draft.error && !draft.invalid) window.addEventListener('beforeunload', warn);
    else window.removeEventListener('beforeunload', warn);
    for (const update of receivers.values()) update(draft);
  }

  async function send() {
    if (!draft || draft.invalid || draft.error || sending || timer !== undefined) return;
    const sent = draft;
    sending = true;
    try {
      const result = await api.post<V>(path, sent.value);
      const saved = pick(result);
      if (draft === sent) draft = undefined;
      else if (draft) {
        const value = reconcile?.(draft.value, sent.value, saved) ?? draft.value;
        draft = JSON.stringify(value) === JSON.stringify(saved) ? undefined : { ...draft, value };
      }
      for (const receive of receivers.keys()) receive(result, sent.value);
    } catch (e) {
      // A newer, complete draft supersedes the failed one. Only stop when
      // the latest write failed, and keep that draft intact for retry.
      if (draft === sent) {
        draft = { ...sent, error: (e as Error).message || 'Please try again.' };
        if (!receivers.size) toast({ title: 'Settings couldn’t be saved', description: draft.error, status: 'error' });
      }
    } finally {
      sending = false;
      notify();
      if (draft && !draft.invalid && !draft.error && timer === undefined) void send();
    }
  }

  return {
    read: () => draft,
    listen(receive: (view: V, sent: S) => void, update: (pending?: Draft<S>) => void) {
      receivers.set(receive, update);
      update(draft);
      return () => {
        receivers.delete(receive);
        if (!receivers.size && timer !== undefined) {
          window.clearTimeout(timer);
          timer = undefined;
          void send();
        }
      };
    },
    change(value: S, original: S, options: Options<S>) {
      window.clearTimeout(timer);
      timer = undefined;
      // Returning to the original while a write is pending must still send
      // the reversal. A lost response also leaves server state uncertain.
      if (!sending && !draft?.error && JSON.stringify(value) === JSON.stringify(original)) {
        draft = undefined;
      } else {
        reconcile = options.reconcile;
        draft = { value, invalid: options.validate?.(value) };
        if (!draft.invalid) timer = window.setTimeout(() => {
          timer = undefined;
          void send();
        }, options.delay ?? 650);
      }
      notify();
    },
    discard() {
      if (sending || !(draft?.error || draft?.invalid)) return;
      draft = undefined;
      notify();
    },
    retry() {
      if (!draft?.error || sending) return;
      draft = { value: draft.value };
      notify();
      void send();
    },
  };
}

export function useAutosave<V, S>(path: string, view: V | undefined, pick: (view: V) => S,
  onSaved: (view: V, sent: S) => void, options: Options<S> = {}) {
  const { api, can } = useChannel();
  const toast = useToast();
  const queue = useMemo(() => {
    let endpoints = writers.get(api);
    if (!endpoints) writers.set(api, endpoints = new Map());
    if (!endpoints.has(path)) endpoints.set(path, writer(api, path, pick, toast));
    return endpoints.get(path) as ReturnType<typeof writer<V, S>>;
  }, [api, path, pick, toast]);
  // Batch the server view and pending snapshot into the same React render.
  // Clearing the draft first could briefly show the previous server value.
  const [pending, setPending] = useState(queue.read);
  useLayoutEffect(() => queue.listen(onSaved, setPending), [queue, onSaved]);
  const current = useRef({ view, options });
  useLayoutEffect(() => { current.current = { view, options }; });
  useUnsavedChanges(!!pending?.error || !!pending?.invalid);
  const setDraft = useCallback((change: S | ((current: S) => S)) => {
    const { view, options } = current.current;
    if (!can.edit || !view) return;
    const original = pick(view);
    const value = typeof change === 'function'
      ? (change as (current: S) => S)(queue.read()?.value ?? original)
      : change;
    queue.change(value, original, options);
  }, [can.edit, pick, queue]);
  const notice = pending?.error ? <Notice tone="error">
    Changes haven’t been saved. {pending.error}{' '}
    <Button variant="plain" className="underline" onClick={queue.retry}>Retry</Button>{' '}
    <Button variant="plain" className="underline" onClick={queue.discard}>Discard</Button>
  </Notice> : pending?.invalid ? <p className="sr-only" role="status">{pending.invalid}</p> : null;
  return { draft: pending?.value ?? (view ? pick(view) : undefined), setDraft, pending: !!pending, notice };
}
