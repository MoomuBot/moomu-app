import { Card } from '@/components/motion/card';
import { PageLoader } from '@/app/ui/PageLoader';
import { StatefulButton } from '@/components/motion/button/stateful';
// Team IDs are opaque. Only the server resolves the recipient's profile.
import { useEffect, useState } from 'react';
import type { Platform } from '@/app/api';
import { Button } from '@/components/motion/button/base';
import { CopyButton } from '@/components/motion/copy-button';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Named } from '@/app/brand/platforms';
import { useToast } from '@/app/toasts';
import { Avatar } from '@/app/ui/avatar';
import { Notice } from '@/app/ui/notice';
import { useChannel } from '../channel';
import { Choice } from '../kit';
import { Section } from '../page';

type Role = 'editor' | 'moderator' | 'viewer';
interface Profile { platform: Platform; login: string; name: string; avatar: string }
interface Candidate extends Profile { teamId: string }
interface Member extends Profile { id: string; role: Role; addedAt: number; joined: boolean }
interface TeamView { team: Member[]; max: number; teamId?: string }

const ROLES: { value: Role; label: string; what: string }[] = [
  { value: 'editor', label: 'Editor', what: 'Edits commands, alerts and overlays. Can see the private overlay link.' },
  { value: 'moderator', label: 'Moderator', what: 'Runs live queues, adjusts points and manages giveaways, quotes and counters.' },
  { value: 'viewer', label: 'Viewer', what: 'Can follow channel activity and view settings without making changes.' },
];
const aRole = (r: Role) => (r === 'editor' ? 'an editor' : `a ${r}`);

export function Team() {
  const { channel } = useChannel();
  return <TeamSettings key={channel.key} />;
}

function TeamSettings() {
  const { api } = useChannel();
  const showToast = useToast();
  const [view, setView] = useState<TeamView | null>(null);
  const [failed, setFailed] = useState(false);
  const [teamId, setTeamId] = useState('');
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [problem, setProblem] = useState('');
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
  const full = !!view && view.team.length >= view.max;
  const lookup = async () => {
    if (!view || full || busy || !teamId.trim()) return;
    setBusy('preview');
    setProblem('');
    try {
      const person = await api.post<Candidate>('team/preview', { teamId: teamId.trim() });
      setCandidate(person);
    } catch (x) {
      setProblem((x as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const add = async () => {
    if (!candidate || candidate.teamId !== teamId.trim() || busy || full) return;
    const granted = await run('add', () => api.post<TeamView>('team', { teamId: candidate.teamId, role }),
      () => `${candidate.name} is ${aRole(role)} now`);
    if (granted) {
      setTeamId('');
      setCandidate(null);
      setRole('moderator');
    }
  };

  return (
    <>
      <Section title="Add someone" lead="Ask them to sign in to Moomu and copy their team ID from Settings → Team. Check the account before granting access.">
        <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void lookup(); }}>
          <Input label="Their team ID" value={teamId} disabled={busy !== null || full} onChange={value => {
            setTeamId(value);
            setCandidate(null);
            setProblem('');
          }} maxLength={55} autoComplete="off" autoCapitalize="none" spellCheck={false}
            className="min-w-0 flex-1" classNames={{ input: 'min-h-11' }} />
          <StatefulButton state={busy === 'preview' ? 'loading' : 'idle'} loadingText={'Checking…'} type="submit" variant="secondary" className="min-h-11" disabled={busy !== null || !teamId.trim() || full || !view || !!candidate}>
            {'Find account'}
          </StatefulButton>
        </form>
        {problem && <p role="alert" className="text-sm text-muted-foreground">{problem}</p>}
        {candidate && <div className="flex flex-wrap items-center gap-3 rounded-xl bg-muted p-4" aria-live="polite">
          <Avatar src={candidate.avatar} name={candidate.name} size={44} />
          <div className="min-w-0 flex-1 basis-36">
            <p className="truncate font-semibold">{candidate.name}</p>
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Named brand={candidate.platform} /><span className="truncate">{candidate.login}</span>
            </p>
          </div>
          <Choice<Role> label="Role" value={role} disabled={busy !== null} onChange={setRole} options={ROLES.map(({ value, label }) => ({ value, label }))} className="w-full sm:w-40" />
          <StatefulButton state={busy === 'add' ? 'loading' : 'idle'} loadingText={'Adding…'} type="button" className="min-h-11" disabled={busy !== null || full} onClick={() => void add()}>
            {'Add to team'}
          </StatefulButton>
        </div>}
        {full && <Notice>A team holds up to {view?.max} people. Remove someone to add another.</Notice>}
        <dl className="grid gap-2 sm:grid-cols-3">
          {ROLES.map((r) => (
            <Card size="compact" variant="muted" key={r.value} className="p-4 dark:bg-muted">
              <dt className="font-semibold">{r.label}</dt>
              <dd className="mt-1 text-sm leading-6 text-muted-foreground">{r.what}</dd>
            </Card>
          ))}
        </dl>
      </Section>

      <Section title="Your team" lead={view ? `${view.team.length} of ${view.max}` : undefined}>
        {failed && !view && <Notice tone="error">moomu couldn’t load your team. Reload the page to try again.</Notice>}
        {!view && !failed && <PageLoader size="inline" label="Loading" />}
        {view && view.team.length === 0 && <p className="text-sm text-muted-foreground">You’re the only one with access.</p>}
        {view && view.team.length > 0 && (
          <ul className="flex flex-col divide-y divide-border">
            {view.team.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-4 py-4">
                <Avatar src={m.avatar} name={m.name} size={44} />
                <div className="min-w-0 flex-1 basis-36">
                  <p className="truncate font-semibold">{m.name}</p>
                  <p className="flex items-center gap-1 text-sm text-muted-foreground">
                    <Named brand={m.platform} /><span className="truncate">{m.login}</span>{m.joined ? '' : ' · Pending sign-in'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Choice<Role> label={`Role for ${m.name}`} value={m.role} disabled={busy !== null} className="w-36 sm:w-40"
                    options={ROLES.map(({ value, label }) => ({ value, label }))}
                    onChange={(r) => void run(m.id, () => api.post<TeamView>(`team/${encodeURIComponent(m.id)}/role`, { role: r }), () => `${m.name} is ${aRole(r)} now`)} />
                  <DeleteButton showLabel disabled={busy !== null} labels={{ delete: 'Remove', confirm: `Remove ${m.name}?` }} className="min-h-11"
                    onDelete={() => void run(m.id, () => api.post<TeamView>(`team/${encodeURIComponent(m.id)}/remove`), () => `${m.name} is off the team. You can add them again any time.`)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {view?.teamId && <Section title="Your team ID" lead="Share this ID with someone who wants to add you to their channel. It gives them no access to yours.">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted px-4 py-2">
          <code className="min-w-0 select-all break-all text-sm">{view.teamId}</code>
          <CopyButton value={view.teamId} showLabel labels={{ copy: 'Copy ID', copied: 'Copied' }} className="min-h-11" />
        </div>
      </Section>}
    </>
  );
}
