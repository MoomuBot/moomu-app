// /signin: every way into a moomu account on one page, plus the steps that
// follow some of them (?step=2fa for two-factor, ?token= from an email link).
import { Mark } from '@/app/brand/platforms';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { OTPInput } from '@/components/motion/otp-input';
import { PasswordReveal } from '@/components/motion/password-reveal';
import { Symbol, Wordmark } from '@/app/brand/logo';
import { login, PLATFORM, type Platform, type SignInStep } from '@/app/api';
import { answerWithPasskey, canSuggestPasskeys, canUsePasskeys, passkeyTrouble } from '@/app/passkeys';
import { A } from '@/app/router';
import type { Session } from '@/app/App';
import { Field } from '@/app/ui/field';
import { Notice } from '@/app/ui/notice';

type Step = 'ways' | 'email' | 'code' | 'twofactor' | 'link';

const PLATFORMS: Platform[] = ['twitch', 'kick', 'youtube'];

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
    default:
      return `${name} didn't finish signing you in. Give it a minute and try again.`;
  }
}

/** Only moomu's own pages are allowed as the place to land afterwards. */
function landing(q: URLSearchParams) {
  const next = q.get('next') || '/app';
  return next.startsWith('/') && !next.startsWith('//') ? next : '/app';
}

export function SignIn({ me }: { me: Session }) {
  const q = new URLSearchParams(location.search);
  const next = landing(q);
  const token = q.get('token') ?? '';
  const again = q.has('again');

  const [step, setStep] = useState<Step>(token ? 'link' : q.get('step') === '2fa' ? 'twofactor' : 'ways');
  const [ways, setWays] = useState<{ email: boolean; platforms: string[] }>({ email: false, platforms: PLATFORMS });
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
    login<{ email: boolean; platforms: string[] }>('options').then(setWays, () => undefined);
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
      <Frame title="finish signing in">
        <p className="text-base leading-7 text-muted-foreground">
          This link from your email signs you in on this device. It works once.
        </p>
        {trouble && <Notice tone="error">{trouble}</Notice>}
        <Button size="lg" className="h-12 w-full font-semibold" disabled={busy} onClick={() => void attempt(async () => finish(await login('email/verify', { token })))}>
          {busy ? 'Signing in' : 'Sign in to moomu'}
        </Button>
        {trouble && <Back />}
      </Frame>
    );
  }

  if (step === 'twofactor') {
    return (
      <Frame title="one more step">
        <p className="text-base leading-7 text-muted-foreground">
          {recovery
            ? 'Enter one of the recovery codes you saved when you set up two-factor. Each code works once.'
            : 'Enter the 6-digit code your authenticator app shows for moomu.'}
        </p>
        {trouble && <Notice tone="error">{trouble}</Notice>}
        {recovery ? (
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); checkSecondStep(code); }}>
            <Input label="Recovery code" value={code} onChange={setCode} autoComplete="one-time-code" autoFocus maxLength={16} />
            <Button type="submit" size="lg" className="h-12 w-full font-semibold" disabled={busy || !code.trim()}>
              {busy ? 'Checking' : 'Continue'}
            </Button>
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
        <Button variant="ghost" className="h-11 w-full" onClick={() => { setRecovery(!recovery); setCode(''); setTrouble(null); }}>
          {recovery ? 'Use my authenticator app' : 'Use a recovery code'}
        </Button>
        <p className="text-sm leading-6 text-muted-foreground">
          Lost both? A passkey skips this step. <A href="/signin" className="font-semibold text-foreground underline underline-offset-4">Start over</A>
        </p>
      </Frame>
    );
  }

  if (step === 'code') {
    return (
      <Frame title="check your email">
        <p className="text-base leading-7 text-muted-foreground">
          If <span className="font-semibold text-foreground">{email.trim()}</span> belongs to a moomu account, a link and a
          6-digit code are on the way. Open the link on this device or enter the code.
        </p>
        {trouble && <Notice tone="error">{trouble}</Notice>}
        {note && <Notice>{note}</Notice>}
        <OTPInput label="Code from the email" autoFocus value={code} onChange={setCode} onComplete={checkCode} disabled={busy} status={trouble ? 'error' : 'idle'} />
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            className="h-11"
            disabled={busy}
            onClick={() => void attempt(async () => { await login('email', { email: email.trim(), next }); setNote(`Sent again to ${email.trim()}.`); })}
          >
            Send it again
          </Button>
          <Button variant="ghost" className="h-11" onClick={() => { setStep('email'); setTrouble(null); }}>
            Use another address
          </Button>
        </div>
      </Frame>
    );
  }

  if (step === 'email') {
    return (
      <Frame title="sign in by email">
        <p className="text-base leading-7 text-muted-foreground">We'll send a link and a code to the address on your account.</p>
        {trouble && <Notice tone="error">{trouble}</Notice>}
        <form className="flex flex-col gap-4" onSubmit={sendLink}>
          <Input label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" autoFocus required />
          <Button type="submit" size="lg" className="h-12 w-full font-semibold" disabled={busy}>
            {busy ? 'Sending' : 'Email me a link'}
          </Button>
        </form>
        <Button variant="ghost" className="h-11 w-full" onClick={() => { setStep('ways'); setTrouble(null); }}>
          Back to all ways in
        </Button>
      </Frame>
    );
  }

  const platforms = ways.platforms.filter((p): p is Platform => p in PLATFORM);

  return (
    <Frame title={again ? 'sign in once more' : 'sign in to moomu'}>
      {again && (
        <p className="text-base leading-7 text-muted-foreground">
          Changing how you sign in needs a fresh sign-in first, to be sure it's you.
        </p>
      )}
      {me && !again && (
        <Notice>
          You're already signed in. <A href={next} className="font-semibold underline underline-offset-4">Go to your dashboard</A>
        </Notice>
      )}
      {trouble && <Notice tone="error">{trouble}</Notice>}

      <div className="flex flex-col gap-2">
        {platforms.map((p) => (
          <ButtonLink
            key={p}
            href={`/auth/${p}/start?next=${encodeURIComponent(next)}`}
            variant="secondary"
            size="lg"
            className="h-12 w-full justify-center font-semibold"
          >
            <Mark brand={p} chip className="size-6" />
            Continue with {PLATFORM[p]}
          </ButtonLink>
        ))}
        {canUsePasskeys() && (
          <Button
            variant="secondary"
            size="lg"
            className="h-12 w-full font-semibold"
            disabled={busy}
            onClick={() => { suggesting.current?.abort(); void attempt(() => passkey()); }}
          >
            Use a passkey
          </Button>
        )}
      </div>

      <Divider>or with a password</Divider>

      <form className="flex flex-col gap-4" onSubmit={withPassword}>
        <Input
          label="Username or email"
          value={name}
          onChange={setName}
          autoComplete="username webauthn"
          autoCapitalize="none"
          spellCheck={false}
        />
        <div className="flex flex-col gap-2">
          <label htmlFor={passwordId} className="px-1 text-sm font-medium">Password</label>
          <PasswordReveal id={passwordId} value={password} onValueChange={setPassword} autoComplete="current-password" inputClassName="h-11" />
        </div>
        <Button type="submit" size="lg" className="h-12 w-full font-semibold" disabled={busy}>
          {busy ? 'Signing in' : 'Sign in'}
        </Button>
      </form>

      {ways.email && (
        <Button variant="ghost" className="h-11 w-full" onClick={() => { setEmail(name.includes('@') ? name : ''); setStep('email'); setTrouble(null); }}>
          Email me a link instead
        </Button>
      )}

      <p className="text-sm leading-6 text-muted-foreground">
        New here? Continue with your streaming platform and your account is made for you. Forgot your password? Sign in
        another way, then change it in Settings.
      </p>
    </Frame>
  );
}

