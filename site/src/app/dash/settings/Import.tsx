import { Picker } from '@/app/ui/Picker';
import { Checkbox } from '@/components/motion/checkbox';
import { StatefulButton } from '@/components/motion/button/stateful';
import { type ComponentProps, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUpRight, Download } from 'lucide-react';
import { FileDrop } from '@/app/ui/FileDrop';
import type { Platform } from '@/app/api';
import { Named, WithMarks } from '@/app/brand/platforms';
import { A, go, useQuery } from '@/app/router';
import { Notice } from '@/app/ui/notice';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import type { BotCounter, BotTimer } from '../commands/types';
import { useChannel } from '../channel';
import { Choice, useView } from '../kit';
import { Section } from '../page';
import type { PlatformView } from '../pages/Platforms';
import { commandTemplate, readExports, type Found, type ImportedCommand, type Parsed, type Skipped } from './importFiles';
import './import.css';

type Service = 'streamelements' | 'streamlabs' | 'nightbot' | 'fossabot' | 'other';
type Busy = { busy: boolean; setBusy: (busy: boolean) => void };
interface OtherResult { commands: number; points: number; watchtime: number; tips: number; skipped: Skipped[]; prepared?: ImportedCommand[] }
interface SeResult { counters: number; rewards: number; loyalty: boolean; chatMessages: number; commands: number; timers: number; points: number; watchtime: number; streams: number; activities: number; skipped: Skipped[] }

const services: { id: Service; name: string; how: string }[] = [
  { id: 'other', name: 'CSV or JSON file', how: 'Move commands from another bot. CSV files can also include points, watch time and past tips.' },
  { id: 'streamelements', name: 'StreamElements', how: 'Connect once with a private token to import commands, timers, loyalty settings and stream history.' },
  { id: 'streamlabs', name: 'Streamlabs', how: 'Use files from Streamlabs for tip history, points, watch time and commands. Recreate Cloudbot timers in Commands.' },
  { id: 'nightbot', name: 'Nightbot', how: 'Review public commands by channel name. Timers, filters and song requests stay in Nightbot.' },
  { id: 'fossabot', name: 'Fossabot', how: 'Review public commands by channel name. Cooldowns, timers and counters stay in Fossabot.' },
];

const plural = (n: number, one: string) => n.toLocaleString() + ' ' + one + (n === 1 ? '' : 's');
const joined = (parts: string[]) => parts.length < 2 ? parts.join('') : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
const counts = ({ commands, points, watchtime, tips }: Pick<OtherResult, 'commands' | 'points' | 'watchtime' | 'tips'>) => [
  commands ? plural(commands, 'command') : '', points ? 'points for ' + plural(points, 'viewer') : '',
  watchtime ? 'watch time for ' + plural(watchtime, 'viewer') : '', tips ? plural(tips, 'past tip') : '',
].filter(Boolean);

export function Import() {
  const query = useQuery();
  const from = query.get('from');
  const setup = query.get('return') === 'setup';
  const [busy, setBusy] = useState(false);
  const service = services.find(s => s.id === from) ?? services[0];
  return <div className="import-tool">
    <Section title="Source" actions={setup && !busy && <A className="flex items-center gap-1 py-2 font-medium text-brand-ink" href="/app/setup?step=chat"><ArrowLeft size={15}/>Back to setup</A>}>
      <Choice label="Import from" disabled={busy} value={service.id} className="w-full max-w-sm"
        onChange={s => go('/app/settings?section=import&from=' + s + (setup ? '&return=setup' : ''), { replace: true })}
        options={services.map(s => ({ value: s.id, label: s.name }))}/>
      <p>{service.how}</p>
    </Section>
    {service.id === 'streamelements'
      ? <FromSe busy={busy} setBusy={setBusy}/>
      : <FromOther key={service.id} service={service.id} busy={busy} setBusy={setBusy}/>}
  </div>;
}

/* -------------------------------------------------------- StreamElements */

