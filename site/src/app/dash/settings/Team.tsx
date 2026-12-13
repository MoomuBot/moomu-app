// Settings > Team: the owner adds people by their Twitch name and picks what
// each may change. The rules live in crates/moomu-core/src/team.rs.
import { useEffect, useState } from 'react';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Mark } from '@/app/brand/platforms';
import { useToast } from '@/app/toasts';
import { Avatar } from '@/app/ui/avatar';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { Choice } from '../kit';
import { Section } from '../page';

type Role = 'editor' | 'moderator' | 'viewer';
interface Member { id: string; login: string; name: string; avatar: string; role: Role; addedAt: number; joined: boolean }
interface TeamView { team: Member[]; max: number }

const ROLES: { value: Role; label: string; what: string }[] = [
  { value: 'editor', label: 'Editor', what: 'Changes everything except the team and the overlay link.' },
  { value: 'moderator', label: 'Moderator', what: 'Runs the alert queue, points, store orders, giveaways, quotes and counters.' },
  { value: 'viewer', label: 'Viewer', what: 'Sees every page and changes nothing.' },
];
const aRole = (r: Role) => (r === 'editor' ? 'an editor' : `a ${r}`);

export function Team() {
  const { api } = useChannel();
  const showToast = useToast();
  const [view, setView] = useState<TeamView | null>(null);
  const [failed, setFailed] = useState(false);
  const [login, setLogin] = useState('');
  const [role, setRole] = useState<Role>('moderator');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => { api.get<TeamView>('team').then(setView, () => setFailed(true)); }, [api]);

  const run = async (id: string, work: () => Promise<TeamView>, done: (v: TeamView) => string) => {
    setBusy(id);
    try {
      const v = await work();
      setView(v);
      showToast({ title: done(v), status: 'success' });
      return true;
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
      return false;
    } finally {
      setBusy(null);
    }
  };
  const add = async () => {
    const name = login.trim().replace(/^@/, '');
    const shown = (v: TeamView) => v.team.find((m) => m.login === name.toLowerCase())?.name ?? name;
    if (await run('add', () => api.post<TeamView>('team', { login: name, role }), (v) => `${shown(v)} is ${aRole(role)} now`)) setLogin('');
  };
  const full = !!view && view.team.length >= view.max;

  return (
    <>
      <Section title="Add someone" lead="Team invitations currently require a Twitch username. Members sign in with that account to access this channel.">
        <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <Input label="Their Twitch name" value={login} onChange={setLogin} maxLength={26} autoComplete="off" autoCapitalize="none" spellCheck={false}
            leftIcon={<Mark brand="twitch" className="size-4" />} className="min-w-0 flex-1" classNames={{ input: 'min-h-11' }} />
          <Choice<Role> label="Role" value={role} onChange={setRole} options={ROLES.map(({ value, label }) => ({ value, label }))} className="w-full sm:w-40" />
          <Button type="submit" className="min-h-11" disabled={busy !== null || !login.trim() || full || !view}>{busy === 'add' ? 'Adding' : 'Add'}</Button>
        </form>
        {full && <Notice>A team holds up to {view?.max} people. Remove someone to add another.</Notice>}
        <dl className="grid gap-2 sm:grid-cols-3">
          {ROLES.map((r) => (
            <div key={r.value} className="rounded-2xl bg-mist p-4 dark:bg-muted">
              <dt className="font-semibold">{r.label}</dt>
              <dd className="mt-1 text-sm leading-6 text-muted-foreground">{r.what}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title="Your team" lead={view ? `${view.team.length} of ${view.max}` : undefined}>
        {failed && !view && <Notice tone="error">moomu couldn’t load your team. Reload the page to try again.</Notice>}
        {!view && !failed && <p className="text-sm text-muted-foreground">Loading</p>}
        {view && view.team.length === 0 && <p className="text-sm text-muted-foreground">Nobody yet. Moderators and editors you add show up here.</p>}
        {view && view.team.length > 0 && (
          <ul className="flex flex-col divide-y divide-border">
            {view.team.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-4 py-4">
                <Avatar src={m.avatar} name={m.name} size={44} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{m.name}</p>
                  <p className="flex items-center gap-1 text-sm text-muted-foreground">
                    <Mark brand="twitch" className="size-4" />{m.login}{m.joined ? '' : ', hasn’t signed in to moomu yet'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Choice<Role> label={`Role for ${m.name}`} value={m.role} disabled={busy !== null} className="w-40"
                    options={ROLES.map(({ value, label }) => ({ value, label }))}
                    onChange={(r) => void run(m.id, () => api.post<TeamView>('team', { login: m.login, role: r }), () => `${m.name} is ${aRole(r)} now`)} />
                  <DeleteButton showLabel disabled={busy !== null} labels={{ delete: 'Remove', confirm: `Remove ${m.name}?` }} className="min-h-11"
                    onDelete={() => void run(m.id, () => api.post<TeamView>(`team/${encodeURIComponent(m.id)}/remove`), () => `${m.name} is off the team. You can add them again any time.`)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
