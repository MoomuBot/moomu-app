import { useEffect, useRef, useState, type ReactNode } from 'react';
import { remember } from './pages';
import { Link } from './router';
import { Icon, useToast } from './ui';

/** An action that changes pages. Keep real links for new tabs and copying. */
export function ActionLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link className="btn sm action-link" href={href}>
      {children}
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <path className="shaft" d="M2 8H13" />
        <path d="M8 3l5 5-5 5" strokeLinejoin="round" />
      </svg>
    </Link>
  );
}

/** The URL stays out of the markup. Only confirm a completed clipboard write. */
export function CopyLink({ link, kind = 'public', label = 'Copy link', className = '' }: {
  link: string | null; kind?: 'public' | 'obs' | 'alert'; label?: string; className?: string;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setCopied(false);
    setBusy(false);
    return () => { attempt.current++; clearTimeout(timer.current); };
  }, [link]);

  const copy = async () => {
    if (!link || busy) return;
    const id = ++attempt.current;
    setBusy(true);
    try {
      await navigator.clipboard.writeText(link);
      if (id !== attempt.current) return;
      if (kind === 'alert') remember('moomu.overlayCopied');
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
      if (kind !== 'public') toast('Link copied. Paste it into a Browser Source in OBS.');
    } catch {
      if (id !== attempt.current) return;
      setCopied(false);
      toast('Couldn’t copy the link. Allow clipboard access and try again.', true);
    } finally {
      if (id === attempt.current) setBusy(false);
    }
  };

  return (
    <button type="button" className={'btn copy-link ' + className} disabled={!link} aria-busy={busy}
      onClick={copy} data-copied={copied} aria-label={copied ? 'Copied' : label}>
      <span className="copy-swap" aria-hidden="true">
        <span><Icon id="copy" />{label}</span>
        <span><Icon id="check" />Copied</span>
      </span>
      <span className="sr-only" role="status">{copied && kind === 'public' ? 'Link copied' : ''}</span>
    </button>
  );
}
