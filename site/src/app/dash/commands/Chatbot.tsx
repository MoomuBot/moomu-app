import { StatefulButton } from '@/components/motion/button/stateful';
// The AI chatbot tab: !ask and its other names, answers to replies and
// @-mentions, and the AI that writes them with the streamer's own key. Only
// the owner sees the key form, since the key spends their credit, and the
// key is never shown again once saved.
import { useState } from 'react';
import { Button } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { PasswordReveal } from '@/components/motion/password-reveal';
import { Switch } from '@/components/motion/switch';
import { Notice } from '@/app/ui/notice';
import { ChatScope } from '@/app/brand/platforms';
import { useToast } from '@/app/toasts';
import { useChannel } from '../channel';
import { useEnabledPlatform, Choice, Setting, Settings } from '../kit';
import { Section } from '../page';
import { type Bot, mine, replaced, setBuiltin } from './Commands';
import { Aliases, MessageBox, WaitChoice, WhoChoice } from './parts';
import type { AskProvider, AskSettings, BotView, ChatbotSettings } from './types';

// OpenRouter comes last: one key for most other companies' models, and its default model is free.
const PROVIDERS: { value: AskProvider; label: string; model: string; keys: string; free?: boolean }[] = [
  { value: 'anthropic', label: 'Claude', model: 'claude-haiku-5-5', keys: 'https://console.anthropic.com/settings/keys' },
  { value: 'openai', label: 'OpenAI', model: 'gpt-5-mini', keys: 'https://platform.openai.com/api-keys' },
  { value: 'gemini', label: 'Gemini', model: 'gemini-2.5-flash', keys: 'https://aistudio.google.com/apikey' },
  { value: 'xai', label: 'Grok', model: 'grok-4.7', keys: 'https://console.x.ai' },
  { value: 'deepseek', label: 'DeepSeek', model: 'deepseek-flash', keys: 'https://platform.deepseek.com/api_keys' },
  { value: 'mistral', label: 'Mistral', model: 'mistral-small-latest', keys: 'https://console.mistral.ai/api-keys' },
  { value: 'openrouter', label: 'OpenRouter', model: 'openrouter/free', keys: 'https://openrouter.ai/keys', free: true },
];

