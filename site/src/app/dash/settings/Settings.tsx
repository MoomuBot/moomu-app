// /app/settings: one page with its own list of sections. You: account,
// sign-in and security, connected apps, appearance. Channel (owner only):
// team, and importing from the bot used before.
import { type ReactNode, useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { ArrowRight, AtSign, CircleUserRound, Download, Image, Monitor, Moon, PanelsTopLeft, ShieldCheck, Sun, SunMoon, Users } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { call } from '@/app/api';
import { BRANDS, Mark, type Brand } from '@/app/brand/platforms';
import { A, go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Avatar } from '@/app/ui/avatar';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, Setting, Settings as Rows } from '../kit';
import { Page, Section } from '../page';
import { Security } from './Security';
import { ChannelBackground } from './ChannelBackground';
import { ProfileSettings } from './ProfileSettings';
import { Team } from './Team';
import { Import } from './Import';

const SECTIONS = [
  { id: 'account', icon: CircleUserRound, label: 'Account', group: 'You', lead: '' },
  { id: 'security', icon: ShieldCheck, label: 'Sign-in & security', group: 'You', lead: 'Manage sign-in methods, two-factor authentication and sessions.' },
  { id: 'apps', icon: PanelsTopLeft, label: 'Connected apps', group: 'You', lead: 'moomu Chat, moomu Control, the Stream Deck plugin and anything else signed in as you.' },
  { id: 'appearance', icon: SunMoon, label: 'Appearance', group: 'You', lead: 'How the dashboard looks on this device.' },
  { id: 'profile', icon: AtSign, label: 'Public profile', group: 'Channel', lead: 'Choose how viewers find you across Moomu.', owner: true },
  { id: 'cover', icon: Image, label: 'Channel cover', group: 'Channel', lead: 'Choose the background for your public channel, community pages and dashboard Home.', owner: true },
  { id: 'team', icon: Users, label: 'Team', group: 'Channel', lead: 'People who help run your channel, and what each may change.', owner: true },
  { id: 'import', icon: Download, label: 'Import data', group: 'Channel', lead: 'Bring commands, timers, points and more over from the bot you used before.', owner: true },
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
    <Page title="Settings">
      {asked === 'import' && !can.own && <p role="status">Only the channel owner can import from another bot.</p>}
      <div className="grid items-start gap-8 lg:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="hidden flex-col gap-4 lg:sticky lg:top-20 lg:flex">
          {['You', 'Channel'].map((g) => {
            const items = list.filter((s) => s.group === g);
            if (!items.length) return null;
            return (
              <div key={g} className="flex flex-col gap-1">
                <p className="px-3 py-1 text-xs font-medium text-muted-foreground">{g}</p>
                {items.map((s) => (
                  <A key={s.id} href={s.id === 'account' ? path : `${path}?section=${s.id}`}
                    aria-current={s.id === current.id ? 'page' : undefined}
                    className={cn('flex min-h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium hover:bg-muted',
                      s.id === current.id && 'bg-muted text-foreground')}>
                    <s.icon className="size-4 text-muted-foreground" aria-hidden/>{s.label}
                  </A>
                ))}
              </div>
            );
          })}
        </nav>
        <div className="flex min-w-0 flex-col gap-8">
          <Choice<Id> label="Settings section" value={current.id} className="w-full lg:hidden" onChange={pick}
            options={list.map((s) => ({ value: s.id, label: s.label }))} />
          {current.id !== 'account' && <header>
            <h2 className="text-2xl font-bold">{current.label}</h2>
            {current.lead && <p className="mt-1 max-w-[60ch] text-base leading-6 text-muted-foreground">{current.lead}</p>}
          </header>}
          <div key={current.id} className="flex flex-col gap-8">
            {current.id === 'account' && <Account />}
            {current.id === 'security' && <Security />}
            {current.id === 'apps' && <Apps />}
            {current.id === 'appearance' && <Appearance />}
            {current.id === 'profile' && <ProfileSettings />}
            {current.id === 'cover' && <ChannelBackground />}
            {current.id === 'team' && <Team />}
            {current.id === 'import' && <Import />}
          </div>
        </div>
      </div>
    </Page>
  );
}

/* ------------------------------------------------------------- Account */

function Account() {
  const { me, can } = useChannel();
  return (
    <>
      <Section title="Sign-in methods">
        <ul className="flex flex-col gap-2">
          {[...me.identities].sort((a,b) => a.platform.localeCompare(b.platform)).map((i) => (
            <li key={`${i.platform}:${i.id}`} className="flex items-center gap-4 py-2">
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
      </Section>
      <div className="account-links">
        {SECTIONS.filter(s => s.id === 'security' || s.id === 'apps' || (can.own && s.id === 'cover')).map(s =>
          <A key={s.id} href={`/app/settings?section=${s.id}`}>
            <s.icon aria-hidden/>
            <div>{s.label}<p>{s.lead}</p></div>
            <ArrowRight aria-hidden/>
          </A>)}
      </div>
      {can.own && <details>
        <summary className="mb-5 cursor-pointer text-sm text-muted-foreground">Account deletion</summary>
        <DeleteAccount />
      </details>}
    </>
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
    <Section title="Devices and apps" lead={<>To add one, sign in from the app and enter its code at <A href="/device" className="font-semibold underline underline-offset-4">{location.host}/device</A>.</>}>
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
