import { Symbol } from '@/app/brand/logo';
import { A } from '@/app/router';

export function Footer() {
  return (
    <footer className="border-t border-border">
      <div className="mx-auto flex max-w-[86rem] flex-col gap-x-4 px-4 py-4 text-xs text-muted-foreground min-[720px]:px-8 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-2">
          <Symbol className="h-4 w-auto shrink-0" />
          <span>Moomu is independent of Kick, Twitch and YouTube.</span>
        </div>
        <nav aria-label="Site" className="flex flex-wrap gap-x-4">
          <A href="/privacy" className="inline-flex min-h-11 items-center hover:text-foreground">Privacy</A>
          <A href="/terms" className="inline-flex min-h-11 items-center hover:text-foreground">Terms</A>
          <a href="mailto:contact@moomu.live" className="inline-flex min-h-11 items-center hover:text-foreground">contact@moomu.live</a>
        </nav>
      </div>
    </footer>
  );
}
