import { StatefulButton } from '@/components/motion/button/stateful';
// The side panels on the Library tab: one of your commands, with a live
// preview from the server's own bot, and a built-in command's settings, with
// the extra setup !so and !translate have.
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { Notice } from '@/app/ui/notice';
import { PLATFORM, type Platform } from '@/app/api';
import { Named } from '@/app/brand/platforms';
import { availableChats } from './types';
import { useChannel } from '../channel';
import { useUnsavedChanges } from '../unsaved';
import { Choice, Setting, Settings } from '../kit';
import { type Bot, mine, replaced, setBuiltin } from './Commands';
import { Aliases, ChatPreview, type ChatLine, MessageBox, Panel, VARIABLES, WaitChoice, WhoChoice, withValue } from './parts';
import type { BotCommand, BotTry, BotView, Builtin, ShoutoutSettings, TranslateSettings } from './types';

export function CommandPanel({ bot, open, command, index, onClose }: { bot: Bot; open: boolean; command: BotCommand; index?: number; onClose: () => void }) {
  const { view, save, sender } = bot;
  const s = view.settings;
  const { api, can, channel } = useChannel();
  const ro = !can.edit;
  const isNew = index === undefined;
  const [draft, setDraft] = useState(command);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const busy = saving || deleting;
  const [scope, setScope] = useState<Platform | null>(null);
  const chats = view.activeChats ?? [];
  const platform = scope && chats.includes(scope) ? scope : chats[0];
  const [preview, setPreview] = useState<ChatLine | null>(null);
  const set = (p: Partial<BotCommand>) => setDraft((d) => ({ ...d, ...p }));
  const full = useMemo<BotCommand>(() => ({ ...draft, name: draft.name.trim().replace(/^!+/, '').toLowerCase() }), [draft]);
  const each = draft.cooldown === 0 && draft.userCooldown > 0;
  const cool = each ? draft.userCooldown : draft.cooldown;
  const clash = full.name && s.commands.some((c, j) => j !== index && (c.name === full.name || c.aliases.includes(full.name)));
  const ready = !!full.name && !!full.reply.trim() && !clash;
  // Chat can update the use count while the editor is open.
  const changed = JSON.stringify({ ...full, count: command.count, enabled: command.enabled }) !== JSON.stringify(command);
  useUnsavedChanges(open && !ro && changed);

  // The preview runs the unsaved command through the server's bot.
  useEffect(() => {
    if (!open || !full.name || !full.reply.trim()) { setPreview(null); return; }
    let stale = false;
    const t = window.setTimeout(async () => {
      const commands = isNew ? [...s.commands, full] : s.commands.map((c, j) => (j === index ? full : c));
      try {
        const r = await api.post<BotTry>('bot/try', {
          platform, message: `!${full.name}`, level: 'broadcaster', user: 'Hazel', channel: channel.name,
          settings: { ...s, commands: commands.map((c) => ({ ...c, enabled: true })) },
        });
        if (!stale) setPreview(r.reply !== undefined ? { name: platform === 'youtube' ? channel.name : sender, text: r.reply, bot: true } : null);
      } catch (x) {
        if (!stale) setPreview({ note: (x as Error).message });
      }
    }, 350);
    return () => { stale = true; window.clearTimeout(t); };
  }, [open, full, s, index, isNew, api, channel.name, sender, platform]);

  const submit = async () => {
    if (ro || busy || !ready || !changed) return;
    setSaving(true);
    if (await save((s) => ({
      ...s,
      commands: isNew ? [...s.commands, full] : s.commands.map((x) =>
        x.name === command.name ? { ...full, count: x.count, enabled: x.enabled } : x),
    }), isNew ? `Added !${full.name}` : `Saved !${full.name}`)) onClose();
    setSaving(false);
  };

  return (
    <Panel open={open} onClose={() => { if (!busy) onClose(); }} title={isNew ? 'New command' : `!${command.name}`}
      footer={ro ? <Button variant="secondary" className="ml-auto min-h-11" onClick={onClose}>Close</Button> : <>
        {!isNew && <DeleteButton disabled={busy} showLabel labels={{ delete: 'Delete', confirm: `Delete !${command.name}?` }}
          onDelete={async () => {
            setDeleting(true);
            try {
              await bot.remove(
                (s) => ({ ...s, commands: s.commands.filter((x) => x.name !== command.name) }),
                `Deleted !${command.name}`,
                (s) => ({ ...s, commands: [...s.commands.slice(0, index), command, ...s.commands.slice(index)] }),
              );
              onClose();
            } finally { setDeleting(false); }
          }} />}
        <Button variant="ghost" className="ml-auto min-h-11" disabled={busy} onClick={onClose}>Cancel</Button>
        <StatefulButton state={saving ? 'loading' : 'idle'} loadingText={'Saving'} variant="primary" className="min-h-11" disabled={busy || !ready || !changed} onClick={() => void submit()}>{isNew ? 'Add command' : 'Save'}</StatefulButton>
      </>}>
      <form inert={busy} aria-busy={busy} className="flex flex-col gap-8" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Input label="Command" leftIcon={<span className="font-mono text-base">!</span>} placeholder="discord" maxLength={26} value={draft.name.replace(/^!+/, '')}
          onChange={(v) => set({ name: v.replace(/\s/g, '') })} disabled={ro} autoFocus={isNew}
          error={clash ? 'Another of your commands already answers to that.' : undefined} classNames={{ input: 'min-h-11 font-mono' }} />
        <Aliases label="Also answers to" values={draft.aliases} onChange={(aliases) => set({ aliases })} disabled={ro} placeholder="Other names, like !dc" taken={[full.name]} />
        <MessageBox label="Reply" value={draft.reply} onChange={(reply) => set({ reply })} vars={VARIABLES} disabled={ro} placeholder="Come hang out on Discord: discord.gg/…" />
        <Settings>
          <Setting title="Who can use it">
            <WhoChoice value={draft.level} onChange={(level) => set({ level })} disabled={ro} />
          </Setting>
          <Setting title="Cooldown" desc={cool ? (each ? `Each viewer waits ${cool < 60 ? `${cool} seconds` : `${Math.round(cool / 60)} minutes`} between uses.` : 'The wait applies to everyone in the same chat.') : undefined}>
            <WaitChoice value={cool} disabled={ro} onChange={(n) => set(each ? { userCooldown: n, cooldown: 0 } : { cooldown: n, userCooldown: 0 })} />
          </Setting>
          {cool > 0 && (
            <Setting title="The wait is for">
              <Choice label="The wait is for" value={each ? 'each' : 'all'} disabled={ro}
                options={[{ value: 'all', label: 'All of chat' }, { value: 'each', label: 'Each viewer' }]}
                onChange={(w) => set(w === 'each' ? { userCooldown: cool, cooldown: 0 } : { cooldown: cool, userCooldown: 0 })} />
            </Setting>
          )}
          {!isNew && <Setting title="Used" desc={command.count === 1 ? 'Once so far.' : `${command.count.toLocaleString()} times so far.`} />}
        </Settings>
        <section className="flex flex-col gap-4" aria-label="How it looks in chat">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">How it looks in chat</h3>
            {platform && chats.length > 1 && <Choice<Platform> label="Preview chat" value={platform} onChange={setScope}
              options={chats.map((p) => ({ value: p, label: PLATFORM[p] }))} />}
          </div>
          <ChatPreview lines={[{ name: 'Hazel', text: `!${full.name || 'command'}` }, preview ?? { note: 'Write a reply to see it here.' }]} />
        </section>
      </form>
    </Panel>
  );
}

