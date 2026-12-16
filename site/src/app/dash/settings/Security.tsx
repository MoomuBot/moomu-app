import { PageLoader } from '@/app/ui/PageLoader';
import { StatefulButton } from '@/components/motion/button/stateful';
// Settings > Sign-in & security. Every way into this account in one list,
// two-factor with recovery codes, and signing out other browsers.
// Server: /v1/account/sign-in (workers/edge/src/login.rs).
//
// Changes that could lock someone out need a recent sign-in. When the server
// answers 403 with confirm: true, a panel asks for a passkey, the password or
// a code, and then the change runs again.
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { Fingerprint, KeyRound, Laptop, Mail, ShieldCheck, Ticket } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Checkbox } from '@/components/motion/checkbox';
import { CopyButton } from '@/components/motion/copy-button';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { OTPInput } from '@/components/motion/otp-input';
import { PasswordReveal } from '@/components/motion/password-reveal';
import { AnimatedQrCode } from '@/components/motion/qr-code';
import { call, Problem } from '@/app/api';
import { BRANDS, Mark, type Brand } from '@/app/brand/platforms';
import { answerWithPasskey, canUsePasskeys, makePasskey, passkeyTrouble } from '@/app/passkeys';
import { useToast } from '@/app/toasts';
import { A } from '@/app/router';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { Setting, Settings as Rows } from '../kit';
import { Section } from '../page';

interface Passkey { id: string; name: string; synced: boolean; createdAt: number; lastUsedAt: number | null }
interface Overview {
  email: string | null;
  username: string | null;
  password: boolean;
  passwordUpdatedAt: number | null;
  totp: boolean;
  totpSince: number | null;
  recoveryLeft: number;
  passkeys: Passkey[];
  platforms: { platform: string; login: string; displayName: string }[];
  emailReady: boolean;
  methods: number;
  sessions: number;
  operator: boolean;
  recoveryCodes?: string[];
}
type Json = Record<string, unknown>;
type Form = null | 'email' | 'password' | 'totp' | { rename: string };

const BASE = '/v1/account/sign-in';
const read = () => call<Overview>('GET', BASE);
const send = <T = Overview>(path: string, body: unknown = {}) => call<T>('POST', `${BASE}/${path}`, body);
const date = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const needsConfirm = (x: unknown) => x instanceof Problem && x.status === 403 && !!(x.body as { confirm?: boolean } | undefined)?.confirm;
const trouble = (x: unknown) => passkeyTrouble(x) ?? '';
const USERNAME = /^[a-z0-9](?:[a-z0-9_.-]{1,28})[a-z0-9]$/;

