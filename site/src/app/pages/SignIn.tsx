import { PageLoader } from '@/app/ui/PageLoader';
import { StatefulButton } from '@/components/motion/button/stateful';
// /signin: every way into a moomu account on one page, plus the steps that
// follow some of them (?step=2fa for two-factor, ?token= from an email link).
import { Mark } from '@/app/brand/platforms';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { OTPInput } from '@/components/motion/otp-input';
import { PasswordReveal } from '@/components/motion/password-reveal';
import { KeyRound } from 'lucide-react';
import { SiteFrame } from '@/app/ui/site';
import { login, PLATFORM, type Platform, type SignInStep } from '@/app/api';
import { answerWithPasskey, canSuggestPasskeys, canUsePasskeys, passkeyTrouble } from '@/app/passkeys';
import { A } from '@/app/router';
import type { Session } from '@/app/App';

import { Notice } from '@/app/ui/notice';

type Step = 'ways' | 'email' | 'code' | 'twofactor' | 'link';

const PLATFORMS: Platform[] = ['kick', 'twitch', 'youtube'];

/** The platform's words for what went wrong on its own sign-in page. */
function platformTrouble(reason: string, from: string | null) {
  const name = PLATFORM[from as Platform] ?? 'The platform';
  switch (reason) {
    case 'denied':
      return `${name} sign-in was cancelled. Nothing changed on your account.`;
    case 'expired':
      return 'That sign-in timed out or was opened twice. Start it again below.';
    case 'scopes':
      return `${name} didn't grant every permission moomu asks for. Try again and leave all of them ticked.`;
    case 'off':
      return `${name} sign-in is switched off at the moment. Another way below will work.`;
    case 'nochannel':
      return "That Google account doesn't have a YouTube channel. Pick the account your channel lives on.";
    case 'yt_rate':
      return 'YouTube is temporarily limiting requests. Wait a moment and try again.';
    case 'yt_quota':
      return 'Moomu has reached its daily YouTube API limit. Try again after midnight Pacific.';
    default:
      return `${name} didn't finish signing you in. Give it a minute and try again.`;
  }
}

/** Only moomu's own pages are allowed as the place to land afterwards. */
function landing(q: URLSearchParams) {
  const next = q.get('next') || '/app';
  return /^\/(?!\/)/.test(next) && !/[\\\r\n\t]/.test(next) ? next : '/app';
}

