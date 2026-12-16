import { useLayoutEffect, useRef, useState } from 'react';
import { useToast } from '@/app/toasts';
import { useView } from '../kit';
import type { BotSettings, BotView } from './types';

type Edit = (settings: BotSettings) => BotSettings;
type Patch = (view: BotView) => BotView;
type Write = {
  path: string;
  body: (view: BotView) => unknown;
  patch?: Patch;
  resolve?: (view: BotView) => void;
  reject?: (error: unknown) => void;
};

/** All these endpoints return the entire bot. Order writes, including sends,
 * and replay pending edits over each reply so neither a poll nor a slow save
 * rolls a control back. The dashboard remounts this page per channel. */
export function useBot() {
  const resource = useView<BotView>('bot', 30_000);
  const showToast = useToast();
  const confirmed = useRef<BotView | undefined>(undefined);
  const writes = useRef<Write[]>([]);
  const [preview, setPreview] = useState<BotView>();
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (!writes.current.length) confirmed.current = resource.view;
  }, [resource.view]);

  const fail = (error: unknown) => showToast({
    title: 'That didn’t save', description: (error as Error).message, status: 'error',
  });
  const project = () => {
    const queue = writes.current;
    setPreview(queue.length
      ? queue.reduce((v, job) => job.patch ? job.patch(v) : v, confirmed.current!)
      : undefined);
  };
  const flush = async () => {
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    const queue = writes.current;
    while (queue.length) {
      const job = queue[0];
      const base = confirmed.current!;
      try {
        const result = await resource.api.post<BotView>(job.path, job.body(job.patch ? job.patch(base) : base));
        confirmed.current = result;
        job.resolve?.(result);
      } catch (error) {
        // Drop only the failed edit. Later requests use the last confirmed data.
        (job.reject ?? fail)(error);
      }
      queue.shift();
      resource.set(confirmed.current);
      project();
    }
    window.removeEventListener('beforeunload', warn);
  };
  const enqueue = (job: Write) => {
    const queue = writes.current;
    const last = queue.at(-1);
    // Combine adjacent quick changes waiting behind an in-flight write.
    // Explicit actions (save, delete, send) always get their own request.
    if (queue.length > 1 && last?.path === job.path && last.patch && job.patch && !last.resolve && !job.resolve) {
      const before = last.patch;
      const after = job.patch;
      last.patch = (v) => after(before(v));
    } else {
      queue.push(job);
    }
    project();
    if (queue.length === 1) void flush();
  };
  const post = (path: string, body?: unknown) => new Promise<BotView>((resolve, reject) =>
    enqueue({ path, body: () => body, resolve, reject }));
  const update = (path: string, patch: Patch, body: Write['body']) => enqueue({ path, patch, body });
  const change = (edit: Edit) => enqueue({
    path: 'bot',
    patch: (v) => ({ ...v, settings: edit(v.settings) }),
    body: (v) => v.settings,
  });
  const save = async (edit: Edit, done: string, undo?: Edit): Promise<boolean> => {
    try {
      await new Promise<BotView>((resolve, reject) =>
        enqueue({ path: 'bot', body: (v) => edit(v.settings), resolve, reject }));
      showToast({
        title: done, status: 'success',
        action: undo ? { label: 'Undo', onClick: () => {
          if (active.current) void save(undo, 'Restored');
          else showToast({ title: 'Reopen chat bot to make changes', status: 'error' });
        } } : undefined,
      });
      return true;
    } catch (error) {
      fail(error);
      return false;
    }
  };
  // DeleteButton shows its success animation for any resolved promise, even
  // false. Let it reset on rejection after save has reported the failure.
  const remove = async (edit: Edit, done: string, undo: Edit) => {
    if (!await save(edit, done, undo)) throw new Error('Delete failed');
  };
  return { view: preview ?? resource.view, error: resource.error, reload: resource.reload, post, update, change, save, remove };
}

export type Bot = Pick<ReturnType<typeof useBot>, 'save' | 'remove' | 'post' | 'change' | 'update'> & { view: BotView; sender: string };