const SE_PARTS = {
  commands: ['Commands', 'Replies and cooldowns'],
  timers: ['Timers', 'Messages posted on a schedule'],
  counters: ['Counters', 'Adds new counters at their current values'],
  loyalty: ['Points settings', 'Replaces the name, earning rate and bonuses'],
  points: ['Points balances', 'Matches up to 1,000 Twitch logins and keeps the higher balance'],
  watchtime: ['Watch time', 'Matches up to 1,000 Twitch logins and keeps the longer time'],
  store: ['Store items', 'Adds rewards with their costs, stock and cooldowns'],
  chatstats: ['Chat stats', 'Replaces the channel’s chat totals'],
  history: ['Past streams', 'Adds past streams and activity to this channel'],
} as const;
type SePart = keyof typeof SE_PARTS;

interface SePreview extends SeResult {
  review: string;
  proposal: { source: string; botEnabled: boolean; commands: ImportedCommand[]; timers: BotTimer[]; counters: BotCounter[] };
}
const sections = Object.keys(SE_PARTS) as SePart[];

// Long selections can leave the viewport halfway down the new review.
function ImportStep(props: ComponentProps<typeof Section>) {
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = group.current;
    if (!node) return;
    node.focus({ preventScroll: true });
    const { top } = node.getBoundingClientRect();
    if (top < 64 || top > window.innerHeight - 180) node.scrollIntoView({ block: 'start' });
  }, []);
  return <div ref={group} tabIndex={-1} role="group" aria-label={props.title} className="scroll-mt-20 outline-none">
    <Section {...props}/>
  </div>;
}

function CommandDetails({ command: c }: { command: ImportedCommand }) {
  return <span>
    <b>!{c.name}</b> {c.aliases.map(a => '!' + a).join(' ')}
    <small>{[c.enabled ? 'Enabled' : 'Disabled', c.level, c.cooldown ? c.cooldown + 's cooldown' : '', c.userCooldown ? c.userCooldown + 's per viewer' : ''].filter(Boolean).join(' · ')}</small>
    <span className="block whitespace-pre-wrap">{c.reply}</span>
  </span>;
}

