// Settings > Sign-in & security: one list of the ways into this account
// (streaming accounts, a username and password, email, passkeys), then
// two-factor with recovery codes, and signing out other browsers. Server side: workers/edge/src/login.rs.
//
// Changes that could lock someone out need a recent sign-in. When the server
// says "confirm it's you" (403 with confirm: true), a panel asks for a
// passkey, the password or a two-factor code, then the change runs again.

import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, type SignInOverview, type SignInPasskey } from './api';
import { createPasskey, passkeyError, passkeysWork, usePasskey } from './passkeys';
import { qrPath } from './qr';
import { errorText, Icon, Row, Sect, SkelRows, useToast } from './ui';

const PLATFORM_LABEL: Record<string, string> = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' };
const day = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const HERE = '/app/settings?section=security';

type Form = null | 'email' | 'password' | 'totp' | { rename: string };

const needsConfirm = (x: unknown) =>
  x instanceof ApiError && x.status === 403 && !!(x.body as { confirm?: boolean } | null)?.confirm;

export function SignInSection() {
  const toast = useToast();
  const [st, setSt] = useState<SignInOverview | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState<Form>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState<null | (() => Promise<void>)>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [armed, setArmed] = useState<string | null>(null);

  useEffect(() => {
    api.signInSettings().then(setSt).catch(() => setFailed(true));
  }, []);

  /** Runs a change; if the server wants a fresh check first, asks, then runs it again. */
  const guarded = (work: () => Promise<void>) => async () => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (x) {
      if (needsConfirm(x)) setRetry(() => work);
      else setError(passkeyError(x));
    } finally {
      setBusy(false);
    }
  };
  const call = async (path: string, body: unknown = {}) => {
    const r = await api.signInSettings(path, body);
    if (r && typeof r === 'object' && 'methods' in r) setSt(r);
    return r;
  };
  const arm = (id: string, then: () => void) => {
    if (armed !== id) { setArmed(id); return; }
    setArmed(null);
    then();
  };

  if (failed) return <Sect title="Ways to sign in"><Row title="Could not load" desc="Moomu could not be reached. Close Settings and open it again." /></Sect>;
  if (!st) return <Sect title="Ways to sign in"><SkelRows n={3} tile={false} /></Sect>;

  const showEmail = st.emailReady || !!st.email;
  const lastOne = st.methods <= 1;
  const err = error && <p className="form-error" role="alert">{error}</p>;

  return (
    <div className="stack">
      {retry && (
        <ConfirmPanel
          st={st}
          onDone={async () => {
            const again = retry;
            setRetry(null);
            await guarded(again)();
          }}
          onCancel={() => setRetry(null)}
        />
      )}

      <Sect
        title="Ways to sign in"
        desc={lastOne ? 'You have one way in. Add another so losing it never locks you out.' : `${st.methods} ways in. Any one of them signs you in.`}
      >
        {st.platforms.map((p) => (
          <Row key={p.platform + p.login} title={<Labelled icon={p.platform}>{PLATFORM_LABEL[p.platform] ?? p.platform}</Labelled>} desc={`Signed in as ${p.displayName || p.login}`} />
        ))}

        <Row
          title={<Labelled icon="lock">Password</Labelled>}
          desc={passwordDesc(st)}
        >
          {form !== 'password' && (
            <>
              <button className="btn sm" type="button" disabled={busy} onClick={() => { setForm('password'); setError(null); }}>
                {st.password ? 'Change' : 'Set up'}
              </button>
              {st.password && (
                <button
                  className={'btn sm' + (armed === 'password' ? ' armed' : ' danger')}
                  type="button"
                  disabled={busy || lastOne}
                  title={lastOne ? 'Add another way in first' : undefined}
                  onBlur={() => setArmed(null)}
                  onClick={() => arm('password', guarded(async () => { await call('password/remove'); toast('Password removed'); }))}
                >
                  {armed === 'password' ? 'Click again to remove' : 'Remove'}
                </button>
              )}
            </>
          )}
        </Row>
        {form === 'password' && (
          <PasswordForm
            changing={st.password}
            username={st.username ?? suggestUsername(st)}
            hasUsername={!!st.username}
            others={st.sessions > 1}
            busy={busy}
            error={err}
            onSave={(username, password, signOutOthers) => guarded(async () => {
              if (password) await call('password', { username, password, signOutOthers });
              else await call('username', { username });
              setForm(null);
              toast(!password ? 'Username changed' : st.password ? 'Password changed' : 'Password set');
            })()}
            onCancel={() => { setForm(null); setError(null); }}
          />
        )}

        {showEmail && (
          <Row
            title={<Labelled icon="mail">Email</Labelled>}
            desc={st.email ? <><span className="mono">{st.email}</span>. A link or code signs you in.</> : 'Get a sign-in link or code by email.'}
          >
            {form !== 'email' && (
              st.email ? (
                <>
                  <button className="btn sm" type="button" disabled={busy} onClick={() => { setForm('email'); setError(null); }}>Change</button>
                  <button
                    className={'btn sm' + (armed === 'email' ? ' armed' : ' danger')}
                    type="button"
                    disabled={busy || lastOne}
                    title={lastOne ? 'Add another way in first' : undefined}
                    onBlur={() => setArmed(null)}
                    onClick={() => arm('email', guarded(async () => { await call('email/remove'); toast('Email removed'); }))}
                  >
                    {armed === 'email' ? (st.password && !st.username ? 'Remove email and password' : 'Click again to remove') : 'Remove'}
                  </button>
                </>
              ) : (
                <button className="btn sm" type="button" disabled={busy} onClick={() => { setForm('email'); setError(null); }}>Add email</button>
              )
            )}
          </Row>
        )}
        {form === 'email' && (
          <EmailForm
            current={st.email}
            guarded={guarded}
            call={call}
            busy={busy}
            error={err}
            onDone={(address) => { setForm(null); toast(`${address} can sign you in now`); }}
            onCancel={() => { setForm(null); setError(null); }}
          />
        )}

        <PasskeyRows
          st={st}
          busy={busy}
          form={form}
          setForm={setForm}
          armed={armed}
          arm={arm}
          setArmed={setArmed}
          guarded={guarded}
          call={call}
          lastOne={lastOne}
          toast={toast}
        />
        {!form && err}
      </Sect>


      <Sect
        title="Two-factor"
        desc="After a password or a streaming account, also ask for a code from an authenticator app. Passkeys already do both, so they skip it."
      >
        {codes ? (
          <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
        ) : form === 'totp' ? (
          <TotpSetup
            guarded={guarded}
            call={call}
            busy={busy}
            error={err}
            onDone={(c) => { setForm(null); setCodes(c); toast('Two-factor is on'); }}
            onCancel={() => { setForm(null); setError(null); }}
          />
        ) : st.totp ? (
          <>
            <Row title={<Labelled icon="shield">Authenticator app</Labelled>} desc={<><span className="sec-on">On</span> since {day(st.totpSince)}</>}>
              <button
                className={'btn sm' + (armed === 'totp' ? ' armed' : ' danger')}
                type="button"
                disabled={busy}
                onBlur={() => setArmed(null)}
                onClick={() => arm('totp', guarded(async () => { await call('totp/remove'); toast('Two-factor is off'); }))}
              >
                {armed === 'totp' ? 'Click again to turn off' : 'Turn off'}
              </button>
            </Row>
            <Row
              title={<Labelled icon="ticket">Recovery codes</Labelled>}
              desc={st.recoveryLeft ? `${st.recoveryLeft} of 10 left. Each signs in once if you lose your phone.` : 'None left. Make new ones so you can still get in without your phone.'}
            >
              <button
                className="btn sm"
                type="button"
                disabled={busy}
                onClick={guarded(async () => {
                  const r = await api.signInSettings<{ recoveryCodes: string[] }>('recovery', {});
                  setCodes(r.recoveryCodes);
                  setSt({ ...st, recoveryLeft: r.recoveryCodes.length });
                })}
              >
                Make new codes
              </button>
            </Row>
            {!form && err}
          </>
        ) : (
          <Row title={<Labelled icon="shield">Authenticator app</Labelled>} desc="Off. Works with 1Password, Google Authenticator, Authy and others.">
            <button className="btn sm" type="button" disabled={busy} onClick={() => { setForm('totp'); setError(null); }}>Turn on</button>
          </Row>
        )}
      </Sect>

      <Sect title="Where you're signed in" foot="Moomu Chat, Moomu Control and other connected apps stay connected. Remove them in Connected apps.">
        <Row
          title={<Labelled icon="monitor">Browsers</Labelled>}
          desc={st.sessions > 1 ? `${st.sessions} browsers, including this one.` : 'Only this browser.'}
        >
          <button
            className="btn sm"
            type="button"
            disabled={busy || st.sessions <= 1}
            onClick={guarded(async () => { await call('sessions/others/remove'); toast('Signed out everywhere else'); })}
          >
            Sign out everywhere else
          </button>
        </Row>
      </Sect>

      {st.operator && <EmailCheck ready={st.emailReady} onReady={() => setSt({ ...st, emailReady: true })} />}
    </div>
  );
}

