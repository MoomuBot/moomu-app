import { useEffect, useState } from 'react';
import { me as fetchMe, type Me } from '@/app/api';
import { go, usePath } from '@/app/router';
import { Dashboard } from '@/app/dash/Dashboard';
import { Landing } from '@/app/pages/Landing';
import { NotFound } from '@/app/pages/NotFound';
import { SignIn } from '@/app/pages/SignIn';

/** undefined while checking, null when signed out. */
export type Session = Me | null | undefined;

export function App() {
  const path = usePath();
  const [me, setMe] = useState<Session>(undefined);

  useEffect(() => {
    fetchMe().then(setMe, () => setMe(null));
  }, []);

  // A platform's sign-in can come back to any page with ?signin=<reason>.
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.has('signin') && path !== '/signin') go(`/signin${location.search}`, { replace: true });
  }, [path]);

  if (path === '/') return <Landing signedIn={!!me} />;
  if (path === '/signin') return <SignIn me={me} />;
  if (path === '/app' || path.startsWith('/app/')) return <Dashboard me={me} path={path} />;
  return <NotFound />;
}
