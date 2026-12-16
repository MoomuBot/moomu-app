// The frame every public page shares: a slim bar with the wordmark and one
// way onward (dashboard or sign in), the page, and the footer.
import type { ReactNode } from 'react';
import { Wordmark } from '@/app/brand/logo';
import { A } from '@/app/router';
import { cn } from '@/lib/utils';
import { Footer } from './footer';

export function SiteFrame({ signedIn, children, wide, bar }: { signedIn: boolean; children: ReactNode; wide?: boolean; bar?: ReactNode }) {
  return (
    <div className="flex public-site min-h-dvh flex-col bg-background text-foreground">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-foreground focus:px-4 focus:py-2 focus:text-background">Skip to the page</a>
      <header className={cn('mx-auto flex w-full items-center justify-between gap-4 px-4 py-4 sm:px-8', wide ? 'max-w-6xl' : 'max-w-4xl')}>
        <A href="/" className="inline-flex min-h-11 items-center rounded-lg" aria-label="moomu home">
          <Wordmark className="h-6 w-auto text-foreground" title="moomu" />
        </A>
        <div className="flex items-center gap-2">
          {bar}
          <A href="/#help" className="hidden text-sm text-muted-foreground hover:text-foreground sm:block">Help</A>
          <A href={signedIn ? '/viewer' : '/signin'} className="inline-flex min-h-(--control-height) items-center rounded-lg px-3.5 text-sm font-medium hover:bg-muted">
            {signedIn ? 'My points' : 'Sign in'}
          </A>
        </div>
      </header>
      <main id="content" className={cn('mx-auto w-full flex-1 px-4 pb-16 sm:px-8', wide ? 'max-w-6xl' : 'max-w-4xl')}>{children}</main>
      <Footer />
    </div>
  );
}