export function BuiltinPanel({ bot, b, onClose }: { bot: Bot; b?: Builtin; onClose: () => void }) {
  const { can } = useChannel();
  const ro = !can.edit;
  const m = b && mine(bot.view, b);
  return (
    <Panel open={!!b} onClose={onClose} title={b ? `!${b.name}` : ''}>
      {b && m && (
        <>
          <p className="text-base leading-7">{b.about}</p>
          <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            {availableChats(bot.view, b.name).map((p) => <Named key={p} brand={p} />)}
          </div>
          {replaced(bot.view.settings, b.name) && <Notice>Your own !{b.name} answers instead of this one.</Notice>}
          <Settings>
            <Setting title="Viewers type" desc={b.aliases.length ? `Also ${b.aliases.map((a) => '!' + a).join(', ')}.` : undefined}>
              <code className="rounded-xl bg-muted px-4 py-2 font-mono text-sm">{b.usage}</code>
            </Setting>
            <Setting title="On">
              <Switch checked={m.enabled} disabled={ro} ariaLabel={`!${b.name} on or off`} onCheckedChange={(on) => setBuiltin(bot, b, { enabled: on })} />
            </Setting>
            <Setting title="Who can use it">
              <WhoChoice value={m.level} min={b.min} disabled={ro} onChange={(level) => setBuiltin(bot, b, { level })} />
            </Setting>
            <Setting title="Cooldown" desc="Each chat has its own wait. Moderators skip it.">
              <WaitChoice value={m.cooldown} disabled={ro} onChange={(cooldown) => setBuiltin(bot, b, { cooldown })} />
            </Setting>
          </Settings>
          <p className="text-sm text-muted-foreground">These save as you change them.</p>
          {b.name === 'so' && <ShoutoutSetup key="so" bot={bot} />}
          {b.name === 'translate' && <TranslateSetup key="tr" bot={bot} />}
        </>
      )}
    </Panel>
  );
}