export function Chatbot({ bot }: { bot: Bot }) {
  const { view } = bot;
  const { can, channel, api } = useChannel();
  const showToast = useToast();
  const enabled = useEnabledPlatform('twitch');
  const canMention = (view.activeChats?.includes('twitch') ?? enabled) && view.sender.kind === 'moomu';
  const ro = !can.edit;
  const b = view.builtins.find((x) => x.name === 'ask');
  const [busy, setBusy] = useState(false);
  if (!b) return <p className="text-sm text-muted-foreground">The AI chatbot isn’t available on this channel.</p>;
  const m = mine(view, b);
  const over = replaced(view.settings, 'ask');
  const chatbot = view.chatbot;
  const ask = view.ask;
  const p = PROVIDERS.find((x) => x.value === ask.settings.provider) ?? PROVIDERS[0];
  const taken = chatbot.aliases.filter((a) => view.settings.commands.some((c) => c.name === a || c.aliases.includes(a)));
  const login = view.sender.login ?? 'MoomuBot';

  const saveChatbot = async (next: ChatbotSettings, done: string) => {
    setBusy(true);
    try {
      bot.set(await api.post<BotView>('bot/chatbot', next));
      showToast({ title: done, status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t save', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const state = ask.keyLost ? 'Stopped: paste your API key again below.'
    : !ask.keyHint ? 'Waiting for an API key. It starts answering once one is added below.'
      : `${p.label} answers with your key ending in ${ask.keyHint}.`;

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-2 rounded-3xl bg-card p-6" aria-label="Where the chatbot stands">
        <p className="text-xl font-bold tracking-[-0.02em]">{state}</p>
        <ChatScope platforms={view.activeChats}>Chats for !ask</ChatScope>
        <p className="max-w-[60ch] text-sm leading-6 text-muted-foreground">
          Replies stay in the same chat and use your banned-word filters.
        </p>
      </section>

      <Section title="When it answers">
        <Settings>
          <Setting title="The !ask command" desc={over ? 'Your own !ask command answers instead.' : `Viewers type ${b.usage}.`}>
            <Switch checked={m.enabled} disabled={ro} ariaLabel="!ask on or off" onCheckedChange={(on) => void setBuiltin(bot, b, { enabled: on }, `!ask ${on ? 'on' : 'off'}`)} />
          </Setting>
          {canMention && <Setting title="Replies and @-mentions on Twitch"
            desc={`Also answer when someone replies to @${login} or mentions it on Twitch.`}>
            <Switch checked={chatbot.mentions} disabled={ro || busy} ariaLabel="Answer replies and @-mentions" onCheckedChange={(on) => void saveChatbot({ ...chatbot, mentions: on }, `Replies and @-mentions ${on ? 'on' : 'off'}`)} />
          </Setting>}
          <Setting title="Who can use it" desc={canMention && chatbot.mentions ? "For !ask, replies and mentions." : "For !ask."}>
            <WhoChoice value={m.level} min={b.min} disabled={ro} onChange={(level) => void setBuiltin(bot, b, { level }, 'Saved')} />
          </Setting>
          <Setting title="Cooldown" desc="Time between questions in each chat.">
            <WaitChoice value={m.cooldown} disabled={ro} onChange={(cooldown) => void setBuiltin(bot, b, { cooldown }, 'Saved')} />
          </Setting>
        </Settings>
        <Aliases label="!ask also answers to" values={chatbot.aliases} disabled={ro || busy} taken={['ask']} placeholder="Other names, like !ai"
          hint={taken.length ? `Your own ${taken.map((a) => '!' + a).join(' and ')} answers instead.` : undefined}
          onChange={(aliases) => void saveChatbot({ ...chatbot, aliases }, 'Saved the other names')} />
      </Section>

      {can.own ? <AskForm key={JSON.stringify(ask.settings) + (ask.keyHint ?? '')} bot={bot} />
        : (
          <Section title="The AI">
            <p className="text-sm leading-6 text-muted-foreground">{ask.keyHint ? `Answers come from ${p.label}. ` : ''}Only {channel.name} can change the AI or its key, since it bills their account.</p>
          </Section>
        )}
    </div>
  );
}

function AskForm({ bot }: { bot: Bot }) {
  const ask = bot.view.ask;
  const { api } = useChannel();
  const showToast = useToast();
  const [draft, setDraft] = useState<AskSettings>(ask.settings);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const p = PROVIDERS.find((x) => x.value === draft.provider) ?? PROVIDERS[0];
  const changed = key.trim() !== '' || JSON.stringify(draft) !== JSON.stringify(ask.settings);

  const send = async (clearKey = false) => {
    setBusy(true);
    try {
      bot.set(await api.post<BotView>('bot/ask', { ...draft, key: clearKey ? undefined : key.trim() || undefined, clearKey }));
      setKey('');
      showToast({ title: clearKey ? 'Removed the key' : 'Saved the AI', status: 'success' });
    } catch (x) {
      showToast({ title: 'That didn’t save', description: (x as Error).message, status: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section title="The AI" lead={p.free
      ? 'Answers use your own OpenRouter key. Leave the model empty to use one of its free models, so questions cost nothing.'
      : `Answers use your own API key, so ${p.label} bills your account for each question. Chat app subscriptions don't include API use.`}>
      <form className="flex flex-col gap-6" onSubmit={(e) => { e.preventDefault(); if (changed) void send(); }}>
        <div className="grid gap-6 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <span className="px-1 text-sm font-medium">Provider</span>
            <Choice label="Provider" value={draft.provider} className="w-full" options={PROVIDERS.map((x) => ({ value: x.value, label: x.label }))}
              onChange={(provider) => setDraft({ ...draft, provider, model: '' })} />
          </div>
          <Input label="Model" placeholder={p.model} maxLength={80} spellCheck={false} value={draft.model} onChange={(model) => setDraft({ ...draft, model: model.trim() })} classNames={{ input: 'min-h-11 font-mono text-sm' }} />
        </div>
        <div className="flex flex-col gap-2">
          <label htmlFor="ask-key" className="px-1 text-sm font-medium">API key</label>
          <PasswordReveal id="ask-key" aria-label="API key" autoComplete="off" spellCheck={false} value={key} onValueChange={setKey}
            placeholder={ask.keyHint ? `Saved, ends in ${ask.keyHint}. Paste a new one to replace it` : 'Paste your key'} />
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <a href={p.keys} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">Get a {p.label} key</a>
            {(ask.keyHint || ask.keyLost) && <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void send(true)}>Remove the key</Button>}
          </div>
          <p className="px-1 text-sm text-muted-foreground">moomu keeps it encrypted and never shows it again.</p>
          {ask.keyLost && <Notice tone="error">The key saved before can't be read any more. Paste it again and save.</Notice>}
        </div>
        <Settings>
          <Setting title="Only while you're live" desc="Stays quiet offline, so your key isn't spent.">
            <Switch checked={!draft.answerOffline} ariaLabel="Only while you're live" onCheckedChange={(on) => setDraft({ ...draft, answerOffline: !on })} />
          </Setting>
        </Settings>
        <MessageBox label="Extra instructions" value={draft.instructions} onChange={(instructions) => setDraft({ ...draft, instructions })} max={500}
          placeholder="Talk like a calm park ranger. Never spoil story games." />
        <div className="flex justify-end">
          <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Saving'} type="submit" variant="primary" className="min-h-11" disabled={busy || !changed}>{'Save the AI'}</StatefulButton>
        </div>
      </form>
    </Section>
  );
}