export function Security() {
  const showToast = useToast();
  const [st, setSt] = useState<Overview | null>(null);
  const [failed, setFailed] = useState(false);
  const [form, setForm] = useState<Form>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<null | (() => Promise<void>)>(null);
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => { read().then(setSt, () => setFailed(true)); }, []);

  /** Runs a change. If the server first wants to know it's you, asks, then runs it again. */
  const guarded = (work: () => Promise<void>) => async () => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (x) {
      if (needsConfirm(x)) setRetry(() => work);
      else setError(trouble(x));
    } finally {
      setBusy(false);
    }
  };
  const post = async (path: string, body: unknown = {}) => {
    const r = await send<unknown>(path, body);
    if (r && typeof r === 'object' && 'methods' in r) setSt(r as Overview);
    return r;
  };
  const toast = (title: string) => showToast({ title, status: 'success' });
  const open = (f: Form) => { setForm(f); setError(''); };

  if (failed) return <Notice tone="error">moomu couldn’t load your sign-in settings. Reload the page to try again.</Notice>;
  if (!st) return <PageLoader size="inline" label="Loading" />;

  const lastOne = st.methods <= 1;
  const showEmail = st.emailReady || !!st.email;
  const err = error ? <Notice tone="error">{error}</Notice> : null;

  return (
    <>
      {retry && (
        <Confirm st={st} onCancel={() => setRetry(null)}
          onDone={async () => { const again = retry; setRetry(null); await guarded(again)(); }} />
      )}

      <Section title="Ways in"
        actions={<A href="/viewer" className="inline-flex min-h-11 items-center text-sm font-medium text-foreground hover:underline">Manage linked profiles</A>}
        lead={lastOne ? 'You have one way in. Add a second so losing it never locks you out.' : `${st.methods} ways in. Any one of them signs you in.`}>
        <Rows>
          {st.platforms.map((p) => (
            <Row key={p.platform + p.login}
              icon={p.platform in BRANDS ? <Mark brand={p.platform as Brand} chip className="size-11" /> : null} title={BRANDS[p.platform as Brand]?.name ?? p.platform}
              desc={`Linked as ${p.displayName || p.login}.`} />
          ))}

          <Row icon={<Tile><KeyRound className="size-5" /></Tile>} title={'Password'} desc={passwordDesc(st)}>
            {form !== 'password' && (
              <>
                <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => open('password')}>{st.password ? 'Change' : 'Set up'}</Button>
                {st.password && <Remove last={lastOne} busy={busy} what="password" onRemove={guarded(async () => { await post('password/remove'); toast('Password removed'); })} />}
              </>
            )}
          </Row>
          {form === 'password' && (
            <PasswordForm st={st} busy={busy} error={err} onCancel={() => open(null)}
              onSave={(username, password, signOutOthers) => void guarded(async () => {
                if (password) await post('password', { username, password, signOutOthers });
                else await post('username', { username });
                setForm(null);
                toast(!password ? 'Username changed' : st.password ? 'Password changed' : 'Password set');
              })()} />
          )}

          {showEmail && (
            <Row icon={<Tile><Mail className="size-5" /></Tile>} title={'Email'}
              desc={st.email ? <><span className="font-mono">{st.email}</span>. A link or code signs you in.</> : 'Get a sign-in link or code by email.'}>
              {form !== 'email' && (
                <>
                  <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => open('email')}>{st.email ? 'Change' : 'Add email'}</Button>
                  {st.email && <Remove last={lastOne} busy={busy} what="email" onRemove={guarded(async () => { await post('email/remove'); toast('Email removed'); })} />}
                </>
              )}
            </Row>
          )}
          {form === 'email' && (
            <EmailForm current={st.email} guarded={guarded} post={post} busy={busy} error={err} onCancel={() => open(null)}
              onDone={(address) => { setForm(null); toast(`${address} can sign you in now`); }} />
          )}

          <Row icon={<Tile><Fingerprint className="size-5" /></Tile>} title={'Passkeys'}
            desc={canUsePasskeys() ? 'Your fingerprint, face or screen lock, with nothing to type. Add one on each device you use.' : 'This browser can’t make passkeys. A recent Chrome, Safari, Edge or Firefox can.'}>
            {canUsePasskeys() && (
              <Button variant="secondary" className="min-h-11" disabled={busy || st.passkeys.length >= 10}
                onClick={guarded(async () => {
                  const options = await send<Json>('passkeys/options');
                  await post('passkeys', await makePasskey(options));
                  toast('Passkey added');
                })}>Add passkey</Button>
            )}
          </Row>
          {st.passkeys.map((k) => typeof form === 'object' && form?.rename === k.id ? (
            <Rename key={k.id} passkey={k} busy={busy} onCancel={() => open(null)}
              onSave={(name) => void guarded(async () => { await post('passkeys/rename', { id: k.id, name }); setForm(null); })()} />
          ) : (
            <Row key={k.id} icon={<span className="hidden size-11 shrink-0 sm:block" />}
              title={<span className="flex items-center gap-2">{k.name}{k.synced && <span className="rounded-full bg-muted px-2 text-xs font-semibold leading-5">Synced</span>}</span>}
              desc={`Added ${date(k.createdAt)}. ${k.lastUsedAt ? `Last used ${date(k.lastUsedAt)}.` : 'Not used yet.'}`}>
              <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => open({ rename: k.id })}>Rename</Button>
              <Remove last={lastOne} busy={busy} what="passkey" onRemove={guarded(async () => { await post('passkeys/remove', { id: k.id }); toast('Passkey removed'); })} />
            </Row>
          ))}
        </Rows>
        {!form && !retry && err}
      </Section>

      <Section title="Two-factor" lead="After a password or a platform sign-in, moomu also asks for a code from an authenticator app. Passkeys already count as two steps, so they skip it.">
        {codes ? <RecoveryCodes codes={codes} onDone={() => setCodes(null)} /> : form === 'totp' ? (
          <TotpSetup guarded={guarded} post={post} busy={busy} error={err} onCancel={() => open(null)}
            onDone={(c) => { setForm(null); setCodes(c); toast('Two-factor is on'); }} />
        ) : (
          <Rows>
            <Row icon={<Tile on={st.totp}><ShieldCheck className="size-5" /></Tile>} title={'Authenticator app'}
              desc={st.totp ? `On since ${date(st.totpSince)}.` : 'Off. Works with 1Password, Google Authenticator, Authy and others.'}>
              {st.totp
                ? <DeleteButton showLabel disabled={busy} labels={{ delete: 'Turn off', confirm: 'Turn off two-factor?' }} className="min-h-11" onDelete={guarded(async () => { await post('totp/remove'); toast('Two-factor is off'); })} />
                : <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => open('totp')}>Turn on</Button>}
            </Row>
            {st.totp && (
              <Row icon={<Tile><Ticket className="size-5" /></Tile>} title={'Recovery codes'}
                desc={st.recoveryLeft ? `${st.recoveryLeft} of 10 left. Each one signs you in once if you lose your phone.` : 'None left. Make new ones so you can still get in without your phone.'}>
                <Button variant="secondary" className="min-h-11" disabled={busy}
                  onClick={guarded(async () => {
                    const r = await send<{ recoveryCodes: string[] }>('recovery');
                    setCodes(r.recoveryCodes);
                    setSt({ ...st, recoveryLeft: r.recoveryCodes.length });
                  })}>Make new codes</Button>
              </Row>
            )}
          </Rows>
        )}
      </Section>

      <Section title="Where you’re signed in" lead="moomu Chat, moomu Control and other connected apps stay signed in. Sign those out under Connected apps.">
        <Rows>
          <Row icon={<Tile><Laptop className="size-5" /></Tile>} title={'Browsers'}
            desc={st.sessions > 1 ? `${st.sessions} browsers, this one included.` : 'Only this browser.'}>
            <Button variant="secondary" className="min-h-11" disabled={busy || st.sessions <= 1}
              onClick={guarded(async () => { await post('sessions/others/remove'); toast('Signed out of every other browser'); })}>Sign out the others</Button>
          </Row>
        </Rows>
      </Section>

      {st.operator && <EmailCheck ready={st.emailReady} onReady={() => setSt({ ...st, emailReady: true })} />}
    </>
  );
}