export function SignIn({ me }: { me: Session }) {
  const q = new URLSearchParams(location.search);
  const next = landing(q);
  const isViewer = next.startsWith('/viewer') && !next.startsWith('/viewer/start') || /\/(games|leaderboard)$/.test(next) || next.startsWith('/s/');
  const token = q.get('token') ?? '';
  const again = q.has('again');

  const [step, setStep] = useState<Step>(token ? 'link' : q.get('step') === '2fa' ? 'twofactor' : 'ways');
  const [ways, setWays] = useState<{ email: boolean; platforms: string[] }>();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(q.has('signin') ? platformTrouble(q.get('signin')!, q.get('from')) : null);
  const [note, setNote] = useState<string | null>(null);
  const suggesting = useRef<AbortController | null>(null);
  const passwordId = useId();

  useEffect(() => {
    document.title = 'Sign in · moomu';
    login<{ email: boolean; platforms: string[] }>('options').then(setWays, () => setWays({ email: false, platforms: PLATFORMS }));
  }, []);

  const finish = (r: SignInStep) => {
    if (r.twoFactor) {
      suggesting.current?.abort();
      history.replaceState(null, '', `/signin?step=2fa&next=${encodeURIComponent(next)}`);
      setStep('twofactor');
      setCode('');
      setTrouble(null);
      return;
    }
    // A full load so the dashboard starts with the new session cookie.
    location.assign(r.next || next);
  };

  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    setTrouble(null);
    try {
      await work();
    } catch (e) {
      setTrouble(passkeyTrouble(e));
    } finally {
      setBusy(false);
    }
  };

  const passkey = async (signal?: AbortSignal, suggest = false) => {
    const challenge = await login<Record<string, unknown>>('passkey/options', {});
    const answer = await answerWithPasskey(challenge, signal, suggest);
    finish(await login('passkey', { ...answer, next }));
  };

  // Where the browser can, offer saved passkeys in the username field's suggestions.
  useEffect(() => {
    if (step !== 'ways') return;
    let live = true;
    void canSuggestPasskeys().then((ok) => {
      if (!ok || !live) return;
      const ctl = new AbortController();
      suggesting.current = ctl;
      // Quiet: this only offers passkeys in the field's suggestions, so a
      // failure here is not something the person asked for.
      passkey(ctl.signal, true).catch(() => undefined);
    });
    return () => {
      live = false;
      suggesting.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const withPassword = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !password) {
      setTrouble('Enter your username or email and your password.');
      return;
    }
    void attempt(async () => finish(await login('password', { login: name.trim(), password, next })));
  };

  const sendLink = (e?: FormEvent) => {
    e?.preventDefault();
    if (!email.trim()) {
      setTrouble('Enter the email address on your account.');
      return;
    }
    void attempt(async () => {
      await login('email', { email: email.trim(), next });
      setCode('');
      setNote(null);
      setStep('code');
    });
  };

  const checkCode = (value: string) =>
    void attempt(async () => finish(await login('email/verify', { code: value })));

  const checkSecondStep = (value: string) => {
    if (!value.trim()) return;
    void attempt(async () => finish(await login('2fa', { code: value.trim() })));
  };

  if (step === 'link') {
    return (
      <Frame title="Finish signing in">
        <p className="text-sm text-muted-foreground">
          This link from your email signs you in on this device. It works once.
        </p>
        {trouble && <Notice tone="error">{trouble}</Notice>}
        <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Signing in'} size="lg" className="w-full font-semibold" disabled={busy} onClick={() => void attempt(async () => finish(await login('email/verify', { token })))}>
          {'Sign in to moomu'}
        </StatefulButton>
        {trouble && <Back />}
      </Frame>
    );
  }

  if (step === 'twofactor') {
    return (
      <Frame title="One more step">
        <p className="text-sm text-muted-foreground">
          {recovery
            ? 'Enter one of the recovery codes you saved when you set up two-factor. Each code works once.'
            : 'Enter the 6-digit code your authenticator app shows for moomu.'}
        </p>
        {trouble && <Notice tone="error">{trouble}</Notice>}
        {recovery ? (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); checkSecondStep(code); }}>
            <Input label="Recovery code" value={code} onChange={setCode} autoComplete="one-time-code" autoFocus maxLength={16} />
            <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking'} type="submit" size="lg" className="w-full font-semibold" disabled={busy || !code.trim()}>
              {'Continue'}
            </StatefulButton>
          </form>
        ) : (
          <OTPInput
            label="Authenticator code"
            autoFocus
            value={code}
            onChange={setCode}
            onComplete={checkSecondStep}
            disabled={busy}
            status={trouble ? 'error' : 'idle'}
          />
        )}
        <Button variant="ghost" className="w-full" onClick={() => { setRecovery(!recovery); setCode(''); setTrouble(null); }}>
          {recovery ? 'Use my authenticator app' : 'Use a recovery code'}
        </Button>
        <p className="text-sm text-muted-foreground">
          Lost both? A passkey skips this step. <A href="/signin" className="font-semibold text-foreground underline underline-offset-4">Start over</A>
        </p>
      </Frame>
    );
  }

  if (step === 'code') {
    return (
      <Frame title="Check your email">
        <p className="text-sm text-muted-foreground">
          If <span className="font-semibold text-foreground">{email.trim()}</span> belongs to a moomu account, a link and a
          6-digit code are on the way. Open the link on this device or enter the code.
        </p>
        {trouble && <Notice tone="error">{trouble}</Notice>}
        {note && <Notice>{note}</Notice>}
        <OTPInput label="Code from the email" autoFocus value={code} onChange={setCode} onComplete={checkCode} disabled={busy} status={trouble ? 'error' : 'idle'} />
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void attempt(async () => { await login('email', { email: email.trim(), next }); setNote(`Sent again to ${email.trim()}.`); })}
          >
            Send it again
          </Button>
          <Button variant="ghost" onClick={() => { setStep('email'); setTrouble(null); }}>
            Use another address
          </Button>
        </div>
      </Frame>
    );
  }

  if (step === 'email') {
    return (
      <Frame title="Sign in by email">
        <p className="text-sm text-muted-foreground">We'll send a link and a code to the address on your account.</p>
        {trouble && <Notice tone="error">{trouble}</Notice>}
        <form className="flex flex-col gap-4" onSubmit={sendLink}>
          <Input label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" autoFocus required />
          <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Sending'} type="submit" size="lg" className="w-full font-semibold" disabled={busy}>
            {'Email me a link'}
          </StatefulButton>
        </form>
        <Button variant="ghost" className="w-full" onClick={() => { setStep('ways'); setTrouble(null); }}>
          Back to all ways in
        </Button>
      </Frame>
    );
  }

  if (!ways || me === undefined) return <PageLoader label="Loading sign-in options" size="screen"/>;
  const platforms = ways.platforms.filter((p): p is Platform => p in PLATFORM).sort();

  const passkeys = canUsePasskeys();
  const alternatives = platforms.length > 0 || passkeys;
  return (
    <Frame wide={alternatives} title={again ? 'Sign in once more' : isViewer ? 'Sign in as a viewer' : 'Sign in to Moomu'}>
      {!again && <p className="text-sm text-pretty text-muted-foreground">
        {next.startsWith('/viewer/start') ? 'First, sign in with the account you stream from. You’ll choose whether to turn on creator tools next.' :
          'Use the account you watch with. No Moomu channel required.'}
        {platforms.includes('youtube') && ' YouTube asks for read access to identify your chat profile.'}
      </p>}
      {again && (
        <p className="text-sm text-muted-foreground">
          Changing how you sign in needs a fresh sign-in first, to be sure it's you.
        </p>
      )}
      {me && !again && (
        <Notice>
          You're already signed in. <A href={next} className="font-semibold underline underline-offset-4">Continue</A>
        </Notice>
      )}
      {trouble && <Notice tone="error">{trouble}</Notice>}

      <div className={alternatives ? 'grid gap-5 md:grid-cols-[1fr_auto_1fr] md:gap-7' : ''}>
        {alternatives && <>
          <div className="flex flex-col gap-2">
            {platforms.map(p => (
              <ButtonLink
                key={p}
                href={`/auth/viewer/${p}/start?next=${encodeURIComponent(next)}`}
                variant="secondary"
                size="lg"
                className="w-full justify-start gap-3 px-4"
              >
                <Mark brand={p} className="size-4" />
                Continue with {PLATFORM[p]}
              </ButtonLink>
            ))}
            {passkeys && (
              <Button
                variant="secondary"
                size="lg"
                className="w-full justify-start gap-3 px-4"
                disabled={busy}
                onClick={() => { suggesting.current?.abort(); void attempt(() => passkey()); }}
              >
                <KeyRound size={16} aria-hidden />
                Use a passkey
              </Button>
            )}
          </div>
          <div className="flex items-center gap-3 text-xs text-muted-foreground md:flex-col">
            <span className="h-px flex-1 bg-border md:w-px" />
            or
            <span className="h-px flex-1 bg-border md:w-px" />
          </div>
        </>}
        <form className="flex min-w-0 flex-col gap-3" onSubmit={withPassword}>
          <Input
            label="Username or email"
            value={name}
            onChange={setName}
            autoComplete="username webauthn"
            autoCapitalize="none"
            spellCheck={false}
          />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={passwordId} className="px-1 text-sm font-medium">Password</label>
            <PasswordReveal id={passwordId} value={password} onValueChange={setPassword} autoComplete="current-password" />
          </div>
          <StatefulButton state={busy ? 'loading' : 'idle'} loadingText="Signing in" type="submit" size="lg" className="w-full font-semibold" disabled={busy}>
            Sign in
          </StatefulButton>
          {ways.email && (
            <Button variant="plain" className="min-h-11 text-sm font-medium text-brand-ink hover:underline md:min-h-6"
              onClick={() => { setEmail(name.includes('@') ? name : ''); setStep('email'); setTrouble(null); }}>
              Email me a link instead
            </Button>
          )}
        </form>
      </div>

      {platforms.length > 0 && (
        <p className="border-t border-border pt-4 text-xs leading-5 text-pretty text-muted-foreground">
          New here? Choose a platform to create your account. To add more profiles, open My points after signing in.
        </p>
      )}
    </Frame>
  );
}

function Back() {
  return (
    <ButtonLink href={'/signin?next='+encodeURIComponent(landing(new URLSearchParams(location.search)))} variant="ghost" className="w-full justify-center">
      Start over
    </ButtonLink>
  );
}

function Frame({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <SiteFrame>
      <div className={`mx-auto my-auto w-full py-6 sm:py-12 ${wide ? 'max-w-md md:max-w-3xl' : 'max-w-md'}`}>
        <section className="flex flex-col gap-5 rounded-xl border border-border bg-card p-4 text-sm sm:p-8">
          <h1 className="text-[1.75rem] font-semibold leading-8 tracking-tight">{title}</h1>
          {children}
        </section>
      </div>
    </SiteFrame>
  );
}