function Labelled({ icon, children }: { icon: string; children: ReactNode }) {
  return <span className="row-label"><span className="sec-tile"><Icon id={icon} /></span>{children}</span>;
}

/* ---------------------------------------------------------------- confirm */

function ConfirmPanel({ st, onDone, onCancel }: { st: SignInOverview; onDone(): Promise<void>; onCancel(): void }) {
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const method = st.password ? 'password' : st.totp ? 'code' : null;

  const go = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await api.signInSettings('confirm', body);
      await onDone();
    } catch (x) {
      setError(passkeyError(x));
      setBusy(false);
    }
  };
  const withPasskey = async () => {
    setBusy(true);
    setError(null);
    try {
      const o = await api.signInSettings<Record<string, unknown>>('confirm/passkey', {});
      const answer = await usePasskey(o);
      await go({ method: 'passkey', ...answer });
    } catch (x) {
      setError(passkeyError(x));
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (method && secret.trim()) void go({ method, [method === 'password' ? 'password' : 'code']: method === 'password' ? secret : secret.trim() });
  };

  return (
    <Sect title="Confirm it's you" desc="Changes to how you sign in need a recent sign-in. This lasts 10 minutes.">
      <form className="sec-form" onSubmit={submit}>
        {st.passkeys.length > 0 && passkeysWork() && (
          <button className="btn primary" type="button" disabled={busy} onClick={withPasskey}><Icon id="key" />Use a passkey</button>
        )}
        {method && (
          <>
            <label className="field-label" htmlFor="confirm-secret">{method === 'password' ? 'Your password' : 'Code from your authenticator app'}</label>
            <input
              id="confirm-secret"
              className="input"
              type={method === 'password' ? 'password' : 'text'}
              inputMode={method === 'password' ? undefined : 'numeric'}
              autoComplete={method === 'password' ? 'current-password' : 'one-time-code'}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoFocus={st.passkeys.length === 0}
            />
          </>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="sec-actions">
          <a className="btn sm ghost" href={`/signin?again=1&next=${encodeURIComponent(HERE)}`}>Sign in again instead</a>
          <button className="btn sm" type="button" onClick={onCancel}>Cancel</button>
          {method && <button className={'btn sm' + (st.passkeys.length ? '' : ' primary')} type="submit" disabled={busy || !secret.trim()}>{busy ? 'Checking' : 'Confirm'}</button>}
        </div>
      </form>
    </Sect>
  );
}

/* ---------------------------------------------------------------- email and password */

function EmailForm({ current, guarded, call, busy, error, onDone, onCancel }: {
  current: string | null;
  guarded(work: () => Promise<void>): () => Promise<void>;
  call(path: string, body?: unknown): Promise<unknown>;
  busy: boolean; error: ReactNode; onDone(address: string): void; onCancel(): void;
}) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<{ requestId: string; email: string } | null>(null);
  const [code, setCode] = useState('');

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    void guarded(async () => {
      setSent(await api.signInSettings<{ requestId: string; email: string }>('email', { email }));
      setCode('');
    })();
  };
  const verify = (e: FormEvent) => {
    e.preventDefault();
    if (!sent || code.length !== 6) return;
    void guarded(async () => {
      await call('email/verify', { requestId: sent.requestId, code });
      onDone(sent.email);
    })();
  };

  if (sent) {
    return (
      <form className="sec-form" onSubmit={verify}>
        <label className="field-label" htmlFor="email-code">Code sent to <span className="mono">{sent.email}</span></label>
        <input
          id="email-code"
          className="input code-input"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          autoFocus
        />
        <p className="field-hint">It works for 15 minutes.{current ? ` Once added, it replaces ${current}, and any password goes with the old address.` : ''}</p>
        {error}
        <div className="sec-actions">
          <button className="btn sm ghost" type="button" onClick={() => setSent(null)}>Use another address</button>
          <button className="btn sm" type="button" onClick={onCancel}>Cancel</button>
          <button className="btn sm primary" type="submit" disabled={busy || code.length !== 6}>{busy ? 'Checking' : 'Add email'}</button>
        </div>
      </form>
    );
  }
  return (
    <form className="sec-form" onSubmit={send}>
      <label className="field-label" htmlFor="email-new">{current ? 'New email address' : 'Email address'}</label>
      <input
        id="email-new"
        className="input"
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        autoComplete="email"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="you@example.com"
        required
        autoFocus
      />
      <p className="field-hint">Moomu sends a code to check it's yours. It's only used for signing in and notices about your sign-ins.</p>
      {error}
      <div className="sec-actions">
        <button className="btn sm" type="button" onClick={onCancel}>Cancel</button>
        <button className="btn sm primary" type="submit" disabled={busy || !email.trim()}>{busy ? 'Sending' : 'Send code'}</button>
      </div>
    </form>
  );
}

