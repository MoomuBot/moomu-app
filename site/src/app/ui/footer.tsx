import { Symbol } from '@/app/brand/logo';
import { A } from '@/app/router';

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8">
        <div className="flex items-center gap-2">
          <Symbol className="h-5 w-auto text-foreground" />
          <span>moomu. Not affiliated with Kick, Twitch or YouTube.</span>
        </div>
        <nav aria-label="Site" className="-mx-2 flex flex-wrap">
          <A href="/privacy" className="inline-flex min-h-11 items-center rounded-full px-2 hover:text-foreground">Privacy</A>
          <A href="/terms" className="inline-flex min-h-11 items-center rounded-full px-2 hover:text-foreground">Terms</A>
          <a href="mailto:contact@moomu.live" className="inline-flex min-h-11 items-center rounded-full px-2 hover:text-foreground">contact@moomu.live</a>
        </nav>
      </div>
    </footer>
  );
}
