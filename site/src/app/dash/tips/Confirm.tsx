import { StatefulButton } from '@/components/motion/button/stateful';
import { type ReactNode, useId, useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/motion/button/base';

/** Cancel gets initial focus, so an accidental second Enter never moves money. */
export function Confirm({ title, children, action, busy, error, close, submit, danger = false }: {
  title: string; children: ReactNode; action: string; busy: boolean; error?: string; danger?: boolean;
  close: () => void; submit: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    cancel.current?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog ref={dialog} className="tips-confirm" aria-labelledby={id}
      onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}
      onClick={(event) => { if (event.target === event.currentTarget && !busy) close(); }}>
      <div>
        <h2 id={id}>{title}</h2>
        {children}
        {error && <p role="alert">{error}</p>}
        <div className="tips-actions">
          <Button ref={cancel} className="min-h-11" variant="ghost" disabled={busy} onClick={close}>{error ? 'Close' : 'Cancel'}</Button>
          {!error && <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Working…'} className="min-h-11" data-danger={danger || undefined} disabled={busy} onClick={submit}>
            {action}
          </StatefulButton>}
        </div>
      </div>
    </dialog>
  );
}
