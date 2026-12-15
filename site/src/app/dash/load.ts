import { type DependencyList, useCallback, useEffect, useRef, useState } from 'react';

/**
 * Loads data for a page. `data` stays undefined until the first answer;
 * `set` replaces it with what a save answered, so the page shows the server's view.
 */
export function useLoad<T>(fetcher: () => Promise<T>, deps: DependencyList) {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fetcher, deps);

  const reload = useCallback(() => {
    const id = ++live.current;
    setError(null);
    return run().then(
      (d) => {
        if (id === live.current) setData(d);
      },
      (e: unknown) => {
        if (id === live.current) setError(e instanceof Error ? e.message : String(e));
      },
    );
  }, [run]);

  useEffect(() => {
    setData(undefined);
    void reload();
    return () => { ++live.current; };
  }, [reload]);

  return { data, error, reload, set: setData };
}
