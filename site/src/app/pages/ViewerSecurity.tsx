import { useEffect } from 'react';
import type { Me } from '@/app/api';
import { AppSessions } from '../dash/settings/Apps';
import { Security } from '../dash/settings/Security';
import { DeleteAccount } from '../dash/settings/Settings';
import { ViewerShell } from './Viewer';

export function ViewerSecurity({ me }: { me:Me }) {
  useEffect(() => { document.title = 'Account security · moomu'; }, []);
  return <ViewerShell me={me}>
    <div className="mx-auto flex max-w-3xl flex-col gap-9 py-9 text-foreground">
      <h1 className="text-3xl font-semibold tracking-tight">Account security</h1>
      <Security/>
      <div id="apps" className="connected-apps">
        <AppSessions account/>
      </div>
      <details>
        <summary className="mb-5 cursor-pointer text-sm text-muted-foreground">Account deletion</summary>
        <DeleteAccount me={me}/>
      </details>
    </div>
  </ViewerShell>;
}
