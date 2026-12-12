import { useEffect } from 'react';
import { ButtonLink } from '@/components/motion/button/base';
import { Symbol } from '@/app/brand/logo';

export function NotFound() {
  useEffect(() => {
    document.title = 'Not found · moomu';
  }, []);
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col items-start justify-center gap-6 px-4 sm:px-8">
      <Symbol className="w-24 text-blue dark:text-brand-ink" />
      <h1 className="text-4xl font-extrabold tracking-[-0.03em]">nothing lives here.</h1>
      <p className="text-base leading-7 text-muted-foreground">The address may be mistyped, or the page moved.</p>
      <ButtonLink href="/" size="lg" className="h-12 px-6 font-semibold">Go to the front page</ButtonLink>
    </main>
  );
}