function Tile({ children, on }: { children: ReactNode; on?: boolean }) {
  return <span className={cn('grid size-11 shrink-0 place-items-center rounded-2xl', on ? 'bg-blue text-white' : 'bg-mist text-foreground dark:bg-muted')} aria-hidden>{children}</span>;
}

/** A setting with its icon on the left and the words beside it, controls on the right. */
function Row({ icon, title, desc, children }: { icon: ReactNode; title: ReactNode; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-8">
      <div className="flex min-w-0 items-start gap-4">
        {icon}
        <div className="min-w-0 self-center">
          <div className="font-semibold">{title}</div>
          {desc && <p className="mt-1 max-w-[56ch] text-sm leading-6 text-muted-foreground">{desc}</p>}
        </div>
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">{children}</div>}
    </div>
  );
}

function Remove({ last, busy, what, onRemove }: { last: boolean; busy: boolean; what: string; onRemove: () => void }) {
  if (last) return <span className="text-sm text-muted-foreground">Add another way in to remove this</span>;
  return <DeleteButton showLabel disabled={busy} labels={{ delete: 'Remove', confirm: `Remove ${what}?` }} className="min-h-11" onDelete={onRemove} />;
}

function passwordDesc(st: Overview): ReactNode {
  if (!st.password) return 'A username and password, for a computer where you don’t have your phone.';
  return <>{st.username ? <>Sign in with <span className="font-mono font-semibold">{st.username}</span>{st.email ? ' or your email' : ''}</> : 'Sign in with your email'}. Set {date(st.passwordUpdatedAt)}.</>;
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-end gap-2">{children}</div>;
}

