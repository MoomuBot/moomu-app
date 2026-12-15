// Page addresses without a framework: the History API plus one subscription.
// The Worker answers every page path with index.html, so a reload or a deep
// link lands on the same page.
import { type AnchorHTMLAttributes, useSyncExternalStore } from 'react';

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
  // Tip pages have a dedicated Stripe CSP. Crossing the boundary requires a new document.
  if (to.startsWith('/tip/') !== location.pathname.startsWith('/tip/')) {
    if (opts.replace) location.replace(to);
    else location.assign(to);
    return;
  }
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

/** A link inside moomu. interceptLinks() makes a plain click swap the page in place. */
export function A(props: Props) {
  return <a {...props} />;
}

/** Paths the Worker answers itself: links to them always load in full. */
const SERVER_PATHS = /^\/(auth|v1|overlay|overlay-frame|media|tts|kokoro|health|app\/reconnect)(\/|$)/;

/**
 * Makes every same-site link swap pages in place, including the links inside
 * beUI pieces (ButtonLink, sidebar items). Call once at start-up.
 */
export function interceptLinks() {
  addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.('a');
    if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
    if (SERVER_PATHS.test(a.pathname)) return;
    if (a.hash && a.pathname === location.pathname && a.search === location.search) return;
    e.preventDefault();
    go(a.pathname + a.search + a.hash);
    if (a.hash) requestAnimationFrame(() => document.getElementById(a.hash.slice(1))?.scrollIntoView());
    else if (!a.hasAttribute('data-keep-scroll')) scrollTo(0, 0);
  });
}