const SO_VARIABLES = [
  { v: '${name}', what: 'The streamer you shout out' },
  { v: '${link}', what: 'Their channel on the platform where you type !so' },
  { v: '${game}', what: 'Their category. If it’s unavailable, the bot skips the sentence' },
];
const MIN_RAIDERS = [1, 5, 10, 25];

/** Saves one of the bot's side setups and keeps the page's view in step. */
function useSetup<T>(bot: Bot, path: string, from: (v: BotView) => T) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (next: T) => {
    if (busy) return null;
    setBusy(true);
    setError(null);
    try {
      const v = await bot.post(path, next);
      return from(v);
    } catch (x) {
      setError((x as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, send };
}

function ShoutoutSetup({ bot }: { bot: Bot }) {
  const so = bot.view.shoutout;
  const ro = !useChannel().can.edit;
  const [draft, setDraft] = useState<ShoutoutSettings>(so.settings);
  const [names, setNames] = useState(so.settings.streamers.join(' '));
  const [saved, setSaved] = useState(false);
  const setup = useSetup(bot, 'bot/shoutout', (v) => v.shoutout.settings);
  const list = names.split(/[\s,]+/).map((n) => n.replace(/^@/, '')).filter(Boolean);
  const next = { ...draft, streamers: list };
  const changed = JSON.stringify(next) !== JSON.stringify(so.settings);
  useUnsavedChanges(!ro && changed);
  const set = (p: Partial<ShoutoutSettings>) => { setSaved(false); setDraft((d) => ({ ...d, ...p })); };
  const login = bot.view.sender.login ?? 'moomubot';

  return (
    <form className="flex flex-col gap-6 border-t border-border pt-8" onSubmit={async (e) => {
      e.preventDefault();
      if (ro || !changed) return;
      const r = await setup.send(next);
      if (r) {
        setDraft((current) => current === draft ? r : current);
        setNames((current) => current === names ? r.streamers.join(' ') : current);
        setSaved(true);
      }
    }}>
      <h3 className="text-xl font-bold tracking-[-0.02em]">Shoutouts</h3>
      <MessageBox label="What the bot says" value={draft.message} onChange={(message) => set({ message })} vars={SO_VARIABLES} disabled={ro} />
      {bot.view.activeChats?.includes('twitch') && <>
      <h4 className="font-medium"><Named brand="twitch" /> automation</h4>
      <Settings>
        <Setting title="Show the native shoutout card" desc="While you're live, Twitch also shows its own shoutout card. Twitch allows one every 2 minutes, and one an hour for each streamer.">
          <Switch checked={draft.native} disabled={ro} ariaLabel="Show the native shoutout card" onCheckedChange={(native) => set({ native })} />
        </Setting>
        <Setting title="Shout out raiders" desc="As soon as a raid arrives.">
          <Switch checked={draft.onRaid} disabled={ro} ariaLabel="Shout out raiders" onCheckedChange={(onRaid) => set({ onRaid })} />
        </Setting>
        {draft.onRaid && (
          <Setting title="Raids of at least">
            <Choice label="Raids of at least" value={draft.minRaiders} disabled={ro} onChange={(minRaiders) => set({ minRaiders })}
              options={withValue(MIN_RAIDERS, draft.minRaiders).map((n) => ({ value: n, label: n === 1 ? 'Any size' : `${n} viewers` }))} />
          </Setting>
        )}
      </Settings>
      <MessageBox label="Streamers to shout out when they first chat" value={names} onChange={(v) => { setSaved(false); setNames(v); }} max={2000} rows={2} mono disabled={ro} placeholder="rowan ashgrove mossyplays" />
      <p className="-mt-4 px-1 text-sm text-muted-foreground">Once per stream each. Put spaces between names.</p>
      {draft.native && so.native === 'missing' && <Notice>Twitch hasn't let {login} give shoutout cards yet, so only the chat line goes out.</Notice>}
      {draft.native && so.native === 'notMod' && <Notice>Twitch's shoutout card needs {login} to be a moderator. Type /mod {login} in your chat.</Notice>}
      {(draft.onRaid || list.length > 0) && !bot.view.settings.enabled && <Notice>Turn the bot on at the top of the page for these to go out.</Notice>}
      </>}
      {setup.error && <Notice tone="error">{setup.error}</Notice>}
      {!ro && (
        <div className="flex items-center justify-end gap-4">
          <StatefulButton state={setup.busy ? 'loading' : saved && !changed ? 'success' : 'idle'} loadingText="Saving" successText="Saved" type="submit" variant="secondary" className="min-h-11 min-w-40" disabled={setup.busy || !changed}>{'Save shoutouts'}</StatefulButton>
        </div>
      )}
    </form>
  );
}

function TranslateSetup({ bot }: { bot: Bot }) {
  const tr = bot.view.translate;
  const ro = !useChannel().can.edit;
  const [draft, setDraft] = useState<TranslateSettings>(tr.settings);
  const [saved, setSaved] = useState(false);
  const setup = useSetup(bot, 'bot/translate', (v) => v.translate.settings);
  const changed = JSON.stringify(draft) !== JSON.stringify(tr.settings);
  useUnsavedChanges(!ro && changed);
  const s = bot.view.settings;
  const taken = draft.aliases.filter((a) => s.commands.some((c) => c.name === a || c.aliases.includes(a)));
  const askReady = !!bot.view.ask.keyHint;

  return (
    <form className="flex flex-col gap-6 border-t border-border pt-8" onSubmit={async (e) => {
      e.preventDefault();
      if (ro || !changed) return;
      const r = await setup.send(draft);
      if (r) { setDraft((current) => current === draft ? r : current); setSaved(true); }
    }}>
      <h3 className="text-xl font-bold tracking-[-0.02em]">Translations</h3>
      <p className="text-sm leading-6 text-muted-foreground">
        Viewers type !translate followed by the text. They can also specify the language, like !translate french hello. In chats with replies, they can translate a message by replying to it.
      </p>
      <Aliases label="Also answers to" values={draft.aliases} disabled={ro} taken={['translate']} placeholder="Other names, like !tr"
        onChange={(aliases) => { setSaved(false); setDraft({ ...draft, aliases }); }}
        hint={taken.length ? `Your own ${taken.map((a) => '!' + a).join(' and ')} answers instead.` : undefined} />
      <Setting title="Translations come from"
        desc={draft.engine === 'free' ? 'Free, with nothing to set up.' : askReady ? "Your AI chatbot's key. Google Translate fills in when the AI can't answer." : 'Add an AI key on the AI chatbot tab first. Until then Google Translate answers.'}>
        <Choice label="Translations come from" value={draft.engine} disabled={ro} onChange={(engine) => { setSaved(false); setDraft({ ...draft, engine }); }}
          options={[{ value: 'free', label: 'Google Translate' }, { value: 'ai', label: 'Your AI chatbot' }]} />
      </Setting>
      {setup.error && <Notice tone="error">{setup.error}</Notice>}
      {!ro && (
        <div className="flex items-center justify-end gap-4">
          <StatefulButton state={setup.busy ? 'loading' : saved && !changed ? 'success' : 'idle'} loadingText="Saving" successText="Saved" type="submit" variant="secondary" className="min-h-11 min-w-40" disabled={setup.busy || !changed}>{'Save translations'}</StatefulButton>
        </div>
      )}
    </form>
  );
}