function Panel({ children, onSubmit, label }: { children: ReactNode; onSubmit?: (e: FormEvent) => void; label: string }) {
  return <form aria-label={label} onSubmit={(e) => { e.preventDefault(); onSubmit?.(e); }} className="my-4 flex flex-col gap-4 rounded-3xl bg-mist p-4 sm:p-6 dark:bg-muted">{children}</form>;
}

/* ---------------------------------------------------------------- confirm */

function Confirm({ st, onDone, onCancel }: { st: Overview; onDone: () => Promise<void>; onCancel: () => void }) {
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const method = st.password ? 'password' : st.totp ? 'code' : null;
  const go = async (body: Json) => {
    setBusy(true);
    setError('');
    try {
      await send('confirm', body);
      await onDone();
    } catch (x) {
      setError(trouble(x));
      setBusy(false);
    }
  };
  const withPasskey = async () => {
    setBusy(true);
    setError('');
    try {
      const options = await send<Json>('confirm/passkey');
      await go({ method: 'passkey', ...(await answerWithPasskey(options)) });
    } catch (x) {
      setError(trouble(x));
      setBusy(false);
    }
  };
  const here = location.pathname === '/viewer/security' ? '/viewer/security' : '/app/settings?section=security';
  return (
    <Section title="First, check it’s you" lead="Changing how you sign in needs a recent sign-in. One check covers the next 10 minutes.">
      <Panel label="Check it’s you" onSubmit={() => { if (method && secret.trim()) void go({ method, [method]: method === 'password' ? secret : secret.trim() }); }}>
        {st.passkeys.length > 0 && canUsePasskeys() && (
          <Button variant={method ? 'secondary' : 'primary'} className="min-h-11 self-start" disabled={busy} onClick={() => void withPasskey()}><Fingerprint className="size-5" aria-hidden />Use a passkey</Button>
        )}
        {method === 'password' && <PasswordReveal aria-label="Your password" value={secret} onValueChange={setSecret} autoComplete="current-password" inputClassName="min-h-11" />}
        {method === 'code' && <OTPInput label="Code from your authenticator app" value={secret} onChange={setSecret} autoFocus />}
        {error && <Notice tone="error">{error}</Notice>}
        <Actions>
          <a href={`/signin?again=1&next=${encodeURIComponent(here)}`} className="inline-flex min-h-11 items-center px-4 text-sm font-semibold underline underline-offset-4">Sign in again instead</a>
          <Button variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
          {method && <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking'} type="submit" className="min-h-11" disabled={busy || !secret.trim()}>{'Continue'}</StatefulButton>}
        </Actions>
      </Panel>
    </Section>
  );
}

/* ------------------------------------------------------ email and password */

function EmailForm({ current, guarded, post, busy, error, onDone, onCancel }: {
  current: string | null; guarded: (w: () => Promise<void>) => () => Promise<void>; post: (p: string, b?: unknown) => Promise<unknown>;
  busy: boolean; error: ReactNode; onDone: (address: string) => void; onCancel: () => void;
}) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<{ requestId: string; email: string } | null>(null);
  const [code, setCode] = useState('');
  if (sent) {
    return (
      <Panel label="Check your email" onSubmit={() => { if (code.length === 6) void guarded(async () => { await post('email/verify', { requestId: sent.requestId, code }); onDone(sent.email); })(); }}>
        <OTPInput label={`Code sent to ${sent.email}`} value={code} onChange={setCode} autoFocus
          hint={`It works for 15 minutes.${current ? ` It replaces ${current}, and a password set with the old address moves to this one.` : ''}`} />
        {error}
        <Actions>
          <Button variant="ghost" className="min-h-11" onClick={() => setSent(null)}>Use another address</Button>
          <Button variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
          <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking'} type="submit" className="min-h-11" disabled={busy || code.length !== 6}>{'Add email'}</StatefulButton>
        </Actions>
      </Panel>
    );
  }
  return (
    <Panel label="Email address" onSubmit={() => { if (email.trim()) void guarded(async () => { setSent(await send<{ requestId: string; email: string }>('email', { email })); setCode(''); })(); }}>
      <div>
        <Input label={current ? 'New email address' : 'Email address'} type="email" value={email} onChange={setEmail} autoComplete="email" autoCapitalize="none" spellCheck={false} required autoFocus classNames={{ input: 'min-h-11' }} />
        <p className="mt-2 text-sm leading-6 text-muted-foreground">moomu sends a code to check it’s yours, and uses the address only for signing in and notices about sign-ins.</p>
      </div>
      {error}
      <Actions>
        <Button variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
        <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Sending'} type="submit" className="min-h-11" disabled={busy || !email.trim()}>{'Send code'}</StatefulButton>
      </Actions>
    </Panel>
  );
}