function FromSe({ busy, setBusy }: Busy) {
  const { api } = useChannel();
  const [token, setToken] = useState('');
  const [pick, setPick] = useState(() => Object.fromEntries(sections.map(k => [k, k === 'commands'])) as Record<SePart, boolean>);
  const [preview, setPreview] = useState<SePreview>();
  const [done, setDone] = useState<SeResult>();
  const [error, setError] = useState('');
  const canReview = !!token.trim() && Object.values(pick).some(Boolean);
  const review = async () => {
    if (busy || !canReview) return;
    setBusy(true);
    setDone(undefined);
    setError('');
    try {
      // Older servers must reject this URL. Never fall back to a write.
      const result = await api.post<SePreview>('import/streamelements/preview', { token: token.trim(), ...pick });
      if (!result?.proposal || !result.review) throw new Error('The review couldn’t be loaded. Please refresh and try again.');
      setPreview(result);
    } catch (x) { setError((x as Error).message); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    if (busy || !preview?.review) return;
    setBusy(true);
    setError('');
    try {
      const result = await api.post<SeResult>('import/streamelements', { token: token.trim(), ...pick, review: preview.review });
      setDone(result);
      setToken('');
    } catch (x) { setError((x as Error).message + ' Review the latest changes before retrying.'); }
    finally { setPreview(undefined); setBusy(false); }
  };
  if (preview) {
    const { source, botEnabled, commands, timers, counters } = preview.proposal;
    const later = sections.filter(k => pick[k] && k !== 'commands' && k !== 'timers' && k !== 'counters');
    const additions = commands.length + timers.length + counters.length;
    return <ImportStep title={'Review import from ' + source} actions={<Button variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>Change selection</Button>}>
      {additions > 0 && <p>Only these bot items will be added. Existing items stay as they are. {botEnabled ? 'Enabled items can run as soon as you confirm.' : 'The bot will stay off.'}</p>}
      {commands.length > 0 && <div className="import-preview">
        <h3>{plural(commands.length, 'command')}</h3>
        <ul>{commands.map(c => <li key={c.name}><CommandDetails command={c}/></li>)}</ul>
      </div>}
      {counters.length > 0 && <div className="import-preview">
        <h3>{plural(counters.length, 'counter')}</h3>
        <ul>{counters.map(c => <li key={c.name}><b>!{c.name}</b> · {c.label}
          <small>{c.enabled ? 'Enabled' : 'Disabled'} · Starts at {c.value.toLocaleString()}</small>
        </li>)}</ul>
      </div>}
      {timers.length > 0 && <div className="import-preview">
        <h3>{plural(timers.length, 'timer')}</h3>
        <ul>{timers.map(t => <li key={t.id}>
          <b>{t.name}</b>
          <small>{t.enabled ? 'Enabled' : 'Disabled'} · Every {plural(t.interval, 'minute')} · {t.lines ? 'After ' + plural(t.lines, 'chat message') : 'No chat minimum'}{t.liveOnly && ' · Live only'}</small>
          <span className="block whitespace-pre-wrap">{t.message}</span>
        </li>)}</ul>
      </div>}
      <Skips items={preview.skipped}/>
      {later.length > 0 && <div className="import-preview">
        <h3>Processed on confirmation</h3>
        <p>These sections will be read and applied when you confirm. Individual records haven’t been checked yet.</p>
        <ul>{later.map(k => <li key={k}>
          <b>{SE_PARTS[k][0]}</b>
          <p>{SE_PARTS[k][1]}</p>
        </li>)}</ul>
      </div>}
      {additions || later.length ? <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Importing…'} className="self-start" disabled={busy} onClick={() => void apply()}>{'Confirm import'}</StatefulButton>
        : <p role="status">Nothing new to import.</p>}
    </ImportStep>;
  }
  return <>
    {done && <Done lines={[
      done.commands ? plural(done.commands,'command') : '', done.timers ? plural(done.timers,'timer') : '',
      done.counters ? plural(done.counters,'counter') : '', done.rewards ? plural(done.rewards,'store item') : '',
      done.chatMessages ? plural(done.chatMessages,'chat message') : '', done.loyalty ? 'your points settings' : '',
      done.points ? 'points for ' + plural(done.points,'viewer') : '', done.watchtime ? 'watch time for ' + plural(done.watchtime,'viewer') : '',
      done.streams ? plural(done.streams,'past stream') : '', done.activities ? plural(done.activities,'past alert') : '',
    ]} skipped={done.skipped}/>}
    <Section title="What to bring over" lead="Review new bot items before importing. History, rewards and points settings are processed only after you confirm.">
      <ul className="divide-y divide-border">
        {sections.map(k => <li key={k} className="flex items-center justify-between gap-4 py-3">
          <div>
            <p className="font-medium">{SE_PARTS[k][0]}</p>
            <p className="text-sm leading-5 text-muted-foreground">{SE_PARTS[k][1]}</p>
          </div>
          <Switch disabled={busy} checked={pick[k]} ariaLabel={SE_PARTS[k][0]} onCheckedChange={v => setPick({ ...pick, [k]: v })}/>
        </li>)}
      </ul>
    </Section>
    <Section title="Your StreamElements token" lead="In StreamElements, open Account, then Channels and Show secrets. Copy the JWT token. Moomu uses it for review and confirmation without saving it.">
      <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={e => { e.preventDefault(); void review(); }}>
        <Input disabled={busy} label="JWT token" type="password" autoComplete="off" spellCheck={false} placeholder="Paste it here" value={token} onChange={setToken}
          className="min-w-0 flex-1" classNames={{ input: 'min-h-11 font-mono' }}/>
        <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking…'} type="submit" disabled={busy || !canReview}>{'Review import'}</StatefulButton>
      </form>
      {error && <Notice tone="error">{error}</Notice>}
    </Section>
  </>;
}

function Skips({ items }: {items: Skipped[]}) {
  const [limit, setLimit] = useState(12);
  if (!items.length) return null;
  return <details className="import-skips">
    <summary>Skipped · {items.length.toLocaleString()}</summary>
    <ul>
      {items.slice(0, limit).map((s,i) => <li key={i}><b>{s.what}</b><p>{s.why}</p></li>)}
    </ul>
    {items.length > limit && <Button variant="ghost" onClick={() => setLimit(limit + 50)}>Show more</Button>}
  </details>;
}

function Done({ lines, note, skipped }: { lines: string[]; note?: string; skipped: Skipped[] }) {
  const text = joined(lines.filter(Boolean)) || 'Nothing new';
  return <ImportStep title="Import complete">
    <div role="status">
      <p className="font-medium">{text[0].toUpperCase() + text.slice(1)}.</p>
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
    </div>
    <Skips items={skipped}/>
    <A className="flex items-center gap-1 text-sm font-semibold" href="/app/commands">Open Commands <ArrowUpRight size={14}/></A>
  </ImportStep>;
}

function ViewerPicker({ value, choose, busy }: { value: Platform | ''; choose: (platform: Platform | '') => void; busy: boolean }) {
  const { view, error, reload } = useView<PlatformView[]>('platforms');
  const linked = view?.filter(p => p.account).sort((a,b) => a.label.localeCompare(b.label));
  return <div className="import-viewers">
    <label htmlFor="import-platform">Where do these viewers watch?</label>
    <Picker id="import-platform" label="Platform" disabled={!linked?.length || busy} value={value} onChange={v=>choose(v as Platform | '')}
      options={[{value:'',label:'Choose a linked platform'},...(linked??[]).map(p=>({value:p.platform,label:p.label+(p.account?.name?' · '+p.account.name:'')}))]}/>
    {error && <Notice tone="error">{error} <Button variant="plain" type="button" className="underline" onClick={() => void reload()}>Try again</Button></Notice>}
    {linked && !linked.length && <A className="underline" href="/app/platforms">Connect a platform</A>}
    <p>Import one platform at a time. <WithMarks text="Kick and YouTube need a userId column with each viewer’s platform ID. Twitch matches viewers by login." /></p>
  </div>;
}

function FromOther({ service, busy, setBusy }: { service: Exclude<Service, 'streamelements'> } & Busy) {
  const { api, channel } = useChannel();
  const name = services.find(s => s.id === service)!.name;
  const byName = service === 'nightbot' || service === 'fossabot';
  const [login, setLogin] = useState(channel.login);
  const [files, setFiles] = useState<Parsed>();
  const [platform, setPlatform] = useState<Platform | ''>('');
  const [preview, setPreview] = useState<OtherResult>();
  const [selected, setSelected] = useState(new Set<string>());
  const [done, setDone] = useState<OtherResult>();
  const [error, setError] = useState('');
  const data = files?.data;
  const commands = preview?.prepared ?? [];
  const history = { points: data?.points ?? [], watchtime: data?.watchtime ?? [], tips: data?.tips ?? [] };
  const hasViewers = !!(history.points.length || history.watchtime.length);
  const hasHistory = hasViewers || history.tips.length > 0;
  const totals = (n: number) => joined(counts({ commands: n, points: history.points.length, watchtime: history.watchtime.length, tips: history.tips.length }));
  const valid = byName ? !!login.trim() : !!(data?.commands.length || hasHistory) && (!hasViewers || !!platform);
  const reset = () => { setError(''); setDone(undefined); setPreview(undefined); };

  const choose = async (list: File[]) => {
    if (!list.length) return;
    setBusy(true);
    reset();
    setFiles(undefined);
    setPlatform('');
    try {
      if (list.length > 20 || list.reduce((n, f) => n + f.size, 0) > 5 * 1024 * 1024) throw new Error('Choose up to 20 files totaling 5 MB or less.');
      const decoded = await Promise.all(list.map(async file => ({
        name: file.name, text: new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()),
      })));
      setFiles(readExports(decoded));
    } catch (e) {
      setError(e instanceof TypeError ? 'Save these files as UTF-8 and try again.' : (e as Error).message);
    } finally { setBusy(false); }
  };

  const review = async () => {
    if (!valid || busy) return;
    setBusy(true);
    reset();
    try {
      const result = await api.post<OtherResult>('import/other', {
        source: 'preview', preview: byName ? service : 'file', login: byName ? login.trim() : '', ...data,
        viewerPlatform: platform || undefined,
      });
      setPreview(result);
      setSelected(new Set(result.prepared?.map(c => c.name)));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const apply = async () => {
    if (!preview || busy || (!selected.size && !hasHistory)) return;
    setBusy(true);
    setError('');
    try {
      // Commit only what was shown, even if the public list changed meanwhile.
      const result = await api.post<OtherResult>('import/other', {
        source: 'apply', label: service === 'other' ? 'file' : name,
        commands: commands.filter(c => selected.has(c.name)), ...history, viewerPlatform: platform || undefined,
      });
      setDone({ ...result, skipped: [...(files?.skipped ?? []), ...preview.skipped, ...result.skipped] });
      setFiles(undefined);
      setPreview(undefined);
      setPlatform('');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  return <>
    {done && <Done lines={counts(done)} skipped={done.skipped}/>}
    {!preview && (byName
      ? <Section title={'Your channel on ' + name}>
        <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={e => { e.preventDefault(); void review(); }}>
          <Input label="Channel name" disabled={busy} autoComplete="off" spellCheck={false} value={login} onChange={s => { reset(); setLogin(s); }} className="min-w-0 flex-1"/>
          <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking…'} type="submit" disabled={!valid || busy}>{'Review commands'}</StatefulButton>
        </form>
      </Section>
      : <Section title="Your exported files">
        <FileDrop label="Exported files" accept=".csv,.tsv,.txt,.json,text/csv,application/json"
          title={busy ? 'Reading files…' : files ? 'Drop replacement files or browse' : 'Drop exported files or browse'}
          description="CSV, TSV, TXT or JSON · Up to 20 files and 5 MB total"
          compact={!!files} maxFiles={20} disabled={busy} onFiles={choose}/>
        <div className="import-file">
          <a download="moomu-commands.csv" href={'data:text/csv;charset=utf-8,' + encodeURIComponent(commandTemplate)}><Download size={15}/> CSV template</a>
        </div>
        {files ? <>
          <div role="status">
            <strong>{totals(data?.commands.length ?? 0) || 'No supported rows found'}</strong>
            <p>{files.names.join(', ')}</p>
          </div>
          <Skips items={files.skipped}/>
          {hasViewers && <ViewerPicker value={platform} choose={p => { reset(); setPlatform(p); }} busy={busy}/>}
          <p>Only the mapped fields go to moomu for review. Nothing changes until you confirm.</p>
          <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking…'} className="self-start" disabled={!valid || busy} onClick={() => void review()}>{'Review import'}</StatefulButton>
        </> : <p>Use UTF-8 files with up to 5,000 rows in total.</p>}
        <details>
          <summary>Supported columns and formats</summary>
          <p>Commands need a name and a reply. Add aliases, level, enabled, cooldown and userCooldown to preserve your settings. Cooldowns are in seconds. Missing permissions default to everyone and missing enabled flags default to on.</p>
          <p>JSON files can contain an array of commands or an object with a commands array. CSV and TSV files need a header row.</p>
          <p>For viewer history use login, userId, points and minutes. For tips use name, amount and date. Save these as separate tables.</p>
        </details>
      </Section>)}
    {preview && <ImportStep title="Review import" actions={<Button variant="ghost" disabled={busy} onClick={reset}>Back to source</Button>}>
      {!!data?.commands.length || byName ? <p>Existing commands stay as they are. Check the replies and access levels before importing. Only the aliases shown will be added.</p> : null}
      {commands.length > 0 && <fieldset disabled={busy}>
        <div className="import-selection">
          <b aria-live="polite">{selected.size} of {commands.length} selected</b>
          <Button variant="plain" type="button" onClick={() => setSelected(selected.size === commands.length ? new Set() : new Set(commands.map(c => c.name)))}>
            {selected.size === commands.length ? 'Clear selection' : 'Select all'}
          </Button>
        </div>
        <ul>{commands.map(c => <li key={c.name}>
          <Checkbox label={<CommandDetails command={c}/>} checked={selected.has(c.name)} onCheckedChange={checked => {
              const next = new Set(selected);
              if (checked) next.add(c.name); else next.delete(c.name);
              setSelected(next);
            }}/>
        </li>)}</ul>
      </fieldset>}
      {hasHistory && <div>
        <b>{totals(0)}</b>
        {hasViewers && platform && <p>For <Named brand={platform} /> viewers, Moomu keeps the higher balance and the longer watch time.</p>}
        {!!history.tips.length && <p>Only unique tips before your first moomu event will be added.</p>}
      </div>}
      <Skips items={[...(files?.skipped ?? []), ...preview.skipped]}/>
      {commands.length || hasHistory
        ? <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Importing…'} className="self-start" disabled={busy || !selected.size && !hasHistory} onClick={() => void apply()}>
          {hasHistory ? 'Confirm import' : 'Import ' + plural(selected.size, 'command')}
        </StatefulButton>
        : <p role="status">Nothing new to import.</p>}
    </ImportStep>}
    {error && <Notice tone="error">{error}</Notice>}
  </>;
}
