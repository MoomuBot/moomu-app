// /app/settings: one page with its own list of sections. You: account,
// sign-in and security, connected apps, appearance. Channel (owner only):
// team, and importing from the bot used before.
import { type ReactNode, useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { Monitor, Moon, Sun } from 'lucide-react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { call, Problem } from '@/app/api';
import { BRANDS, Mark, type Brand } from '@/app/brand/platforms';
import { A, go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Avatar } from '@/app/ui/avatar';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, Setting, Settings as Rows } from '../kit';
import { Page, Section } from '../page';
import { Security } from './Security';
import { Team } from './Team';
import { Import } from './Import';

const SECTIONS = [
  { id: 'account', label: 'Account', group: 'You', lead: 'Who you’re signed in as, and leaving moomu.' },
  { id: 'security', label: 'Sign-in & security', group: 'You', lead: 'Every way into your moomu, and two-factor.' },
  { id: 'apps', label: 'Connected apps', group: 'You', lead: 'moomu Chat, moomu Control, the Stream Deck plugin and anything else signed in as you.' },
  { id: 'appearance', label: 'Appearance', group: 'You', lead: 'How the dashboard looks on this device.' },
  { id: 'team', label: 'Team', group: 'Channel', lead: 'People who help run your channel, and what each may change.', owner: true },
  { id: 'import', label: 'Import', group: 'Channel', lead: 'Bring commands, timers, points and more over from the bot you used before.', owner: true },
] as const;
type Id = (typeof SECTIONS)[number]['id'];

