import { Input } from '@/components/motion/input';
import { StatefulButton } from '@/components/motion/button/stateful';
import { useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, Clipboard, ChevronLeft } from 'lucide-react';
import type { Platform } from '@/app/api';
import { BRANDS, Named } from '@/app/brand/platforms';
import { A, go, useQuery } from '@/app/router';
import { Notice } from '@/app/ui/notice';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Checkbox } from '@/components/motion/checkbox';
import { useChannel } from '../channel';
import { setSetupComplete, setupComplete, type Checks } from '../checks';
import type { BotTry } from '../commands/types';
import { BrowserSteps, useView } from '../kit';
import { Loading, Page } from '../page';
import { services, type Service } from '../settings/importSources';
import './setup.css';

const platforms: Platform[] = ['kick', 'twitch', 'youtube'];
const allSteps = [
  { id: 'channels', label: 'Channels', title: 'Where do you stream?' },
  { id: 'tools', label: 'Tools', title: 'Which tools do you already use?' },
  { id: 'chat', label: 'Chat', title: 'Try a command in private' },
  { id: 'alerts', label: 'Alerts', title: 'Add alerts to your scene' },
];
const url = (id: string) => '/app/setup?step=' + id;

function readTools(key: string): Service[] {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(saved) ? services.map(s => s.id).filter(id => saved.includes(id)) : [];
  } catch { return []; }
}

export function Setup() {
  const { channel, can } = useChannel();
  const q = useQuery();
  const steps = can.own ? allSteps : allSteps.filter(s => s.id !== 'tools');
  const key = 'moomu.setup.tools.' + channel.key;
  const [tools, setTools] = useState<Service[]>(() => can.own ? readTools(key) : []);
  const choose = (next: Service[]) => {
    setTools(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Storage is optional. */ }
  };
  const index = Math.max(0, steps.findIndex(s => s.id === q.get('step')));
  const step = steps[index];
  const checks = useView<Checks>('checks', 15_000);
  const leave = (path: string) => {
    if (can.own) setSetupComplete(channel.key, true);
    go(path);
  };
  return <Page title="Set up your stream" lead="Pick any step. You can return to setup at any time."
    actions={<Button variant="ghost" onClick={() => leave('/app')}>{!can.own || setupComplete(channel.key) ? 'Dashboard' : 'Skip setup'}</Button>}>
    <Loading data={checks.view} error={checks.error} retry={checks.reload}>
      {data => <div className="setup-guide">
        <nav aria-label="Setup steps">
          {steps.map((s, i) => <A key={s.id} aria-current={index === i ? 'step' : undefined} href={url(s.id)}>
            <span aria-hidden>0{i + 1}</span>{s.label}
          </A>)}
        </nav>
        <section aria-labelledby="setup-heading">
          <h2 id="setup-heading" aria-live="polite">{step.title}</h2>
          {checks.error && <Notice tone="error">Couldn’t refresh these details. <Button variant="plain" className="underline" onClick={() => void checks.reload()}>Try again</Button></Notice>}
          {step.id === 'channels' && <Channels checks={data} />}
          {step.id === 'tools' && <Tools tools={tools} choose={choose} botEnabled={data.bot.enabled} />}
          {step.id === 'chat' && <Chat checks={data} migrating={tools.length > 0} />}
          {step.id === 'alerts' && <Alerts checks={data} tools={tools} />}
          <footer>
            {index > 0 && <ButtonLink variant="ghost" href={url(steps[index-1].id)}><ChevronLeft size={15}/> Back</ButtonLink>}
            {index + 1 < steps.length
              ? <ButtonLink href={url(steps[index+1].id)}>Next · {steps[index+1].label} <ArrowRight size={15}/></ButtonLink>
              : <Button onClick={() => leave('/app/checks')}>Finish and check stream <ArrowRight size={15}/></Button>}
          </footer>
        </section>
      </div>}
    </Loading>
  </Page>;
}

function Tools({ tools, choose, botEnabled }: { tools: Service[]; choose: (next: Service[]) => void; botEnabled: boolean }) {
  const selected = services.filter(s => tools.includes(s.id));
  return <>
    <p>Pick all that apply. Moomu only imports data after you review and confirm it.</p>
    <div className="setup-tools" role="group" aria-label="Current tools">
      {services.map(s => <Checkbox key={s.id} label={s.id === 'other' ? 'Another bot or file' : s.name}
        checked={tools.includes(s.id)}
        onCheckedChange={on => choose(on ? [...tools, s.id] : tools.filter(id => id !== s.id))}/>)}
      <Button variant="plain" className="setup-link" onClick={() => { choose([]); go(url('chat')); }}>
        Start fresh <ArrowRight/>
      </Button>
    </div>
    {selected.length > 0 && <>
      <p role="status">Review {selected.length === 1 ? 'your import' : 'one source at a time'}, then return here to adjust your settings. {botEnabled
        ? 'Your bot is on. Enabled commands and timers can run immediately after import.'
        : 'Leave the bot off until you’ve tested replies and disabled duplicates in your old bot.'}</p>
      <ul className="setup-imports">
        {selected.map(s => <li key={s.id}>
          <h3>{s.name}</h3>
          <p>{s.how}</p>
          <A href={'/app/settings?section=import&from=' + s.id + '&return=tools'} className="setup-link text-brand-ink">
            Review import from {s.name} <ArrowUpRight/>
          </A>
          <div className="setup-links">
            {s.adjust.map(([label, href]) => <A key={href} className="setup-link" href={href}>{label} <ArrowUpRight/></A>)}
          </div>
        </li>)}
      </ul>
    </>}
  </>;
}

