// Settings > Import: move to moomu from StreamElements (with its JWT, used once
// and not kept), Nightbot or Fossabot (public command lists, so just the
// channel name), or any bot that exports CSV files, read here in the browser.
import { type ChangeEvent, useRef, useState } from 'react';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Section } from '../page';

type Service = 'streamelements' | 'streamlabs' | 'nightbot' | 'fossabot' | 'other';
type Level = 'everyone' | 'subscriber' | 'vip' | 'moderator' | 'broadcaster';
interface Found {
  commands: { name: string; reply: string; level: Level; cooldown: number; userCooldown: number; aliases: string[]; enabled: boolean }[];
  points: { login: string; n: number }[];
  watchtime: { login: string; n: number }[];
  tips: { name: string; amount: number; at: number }[];
}
interface Skipped { what: string; why: string }
interface OtherResult { commands: number; points: number; watchtime: number; tips: number; skipped: Skipped[] }
interface SeResult { counters: number; rewards: number; loyalty: boolean; chatMessages: number; commands: number; timers: number; points: number; watchtime: number; streams: number; activities: number; skipped: Skipped[] }

const SERVICES: { id: Service; name: string; how: string }[] = [
  { id: 'streamelements', name: 'StreamElements', how: 'Commands, timers, counters, points, the store, chat stats and past streams.' },
  { id: 'streamlabs', name: 'Streamlabs', how: 'Past tips, points, watch time and commands, from files you download.' },
  { id: 'nightbot', name: 'Nightbot', how: 'Every command. Just your channel name.' },
  { id: 'fossabot', name: 'Fossabot', how: 'Every custom command. Just your channel name.' },
  { id: 'other', name: 'Another bot', how: 'Anything it can save as a CSV file.' },
];

const LEFT: Record<Exclude<Service, 'streamelements'>, string> = {
  streamlabs: 'Streamlabs doesn’t let other apps read Cloudbot, and Cloudbot timers have no export, so add those by hand in Commands. Alerts and overlays stay with Streamlabs.',
  nightbot: 'Timers, spam filters and song requests stay behind, since Nightbot only shows them after you sign in there.',
  fossabot: 'Cooldowns, timers and counters stay behind, since Fossabot leaves them out of its public list.',
  other: 'Most bots, like Moobot and Wizebot, can’t be read by other apps. If yours has no export, add commands by hand in Commands.',
};

const plural = (n: number, one: string) => `${n.toLocaleString()} ${one}${n === 1 ? '' : 's'}`;
const joined = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

