import { StatefulButton } from '@/components/motion/button/stateful';
// The Counters and Quotes tabs. Chat changes both too; the rules match
// crates/moomu-core/src/community.rs, which checks every save again.
import { useEffect, useMemo, useState } from 'react';
import { Minus, Pencil, Plus, Search } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { useToast } from '@/app/toasts';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { useUnsavedChanges } from '../unsaved';
import { NumberBox, ToggleSetting, Settings } from '../kit';
import { Loading, Section } from '../page';
import type { Bot } from './Commands';
import { MessageBox } from './parts';
import type { BotCounter, Quote } from './types';

const code = 'rounded-lg bg-muted px-2 py-1 font-mono text-[0.9em]';

export function Counters({ bot }: { bot: Bot }) {
  const { view, save } = bot;
  const s = view.settings;
  const { can } = useChannel();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  useUnsavedChanges(adding && !!(name || label));
  const clean = name.trim().replace(/^!+/, '').toLowerCase();
  const bad = !clean ? undefined : s.counters.some((c) => c.name === clean) ? 'You already have that counter.' : undefined;

  const setValue = (c: BotCounter, change: (value: number) => number) => {
    bot.update(`bot/counters/${encodeURIComponent(c.name)}/set`, (v) => ({
      ...v,
      settings: {
        ...v.settings,
        counters: v.settings.counters.map((x) => x.name !== c.name ? x :
          { ...x, value: Math.min(1_000_000_000, Math.max(-1_000_000_000, change(x.value))) }),
      },
    }), (v) => {
      const counter = v.settings.counters.find((x) => x.name === c.name);
      if (!counter) throw new Error('This counter was deleted.');
      return { value: counter.value };
    });
  };
  const add = async () => {
    if (busy || !clean || bad) return;
    setBusy(true);
    if (await save((s) => ({ ...s, counters: [...s.counters, { name: clean, label: label.trim() || clean, value: 0, enabled: true }] }), `Added !${clean}`)) {
      setAdding(false); setName(''); setLabel('');
    }
    setBusy(false);
  };

  return (
    <Section title="Counters"
      lead={<>Numbers chat can see, like deaths or wins. Anyone types <code className={code}>!deaths</code>, and moderators change it with <code className={code}>!deaths +</code>, <code className={code}>!deaths -</code> or <code className={code}>!deaths = 10</code>.</>}
      actions={can.edit && !adding ? <Button variant="primary" className="min-h-11" disabled={s.counters.length >= 30} onClick={() => setAdding(true)}><Plus className="size-4" aria-hidden />New counter</Button> : undefined}>
      {adding && (
        <form inert={busy} aria-busy={busy} className="flex flex-col gap-4 rounded-3xl bg-muted p-6" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Command" leftIcon={<span className="font-mono text-base">!</span>} placeholder="deaths" maxLength={26} value={name} onChange={(v) => setName(v.replace(/\s/g, ''))} error={bad} autoFocus classNames={{ input: 'min-h-11 font-mono' }} />
            <Input label="What chat sees" placeholder="Deaths" maxLength={40} value={label} onChange={setLabel} classNames={{ input: 'min-h-11' }} />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" className="min-h-11" onClick={() => setAdding(false)}>Cancel</Button>
            <StatefulButton type="submit" state={busy ? 'loading' : 'idle'} loadingText="Adding" variant="primary" className="min-h-11" disabled={busy || !clean || !!bad}>Add counter</StatefulButton>
          </div>
        </form>
      )}
      {s.counters.length === 0 && !adding && <p className="text-sm text-muted-foreground">No counters yet. Add one, like !deaths, and keep score from chat or from here.</p>}
      {s.counters.length > 0 && (
        <ul className="grid gap-4 sm:grid-cols-2">
          {s.counters.map((c, i) => (
            <li key={c.name} className={cn('flex flex-col gap-4 rounded-3xl bg-card p-6', !c.enabled && 'text-muted-foreground')}>
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <div className="truncate font-mono text-sm font-semibold">!{c.name}</div>
                  <div className="truncate text-sm text-muted-foreground">{c.label}</div>
                </div>
                <Switch checked={c.enabled} disabled={!can.edit} ariaLabel={`!${c.name} on or off`}
                  onCheckedChange={(on) => bot.change((s) => ({ ...s, counters: s.counters.map((x) => x.name === c.name ? { ...x, enabled: on } : x) }))} />
              </div>
              <div className="flex items-center justify-between gap-4">
                {can.moderate ? (
                  <div className="flex items-center gap-2" role="group" aria-label={`${c.label} count`}>
                    <Button variant="secondary" size="icon" className="size-11" aria-label={`One less ${c.label}`} onClick={() => setValue(c, (n) => n - 1)}><Minus className="size-4" aria-hidden /></Button>
                    <NumberBox label={`${c.label} now`} value={c.value} min={-1_000_000_000} max={1_000_000_000} onCommit={(n) => setValue(c, () => n)} className="[&_input]:text-center [&_input]:text-2xl [&_input]:font-bold" />
                    <Button variant="secondary" size="icon" className="size-11" aria-label={`One more ${c.label}`} onClick={() => setValue(c, (n) => n + 1)}><Plus className="size-4" aria-hidden /></Button>
                  </div>
                ) : <span className="text-4xl font-extrabold tabular-nums">{c.value.toLocaleString()}</span>}
                {can.edit && <DeleteButton className="min-h-11" labels={{ delete: 'Delete', confirm: `Delete !${c.name}?` }}
                  onDelete={() => bot.remove(
                    (s) => ({ ...s, counters: s.counters.filter((x) => x.name !== c.name) }),
                    `Deleted !${c.name}`,
                    (s) => ({ ...s, counters: [...s.counters.slice(0, i), c, ...s.counters.slice(i)] }),
                  )} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

const PAGE = 50;
const day = (at: number) => new Date(at).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });

export function Quotes({ bot }: { bot: Bot }) {
  const { view } = bot;
  const qs = view.settings.quotes;
  const { can, api, channel } = useChannel();
  const showToast = useToast();
  const [quotes, setQuotes] = useState<Quote[] | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [find, setFind] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [editing, setEditing] = useState<number | 'new' | null>(null);

  const load = () => api.get<{ quotes: Quote[] }>('bot/quotes').then((r) => { setQuotes(r.quotes); setError(null); }, (x: Error) => setError(x.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(); }, [api]);

  const list = useMemo(() => {
    const q = find.trim().toLowerCase();
    const all = [...(quotes ?? [])].reverse();
    return q ? all.filter((x) => `#${x.id} ${x.text} ${x.by} ${x.game}`.toLowerCase().includes(q)) : all;
  }, [quotes, find]);
  const put = (q: Quote) => setQuotes((old) => [...(old ?? []).filter((x) => x.id !== q.id), q].sort((a, b) => a.id - b.id));
  const fail = (x: unknown) => showToast({ title: 'That didn’t save', description: (x as Error).message, status: 'error' });

  const remove = async (q: Quote) => {
    try {
      await api.post(`bot/quotes/${q.id}/delete`);
      setQuotes((old) => (old ?? []).filter((x) => x.id !== q.id));
      showToast({
        title: `Removed quote #${q.id}`, status: 'success',
        action: { label: 'Undo', onClick: () => { api.post<Quote>('bot/quotes', { text: q.text, by: q.by, game: q.game, id: q.id, at: q.at }).then(put, fail); } },
      });
    } catch (x) { fail(x); throw x; }
  };

  return (
    <div className="flex flex-col gap-8">
      <Settings>
        <ToggleSetting title="Quotes in chat" on={qs.enabled} disabled={!can.edit}
          desc="Viewers type !quote for a random one, !quote 12 for that one, or !quote and a word to search. !addquote, !editquote and !deletequote change them from chat; who may use each is on the Library tab."
          onChange={(on) => bot.change((s) => ({ ...s, quotes: { ...s.quotes, enabled: on } }))} />
      </Settings>
      <Section title={quotes ? `Quotes · ${quotes.length}` : 'Quotes'}
        actions={can.moderate && editing !== 'new' ? <Button variant="primary" className="min-h-11" onClick={() => setEditing('new')}><Plus className="size-4" aria-hidden />New quote</Button> : undefined}>
        <Input aria-label="Find a quote" placeholder="Words, a name, a game or #12" value={find} leftIcon={<Search />} onChange={(v) => { setFind(v); setShown(PAGE); }} classNames={{ input: 'min-h-11' }} />
        {editing === 'new' && (
          <QuoteForm isNew onCancel={() => setEditing(null)} onSave={async (q) => {
            try { const added = await api.post<Quote>('bot/quotes', q); put(added); setEditing(null); showToast({ title: `Added quote #${added.id}`, status: 'success' }); } catch (x) { fail(x); }
          }} />
        )}
        <Loading data={quotes} error={error} retry={load}>
          {(all) => (
            <>
              {all.length === 0 && editing !== 'new' && <p className="text-sm text-muted-foreground">No quotes yet. Add the first here, or with !addquote in chat.</p>}
              {all.length > 0 && list.length === 0 && <p className="text-sm text-muted-foreground">No quote matches that.</p>}
              <ul className="flex flex-col divide-y divide-border">
                {list.slice(0, shown).map((q) => (
                  <li key={q.id} className="flex flex-col gap-4 py-4">
                    <div className="flex items-start gap-4">
                      <span className="w-12 shrink-0 pt-1 text-sm font-semibold tabular-nums text-muted-foreground">#{q.id}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-base leading-7">“{q.text}”</p>
                        <p className="text-sm text-muted-foreground">{[q.by || channel.name, q.game, day(q.at)].filter(Boolean).join(' · ')}</p>
                      </div>
                      {can.moderate && editing !== q.id && (
                        <div className="flex shrink-0 items-center gap-2">
                          <Button variant="ghost" size="icon" className="size-11" aria-label={`Edit quote #${q.id}`} onClick={() => setEditing(q.id)}><Pencil className="size-4" aria-hidden /></Button>
                          <DeleteButton className="min-h-11" labels={{ delete: 'Remove', confirm: `Remove #${q.id}?` }} onDelete={() => remove(q)} />
                        </div>
                      )}
                    </div>
                    {editing === q.id && (
                      <QuoteForm quote={q} onCancel={() => setEditing(null)} onSave={async (next) => {
                        try { put(await api.post<Quote>(`bot/quotes/${q.id}`, next)); setEditing(null); showToast({ title: `Saved quote #${q.id}`, status: 'success' }); } catch (x) { fail(x); }
                      }} />
                    )}
                  </li>
                ))}
              </ul>
              {list.length > shown && (
                <Button variant="secondary" className="min-h-11 self-start" onClick={() => setShown(shown + PAGE)}>Show more ({(list.length - shown).toLocaleString()} left)</Button>
              )}
            </>
          )}
        </Loading>
      </Section>
    </div>
  );
}

function QuoteForm({ quote, isNew, onSave, onCancel }: { quote?: Quote; isNew?: boolean; onSave: (q: { text: string; by: string; game: string }) => Promise<void>; onCancel: () => void }) {
  const [text, setText] = useState(quote?.text ?? '');
  const [by, setBy] = useState(quote?.by ?? '');
  const [game, setGame] = useState(quote?.game ?? '');
  const [busy, setBusy] = useState(false);
  const changed = text !== (quote?.text ?? '') || by !== (quote?.by ?? '') || game !== (quote?.game ?? '');
  useUnsavedChanges(changed);
  return (
    <form inert={busy} aria-busy={busy} className="flex flex-col gap-4 rounded-3xl bg-muted p-6" onSubmit={async (e) => {
      e.preventDefault();
      if (busy || !changed || !text.trim()) return;
      setBusy(true);
      try { await onSave({ text, by, game }); } finally { setBusy(false); }
    }}>
      <MessageBox label="Quote" value={text} onChange={setText} max={300} rows={2} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label="Who said it" placeholder="You, if left empty" maxLength={40} value={by} onChange={setBy} classNames={{ input: 'min-h-11' }} />
        <Input label="Game" placeholder="Optional" maxLength={40} value={game} onChange={setGame} classNames={{ input: 'min-h-11' }} />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" className="min-h-11" onClick={onCancel}>Cancel</Button>
        <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Saving'} type="submit" variant="primary" className="min-h-11" disabled={busy || !changed || !text.trim()}>{isNew ? 'Add quote' : 'Save'}</StatefulButton>
      </div>
    </form>
  );
}