export function Settings() {
  const path = usePath();
  const { can } = useChannel();
  const list = SECTIONS.filter((s) => !('owner' in s) || can.own);
  const asked = useQuery().get('section') ?? '';
  const current = list.find((s) => s.id === asked) ?? list[0];
  const pick = (id: Id) => go(id === 'account' ? path : `${path}?section=${id}`, { replace: true });

  return (
    <Page title="settings">
      <div className="grid items-start gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="hidden flex-col gap-4 lg:sticky lg:top-4 lg:flex">
          {['You', 'Channel'].map((g) => {
            const items = list.filter((s) => s.group === g);
            if (!items.length) return null;
            return (
              <div key={g} className="flex flex-col gap-1">
                <p className="px-4 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{g}</p>
                {items.map((s) => (
                  <button key={s.id} type="button" aria-current={s.id === current.id ? 'page' : undefined} onClick={() => pick(s.id)}
                    className={cn('flex min-h-11 items-center rounded-full px-4 text-left text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                      s.id === current.id ? 'bg-foreground text-background' : 'hover:bg-muted')}>
                    {s.label}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="flex min-w-0 flex-col gap-8">
          <Choice<Id> label="Settings section" value={current.id} className="w-full lg:hidden" onChange={pick}
            options={list.map((s) => ({ value: s.id, label: s.label }))} />
          <header>
            <h2 className="text-2xl font-bold">{current.label}</h2>
            <p className="mt-1 max-w-[60ch] text-base leading-6 text-muted-foreground">{current.lead}</p>
          </header>
          <div key={current.id} className="flex flex-col gap-8">
            {current.id === 'account' && <Account />}
            {current.id === 'security' && <Security />}
            {current.id === 'apps' && <Apps />}
            {current.id === 'appearance' && <Appearance />}
            {current.id === 'team' && <Team />}
            {current.id === 'import' && <Import />}
          </div>
        </div>
      </div>
    </Page>
  );
}

/* ------------------------------------------------------------- Account */

const FEATURES: Record<string, string> = { follows: 'Follows', subs: 'Subs', cheers: 'Bits', chat: 'Chat', raids: 'Raids', stream: 'Going live', chatAlerts: 'Chat alerts' };
interface Feature { feature: string; on: boolean; problems: string[] }

function Account() {
  const { me, can } = useChannel();
  return (
    <>
      <Section title="Signed in as">
        <ul className="flex flex-col gap-2">
          {me.identities.map((i) => (
            <li key={`${i.platform}:${i.id}`} className="flex items-center gap-4 rounded-3xl bg-mist p-4 dark:bg-muted">
              <Avatar src={i.avatar} name={i.displayName || i.login} size={44} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{i.displayName || i.login}</p>
                <p className="flex items-center gap-1 text-sm text-muted-foreground">
                  {i.platform in BRANDS && <Mark brand={i.platform as Brand} className="size-4" />}
                  {BRANDS[i.platform as Brand]?.name ?? i.platform} · {i.login}
                </p>
              </div>
            </li>
          ))}
        </ul>
        <p className="text-sm text-muted-foreground">Add or remove ways in under <A href="/app/settings?section=security" className="font-semibold underline underline-offset-4">Sign-in &amp; security</A>.</p>
      </Section>
      <TwitchEvents />
      {can.own && <DeleteAccount />}
    </>
  );
}

function TwitchEvents() {
  const { api, can, channel } = useChannel();
  const showToast = useToast();
  const [features, setFeatures] = useState<Feature[] | null>(null);
  const [linked, setLinked] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [needsSignIn, setNeedsSignIn] = useState(false);

  useEffect(() => {
    api.get<{ features: Feature[]; linked?: boolean }>('twitch').then((r) => { setFeatures(r.features); setLinked(r.linked !== false); }, () => setFailed(true));
  }, [api]);

  const turnOn = async () => {
    setBusy(true);
    try {
      setFeatures((await api.post<{ features: Feature[] }>('twitch/subscribe')).features);
      setFailed(false);
      showToast({ title: 'Twitch events are on', status: 'success' });
    } catch (x) {
      if (x instanceof Problem && x.status === 409 && (x.body as { needsSignIn?: boolean } | undefined)?.needsSignIn) setNeedsSignIn(true);
      else showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (!linked) return null;
  const off = features?.filter((f) => !f.on) ?? [];
  const fix = (off.length > 0 || failed) && can.edit;
  return (
    <Section title="Twitch events"
      lead={features ? (off.length ? `${off.length} not reaching moomu.` : 'Everything reaches moomu.') : failed ? 'moomu couldn’t check with Twitch just now. Events still arrive.' : 'Checking with Twitch.'}
      actions={fix && !(needsSignIn && !can.own) ? (needsSignIn
        ? <ButtonLink href="/auth/twitch/start" variant="primary" className="min-h-11">Sign in to Twitch again</ButtonLink>
        : <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => void turnOn()}>{busy ? 'Turning on' : 'Turn on again'}</Button>) : undefined}>
      {needsSignIn && <Notice>{can.own ? 'Twitch says moomu no longer has permission. Sign in again to turn these back on.' : `Twitch says moomu no longer has permission. ${channel.name} can sign in again to turn these back on.`}</Notice>}
      {features && (
        <ul className="grid gap-2 sm:grid-cols-2">
          {features.map((f) => (
            <li key={f.feature} className="flex items-start justify-between gap-4 rounded-2xl bg-mist p-4 dark:bg-muted">
              <div>
                <p className="font-medium">{FEATURES[f.feature] ?? f.feature}</p>
                {f.problems.length > 0 && <p className="text-sm text-muted-foreground">{f.problems.join(' ')}</p>}
              </div>
              <span className={cn('rounded-full px-2 text-xs font-semibold leading-5', f.on ? 'bg-foreground text-background' : 'bg-danger/10 text-danger')}>{f.on ? 'On' : 'Off'}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function DeleteAccount() {
  const { me } = useChannel();
  const login = me.identities[0]?.login ?? '';
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const matches = login !== '' && typed.trim().toLowerCase() === login.toLowerCase();
  const remove = async () => {
    if (!matches) return;
    setBusy(true);
    setError('');
    try {
      await call('POST', '/v1/account/delete', { confirm: typed.trim() });
      location.assign('/?deleted=1');
    } catch (x) {
      setError((x as Error).message);
      setBusy(false);
    }
  };
  return (
    <Section title="Delete your moomu account"
      lead={<>Your activity, settings, overlay links and connected apps are deleted at once, and your linked platforms stop sending moomu events. This can’t be undone. <A href="/privacy" className="font-semibold underline underline-offset-4">What moomu keeps</A></>}>
      {!open ? (
        <Button variant="secondary" className="min-h-11 self-start text-danger" onClick={() => setOpen(true)}>Delete account</Button>
      ) : (
        <form className="flex flex-col gap-4 rounded-3xl bg-danger/10 p-4 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void remove(); }}>
          <Input label={`Type ${login} to confirm`} value={typed} onChange={setTyped} autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus
            error={error || undefined} className="min-w-0 flex-1" classNames={{ input: 'min-h-11 font-mono' }} />
          <div className="flex gap-2">
            <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => { setOpen(false); setTyped(''); setError(''); }}>Cancel</Button>
            <Button type="submit" className="min-h-11 bg-danger text-white hover:bg-danger/90" disabled={busy || !matches}>{busy ? 'Deleting' : 'Delete everything'}</Button>
          </div>
        </form>
      )}
    </Section>
  );
}

/* ------------------------------------------------------- Connected apps */

interface AppToken { id: string; name: string; createdAt: number; lastUsedAt?: number | null }

function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 3600) return 'within the hour';
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function Apps() {
  const showToast = useToast();
  const [apps, setApps] = useState<AppToken[] | null>(null);
  useEffect(() => { call<AppToken[]>('GET', '/v1/apps').then(setApps, () => setApps([])); }, []);
  const revoke = async (a: AppToken) => {
    try {
      await call('POST', `/v1/apps/${encodeURIComponent(a.id)}/revoke`);
      setApps((l) => (l ?? []).filter((x) => x.id !== a.id));
      showToast({ title: `${a.name} is signed out`, status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
    }
  };
  return (
    <Section title="Signed in as you" lead={<>To add one, sign in from the app and enter its code at <A href="/device" className="font-semibold underline underline-offset-4">{location.host}/device</A>.</>}>
      {apps === null ? <p className="text-sm text-muted-foreground">Loading</p> : apps.length === 0 ? (
        <p className="text-sm text-muted-foreground">No apps yet. Apps you connect show up here, and you can sign them out any time.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {apps.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-4 rounded-3xl bg-mist p-4 dark:bg-muted">
              <div className="flex min-w-0 items-center gap-4">
                {/stream ?deck/i.test(a.name) && <Mark brand="elgato" chip className="size-11 shrink-0" />}
                <div className="min-w-0">
                  <p className="truncate font-semibold">{a.name}</p>
                  <p className="text-sm text-muted-foreground">Connected {new Date(a.createdAt).toLocaleDateString()}{a.lastUsedAt ? `, last used ${ago(a.lastUsedAt)}` : ', not used yet'}</p>
                </div>
              </div>
              <DeleteButton showLabel labels={{ delete: 'Sign out', confirm: `Sign out ${a.name}?` }} onDelete={() => void revoke(a)} className="min-h-11" />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/* ----------------------------------------------------------- Appearance */

function Appearance() {
  const { theme, setTheme } = useTheme();
  const [clock, setClock] = useState<'12' | '24'>(() => { try { return localStorage.getItem('moomu.clock') === '24' ? '24' : '12'; } catch { return '12'; } });
  const THEMES: { id: string; label: string; icon: ReactNode }[] = [
    { id: 'light', label: 'Light', icon: <Sun className="size-5" aria-hidden /> },
    { id: 'dark', label: 'Dark', icon: <Moon className="size-5" aria-hidden /> },
    { id: 'system', label: 'Match my device', icon: <Monitor className="size-5" aria-hidden /> },
  ];
  return (
    <>
      <Section title="Theme">
        <div role="radiogroup" aria-label="Theme" className="grid gap-2 sm:grid-cols-3">
          {THEMES.map((t) => {
            const on = (theme ?? 'system') === t.id;
            return (
              <button key={t.id} type="button" role="radio" aria-checked={on} onClick={() => setTheme(t.id)}
                className={cn('flex min-h-11 items-center gap-4 rounded-3xl p-4 text-left font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  on ? 'bg-foreground text-background' : 'bg-mist hover:bg-muted dark:bg-muted dark:hover:bg-border')}>
                <span className={cn('grid size-11 place-items-center rounded-2xl', t.id === 'dark' ? 'bg-black text-white' : t.id === 'light' ? 'bg-mist text-black' : 'bg-[linear-gradient(135deg,#eef2ee_50%,#000_50%)] text-blue')}>{t.icon}</span>
                {t.label}
              </button>
            );
          })}
        </div>
      </Section>
      <Section title="Time">
        <Rows>
          <Setting title="Clock" desc="For times in Activity and the logs.">
            <Choice<'12' | '24'> label="Clock" value={clock} className="w-36" onChange={(c) => { try { localStorage.setItem('moomu.clock', c); } catch { /* private window */ } setClock(c); }}
              options={[{ value: '12', label: '12 hour' }, { value: '24', label: '24 hour' }]} />
          </Setting>
        </Rows>
      </Section>
    </>
  );
}
