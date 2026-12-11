// /signin: every way into Moomu on one page. A streaming account (each
// platform the server lists), a passkey, or a username or email address
// with a password; once Moomu can send email, an emailed link or code too.
// Accounts start from a streaming account; a password, email and passkeys
// are added in Settings > Sign-in & security.
//
// Also the second step (?step=2fa) after a password or platform sign-in on
// an account with two-factor on, and the landing spot for the emailed link
// (?token=), which asks for one press so mail scanners that open links
// can't use it up.

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, PLATFORM_NAMES, SIGNIN_PLATFORMS, type LoginResult, type Me, type SignInPlatform } from './api';
import { autofillWorks, passkeyError, passkeysWork, usePasskey } from './passkeys';
import { Link } from './router';
import { SiteFooter } from './site';
import { Icon, Logo, SkelRows } from './ui';

type View = 'start' | 'link' | 'sent' | '2fa' | 'token';

const params = () => new URLSearchParams(location.search);
/** Where to go after signing in. The server only follows Moomu's own pages. */
const nextOf = () => {
  const n = params().get('next') || '/app';
  return n.startsWith('/') && !n.startsWith('//') ? n : '/app';
};

/** `error` is what went wrong on a streaming platform's own sign-in page. */
export function SignInPage({ me, error: platformError = null }: { me: Me | null | undefined; error?: string | null }) {
  const p = params();
  const token = p.get('token') || '';
  const again = p.has('again');
  const [view, setView] = useState<View>(token ? 'token' : p.get('step') === '2fa' ? '2fa' : 'start');
  const [options, setOptions] = useState<{ email: boolean; platforms: string[] } | null>(null);
  /** A username or an email address: the password form takes either. */
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(platformError);
  const [note, setNote] = useState<string | null>(null);
  const autofill = useRef<AbortController | null>(null);
  const next = nextOf();

  useEffect(() => setError(platformError), [platformError]);

  useEffect(() => {
    document.title = 'Sign in · Moomu';
    api.login<{ email: boolean; platforms: string[] }>('options')
      .then(setOptions)
      .catch(() => setOptions({ email: false, platforms: [...SIGNIN_PLATFORMS] }));
  }, []);

  const go = (r: LoginResult) => {
    if (r.twoFactor) {
      autofill.current?.abort();
      history.replaceState(null, '', `/signin?step=2fa&next=${encodeURIComponent(next)}`);
      setView('2fa');
      setCode('');
      setError(null);
      return;
    }
    // A full load, so the dashboard starts with the new session.
    location.assign(r.next || '/app');
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (x) {
      setError(passkeyError(x) ?? null);
    } finally {
      setBusy(false);
    }
  };

  const signInWithPasskey = async (signal?: AbortSignal, quiet = false) => {
    const o = await api.login<Record<string, unknown>>('passkey/options', {});
    const answer = await usePasskey(o, signal, quiet);
    go(await api.login('passkey', { ...answer, next }));
  };

  // Passkeys in the email field's suggestions, where the browser can.
  useEffect(() => {
    if (view !== 'start' && view !== 'link') return;
    let live = true;
    void autofillWorks().then((ok) => {
      if (!ok || !live) return;
      const ctl = new AbortController();
      autofill.current = ctl;
      signInWithPasskey(ctl.signal, true).catch((x) => {
        if (live && !ctl.signal.aborted) setError(passkeyError(x));
      });
    });
    return () => { live = false; autofill.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const passkeyButton = () => {
    autofill.current?.abort();
    void run(() => signInWithPasskey());
  };

  const sendLink = (e?: FormEvent) => {
    e?.preventDefault();
    if (!email.includes('@')) return;
    void run(async () => {
      await api.login('email', { email, next });
      setView('sent');
      setCode('');
      setNote(null);
    });
  };

  const withPassword = (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !password) return;
    void run(async () => go(await api.login('password', { login: email, password, next })));
  };

  const withCode = (e: FormEvent) => {
    e.preventDefault();
    if (code.replace(/\D/g, '').length !== 6) return;
    void run(async () => go(await api.login('email/verify', { code: code.replace(/\D/g, '') })));
  };

  const secondStep = (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) return;
    void run(async () => go(await api.login('2fa', { code: code.trim() })));
  };

  const useLink = () => void run(async () => go(await api.login('email/verify', { token })));

  const resend = () => void run(async () => {
    await api.login('email', { email, next });
    setNote(`Sent again to ${email.trim()}.`);
  });

  const header = (
    <header className="site-nav">
      <Link className="brand" href="/" aria-label="Moomu home"><Logo /></Link>
      <span className="spacer" />
      {me && <Link className="btn" href="/app">Dashboard</Link>}
    </header>
  );
  const page = (children: ReactNode) => (
    <div className="site">
      {header}
      <main id="content" className="device wrap">
        <section className="card device-card signin" aria-labelledby="signin-title">{children}</section>
      </main>
      <SiteFooter />
    </div>
  );
  const err = error && <p className="form-error" role="alert">{error}</p>;

  if (view === 'token') {
    return page(
      <>
        <span className="device-icon"><Icon id="mail" /></span>
        <h1 id="signin-title">Finish signing in</h1>
        <p className="card-text">This link works once and only for 15 minutes.</p>
        {err}
        <button className="btn primary lg full" type="button" disabled={busy} onClick={useLink}>{busy ? 'Signing in' : 'Sign in to Moomu'}</button>
        {error && <Link className="btn ghost lg full" href="/signin">Start again</Link>}
      </>,
    );
  }

  if (view === '2fa') {
    return page(
      <form className="device-form" onSubmit={secondStep}>
        <span className="device-icon"><Icon id="shield" /></span>
        <h1 id="signin-title">Two-factor check</h1>
        <p className="card-text">
          {recovery
            ? 'Type one of the recovery codes you saved when you turned on two-factor. Each works once.'
            : 'Open your authenticator app and type the 6-digit code for Moomu.'}
        </p>
        <label className="sr-only" htmlFor="signin-2fa">{recovery ? 'Recovery code' : 'Code'}</label>
        <input
          id="signin-2fa"
          key={recovery ? 'recovery' : 'code'}
          className="input code-input"
          value={code}
          onChange={(e) => setCode(recovery ? e.target.value : e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode={recovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={recovery ? 'xxxxx-xxxxx' : '123456'}
          maxLength={recovery ? 16 : 6}
          autoFocus
        />
        {err}
        <button className="btn primary lg full" type="submit" disabled={busy || !code.trim()}>{busy ? 'Checking' : 'Continue'}</button>
        <button className="btn ghost full" type="button" onClick={() => { setRecovery(!recovery); setCode(''); setError(null); }}>
          {recovery ? 'Use the authenticator app' : 'Use a recovery code'}
        </button>
        <p className="field-hint">Lost both? Sign in with a passkey instead, which skips this step. <Link href="/signin">Start again</Link></p>
      </form>,
    );
  }

  if (view === 'sent') {
    return page(
      <form className="device-form" onSubmit={withCode}>
        <span className="device-icon"><Icon id="mail" /></span>
        <h1 id="signin-title">Check your email</h1>
        <p className="card-text">
          If <b className="mono">{email.trim()}</b> is on a Moomu account, a sign-in link and code are on their way. Open the link on this device, or type the code here.
        </p>
        <label className="sr-only" htmlFor="signin-code">Code from the email</label>
        <input
          id="signin-code"
          className="input code-input"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="123456"
          maxLength={6}
          autoFocus
        />
        {err}
        {note && <p className="field-hint" role="status">{note}</p>}
        <button className="btn primary lg full" type="submit" disabled={busy || code.length !== 6}>{busy ? 'Checking' : 'Sign in'}</button>
        <div className="signin-row">
          <button className="btn ghost sm" type="button" disabled={busy} onClick={resend}>Send again</button>
          <button className="btn ghost sm" type="button" onClick={() => { setView('start'); setError(null); }}>Use another way</button>
        </div>
      </form>,
    );
  }

  const platforms = options?.platforms ?? [];
  const emailOn = !!options?.email;
  return page(
    <>
      <h1 id="signin-title">{again ? 'Sign in again' : 'Sign in to Moomu'}</h1>
      {again && <p className="card-text">For your security, sign in once more before changing how you sign in.</p>}
      {me && !again && (
        <p className="card-text">You are signed in. <Link href={next}>Go to your dashboard</Link></p>
      )}
      {options === null && <SkelRows n={3} tile={false} />}
      {options && (
        <div className="signin-platforms">
          {platforms.map((p) => (
            <a key={p} className="btn lg full" href={`/auth/${p}/start?next=${encodeURIComponent(next)}`}>
              <Icon id={p} />Continue with {PLATFORM_NAMES[p as SignInPlatform] ?? p}
            </a>
          ))}
          {passkeysWork() && (
            <button className="btn lg full" type="button" disabled={busy} onClick={passkeyButton}>
              <Icon id="key" />Sign in with a passkey
            </button>
          )}
        </div>
      )}
      <div className="signin-or" role="separator"><span>or</span></div>
      {view === 'link' ? (
        <form className="device-form" onSubmit={sendLink}>
          <label className="field-label" htmlFor="signin-email">Email</label>
          <input
            id="signin-email"
            className="input"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email webauthn"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="you@example.com"
            required
            autoFocus
          />
          {err}
          <button className="btn primary lg full" type="submit" disabled={busy || !email.includes('@')}>
            {busy ? 'One moment' : 'Email me a sign-in link'}
          </button>
          <button className="btn ghost full" type="button" onClick={() => { setView('start'); setError(null); }}>Use a password instead</button>
        </form>
      ) : (
        <form className="device-form" onSubmit={withPassword}>
          <label className="field-label" htmlFor="signin-login">Username or email</label>
          <input
            id="signin-login"
            className="input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username webauthn"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
          <label className="field-label" htmlFor="signin-password">Password</label>
          <div className="signin-secret">
            <input
              id="signin-password"
              className="input"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
            <button className="btn ghost sm" type="button" aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
          {err}
          <button className="btn primary lg full" type="submit" disabled={busy || !email.trim() || !password}>
            {busy ? 'One moment' : 'Sign in'}
          </button>
          {emailOn && (
            <button className="btn ghost full" type="button" onClick={() => { setView('link'); setError(null); }}>Email me a link instead</button>
          )}
        </form>
      )}
      <p className="field-hint">
        Forgot your password? Sign in another way{emailOn ? ', like an email link,' : ''} and change it in Settings.
      </p>
      <p className="field-hint">
        New to Moomu? Continue with the account you stream on, which makes your free account. By signing in you accept
        the <Link href="/terms">terms</Link> and the <Link href="/privacy">privacy policy</Link>.
      </p>
    </>,
  );
}