export function Import() {
  const [service, setService] = useState<Service>(() => {
    const from = new URLSearchParams(location.search).get('from');
    return SERVICES.find(s => s.id === from)?.id ?? 'streamelements';
  });
  return (
    <>
      <Section title="Moving from" lead="Import as often as you like. Commands moomu already has are left alone, and viewers keep whichever balance is higher, so nothing doubles.">
        <div role="radiogroup" aria-label="Moving from" className="grid gap-2 sm:grid-cols-2">
          {SERVICES.map((s) => {
            const on = s.id === service;
            return (
              <button key={s.id} type="button" role="radio" aria-checked={on} onClick={() => setService(s.id)}
                className={cn('flex min-h-11 flex-col items-start gap-1 rounded-3xl p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                  on ? 'bg-foreground text-background' : 'bg-mist hover:bg-muted dark:bg-muted dark:hover:bg-border')}>
                <span className="font-semibold">{s.name}</span>
                <span className={cn('text-sm leading-5', on ? 'opacity-80' : 'text-muted-foreground')}>{s.how}</span>
              </button>
            );
          })}
        </div>
      </Section>
      {service === 'streamelements' ? <FromSe /> : <FromOther key={service} service={service} />}
    </>
  );
}

/* -------------------------------------------------------- StreamElements */

const SE_PARTS = {
  commands: ['Commands', 'Replies and cooldowns'],
  timers: ['Timers', 'Messages posted on a schedule'],
  counters: ['Counters', 'Deaths, wins and the rest, at their current numbers'],
  loyalty: ['Points settings', 'The name, earning rate and bonuses'],
  points: ['Points balances', 'Each viewer keeps the higher balance'],
  watchtime: ['Watch time', 'How long each viewer has watched'],
  store: ['Store items', 'Cost, stock and cooldown'],
  chatstats: ['Chat stats', 'Replaces moomu’s own count, since both counted the same chat'],
  history: ['Past streams', 'Shown on Overview and in Activity'],
} as const;
type SePart = keyof typeof SE_PARTS;

function FromSe() {
  const { api } = useChannel();
  const showToast = useToast();
  const [token, setToken] = useState('');
  const [pick, setPick] = useState<Record<SePart, boolean>>(() => Object.fromEntries(Object.keys(SE_PARTS).map((k) => [k, true])) as Record<SePart, boolean>);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SeResult | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      setDone(await api.post<SeResult>('import/streamelements', { token: token.trim(), ...pick }));
      setToken('');
      showToast({ title: 'Brought over from StreamElements', status: 'success' });
    } catch (x) {
      showToast({ title: 'The import didn’t finish', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Section title="What to bring over">
        <ul className="grid gap-2 sm:grid-cols-2">
          {(Object.keys(SE_PARTS) as SePart[]).map((k) => (
            <li key={k} className="flex items-start justify-between gap-4 rounded-2xl bg-mist p-4 dark:bg-muted">
              <div>
                <p className="font-medium">{SE_PARTS[k][0]}</p>
                <p className="text-sm leading-5 text-muted-foreground">{SE_PARTS[k][1]}</p>
              </div>
              <Switch checked={pick[k]} ariaLabel={SE_PARTS[k][0]} onCheckedChange={(v) => setPick({ ...pick, [k]: v })} />
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Your StreamElements token" lead="In StreamElements, open Account, then Channels, then Show secrets, and copy the JWT token. moomu uses it for this import and doesn’t keep it.">
        <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void run(); }}>
          <Input label="JWT token" type="password" autoComplete="off" spellCheck={false} placeholder="Paste it here" value={token} onChange={setToken}
            className="min-w-0 flex-1" classNames={{ input: 'min-h-11 font-mono' }} />
          <Button type="submit" variant="primary" className="min-h-11" disabled={busy || !token.trim() || !Object.values(pick).some(Boolean)}>{busy ? 'Bringing it over' : 'Import'}</Button>
        </form>
      </Section>
      {done && (
        <Done lines={[
          plural(done.commands, 'command'), plural(done.timers, 'timer'), plural(done.counters, 'counter'), plural(done.rewards, 'store item'),
          ...(done.chatMessages ? [`${done.chatMessages.toLocaleString()} chat messages`] : []), ...(done.loyalty ? ['your points settings'] : []),
          `points for ${plural(done.points, 'viewer')}`, `watch time for ${plural(done.watchtime, 'viewer')}`, plural(done.streams, 'past stream'), plural(done.activities, 'past alert'),
        ]} note="Commands with a name moomu already uses were left alone. StreamElements doesn’t keep viewer counts or chat per stream, so past streams show a dash there." skipped={done.skipped} />
      )}
    </>
  );
}

function Done({ lines, note, skipped }: { lines: string[]; note?: string; skipped: Skipped[] }) {
  const text = joined(lines.filter(Boolean)) || 'Nothing new';
  return (
    <Section title="Brought over">
      <div aria-live="polite" className="flex flex-col gap-2 rounded-3xl bg-mist p-4 dark:bg-muted">
        <p className="font-semibold">{text[0].toUpperCase() + text.slice(1)}.</p>
        {note && <p className="text-sm leading-5 text-muted-foreground">{note}</p>}
      </div>
      {skipped.length > 0 && (
        <ul className="flex flex-col gap-2">
          {skipped.map((s, i) => <li key={i} className="rounded-2xl bg-mist p-4 dark:bg-muted"><p className="font-medium">{s.what}</p><p className="text-sm text-muted-foreground">{s.why}</p></li>)}
        </ul>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------- Others */

function FromOther({ service }: { service: Exclude<Service, 'streamelements'> }) {
  const { api, channel } = useChannel();
  const showToast = useToast();
  const name = SERVICES.find((s) => s.id === service)!.name;
  const byName = service === 'nightbot' || service === 'fossabot';
  const [login, setLogin] = useState(channel.login);
  const [files, setFiles] = useState<{ name: string; found: Found }[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<OtherResult | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const all: Found = {
    commands: files.flatMap((f) => f.found.commands), points: files.flatMap((f) => f.found.points),
    watchtime: files.flatMap((f) => f.found.watchtime), tips: files.flatMap((f) => f.found.tips),
  };
  const nothing = (f: Found) => !(f.commands.length || f.points.length || f.watchtime.length || f.tips.length);

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    e.target.value = '';
    const read = await Promise.all(list.map(async (f) => ({ name: f.name, found: readRows(csv(await f.text())) })));
    const bad = read.filter((r) => nothing(r.found));
    if (bad.length) showToast({ title: `Nothing moomu knows in ${bad.map((b) => b.name).join(', ')}`, description: 'It looks for columns like Username and Points, Command and Response, or Name, Amount and Date.', status: 'error' });
    setFiles((was) => [...was.filter((w) => !read.some((r) => r.name === w.name)), ...read.filter((r) => !nothing(r.found))]);
    setDone(null);
  };

  const run = async () => {
    setBusy(true);
    try {
      const body = byName
        ? { source: service, label: name, login: login.trim(), commands: [], points: [], watchtime: [], tips: [] }
        : { source: 'file', label: name, login: '', ...all };
      setDone(await api.post<OtherResult>('import/other', body));
      setFiles([]);
      showToast({ title: `Brought over from ${name}`, status: 'success' });
    } catch (x) {
      showToast({ title: 'The import didn’t finish', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const counts = (f: { commands: number; points: number; watchtime: number; tips: number }) => [
    f.commands ? plural(f.commands, 'command') : '', f.points ? `points for ${plural(f.points, 'viewer')}` : '',
    f.watchtime ? `watch time for ${plural(f.watchtime, 'viewer')}` : '', f.tips ? plural(f.tips, 'past tip') : '',
  ];
  const foundText = joined(counts({ commands: all.commands.length, points: all.points.length, watchtime: all.watchtime.length, tips: all.tips.length }).filter(Boolean));

  return (
    <>
      <p className="max-w-[60ch] text-sm leading-6 text-muted-foreground">{LEFT[service]}</p>
      {byName ? (
        <Section title={`Your channel on ${name}`} lead="Usually the same as your channel name.">
          <form className="flex flex-col gap-2 sm:flex-row sm:items-end" onSubmit={(e) => { e.preventDefault(); void run(); }}>
            <Input label="Channel name" autoComplete="off" spellCheck={false} value={login} onChange={setLogin} className="min-w-0 flex-1" classNames={{ input: 'min-h-11' }} />
            <Button type="submit" variant="primary" className="min-h-11" disabled={busy || !login.trim()}>{busy ? 'Bringing it over' : 'Import commands'}</Button>
          </form>
        </Section>
      ) : (
        <Section title="Your exported files" lead={service === 'streamlabs'
          ? 'Download tip history as CSV from your Streamlabs dashboard, and save points and watch time from Streamlabs Chatbot as CSV. moomu reads the files here and sends only the rows it found.'
          : 'Save each export as CSV. moomu reads the files here and sends only the rows it found.'}>
          <div className="flex flex-col gap-4 rounded-3xl bg-mist p-4 dark:bg-muted sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{files.length ? `Found ${foundText}` : 'No files yet'}</p>
              <p className="truncate text-sm text-muted-foreground">{files.length ? files.map((f) => f.name).join(', ') : 'CSV files with a header row. Pick several at once.'}</p>
            </div>
            <input ref={input} className="sr-only" type="file" accept=".csv,.tsv,.txt,text/csv" multiple tabIndex={-1} aria-hidden onChange={(e) => void choose(e)} />
            <div className="flex gap-2">
              <Button variant="secondary" className="min-h-11" onClick={() => input.current?.click()}>Choose files</Button>
              <Button variant="primary" className="min-h-11" disabled={busy || nothing(all)} onClick={() => void run()}>{busy ? 'Bringing it over' : 'Import'}</Button>
            </div>
          </div>
        </Section>
      )}
      {done && <Done lines={counts(done)} note={done.tips > 0 ? 'Past tips show on Overview, with the amounts from the file.' : undefined} skipped={done.skipped} />}
    </>
  );
}

/* --------------------------------------------------------- Reading CSV */

/** Rows of a CSV or TSV file, with quotes, picking the separator from the first line. */
function csv(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const sep = [',', ';', '\t'].reduce((a, b) => (first.split(b).length > first.split(a).length ? b : a), ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const end = () => { row.push(cell); cell = ''; if (row.some((x) => x.trim())) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; end(); }
    else cell += c;
  }
  end();
  return rows;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
function column(head: string[], names: string[]) {
  const k = head.map(norm);
  for (const n of names) { const i = k.indexOf(n); if (i >= 0) return i; }
  for (const n of names) { const i = k.findIndex((h) => h.includes(n)); if (i >= 0) return i; }
  return -1;
}
const amountOf = (s = '') => { const n = parseFloat(s.replace(/[^0-9.,-]/g, '').replace(/,(?=\d{3}\b)/g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };
const timeOf = (s = '') => { const t = s.trim(); if (/^\d{9,13}$/.test(t)) { const n = Number(t); return n < 1e12 ? n * 1000 : n; } const ms = Date.parse(t); return Number.isFinite(ms) ? ms : NaN; };
const levelOf = (s = ''): Level => {
  const t = s.toLowerCase();
  if (/owner|broadcaster|streamer|editor/.test(t)) return 'broadcaster';
  if (t.includes('mod')) return 'moderator';
  if (t.includes('vip')) return 'vip';
  if (/sub|regular/.test(t)) return 'subscriber';
  return 'everyone';
};

/** What a file holds, worked out from its column names. */
function readRows(rows: string[][]): Found {
  const out: Found = { commands: [], points: [], watchtime: [], tips: [] };
  const [head, ...body] = rows;
  if (!head) return out;
  const who = column(head, ['username', 'login', 'user', 'viewer', 'donorname', 'donor', 'from', 'displayname', 'name']);
  const amount = column(head, ['amount', 'donationamount', 'tipamount', 'total']);
  const date = column(head, ['createdat', 'date', 'datetime', 'timestamp', 'time', 'created']);
  const trigger = column(head, ['command', 'trigger', 'cmd']);
  const reply = column(head, ['response', 'reply', 'output', 'message', 'text']);
  const points = column(head, ['points', 'balance', 'loyalty', 'pts', 'currency']);
  const hours = column(head, ['hours', 'watchhours', 'hourswatched']);
  const minutes = column(head, ['minutes', 'watchtime', 'watchminutes']);
  if (amount >= 0 && date >= 0) {
    for (const r of body) {
      const a = amountOf(r[amount]);
      const at = timeOf(r[date]);
      if (a > 0 && at > 0) out.tips.push({ name: who >= 0 ? (r[who] ?? '').trim() : '', amount: Math.round(a * 100) / 100, at });
    }
    return out;
  }
  const nameCol = trigger >= 0 ? trigger : reply >= 0 && points < 0 ? who : -1;
  if (nameCol >= 0 && reply >= 0) {
    const perm = column(head, ['permission', 'userlevel', 'level', 'access', 'role']);
    const cd = column(head, ['cooldown', 'globalcooldown']);
    const ucd = column(head, ['usercooldown']);
    const alias = column(head, ['aliases', 'alias']);
    for (const r of body) {
      const n = (r[nameCol] ?? '').trim().replace(/^!/, '');
      const text = (r[reply] ?? '').trim();
      if (!n || !text) continue;
      out.commands.push({
        name: n, reply: text, level: levelOf(perm >= 0 ? r[perm] : ''),
        cooldown: Math.max(0, Math.round(amountOf(cd >= 0 ? r[cd] : '0') || 0)),
        userCooldown: Math.max(0, Math.round(amountOf(ucd >= 0 ? r[ucd] : '0') || 0)),
        aliases: alias >= 0 ? (r[alias] ?? '').split(/[\s,|]+/).map((a) => a.replace(/^!/, '')).filter(Boolean) : [],
        enabled: true,
      });
    }
    return out;
  }
  if (who < 0) return out;
  for (const r of body) {
    const login = (r[who] ?? '').trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_]{1,25}$/.test(login)) continue;
    const p = points >= 0 ? amountOf(r[points]) : NaN;
    if (p > 0) out.points.push({ login, n: Math.round(p) });
    const m = minutes >= 0 ? amountOf(r[minutes]) : hours >= 0 ? amountOf(r[hours]) * 60 : NaN;
    if (m > 0) out.watchtime.push({ login, n: Math.round(m) });
  }
  return out;
}