function Channels({ checks }: { checks: Checks }) {
  const { can } = useChannel();
  return <>
    <p>Connect the channels that should share your commands and alerts.</p>
    <ul className="setup-channels">
      {platforms.map(p => {
        const c = checks.connections.find(row => row.platform === p);
        const label = BRANDS[p].name;
        const connected = c?.state === 'connected';
        const action = !c ? 'Connect' : c.state === 'relink' ? 'Reconnect' : 'Manage';
        return <li key={p}>
          <Named brand={p} chip />
          <div>{c?.name || c?.login || 'Not linked'}
            {c && !connected && <small>{c.detail}</small>}
          </div>
          {connected && <Check aria-label="Connected" size={16}/>}
          {can.own && <A aria-label={action + ' ' + label} className="setup-link" href={'/app/platforms?connect=' + p}>{action} <ArrowUpRight/></A>}
        </li>;
      })}
    </ul>
    {can.own
      ? <A href="/app/settings?section=profile" className="setup-link">Choose your public channel address <ArrowUpRight/></A>
      : <p>The channel owner can manage connections and the public channel address.</p>}
  </>;
}

const skips = {
  notACommand: 'Start the command with an exclamation mark.',
  unknown: 'No matching command. Try !commands or add a custom reply.',
  off: 'This command is turned off.',
  level: 'This command requires more than viewer access.',
  cooldown: 'This command is on cooldown.',
};

function Chat({ checks, migrating }: { checks: Checks; migrating: boolean }) {
  const { api, can } = useChannel();
  const [platform, setPlatform] = useState(() => platforms.find(p => checks.connections.some(c => c.platform === p && c.state === 'connected')) ?? platforms[0]);
  const [message, setMessage] = useState('!commands');
  const [answer, setAnswer] = useState<BotTry>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reset = () => { setError(''); setAnswer(undefined); };
  const preview = async () => {
    if (!message.trim() || busy) return;
    reset();
    setBusy(true);
    try {
      setAnswer(await api.post<BotTry>('bot/try', { platform, message: message.trim(), level: 'everyone', user: 'Viewer' }));
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <>
    <p>{migrating ? 'Enter a command you brought over to preview its reply without posting to chat. Check access levels and cooldowns in Commands.' : "Preview a viewer's reply without going live or posting to chat."}</p>
    {can.moderate ? <form className="setup-chat" onSubmit={e => { e.preventDefault(); void preview(); }}>
      <div role="group" aria-label="Preview platform">
        {platforms.map(p => <Button variant="plain" type="button" key={p} disabled={busy} aria-pressed={platform === p} onClick={() => { setPlatform(p); reset(); }}>
          <Named brand={p} chip />
        </Button>)}
      </div>
      <div>
        <Input className="flex-1" aria-label="Chat command" spellCheck={false} autoComplete="off" maxLength={500} placeholder="!commands"
          disabled={busy} value={message} onChange={nextText => { setMessage(nextText); reset(); }}/>
        <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Trying…'} type="submit" variant="secondary" disabled={busy || !message.trim()}>{'Try reply'}</StatefulButton>
      </div>
      <div aria-live="polite">
        {answer && <p>{answer.reply ? <><strong>Reply</strong> {answer.reply}</> : answer.skip ? skips[answer.skip] : 'This command has no text reply.'}</p>}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </form> : <p>Ask a moderator, editor or the owner to preview commands.</p>}
    {!checks.bot.enabled && <p>Chat replies are off. {can.edit ? 'Turn on the bot in Commands when you’re ready.' : 'An editor or owner can turn on the bot.'}</p>}
    <div className="setup-links">
      <A href="/app/commands" className="setup-link">Open Commands <ArrowUpRight/></A>
      {can.own && <A href={migrating ? url('tools') : '/app/settings?section=import&from=other&return=setup'} className="setup-link">Import existing commands <ArrowUpRight/></A>}
    </div>
  </>;
}

function Alerts({ checks, tools }: { checks: Checks; tools: Service[] }) {
  const { can } = useChannel();
  const alerts = checks.alerts;
  return <>
    <p role="status">{alerts.connected > 0 ? 'An alert source is connected. You can reuse the same link in another scene.' : 'Open your scene in OBS or Meld Studio to connect the alert source.'}</p>
    {tools.includes('streamelements') && <p>For a StreamElements alert widget, choose <strong>Import widget</strong> in <A className="underline" href="/app/alerts">Alerts</A> and preview the design before switching sources.</p>}
    {tools.includes('streamlabs') && <p>Recreate Streamlabs alerts in <A className="underline" href="/app/alerts">Alerts</A>. Check the sound and timing, then disable the old source to avoid duplicate alerts.</p>}
    {can.edit ? <PrivateLink/> : <p>Ask an editor or the owner for the private browser source.</p>}
    <ol className="setup-browser"><BrowserSteps/></ol>
    {!alerts.enabled && <p>Choose which events trigger alerts before going live.</p>}
    <A href="/app/alerts" className="setup-link">Design and preview alerts <ArrowUpRight/></A>
  </>;
}

function PrivateLink() {
  const { view, error, reload } = useView<{ url: string }>('overlay');
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    if (!view?.url) return;
    try {
      await navigator.clipboard.writeText(view.url);
      setState('copied');
    } catch { setState('failed'); }
  };
  if (error) return <Notice tone="error">{error} <Button variant="plain" className="underline" onClick={() => void reload()}>Try again</Button></Notice>;
  return <div className="setup-source">
    <Button variant="secondary" disabled={!view?.url} onClick={() => void copy()}>
      {state === 'copied' ? <Check size={16}/> : <Clipboard size={16}/>}
      <span aria-live="polite">{state === 'copied' ? 'Private link copied' : 'Copy private source link'}</span>
    </Button>
    {state === 'failed' && <p role="alert">Clipboard access was blocked. Allow clipboard access for this site and try again.</p>}
  </div>;
}
