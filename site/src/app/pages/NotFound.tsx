import { useEffect } from 'react';
import { NotFoundGlitch } from '@/components/motion/not-found/glitch';

export function NotFound() {
  useEffect(() => {
    document.title = 'Not found · moomu';
  }, []);
  return (
    <main id="content" className="grid min-h-dvh place-items-center">
      <NotFoundGlitch className="w-full" description="Check the address or return to Moomu."
        homeHref="/" homeLabel="Back home" browseHref="/app" browseLabel="Open dashboard" />
    </main>
  );
}
