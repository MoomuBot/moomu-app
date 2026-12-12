// Page addresses without a framework: the History API plus one subscription.
// The Worker answers every page path with index.html, so a reload or a deep
// link lands on the same page.
import { type AnchorHTMLAttributes, type MouseEvent, useSyncExternalStore } from 'react';

const subscribers = new Set<() => void>();

function subscribe(fn: () => void) {
  subscribers.add(fn);
  addEventListener('popstate', fn);
  return () => {
    subscribers.delete(fn);
    removeEventListener('popstate', fn);
  };
}

export function go(to: string, opts: { replace?: boolean } = {}) {
  if (to === location.pathname + location.search) return;
  history[opts.replace ? 'replaceState' : 'pushState'](null, '', to);
  for (const fn of subscribers) fn();
}

/** The current path, without a trailing slash (except for "/"). */
export function usePath() {
  const raw = useSyncExternalStore(subscribe, () => location.pathname);
  return raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
}

export function useQuery() {
  const search = useSyncExternalStore(subscribe, () => location.search);
  return new URLSearchParams(search);
}

type Props = AnchorHTMLAttributes<HTMLAnchorElement> & { href: string };

/** A link inside moomu: a plain click swaps the page in place. */
export function A({ href, onClick, ...rest }: Props) {
  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!href.startsWith('/') || href.startsWith('//')) return;
    e.preventDefault();
    go(href);
    scrollTo(0, 0);
  };
  return <a href={href} onClick={click} {...rest} />;
}
