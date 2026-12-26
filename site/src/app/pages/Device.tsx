import { PageLoader } from '@/app/ui/PageLoader';
import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, KeyRound } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { call, type Me } from '@/app/api';
import { A, useQuery } from '@/app/router';
import { Notice } from '@/app/ui/notice';
import { SiteFrame } from '@/app/ui/site';
import { Avatar } from '@/app/ui/avatar';
import type { Session } from '@/app/App';

interface Pending { userCode: string; appName: string }
interface Decision { approved: boolean; allowTwitch?: string | null }

export function Device({ me }: { me: Session }) {
  const code = useQuery().get('code')?.trim().toUpperCase() ?? '';
  const back = '/device' + (code ? '?code=' + encodeURIComponent(code) : '');
  useEffect(() => { document.title = 'Connect an app · Moomu'; }, []);
  return <SiteFrame signedIn={me ? true : undefined}>
    <div className="my-auto py-6 sm:py-12"><section className="mx-auto flex w-full max-w-[29rem] flex-col gap-5 rounded-xl border border-border bg-card p-4 text-sm sm:p-8" aria-label="Connect an app">
      {me === undefined ? <PageLoader label="Checking your sign-in" /> : me === null ?
        <>
          <Intro title="Connect an app" description="Sign in with the account you want to use on your desktop. You’ll review the request before anything connects."/>
          <ButtonLink href={'/signin?next=' + encodeURIComponent(back)} size="lg">Sign in <ArrowRight size={16}/></ButtonLink>
        </> : <Approval key={me.accountId + ':' + code} me={me} initial={code}/>}
    </section></div>
  </SiteFrame>;
}

function Intro({title,description}:{title:string;description:string}) {
  return <div className="space-y-3">
    <h1 className="break-words text-[1.75rem] font-semibold leading-8 tracking-tight">{title}</h1>
    <p className="text-sm leading-5 text-muted-foreground">{description}</p>
  </div>;
}

