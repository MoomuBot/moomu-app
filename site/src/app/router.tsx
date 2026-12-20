// Page addresses without a framework: the History API plus one subscription.
// The Worker answers every page path with index.html, so a reload or a deep
// link lands on the same page.
import { type AnchorHTMLAttributes, useSyncExternalStore } from 'react';

const subscribers = new Set<() => void>();
const pendingEdits = new Set<symbol>();

export function registerEdits() {
  const id = Symbol();
  pendingEdits.add(id);
  return () => { pendingEdits.delete(id); };
}

export function confirmLeavingEditor() {
  return !pendingEdits.size || window.confirm('Leave without saving your changes?');
}

function leavesEditor(to: URL) {
  return to.pathname.replace(/\/+$/, '') !== location.pathname.replace(/\/+$/, '')
    || (to.searchParams.has('channel') && to.searchParams.get('channel') !== new URLSearchParams(location.search).get('channel'));
}

function subscribe(fn: () => void) {
  subscribers.add(fn);
  addEventListener('popstate', fn);
  return () => {
    subscribers.delete(fn);
    removeEventListener('popstate', fn);
  };
}

function documentPolicy(path: string) {
  if (path.startsWith('/tip/')) return 'checkout';
  if (path.replace(/\/+$/, '') === '/app/tips') return 'connect';
  return 'site';
}

export function go(to: string, opts: { replace?: boolean } = {}) {
  if (to === location.pathname + location.search) return;
  // Only the creator's Tips page can load Connect.js. Preserve in-page tab changes.
  const destination = new URL(to, location.href);
  if (destination.origin !== location.origin) return;
  if (documentPolicy(destination.pathname) !== documentPolicy(location.pathname)) {
    if (opts.replace) location.replace(to);
    else location.assign(to);
    return;
  }
  if (leavesEditor(destination) && !confirmLeavingEditor()) return false;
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
  // Back and forward between SPA routes do not dispatch beforeunload.
  window.navigation?.addEventListener('navigate', (e) => {
    if (e.navigationType === 'traverse' && e.cancelable && e.destination.sameDocument
        && e.destination.url && leavesEditor(new URL(e.destination.url)) && !confirmLeavingEditor()) {
      e.preventDefault();
    }
  });
  addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.('a');
    if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
    if (SERVER_PATHS.test(a.pathname)) return;
    if (a.hash && a.pathname === location.pathname && a.search === location.search) return;
    e.preventDefault();
    const visit = () => {
      if (go(a.pathname + a.search + a.hash) === false) return;
      if (a.hash) requestAnimationFrame(() => document.getElementById(a.hash.slice(1))?.scrollIntoView());
      else if (!a.hasAttribute('data-keep-scroll')) scrollTo(0, 0);
    };
    // Include the scroll reset in the crossfade when a full channel cover
    // switches to its shorter version, even from deep down the community list.
    if (a.hasAttribute('data-transition-cover') && document.startViewTransition
        && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      document.startViewTransition(visit);
    } else visit();
  });
}