function suggestUsername(st: Overview) {
  const raw = (st.platforms[0]?.login ?? '').toLowerCase().replace(/[^a-z0-9_.-]/g, '').replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '').slice(0, 30);
  return raw.length >= 3 ? raw : '';
}

function PasswordForm({ st, busy, error, onSave, onCancel }: {
  st: Overview; busy: boolean; error: ReactNode; onSave: (username: string, password: string, signOutOthers: boolean) => void; onCancel: () => void;
}) {
  const initial = st.username ?? suggestUsername(st);
  const changing = st.password;
  const others = st.sessions > 1;
  const [username, setUsername] = useState(initial);
  const [password, setPassword] = useState('');
  const [signOutOthers, setSignOutOthers] = useState(changing);
  const nameOk = USERNAME.test(username.trim().toLowerCase());
  const renameOnly = changing && !password && username.trim().toLowerCase() !== initial;
  const ready = nameOk && (password.length >= 10 || renameOnly);
  const left = password.length > 0 && password.length < 10 ? 10 - password.length : 0;
  return (
    <Panel label={changing ? 'Change password' : 'Set a password'} onSubmit={() => { if (ready) onSave(username.trim(), password, others && signOutOthers && !!password); }}>
      <div>
        <Input label="Username" value={username} onChange={setUsername} autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={30} required autoFocus={!st.username}
          error={username && !nameOk ? '3 to 30 letters, numbers, dots, dashes or underscores. Start and end with a letter or number.' : undefined} classNames={{ input: 'min-h-11 font-mono' }} />
        {(!username || nameOk) && <p className="mt-2 text-sm leading-6 text-muted-foreground">You type this with your password. Nobody else sees it.</p>}
      </div>
      <div>
        <p className="mb-2 text-sm font-medium">{changing ? 'New password' : 'Password'}</p>
        <PasswordReveal aria-label={changing ? 'New password' : 'Password'} value={password} onValueChange={setPassword} autoComplete="new-password" maxLength={200} inputClassName="min-h-11" />
        <p className="mt-2 text-sm leading-6 text-muted-foreground" aria-live="polite">
          {left ? `${left} more character${left === 1 ? '' : 's'}.` : changing
            ? 'Leave it empty to keep your password. At least 10 characters. A few unrelated words work well.'
            : 'At least 10 characters. A few unrelated words work well. moomu checks it against leaked passwords without sending it anywhere.'}
        </p>
      </div>
      {others && !!password && <Checkbox checked={signOutOthers} onCheckedChange={setSignOutOthers} label="Sign out my other browsers" />}
      {error}
      <Actions>
        <Button variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
        <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Saving'} type="submit" className="min-h-11" disabled={busy || !ready}>{renameOnly ? 'Change username' : changing ? 'Change password' : 'Set password'}</StatefulButton>
      </Actions>
    </Panel>
  );
}