function PasswordForm({ changing, username: initial, hasUsername, others, busy, error, onSave, onCancel }: {
  changing: boolean; username: string; hasUsername: boolean; others: boolean; busy: boolean; error: ReactNode;
  onSave(username: string, password: string, signOutOthers: boolean): void; onCancel(): void;
}) {
  const [username, setUsername] = useState(initial);
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [signOutOthers, setSignOutOthers] = useState(changing);
  const short = password.length > 0 && password.length < 10;
  const nameOk = USERNAME.test(username.trim().toLowerCase());
  // Changing only the username leaves the password as it is.
  const renameOnly = changing && !password && username.trim().toLowerCase() !== initial;
  const ready = nameOk && (password.length >= 10 || renameOnly);
  return (
    <form className="sec-form" onSubmit={(e) => { e.preventDefault(); if (ready) onSave(username.trim(), password, others && signOutOthers && !!password); }}>
      <label className="field-label" htmlFor="password-username">Username</label>
      <input
        id="password-username"
        className="input"
        value={username}
        onChange={(e) => setUsername(e.target.value)}
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={30}
        required
        autoFocus={!hasUsername}
      />
      <p className="field-hint">
        {username && !nameOk
          ? '3 to 30 letters, numbers, dots, dashes or underscores, starting and ending with a letter or number.'
          : 'You type this with your password. Only you see it.'}
      </p>
      <label className="field-label" htmlFor="password-new">{changing ? 'New password' : 'Password'}</label>
      <div className="signin-secret">
        <input
          id="password-new"
          className="input"
          type={show ? 'text' : 'password'}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          maxLength={200}
          required={!changing}
          autoFocus={hasUsername}
        />
        <button className="btn ghost sm" type="button" aria-pressed={show} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
      </div>
      <p className="field-hint" aria-live="polite">
        {short
          ? `${10 - password.length} more characters.`
          : changing
            ? 'Leave it empty to keep your password. At least 10 characters; a few unrelated words work well.'
            : 'At least 10 characters. A few unrelated words work well. Moomu checks it against leaked passwords without sending it anywhere.'}
      </p>
      {others && !!password && (
        <label className="sec-check">
          <input type="checkbox" checked={signOutOthers} onChange={(e) => setSignOutOthers(e.target.checked)} />
          Sign out my other browsers
        </label>
      )}
      {error}
      <div className="sec-actions">
        <button className="btn sm" type="button" onClick={onCancel}>Cancel</button>
        <button className="btn sm primary" type="submit" disabled={busy || !ready}>
          {busy ? 'Saving' : renameOnly ? 'Change username' : changing ? 'Change password' : 'Set password'}
        </button>
      </div>
    </form>
  );
}

