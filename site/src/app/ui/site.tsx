import type { ReactNode } from 'react';
import { Wordmark } from '@/app/brand/logo';
import { A } from '@/app/router';
import { ThemeToggle } from '@/components/motion/theme-toggle';
import { cn } from '@/lib/utils';
import { Footer } from './footer';

export function SiteHeader({ nav, children }: { nav?: ReactNode; children?: ReactNode }) {
  return (
    <header className="border-b border-border bg-background">
      <div className="mx-auto flex min-h-14 max-w-[86rem] flex-wrap items-center gap-x-3 px-4 text-sm min-[720px]:px-8">
        <A href="/" className="inline-flex min-h-11 items-center" aria-label="Moomu home">
          <Wordmark className="w-[90px] sm:w-[104px]" />
        </A>
        {nav}
        <div className="ml-auto flex min-h-14 items-center gap-1 sm:gap-2">
          {children}
          <ThemeToggle className="size-11 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground sm:size-9" iconClassName="size-4"/>
        </div>
      </div>
    </header>
  );
}

export function SiteFrame({ signedIn, children, wide, bar }: { signedIn?: boolean; children: ReactNode; wide?: boolean; bar?: ReactNode }) {
  return (
    <div className="flex public-site min-h-dvh flex-col bg-background text-foreground">
      <a href="#content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-foreground focus:px-4 focus:py-2 focus:text-background">Skip to the page</a>
      <SiteHeader>
        {bar}
        <A href="/#help" className="inline-flex min-h-11 items-center px-2 text-muted-foreground hover:text-foreground">Help</A>
        {signedIn !== undefined && <A href={signedIn ? '/viewer' : '/signin'} className="inline-flex min-h-(--control-compact) items-center rounded-md border border-border-strong bg-card px-3 font-medium hover:bg-muted">
          {signedIn ? 'My points' : 'Sign in'}
        </A>}
      </SiteHeader>
      <main id="content" className={cn('mx-auto flex w-full flex-1 flex-col px-4 sm:px-8', wide ? 'max-w-[86rem] pb-16' : 'max-w-4xl')}>{children}</main>
      <Footer />
    </div>
  );
}
