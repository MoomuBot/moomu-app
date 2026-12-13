// /device: approve an app (moomu Control, moomu Chat, the Stream Deck plugin)
// that showed a code. Signed out, it sends you to sign in and back here.
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Loader } from '@/components/motion/loader';
import { call } from '@/app/api';
import { Symbol } from '@/app/brand/logo';
import { Notice } from '@/app/ui/notice';
import { SiteFrame } from '@/app/ui/site';
import type { Session } from '@/app/App';

type Step = { at: 'enter' } | { at: 'checking' } | { at: 'confirm'; code: string; app: string } | { at: 'done'; app: string; approved: boolean };
const fromUrl = () => new URLSearchParams(location.search).get('code') || '';

export function Device({ me }: { me: Session }) {
  const [code, setCode] = useState(fromUrl);
  const [step, setStep] = useState<Step>({ at: 'enter' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => { document.title = 'Connect an app · moomu'; }, []);

  const check = async (value: string) => {
    setError('');
    setStep({ at: 'checking' });
    try {
      const r = await call<{ userCode: string; appName: string }>('GET', `/v1/device?code=${encodeURIComponent(value.trim())}`);
      setStep({ at: 'confirm', code: r.userCode, app: r.appName });
    } catch (x) {
      setError((x as Error).message);
      setStep({ at: 'enter' });
    }
  };
  // A link with the code in it goes straight to the question.
  useEffect(() => { if (me && fromUrl()) void check(fromUrl()); }, [me]);

  const decide = async (approve: boolean) => {
    if (step.at !== 'confirm') return;
    setBusy(true);
    setError('');
    try {
      const r = await call<{ approved: boolean; allowTwitch?: string }>('POST', '/v1/device', { userCode: step.code, approve });
      // The apps borrow the channel's Twitch sign-in, so the first app goes to Twitch once to allow that.
      if (r.approved && r.allowTwitch?.startsWith('/auth/twitch/start')) { location.assign(r.allowTwitch); return; }
      setStep({ at: 'done', app: step.app, approved: approve });
    } catch (x) {
      setError((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); if (code.trim()) void check(code); };
  const back = `/device${code.trim() ? `?code=${encodeURIComponent(code.trim().toUpperCase())}` : ''}`;

  return (
    <SiteFrame signedIn={!!me}>
      <section aria-labelledby="device-title" className="mx-auto mt-8 flex max-w-md flex-col gap-6 rounded-[2rem] bg-card p-6 sm:mt-16 sm:p-8">
        <Symbol className="w-16 text-blue dark:text-brand-ink" />
        {me === undefined && <Loader variant="dots" label="Checking your sign-in" />}

        {me === null && (
          <>
            <Head title="connect an app" lead="Sign in to moomu first. Then you can approve the app that showed you a code." />
            <ButtonLink href={`/signin?next=${encodeURIComponent(back)}`} size="lg" className="h-12 font-semibold">Sign in</ButtonLink>
          </>
        )}

        {me && (step.at === 'enter' || step.at === 'checking') && (
          <form onSubmit={submit} className="flex flex-col gap-6">
            <Head title="connect an app" lead="Type the code the app shows you." />
            <Input label="Code" value={code} onChange={(v) => setCode(v.toUpperCase())} placeholder="BCDF-GHJK" autoComplete="off" autoCapitalize="characters"
              spellCheck={false} maxLength={12} autoFocus error={error || undefined} classNames={{ input: 'min-h-12 font-mono text-xl tracking-[0.2em]' }} />
            <Button type="submit" size="lg" className="h-12 font-semibold" disabled={step.at === 'checking' || !code.trim()}>{step.at === 'checking' ? 'Checking' : 'Continue'}</Button>
          </form>
        )}

        {me && step.at === 'confirm' && (
          <>
            <Head title={`let ${step.app} in?`} lead={<>Code <span className="font-mono font-semibold">{step.code}</span>. Allow it only if you just started signing in to {step.app}.</>} />
            <ul aria-label={`${step.app} will be able to`} className="flex flex-col gap-2">
              {['See your activity, chat and alert queue', 'Pause, mute, skip, replay and test alerts', 'Read and change your alert and widget settings'].map((t) => (
                <li key={t} className="flex items-start gap-2"><Check className="mt-1 size-4 shrink-0 text-blue dark:text-brand-ink" aria-hidden />{t}</li>
              ))}
            </ul>
            <p className="text-sm text-muted-foreground">You can sign it out any time in Settings.</p>
            {error && <Notice tone="error">{error}</Notice>}
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="lg" className="h-12" disabled={busy} onClick={() => void decide(false)}>Deny</Button>
              <Button size="lg" className="h-12 font-semibold" disabled={busy} onClick={() => void decide(true)}>Allow</Button>
            </div>
          </>
        )}

        {me && step.at === 'done' && (
          <>
            <Head title={step.approved ? `${step.app} is in` : `${step.app} wasn’t let in`}
              lead={step.approved ? `Head back to ${step.app}. It finishes signing in by itself in a few seconds.` : 'Nothing changed. You can close this page.'} />
            <ButtonLink href="/app/settings?section=apps" variant="secondary" size="lg" className="h-12">Connected apps</ButtonLink>
          </>
        )}
      </section>
    </SiteFrame>
  );
}

function Head({ title, lead }: { title: string; lead: ReactNode }) {
  return (
    <div>
      <h1 id="device-title" className="text-4xl font-extrabold tracking-[-0.03em]">{title}</h1>
      <p className="mt-2 text-base leading-7 text-muted-foreground">{lead}</p>
    </div>
  );
}