/** What the username rules allow; the server checks again. */
const USERNAME = /^[a-z0-9](?:[a-z0-9_.-]{1,28})[a-z0-9]$/;

/** A first username to offer: the streaming account's name, tidied. */
function suggestUsername(st: SignInOverview): string {
  const raw = (st.platforms[0]?.login ?? '').toLowerCase().replace(/[^a-z0-9_.-]/g, '').replace(/\.{2,}/g, '.');
  const trimmed = raw.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '').slice(0, 30);
  return trimmed.length >= 3 ? trimmed : '';
}

function passwordDesc(st: SignInOverview): ReactNode {
  if (!st.password) return 'Sign in with a username and password. Handy on a computer without your phone.';
  const with_ = st.username
    ? <>Sign in with <b className="mono">{st.username}</b>{st.email ? ' or your email' : ''}</>
    : <>Sign in with your email</>;
  return <>{with_}. Set {day(st.passwordUpdatedAt)}.</>;
}

/* ---------------------------------------------------------------- passkeys */

function PasskeyRows({ st, busy, form, setForm, armed, arm, setArmed, guarded, call, lastOne, toast }: {
  st: SignInOverview; busy: boolean; form: Form; setForm(f: Form): void; armed: string | null;
  arm(id: string, then: () => void): void; setArmed(a: string | null): void;
  guarded(work: () => Promise<void>): () => Promise<void>; call(path: string, body?: unknown): Promise<unknown>;
  lastOne: boolean; toast: ReturnType<typeof useToast>;
}) {
  const works = passkeysWork();
  const add = guarded(async () => {
    const o = await api.signInSettings<Record<string, unknown>>('passkeys/options', {});
    const answer = await createPasskey(o);
    await call('passkeys', answer);
    toast('Passkey added');
  });
  const full = st.passkeys.length >= 10;
  return (
    <>
      <Row
        title={<Labelled icon="key">Passkeys</Labelled>}
        desc={works
          ? 'Your fingerprint, face or screen lock, with no password to type. Add one on each device you use.'
          : 'This browser cannot make passkeys. Try a recent Chrome, Safari, Edge or Firefox.'}
      >
        {works && <button className="btn sm" type="button" disabled={busy || full} title={full ? 'Remove one first' : undefined} onClick={add}>Add passkey</button>}
      </Row>
      {st.passkeys.map((k: SignInPasskey) =>
        typeof form === 'object' && form?.rename === k.id ? (
          <RenameForm key={k.id} passkey={k} busy={busy} onSave={(name) => guarded(async () => { await call('passkeys/rename', { id: k.id, name }); setForm(null); })()} onCancel={() => setForm(null)} />
        ) : (
          <Row
            key={k.id}
            title={<Labelled icon="key">{k.name}{k.synced && <span className="sec-badge">Synced</span>}</Labelled>}
            desc={`Added ${day(k.createdAt)}. ${k.lastUsedAt ? `Last used ${day(k.lastUsedAt)}.` : 'Not used yet.'}`}
          >
            <button className="btn sm" type="button" disabled={busy} onClick={() => setForm({ rename: k.id })}>Rename</button>
            <button
              className={'btn sm' + (armed === k.id ? ' armed' : ' danger')}
              type="button"
              disabled={busy || lastOne}
              title={lastOne ? 'Add another way in first' : undefined}
              onBlur={() => setArmed(null)}
              onClick={() => arm(k.id, guarded(async () => { await call('passkeys/remove', { id: k.id }); toast('Passkey removed'); }))}
            >
              {armed === k.id ? 'Click again to remove' : 'Remove'}
            </button>
          </Row>
        ),
      )}
    </>
  );
}

