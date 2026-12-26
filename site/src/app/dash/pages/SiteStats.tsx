import { Globe, RefreshCw } from 'lucide-react';
import { call, Problem } from '@/app/api';
import { Button } from '@/components/motion/button/base';
import { useLoad } from '../load';
import { Loading, Page } from '../page';

async function readStats() {
  try {
    const { totalAccounts } = await call<{ totalAccounts: number }>('GET', '/v1/operator/stats');
    if (!Number.isSafeInteger(totalAccounts) || totalAccounts < 0) throw new Error();
    return { totalAccounts, checked: new Date() };
  } catch (error) {
    if (error instanceof Problem && (error.status === 403 || error.status === 401)) {
      throw new Error('Sign in with a Moomu operator account to see site stats.');
    }
    throw new Error('Couldn’t load site stats. Try again.');
  }
}

export function SiteStats() {
  // This aggregate belongs to the entire site. Keep it out of the channel cache.
  const { data, error, reload, set } = useLoad(readStats, []);
  const refresh = () => {
    set(undefined);
    void reload();
  };
  return (
    <Page title="Site stats" lead="Across all of Moomu · Visible only to site operators"
      actions={data && <Button variant="secondary" onClick={refresh}><RefreshCw size={16}/>Refresh</Button>}>
      <Loading data={data} error={error} retry={refresh}>
        {({ totalAccounts, checked }) => (
          <section className="max-w-xl rounded-lg border border-border bg-card p-5" aria-labelledby="accounts-heading">
            <div className="flex items-center gap-2">
              <Globe className="size-4 text-muted-foreground" aria-hidden/>
              <h2 id="accounts-heading">Total accounts</h2>
            </div>
            <p className="my-3 text-4xl font-semibold tracking-tight tabular-nums" role="status">{totalAccounts.toLocaleString()}</p>
            <p className="text-sm leading-6 text-muted-foreground">Includes creators and viewers. Each account counts once, even with multiple linked profiles. Deleted accounts are excluded.</p>
            <p className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground">
              Last checked <time dateTime={checked.toISOString()}>{checked.toLocaleString()}</time>
            </p>
          </section>
        )}
      </Loading>
    </Page>
  );
}