function Rename({ passkey, busy, onSave, onCancel }: { passkey: Passkey; busy: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(passkey.name);
  return (
    <Panel label="Rename passkey" onSubmit={() => { if (name.trim()) onSave(name.trim()); }}>
      <Input label="Passkey name" value={name} maxLength={60} onChange={setName} autoFocus classNames={{ input: 'min-h-11' }} />
      <Actions>
        <Button variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
        <Button type="submit" className="min-h-11" disabled={busy || !name.trim()}>Save</Button>
      </Actions>
    </Panel>
  );
}

/* ---------------------------------------------------------------- two-factor */

function TotpSetup({ guarded, post, busy, error, onDone, onCancel }: {
  guarded: (w: () => Promise<void>) => () => Promise<void>; post: (p: string, b?: unknown) => Promise<unknown>;
  busy: boolean; error: ReactNode; onDone: (codes: string[]) => void; onCancel: () => void;
}) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  useEffect(() => {
    void guarded(async () => setSetup(await send<{ secret: string; uri: string }>('totp/setup')))();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!setup) {
    return (
      <Panel label="Two-factor setup">
        {error ?? <p className="text-sm text-muted-foreground">Getting a key</p>}
        <Actions><Button variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button></Actions>
      </Panel>
    );
  }
  const grouped = setup.secret.match(/.{1,4}/g)?.join(' ') ?? setup.secret;
  return (
    <Panel label="Two-factor setup" onSubmit={() => { if (code.length === 6) void guarded(async () => { const r = (await post('totp/enable', { code })) as Overview; onDone(r.recoveryCodes ?? []); })(); }}>
      <div className="flex flex-col gap-6 sm:flex-row sm:items-start">
        <AnimatedQrCode value={setup.uri} shown variant="scan" size={184} className="shrink-0 self-center rounded-2xl sm:self-start" />
        <div className="flex min-w-0 flex-col gap-4">
          <div>
            <p className="font-semibold">Scan this with your authenticator app</p>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">On this phone? <a href={setup.uri} className="font-semibold underline underline-offset-4">Open it in your app</a>, or type this key:</p>
            <p className="mt-2 break-all font-mono text-base font-semibold tracking-wider">{grouped}</p>
          </div>
          <OTPInput label="Then type the 6-digit code it shows" value={code} onChange={setCode} />
        </div>
      </div>
      {error}
      <Actions>
        <Button variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
        <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking'} type="submit" className="min-h-11" disabled={busy || code.length !== 6}>{'Turn on two-factor'}</StatefulButton>
      </Actions>
    </Panel>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = `moomu recovery codes\nEach one signs you in once if you can’t use your authenticator app.\n\n${codes.join('\n')}\n`;
  const download = () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    a.download = 'moomu-recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <Panel label="Recovery codes">
      <div>
        <p className="font-semibold">Save your recovery codes</p>
        <p className="mt-1 max-w-[60ch] text-sm leading-6 text-muted-foreground">If you lose your phone, each code signs you in once. Keep them in a password manager or somewhere safe. moomu won’t show them again.</p>
      </div>
      <ul aria-label="Recovery codes" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {codes.map((c) => <li key={c} className="rounded-2xl bg-card px-2 py-2 text-center font-mono text-sm font-semibold">{c}</li>)}
      </ul>
      <Actions>
        <CopyButton value={text} showLabel labels={{ copy: 'Copy', copied: 'Copied' }} className="min-h-11" />
        <Button variant="secondary" className="min-h-11" onClick={download}>Download</Button>
        <Button className="min-h-11" onClick={onDone}>I saved them</Button>
      </Actions>
    </Panel>
  );
}

/* --------------------------------------------------- email sending (operator) */

function EmailCheck({ ready, onReady }: { ready: boolean; onReady: () => void }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const run = async () => {
    setBusy(true);
    setResult('');
    try {
      const r = await send<{ sent: boolean; to: string; code?: string }>('email-check');
      if (r.sent) { setResult(`Sent a test email to ${r.to}. Email sign-in is on for everyone now.`); onReady(); }
      else setResult(`Cloudflare didn’t send it (${r.code}). Finish setting up moomu.live in Email Service, then try again.`);
    } catch (x) {
      setResult((x as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title="Email sending" lead="Only you see this, as the person who runs moomu.">
      <Rows>
        <Setting title="Email from noreply@moomu.live" desc={result || (ready ? 'Working. Email sign-in shows for everyone.' : 'Not tested yet. Email sign-in stays hidden until a test email goes through.')}>
          <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Sending'} variant="secondary" className="min-h-11" disabled={busy} onClick={() => void run()}>{'Send a test email'}</StatefulButton>
        </Setting>
      </Rows>
    </Section>
  );
}
