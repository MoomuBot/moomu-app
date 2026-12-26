import { StatefulButton } from '@/components/motion/button/stateful';
import { PageLoader } from '@/app/ui/PageLoader';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, KeyRound, Monitor, RefreshCw } from 'lucide-react';
import { call } from '@/app/api';
import { Mark } from '@/app/brand/platforms';
import { apps, Installer } from '@/app/desktop';
import { A } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Button } from '@/components/motion/button/base';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import './apps.css';

interface AppToken {
  id:string; name:string; createdAt:number; lastUsedAt?:number|null; version?:string;
  os?: 'macos'|'windows'|'linux';
}
const systems = {macos:'macOS',windows:'Windows',linux:'Linux'};
const date = (time:number) => new Date(time).toLocaleString([], {dateStyle:'medium',timeStyle:'short'});
function lastUse(token:AppToken) {
  if (!token.lastUsedAt) return 'Waiting for the first connection';
  const min = Math.max(0,Math.floor((Date.now() - token.lastUsedAt) / 60_000));
  if (min < 2) return 'Used just now';
  if (min < 60) return 'Used ' + min + ' min ago';
  return 'Last used ' + date(token.lastUsedAt);
}

function AppSession({ token, remove }: {token:AppToken;remove:()=>void}) {
  const [confirm,setConfirm] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const cancel = useRef<HTMLButtonElement>(null);
  const toast = useToast();
  const app = apps.find(a => 'moomu ' + a.id === token.name.toLowerCase());
  useEffect(() => { if (confirm) cancel.current?.focus(); },[confirm]);
  async function revoke() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await call('POST','/v1/apps/' + encodeURIComponent(token.id) + '/revoke');
      remove();
      toast({title:'Signed out of ' + token.name, status:'success'});
    } catch(e) { setError((e as Error).message); setBusy(false); }
  }
  return <li className="app-grant" onKeyDown={e=>{if (e.key === 'Escape' && !busy) setConfirm(false);}}>
    <div className="grant-summary">
      {app ? <img width={32} height={32} src={'/assets/' + app.id + '-icon.webp?v=lime-1'} alt=""/> :
        /stream ?deck/i.test(token.name) ? <Mark brand="elgato" chip className="size-8"/> : <Monitor size={25}/>}
      <div>
        <strong>{token.name}</strong>
        <p>{[token.os && systems[token.os],token.version && 'v' + token.version,lastUse(token)].filter(Boolean).join(' · ')}</p>
        <p>Approved {date(token.createdAt)}</p>
      </div>
    </div>
    {!confirm ? <Button variant="ghost" aria-label={'Sign out ' + token.name + ', approved ' + date(token.createdAt)} onClick={()=>setConfirm(true)}>Sign out</Button>
      : <div className="grant-question">
          <p>Sign this session out? {app?.id==='control' ? 'Chat will also disconnect if it uses this Control sign-in.' : 'You’ll need a new code to reconnect it.'}</p>
          {error && <Notice tone="error">{error}</Notice>}
          <div><Button ref={cancel} variant="ghost" disabled={busy} onClick={()=>setConfirm(false)}>Cancel</Button>
          <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Signing out…'} variant="secondary" className="text-danger" disabled={busy} onClick={revoke}>{'Confirm sign out'}</StatefulButton></div>
        </div>}
  </li>;
}

export function AppSessions({ account = false }: { account?: boolean }) {
  const [sessions,setSessions] = useState<AppToken[]>();
  const [error,setError] = useState('');
  const [refreshing,setRefreshing] = useState(false);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const current = ++generation.current;
    setRefreshing(true);
    try {
      const items = await call<AppToken[]>('GET','/v1/apps');
      if (current===generation.current) { setSessions(items); setError(''); }
    } catch(e) {
      if (current===generation.current) setError((e as Error).message);
    } finally {
      if (current===generation.current) setRefreshing(false);
    }
  },[]);
  useEffect(()=>{
    const changed = () => { if (!document.hidden) void load(); };
    void load();
    window.addEventListener('focus',changed);
    const timer = window.setInterval(changed,60_000);
    return () => { ++generation.current; window.clearInterval(timer); window.removeEventListener('focus',changed); };
  },[load]);
  return <section>
      <div className="app-actions"><h3>{account ? 'Connected apps' : 'App sessions'}</h3>
        <StatefulButton variant="plain" type="button" state={refreshing?'loading':'idle'} loadingText="Refreshing" onClick={load} icon={<RefreshCw size={14}/>}>Refresh</StatefulButton>
      </div>
      {error && <Notice tone="error">{sessions ? 'Couldn’t refresh your sessions. ' : ''}{error}</Notice>}
      {!sessions ? !error && <PageLoader size="inline" label="Loading your sessions" /> : !sessions.length ?
        <p>{account ? 'No apps are connected to this account.' : 'Open Chat or Control and choose Sign in with Moomu. Confirm the matching code in your browser.'}</p>
        : <ul>{sessions.map(token=><AppSession key={token.id} token={token} remove={()=>{
          ++generation.current;
          setRefreshing(false);
          setSessions(list=>list?.filter(t=>t.id!==token.id));
        }}/>)}</ul>}
      {!!sessions?.length && <p className="grant-note">Sessions belong to your account across all channels. Chat can use Control’s sign-in on the same computer.</p>}
    </section>;
}

export function Apps() {
  const {channel} = useChannel();
  return <div className="connected-apps">
    <div className="app-actions">
      <A href="/device"><KeyRound size={16}/>Enter a device code</A>
      <A href="/app/platforms">Manage channels <ArrowRight size={14}/></A>
    </div>
    <AppSessions/>
    <section>
      <h3>Desktop apps</h3>
      <p>{channel.role === 'owner' ? 'Manage commands, alerts and connections here. The apps use your linked channels and permissions.' : 'Your team role determines what you can do on this channel. Only the owner can connect streaming accounts.'}</p>
      {apps.map(app=><article key={app.id}>
        <img src={'/assets/' + app.id + '-icon.webp?v=lime-1'} width={52} height={52} alt=""/>
        <div><h4>Moomu {app.name}</h4><p>{app.text}</p><Installer app={app}/></div>
      </article>)}
    </section>
    <A className="app-check-link" href="/app/checks">Check connections and delivery history <ArrowRight size={15}/></A>
  </div>;
}