function Approval({me,initial}:{me:Me;initial:string}) {
  const [input,setInput] = useState(initial);
  const [pending,setPending] = useState<Pending>();
  const [decision,setDecision] = useState<Decision>();
  const [busy,setBusy] = useState(!!initial);
  const [error,setError] = useState('');
  const current = useRef(0);
  const channel = me.channels.find(c=>c.role==='owner');
  const needsOwner = pending?.appName.toLowerCase() === 'moomu chat';
  const canConnect = needsOwner ? !!channel : me.channels.length > 0;
  const identity = me.identities[0];
  const name = channel?.profile?.name || channel?.name || identity?.displayName || identity?.login || 'Your Moomu account';
  const account = channel?.profile ? '@' + channel.profile.handle : identity?.login;
  const check = async (value:string) => {
    const id = ++current.current;
    setBusy(true);
    setError('');
    try {
      const data = await call<Pending>('GET','/v1/device?code=' + encodeURIComponent(value.trim()));
      if (current.current===id) setPending(data);
    } catch(e) {
      if (current.current===id) setError((e as Error).message);
    } finally { if (current.current===id) setBusy(false); }
  };
  useEffect(()=>{
    if (initial) void check(initial);
    return () => { ++current.current; };
  },[initial]);
  async function decide(approve:boolean) {
    if (!pending || busy || (approve && !canConnect)) return;
    setBusy(true);
    setError('');
    try {
      const answer = await call<Decision>('POST','/v1/device',{
        userCode: pending.userCode, approve, accountId: me.accountId,
      });
      setDecision(answer);
    } catch(e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  if (decision && pending) return <>
    {decision.approved && <Check size={28} className="text-brand-ink"/>}
    <Intro title={decision.approved ? 'Access approved' : 'Request denied'} description={decision.approved
      ? 'Return to ' + pending.appName + '. It will finish connecting to ' + name + ' automatically.'
      : 'This code can no longer be used. Start again from the app if you need a new one.'}/>
    {decision.approved && decision.allowTwitch?.startsWith('/app/reconnect?for=apps&channel=') &&
      <div className="space-y-3 border-y border-border py-5">
        <h2 className="font-semibold">Use Twitch on your desktop</h2>
        <p className="text-sm leading-6 text-muted-foreground">Your linked Twitch channel needs an extra permission for desktop access. You can continue using your other channels now.</p>
        <ButtonLink href={decision.allowTwitch} variant="secondary">Allow Twitch access</ButtonLink>
      </div>}
    <A className="inline-flex min-h-11 items-center gap-2 font-medium text-brand-ink" href={me.channels.length ? '/app/settings?section=apps' : '/viewer/security#apps'}>Manage connected apps <ArrowRight size={15}/></A>
  </>;
  if (!pending && busy) return <PageLoader label="Looking up your device code" />;
  if (!pending) return <>
    <KeyRound className="text-brand-ink" size={26}/>
    <Intro title="Enter your device code" description={canConnect
      ? 'Open the sign-in screen in Chat, Control or your other app. Enter the code shown there.'
      : 'You need a channel or team role to approve an app. You can still enter a code to review or deny the request.'}/>
    {!canConnect && <div className="flex flex-wrap gap-5 font-medium text-brand-ink">
      <A href="/signin?again=1&next=%2Fdevice" className="py-3">Switch account</A>
      <A href="/viewer/start" className="py-3">Set up a channel</A>
    </div>}
    <form className="grid gap-5" onSubmit={e=>{ e.preventDefault(); if (input.trim() && !busy) void check(input); }}>
      <Input label="Device code" value={input} onChange={v=>{setInput(v.toUpperCase());setError('');}} placeholder="BCDF-GHJK" autoComplete="off"
        autoCapitalize="characters" maxLength={12} spellCheck={false} autoFocus error={error || undefined} classNames={{field:'min-h-11',input:'font-mono text-lg tracking-[.18em]'}}/>
      <Button type="submit" disabled={!input.trim() || busy} size="lg">Continue <ArrowRight size={16}/></Button>
    </form>
  </>;
  const review = '/device?code=' + encodeURIComponent(pending.userCode);
  return <>
    {canConnect
      ? <Intro title={'Connect ' + pending.appName + '?'} description="Only approve if you started this sign-in yourself and the code on your device matches."/>
      : <Intro title="Channel access needed" description={needsOwner
        ? 'Moomu Chat needs a channel you own. Switch to the owner account or set up your own channel.'
        : 'To connect ' + pending.appName + ', switch to an account that owns or helps manage a channel, or set up your own.'}/>}
    <div className="text-center font-mono text-[clamp(24px,7vw,36px)] font-medium tracking-[.12em]" dir="ltr">{pending.userCode}</div>
    <div className="flex items-center gap-3 border-y border-border py-4">
      <Avatar src={channel?.avatar || identity?.avatar || ''} name={name} size={38}/>
      <div className="min-w-0 flex-1"><strong className="block truncate">{name}</strong>
        {account && <p className="truncate text-sm text-muted-foreground">{account}</p>}</div>
      <A className="py-3 text-sm font-medium text-brand-ink" href={'/signin?again=1&next=' + encodeURIComponent(review)}>Switch account</A>
    </div>
    {canConnect ? <div className="space-y-2 text-sm leading-6 text-muted-foreground">
      <h2 className="font-semibold text-foreground">What you’re allowing</h2>
      <p>The app can read activity, operate alerts and change settings on channels you manage, within your role.</p>
      {channel && <p>It can also use your linked streaming accounts to send chat messages, moderate and update stream details where you’ve granted access.</p>}
      <p>You can remove access under Connected apps.</p>
    </div> : <div className="space-y-3 text-sm leading-6 text-muted-foreground">
      <ButtonLink href="/viewer/start" target="_blank" rel="noopener">Set up a channel</ButtonLink>
      <p>Setup opens in a new tab. Come back here and check again when you’re done.</p>
    </div>}
    {error && <Notice tone="error">{error}</Notice>}
    <div className="grid grid-cols-2 gap-3">
      <Button size="lg" variant="secondary" disabled={busy} onClick={()=>void decide(false)}>Deny</Button>
      {canConnect
        ? <Button size="lg" disabled={busy} onClick={()=>void decide(true)}>Allow access</Button>
        : <Button size="lg" disabled={busy} onClick={()=>location.assign(review)}>Check again</Button>}
    </div>
  </>;
}
