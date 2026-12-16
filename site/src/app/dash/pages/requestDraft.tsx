import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button } from '@/components/motion/button/base';
import { StatefulButton, type ButtonState } from '@/components/motion/button/stateful';
import { useUnsavedChanges } from '../unsaved';

// The queue keeps updating while the settings are being edited. Overlay only
// changed fields so a refresh or a change in Control can still come through.
function changes<T extends object>(edits: Partial<T>, base: Partial<T>): Partial<T> {
  let next = edits;
  for (const key of Object.keys(edits) as (keyof T)[]) {
    const value = edits[key];
    if (value === base[key] || (typeof value === 'object' && JSON.stringify(value) === JSON.stringify(base[key]))) {
      if (next === edits) next = { ...edits };
      delete next[key];
    }
  }
  return next;
}

export type RequestUpdate<T> = (patch: Partial<T> | ((current: T) => Partial<T>)) => void;

export function useRequestDraft<T extends object>(live: T | undefined, persist: (settings: T, patch: Partial<T>) => Promise<boolean>) {
  const [edits, setEdits] = useState<Partial<T>>({});
  const [state, setState] = useState<ButtonState>('idle');
  const saving = state === 'loading';
  const settings = live && { ...live, ...edits };
  const dirty = !!live && Object.keys(edits).length > 0;
  useUnsavedChanges(dirty || saving);

  useEffect(() => {
    if (!live || saving) return;
    setEdits(old => Object.keys(old).length ? changes(old, live) : old);
  }, [live, saving]);

  const update = useCallback<RequestUpdate<T>>((patch) => {
    if (!live) return;
    if (!saving) setState('idle');
    setEdits(old => {
      const delta = typeof patch === 'function' ? patch({ ...live, ...old }) : patch;
      const next = { ...old, ...delta };
      return saving ? next : changes(next, live);
    });
  }, [live, saving]);

  const save = async () => {
    if (!dirty || !settings || saving) return;
    setState('loading');
    // useView.run reports failures. Keep the draft available for retry, and
    // leave any changes made while the request was in flight in the editor.
    if (await persist(settings, edits)) {
      setEdits(current => changes(current, edits));
      setState('success');
    } else {
      setState('error');
    }
  };
  const discard = () => {
    setEdits({});
    setState('idle');
  };
  return { settings, update, dirty, saving, controls: { dirty, save, discard, state } };
}

export function RequestSave({ dirty, state, discard, save, blocked }: {
  dirty: boolean; state: ButtonState; discard: () => void; save: () => Promise<void>; blocked?: ReactNode;
}) {
  const saving = state === 'loading';
  return (
    <div className="sticky bottom-3 z-5 flex flex-wrap items-center justify-end gap-2 rounded-xl border border-border-strong bg-card/95 p-2 shadow-sm backdrop-blur">
      <span className={blocked ? "mr-auto px-2 text-sm text-muted-foreground" : "mr-auto hidden w-40 px-2 text-sm text-muted-foreground sm:block"} role="status">
        {blocked || <span className="hidden sm:inline">{saving ? 'Saving…' : dirty ? 'Unsaved changes' : ''}</span>}
      </span>
      <Button variant="ghost" className="min-h-11" disabled={saving || (!dirty && !blocked)} onClick={discard}>Discard</Button>
      <StatefulButton variant="primary" className="min-h-11 w-36" disabled={saving || !dirty || !!blocked} onClick={save}
        state={(dirty || blocked) && state === 'success' ? 'idle' : state} loadingText="Saving" successText="Saved">
        Save changes
      </StatefulButton>
    </div>
  );
}
