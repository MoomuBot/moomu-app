import { useLayoutEffect } from 'react';
import { registerEdits } from '@/app/router';

/** Guard leaving a form, while keeping its own tabs usable. */
export function useUnsavedChanges(dirty: boolean) {
  useLayoutEffect(() => {
    if (!dirty) return;
    const release = registerEdits();
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      release();
    };
  }, [dirty]);
}