function Back() {
  return (
    <ButtonLink href="/signin" variant="ghost" className="h-11 w-full justify-center">
      Start over
    </ButtonLink>
  );
}

function Divider({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 text-sm text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      {children}
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** The sign-in layout: the brand field on one side, the form on the other. */
function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[1fr_minmax(28rem,36rem)]">
      <aside className="relative isolate hidden overflow-hidden text-white lg:block">
        <Field />
        <div className="relative flex h-full flex-col justify-between p-8">
          <A href="/" className="inline-flex min-h-11 items-center self-start rounded-full" aria-label="moomu home">
            <Wordmark className="h-7 w-auto" />
          </A>
          <Symbol className="-mb-32 w-[28rem] max-w-full self-start" />
        </div>
      </aside>

      <main className="flex flex-col">
        <div className="relative isolate h-24 overflow-hidden lg:hidden">
          <Field still />
          <A href="/" className="relative inline-flex min-h-11 items-center px-4 pt-4 text-white" aria-label="moomu home">
            <Wordmark className="h-6 w-auto" />
          </A>
        </div>
        <div className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-4 py-8 sm:px-8">
          <h1 className="text-4xl font-extrabold leading-tight tracking-[-0.03em]">{title}</h1>
          {children}
        </div>
      </main>
    </div>
  );
}