function RenameForm({ passkey, busy, onSave, onCancel }: { passkey: SignInPasskey; busy: boolean; onSave(name: string): void; onCancel(): void }) {
  const [name, setName] = useState(passkey.name);
  return (
    <form className="sec-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()); }}>
      <label className="field-label" htmlFor={'rename-' + passkey.id}>Passkey name</label>
      <input id={'rename-' + passkey.id} className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
      <div className="sec-actions">
        <button className="btn sm" type="button" onClick={onCancel}>Cancel</button>
        <button className="btn sm primary" type="submit" disabled={busy || !name.trim()}>Save</button>
      </div>
    </form>
  );
}

/* ---------------------------------------------------------------- two-factor */

function TotpSetup({ guarded, call, busy, error, onDone, onCancel }: {
  guarded(work: () => Promise<void>): () => Promise<void>; call(path: string, body?: unknown): Promise<unknown>;
  busy: boolean; error: ReactNode; onDone(codes: string[]): void; onCancel(): void;
}) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => {
    void guarded(async () => setSetup(await api.signInSettings<{ secret: string; uri: string }>('totp/setup', {})))();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const qr = useMemo(() => {
    if (!setup) return null;
    try { return qrPath(setup.uri); } catch { return null; }
  }, [setup]);

  const enable = (e: FormEvent) => {
    e.preventDefault();
    if (code.length !== 6) return;
    void guarded(async () => {
      const r = (await call('totp/enable', { code })) as SignInOverview;
      onDone(r.recoveryCodes ?? []);
    })();
  };

  if (!setup) {
    return (
      <div className="sec-form">
        {error ?? <SkelRows n={2} tile={false} />}
        <div className="sec-actions"><button className="btn sm" type="button" onClick={onCancel}>Cancel</button></div>
      </div>
    );
  }
  const grouped = setup.secret.match(/.{1,4}/g)?.join(' ') ?? setup.secret;
  return (
    <form className="sec-form" onSubmit={enable}>
      <div className="sec-qr">
        {qr && (
          <svg viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="QR code for your authenticator app" shapeRendering="crispEdges">
            <rect width={qr.size} height={qr.size} fill="#fff" />
            <path d={qr.d} fill="#000" />
          </svg>
        )}
        <div className="sec-qr-text">
          <span className="field-label">1. Scan this with your authenticator app</span>
          <span className="field-hint">On this phone? <a href={setup.uri}>Open it in your app</a>, or type this key:</span>
          <span className="sec-key">{grouped}</span>
          <label className="field-label" htmlFor="totp-code">2. Type the 6-digit code it shows</label>
          <input
            id="totp-code"
            className="input code-input"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
          />
        </div>
      </div>
      {error}
      <div className="sec-actions">
        <button className="btn sm" type="button" onClick={onCancel}>Cancel</button>
        <button className="btn sm primary" type="submit" disabled={busy || code.length !== 6}>{busy ? 'Checking' : 'Turn on two-factor'}</button>
      </div>
    </form>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone(): void }) {
  const toast = useToast();
  const text = `Moomu recovery codes\nEach one signs in once if you can't use your authenticator app.\n\n${codes.join('\n')}\n`;
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast('Recovery codes copied'); } catch { toast('Copy did not work. Select the codes instead.', true); }
  };
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'moomu-recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <div className="sec-form">
      <span className="field-label">Save your recovery codes</span>
      <p className="field-hint">If you lose your phone, each code signs you in once. Keep them in your password manager or somewhere safe. Moomu won't show them again.</p>
      <ul className="sec-codes" aria-label="Recovery codes">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="sec-actions">
        <button className="btn sm" type="button" onClick={copy}><Icon id="copy" />Copy</button>
        <button className="btn sm" type="button" onClick={download}><Icon id="download" />Download</button>
        <button className="btn sm primary" type="button" onClick={onDone}>I saved them</button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- email sending (operator) */

function EmailCheck({ ready, onReady }: { ready: boolean; onReady(): void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.signInSettings<{ sent: boolean; to: string; code?: string; ready: boolean }>('email-check', {});
      if (r.sent) { setResult(`Sent a test email to ${r.to}. Email sign-in is now on for everyone.`); onReady(); }
      else setResult(`Cloudflare did not send it (${r.code}). Finish setting up moomu.live in Email Service, then try again.`);
    } catch (x) {
      setResult(errorText(x));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sect title="Email sending" desc="Only you see this, as the person who runs this Moomu.">
      <Row
        title={<Labelled icon="send">Email from noreply@moomu.live</Labelled>}
        desc={result ?? (ready ? 'Working. Email sign-in shows for everyone.' : 'Not sent yet. Email sign-in stays hidden until a test email goes through.')}
      >
        <button className="btn sm" type="button" disabled={busy} onClick={run}>{busy ? 'Sending' : 'Send a test email'}</button>
      </Row>
    </Sect>
  );
}
