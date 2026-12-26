import { StatefulButton } from '@/components/motion/button/stateful';
// /app/settings: one page with its own list of sections. You: account,
// sign-in and security, connected apps, appearance. Channel (owner only):
// team, and importing from the bot used before.
import { type ReactNode, useState } from 'react';
import { useTheme } from 'next-themes';
import { ArrowRight, AtSign, CircleUserRound, Download, Image, Monitor, Moon, PanelsTopLeft, ShieldCheck, Sun, SunMoon, Users } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { Apps } from './Apps';
import { Input } from '@/components/motion/input';
import { call, type Me } from '@/app/api';
import { BRANDS, Mark, type Brand } from '@/app/brand/platforms';
import { A, go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { applyFont, currentFont, type InterfaceFont } from '@/app/typography';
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
  { id: 'apps', icon: PanelsTopLeft, label: 'Connected apps', group: 'You', lead: 'Use your Moomu account on the desktop and manage access from any device.' },
  { id: 'appearance', icon: SunMoon, label: 'Appearance', group: 'You', lead: 'Choose how Moomu looks in this browser.' },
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
        <A href="/viewer">
          <CircleUserRound aria-hidden/>
          <div>My points<p>Link the accounts you watch with and see your points across channels.</p></div>
          <ArrowRight aria-hidden/>
        </A>
        {SECTIONS.filter(s => s.id === 'security' || s.id === 'apps' || (can.own && s.id === 'cover')).map(s =>
          <A key={s.id} href={`/app/settings?section=${s.id}`}>
            <s.icon aria-hidden/>
            <div>{s.label}<p>{s.lead}</p></div>
            <ArrowRight aria-hidden/>
          </A>)}
      </div>
      {can.own && <details>
        <summary className="mb-5 cursor-pointer text-sm text-muted-foreground">Account deletion</summary>
        <DeleteAccount me={me} />
      </details>}
    </>
  );
}

export function DeleteAccount({ me }: { me:Me }) {
  const login = me.identities.find(i=>i.login)?.login ?? '';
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
      lead={<>{me.channels.some(c=>c.role==='owner') ? 'Your channel, settings, connected apps and overlay links are deleted.' : 'Your sign-ins, linked accounts and Moomu settings are deleted. Creators keep their own chat and points records.'}{' '} This can’t be undone. <A href="/privacy" className="font-semibold underline underline-offset-4">What moomu keeps</A></>}>
      {!open ? (
        <Button variant="secondary" className="self-start text-danger" onClick={() => setOpen(true)}>Delete account</Button>
      ) : (
        <form className="flex flex-col gap-4 rounded-3xl bg-danger/10 p-4 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void remove(); }}>
          <Input label={`Type ${login} to confirm`} value={typed} onChange={setTyped} autoComplete="off" autoCapitalize="none" spellCheck={false} autoFocus
            error={error || undefined} className="min-w-0 flex-1" classNames={{ input: 'font-mono' }} />
          <div className="flex gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => { setOpen(false); setTyped(''); setError(''); }}>Cancel</Button>
            <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Deleting'} type="submit" className="bg-danger text-white hover:bg-danger/90" disabled={busy || !matches}>{'Delete everything'}</StatefulButton>
          </div>
        </form>
      )}
    </Section>
  );
}

/* ----------------------------------------------------------- Appearance */

function Appearance() {
  const { theme, setTheme } = useTheme();
  const [font, setFont] = useState(currentFont);
  const chooseFont = (value: InterfaceFont) => { applyFont(value); setFont(value); };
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
              <Button variant="plain" key={t.id} type="button" role="radio" aria-checked={on} onClick={() => setTheme(t.id)}
                className={cn('flex min-h-11 items-center gap-3 rounded-3xl p-3 text-left font-semibold whitespace-normal transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  on ? 'bg-primary/10 text-brand-ink ring-1 ring-inset ring-primary' : 'bg-card hover:bg-muted')}>
                <span className={cn('grid size-9 shrink-0 place-items-center rounded-2xl', t.id === 'dark' ? 'bg-[#00060f] text-white' : t.id === 'light' ? 'bg-[#f8f9fa] text-black' : 'bg-[linear-gradient(135deg,#f8f9fa_50%,#00060f_50%)] text-primary')}>{t.icon}</span>
                {t.label}
              </Button>
            );
          })}
        </div>
      </Section>
      <Section title="Typography" actions={
        <Button variant="secondary" disabled={font === 'jetbrains'} onClick={() => chooseFont('jetbrains')}>Reset typography</Button>
      }>
        <Rows>
          <Setting title="Interface font" desc="Applies to this site. Stream overlays stay the same.">
            <Choice<InterfaceFont> label="Interface font" value={font} className="w-48" onChange={chooseFont}
              options={[{ value: 'jetbrains', label: 'JetBrains Mono' }, { value: 'inter', label: 'Inter' }, { value: 'system', label: 'System sans' }]} />
          </Setting>
          <figure className="flex flex-col gap-2 py-4">
            <figcaption className="text-xs text-muted-foreground">Preview</figcaption>
            <p><span className="text-muted-foreground">12:48</span> <strong className="font-semibold text-brand-ink">Mira</strong> !uptime</p>
            <p><span className="text-muted-foreground">12:48</span> <strong className="font-semibold">Moomu</strong> Live for 1h 02m.</p>
          </figure>
        </Rows>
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
