import { useAutosave } from '../autosave';
import { Card } from '@/components/motion/card';
// /app/discord: moomu posts to the streamer's Discord when they go live on any
// platform, greys the post out with how long the stream ran when it ends,
// follows it with a recap, and posts new YouTube videos. Settings sit beside a
// preview of the post at the stage the tab picks. The post itself is built by
// crates/moomu-core/src/discord.rs, which the preview follows.
import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/motion/button/base';
import { DeleteButton } from '@/components/motion/delete-button';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { Symbol } from '@/app/brand/logo';
import { BRANDS, Mark } from '@/app/brand/platforms';
import { A, go, usePath, useQuery } from '@/app/router';
import { useToast } from '@/app/toasts';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { useChannel } from '../channel';
import { Choice, Setting, Settings, useView } from '../kit';
import { Loading, Page, Section } from '../page';
import { MessageBox } from '../commands/parts';

type DP = 'twitch' | 'kick' | 'youtube';
type Mention = 'none' | 'here' | 'everyone' | 'role' | 'custom';
interface DiscordSettings {
  live: boolean; message: string; mention: Mention; mentionRole: string; mentionCustom: string;
  headline: 'title' | 'custom' | 'none'; headlineText: string;
  ended: boolean; endedMessage: string; recapMessage: string;
  liveFooter: string; watchLabel: string; endedDescription: string; endedFooter: string; recapTitle: string; thanksLabel: string;
  platforms: DP[]; recap: boolean; recapMinMinutes: number;
  videos: boolean; videoOwnChannel: boolean; videoMessage: string; videoFooter: string;
  videoMention: Mention; videoMentionRole: string; videoMentionCustom: string;
}
type Role = { id: string; name: string; color: number };
interface DiscordView {
  bot: boolean; botReady: boolean; botServer: boolean;
  recapHook: DiscordView['videoHook']; recapError: string | null;
  ready: boolean; connected: boolean; name: string | null; channelUrl: string | null;
  settings: DiscordSettings; error: string | null;
  last: { kind: 'live' | 'recap' | 'test' | 'video'; at: number } | null;
  available: DP[];
  sources: { platform: DP; name: string; avatar: string; title: string; category: string; url: string }[];
  live: DP[]; messageMax: number; roles: Role[]; addBotUrl: string | null;
  videoHook: { bot: boolean; name: string | null; channelUrl: string | null } | null; videoRoles: Role[];
  youtube: string | null; videoError: string | null; videoCheckError: string | null;
  latestVideo: { id: string; title: string; published: number } | null;
  videoCheckedAt: number | null;
}

const ORDER: DP[] = ['kick', 'twitch', 'youtube'];
const vars = (list: string[]) => list.map((v) => ({ v, what: VAR_WHAT[v] ?? v }));
const VAR_WHAT: Record<string, string> = {
  '{name}': 'Your name', '{title}': 'The stream or video title', '{category}': 'What you’re playing',
  '{platforms}': 'Where you’re live', '{link}': 'A link to watch', '{duration}': 'How long the stream ran',
};
const LIVE_VARS = vars(['{name}', '{title}', '{category}', '{platforms}', '{link}']);
const END_VARS = vars(['{name}', '{title}', '{category}', '{platforms}', '{link}', '{duration}']);
const VIDEO_VARS = vars(['{name}', '{title}', '{link}']);

const TABS = [
  { id: 'live', label: 'Going live' },
  { id: 'ended', label: 'Stream end' },
  { id: 'recap', label: 'Recap' },
  { id: 'video', label: 'YouTube videos' },
] as const;
type Stage = (typeof TABS)[number]['id'];

const pick = (v: DiscordView) => v.settings;

export function Discord() {
  const path = usePath();
  const q = useQuery();
  const showToast = useToast();
  const asked = q.get('tab') ?? '';
  const stage: Stage = TABS.some((t) => t.id === asked) ? (asked as Stage) : 'live';
  const v = useView<DiscordView>('discord');
  const auto = useAutosave('discord/settings', v.view, pick, v.set, { delay: 700 });

  // Back from Discord's own page.
  useEffect(() => {
    const r = q.get('discord');
    if (!r) return;
    if (r === 'connected') showToast({ title: 'Discord connected', status: 'success' });
    else if(r==='conflict') showToast({title:'Choose a separate channel for go-live alerts',status:'error'});
    else if (r === 'expired') showToast({ title: 'That Discord sign-in took too long', description: 'Try again.', status: 'error' });
    else if (r !== 'cancelled') showToast({ title: 'Discord didn’t connect', description: 'Try again.', status: 'error' });
    history.replaceState(null, '', location.pathname + (stage === 'live' ? '' : '?tab=' + stage));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Page title="Discord" lead="Tell your server when you go live, wrap the stream up with a recap, and share new YouTube videos.">
      {auto.notice}
      <Loading data={v.view && auto.draft ? { view: v.view, s: auto.draft } : undefined} error={v.error} retry={v.reload}>
        {({ view, s }) => {
          const saving = auto.pending;
          const set = (p: Partial<DiscordSettings>) => auto.setDraft((d) => d && { ...d, ...p });
          return (
            <div className="flex flex-col gap-8">
              {view.botServer && <ServerDisconnect setView={v.set} saving={saving}/>}
                <Tabs value={stage} onValueChange={(t) => go(t === 'live' ? path : `${path}?tab=${t}`, { replace: true })} variant="underline" className="page-tabs">
                  <TabsList aria-label="Which post">
                    {TABS.map((t) => <TabsTrigger key={t.id} value={t.id} className="min-h-11 shrink-0 px-4">{t.label}</TabsTrigger>)}
                  </TabsList>
                </Tabs>
                <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
                  <div className="flex flex-col gap-8">
                    {stage!=="ended" && <Destination key={stage} view={view} stage={stage} saving={saving} setView={v.set}
                      enabled={stage === 'recap' ? s.recap : stage === 'video' ? s.videos : s.live}/>}
                    {stage === 'live' && <Live view={view} s={s} set={set} />}
                    {stage === 'ended' && <Ended view={view} s={s} set={set} />}
                    {stage === 'recap' && <Recap view={view} s={s} set={set} />}
                    {stage === 'video' && <Videos view={view} s={s} set={set} saving={saving} setView={(n) => v.set(n)} />}
                  </div>
                  <Preview stage={stage} view={view} s={s} />
                </div>
            </div>
          );
        }}
      </Loading>
    </Page>
  );
}

type Part = { view: DiscordView; s: DiscordSettings; set: (p: Partial<DiscordSettings>) => void };

function useRun(setView: (v: DiscordView) => void) {
  const { api } = useChannel();
  const showToast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (path: string, done: string, body?: unknown) => {
    setBusy(true);
    try {
      setView(await api.post<DiscordView>(path, body));
      showToast({ title: done, status: 'success' });
      return true;
    } catch (x) {
      showToast({ title: 'That didn’t go through', description: (x as Error).message, status: 'error' });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const open = async (path: string) => {
    setBusy(true);
    try {
      location.href = (await api.post<{ url: string }>(path)).url;
    } catch (x) {
      showToast({ title: 'Discord didn’t open', description: (x as Error).message, status: 'error' });
      setBusy(false);
    }
  };
  return { busy, run, open };
}

function ServerDisconnect({setView,saving}:{setView:(v:DiscordView)=>void;saving:boolean}){
  const {can}=useChannel();
  const {busy,run}=useRun(setView);
  return <div className="flex flex-wrap items-center justify-between gap-2"><span className="flex items-center gap-2"><Mark brand="discord" className="size-4"/> Discord server linked</span>{can.own && <DeleteButton showLabel disabled={busy||saving} labels={{delete:"Disconnect bot",confirm:"Remove bot destinations?"}} onDelete={()=>void run("discord/server-disconnect","Bot destinations removed")}/>}</div>
}

function Destination({ view, stage, saving, setView, enabled }: { view: DiscordView; stage: Stage; saving: boolean; setView: (v: DiscordView) => void; enabled: boolean }) {
  const { can, api } = useChannel();
  const { busy, run, open } = useRun(setView);
  const [channels, list] = useState<{id:string; name:string; category:string}[]>();
  const [loading, load] = useState(false);
  const [error, fail] = useState('');
  const [access, setAccess] = useState<{ url: string | null; missing: string[] }>();
  const [selected, select] = useState('');
  const path = stage === 'video' ? 'discord/videos' : stage === 'recap' ? 'discord/recap' : 'discord';
  const destination = stage === 'video' ? view.videoHook : stage === 'recap' ? view.recapHook : view.connected ? view : null;
  const deliveryError = stage === 'video' ? view.videoError : stage === 'recap' ? view.recapError : view.error;
  const missing = access && access.url === destination?.channelUrl ? access.missing : undefined;
  const locked = saving || busy || loading;
  const conflict = stage !== 'live' && destination?.channelUrl && destination.channelUrl === view.channelUrl;
  async function choose(){
    load(true); fail(''); select(''); setAccess(undefined);
    try { list(await api.post(path+'/destination',{})); }
    catch(e){ fail((e as Error).message); }
    finally { load(false); }
  }
  async function checkAccess() {
    if (!destination?.bot) return;
    load(true); fail(''); setAccess(undefined);
    try {
      const result = await api.post<{ missing: string[] }>(path + '/destination', { check: true });
      setAccess({ url: destination.channelUrl, missing: result.missing });
    } catch (e) {
      fail((e as Error).message);
    } finally {
      load(false);
    }
  }
  return <Section title="Post in" lead={stage==='live' ? 'Stream end updates this same message.' : 'Choose a channel separate from go-live alerts.'}>
    <div className="grid gap-3">
      {destination && <div className="flex flex-wrap items-center justify-between gap-2">
        <a href={destination.channelUrl ?? undefined} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 font-medium text-brand-ink">
          {destination.name?.startsWith('#') ? destination.name : 'Open selected channel'} <ExternalLink size={14}/>
        </a>
        <div className="flex flex-wrap items-center gap-2">
          {destination.bot && can.own && <Button variant="secondary" disabled={locked} onClick={() => void checkAccess()}>Check access</Button>}
          {stage==='live' && can.edit && <Button variant="secondary" disabled={locked || !view.settings.platforms.some(p=>view.available.includes(p))} onClick={()=>void run('discord/test','Test post sent')}>Send live test</Button>}
          {can.own && <DeleteButton disabled={locked} showLabel labels={{delete:'Remove',confirm:'Remove channel?'}} onDelete={()=>void run(path+'/disconnect','Channel removed')}/>}
        </div>
      </div>}
      {destination?.bot && can.own && (missing
        ? <Notice tone={missing.length ? 'error' : 'info'}>{missing.length
          ? 'Missing permissions for Moomu in this channel — ' + missing.join(', ') + '. No message was sent.'
          : 'Moomu has View Channel, Send Messages and Embed Links here. No message was sent.'}</Notice>
        : <p className="text-sm text-muted-foreground">Check access reads channel permissions without sending a message.</p>)}
      {conflict && <Notice>Posts are paused until you choose a separate channel.</Notice>}
      {!destination && can.own && enabled && <Notice>{stage === 'recap'
        ? 'Recaps are on hold until you choose a recap channel.'
        : stage === 'video' ? 'Choose a channel to start checking for new uploads.' : 'Choose a channel to start posting go-live alerts.'}</Notice>}
      {!destination && !can.own && <Notice>Ask the channel owner to choose a destination.</Notice>}
      {can.own && <div className="flex flex-wrap items-center gap-2">
        {view.botServer && channels && channels.length>0 && <>
          <Choice<string> label="Discord channel" className="w-64 max-w-full" value={selected} disabled={locked}
            options={[{value:'',label:'Choose a channel'},...channels.map(c=>({value:c.id,label:(c.category ? c.category+' / ' : '')+'#'+c.name}))]} onChange={select}/>
          <Button disabled={locked || !selected} onClick={async()=>{if(await run(path+'/destination','Channel saved',{channel:selected})) list(undefined)}}>Use channel</Button>
        </>}
        {channels?.length===0 && <Notice>No text channels found. Check the bot’s permissions in Discord.</Notice>}
        {view.botServer && !channels?.length && <Button variant="secondary" onClick={()=>void choose()} disabled={locked}>{destination?'Change channel':'Choose a channel'}</Button>}
        {view.ready && <Button variant={view.botServer?'ghost':'secondary'} disabled={locked} onClick={()=>void open(path+'/connect')}>
          <Mark brand="discord" className="size-4"/>{view.botReady ? view.botServer ? 'Choose another server' : 'Connect server' : destination ? 'Change channel in Discord' : 'Choose a channel in Discord'}
        </Button>}
        {!view.ready && !view.botServer && <Paste busy={locked} onUse={url=>void run(path+'/webhook','Channel saved',{url})}/>}
      </div>}
      {error && <Notice tone="error">{error}</Notice>}
      {destination && deliveryError && <Notice tone="error">{deliveryError}</Notice>}
    </div>
  </Section>;
}

function Paste({ busy, onUse }: { busy: boolean; onUse: (url: string) => void }) {
  const [link, setLink] = useState('');
  return (
    <form className="flex w-full max-w-xl flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (link.trim()) onUse(link.trim()); }}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Input label="Webhook link" type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://discord.com/api/webhooks/…"
          value={link} onChange={setLink} className="min-w-0 flex-1" classNames={{ input: 'font-mono text-sm' }} />
        <Button type="submit" variant="secondary" disabled={busy || !link.trim()}>Use this link</Button>
      </div>
      <p className="text-sm leading-5 text-muted-foreground">In Discord, open the channel’s settings, then Integrations, Webhooks, New Webhook, and Copy Webhook URL.</p>
    </form>
  );
}

/** A short line on the card, empty meaning moomu's own words. */
function Line({ label, value, placeholder, disabled, onChange }: { label: string; value: string; placeholder: string; disabled: boolean; onChange: (v: string) => void }) {
  return <Input label={label} value={value} maxLength={100} placeholder={placeholder} disabled={disabled} onChange={onChange} />;
}

function OnSwitch({ title, desc, on, disabled, onChange }: { title: string; desc?: string; on: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  return (
    <Card size="compact" variant="muted" className="flex flex-row items-start justify-between gap-4 p-4 dark:bg-muted">
      <div>
        <p className="font-semibold">{title}</p>
        {desc && <p className="mt-1 text-sm leading-5 opacity-80">{desc}</p>}
      </div>
      <Switch checked={on} disabled={disabled} ariaLabel={title} onCheckedChange={onChange} />
    </Card>
  );
}

function Live({ view, s, set }: Part) {
  const on = s.live;
  const toggle = (p: DP) => {
    const has = s.platforms.includes(p);
    if (has && s.platforms.length === 1) return;
    set({ platforms: has ? s.platforms.filter((x) => x !== p) : ORDER.filter((x) => x === p || s.platforms.includes(x)) });
  };
  return (
    <>
      <OnSwitch title="Post when you go live" on={on} onChange={(live) => set({ live })} />
      <fieldset disabled={!on} className={cn('flex flex-col gap-8', !on && 'opacity-60')}>
        <Section title="Announce going live on" lead="The first selected platform to go live supplies the title and channel name. Watch links update as platforms join or leave.">
          <div role="group" aria-label="Platforms that get a post" className="flex flex-wrap gap-2">
            {ORDER.map((p) => {
              const pressed = s.platforms.includes(p);
              return (
                <Button variant="plain" key={p} type="button" aria-pressed={pressed} onClick={() => toggle(p)}
                  className={cn('inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    pressed ? 'bg-foreground text-background' : 'bg-muted hover:bg-foreground/10')}>
                  <Mark brand={p} className={cn('size-4', pressed && 'text-current')} />{BRANDS[p].name}{!view.available.includes(p) && <span className="text-xs font-normal">Unavailable</span>}
                </Button>
              );
            })}
          </div>
        </Section>
        <Section title="The post">
          <MessageBox label="Message" value={s.message} max={view.messageMax} rows={2} vars={LIVE_VARS} disabled={!on} onChange={(message) => set({ message })} />
          <Ping roles={view.roles} addBotUrl={view.addBotUrl} mention={s.mention} role={s.mentionRole} custom={s.mentionCustom} disabled={!on}
            onChange={(p) => set({ ...(p.mention && { mention: p.mention }), ...(p.role !== undefined && { mentionRole: p.role }), ...(p.custom !== undefined && { mentionCustom: p.custom }) })} />
          <Settings>
            <Setting title="Headline" desc={s.headline === 'title' ? 'Long titles are shortened at a word.' : s.headline === 'custom' ? 'The same variables work here.' : 'The card starts with your name and category.'}>
              <Choice<DiscordSettings['headline']> label="Headline" value={s.headline} className="w-44" disabled={!on} onChange={(headline) => set({ headline })}
                options={[{ value: 'title', label: 'Stream title' }, { value: 'custom', label: 'My own words' }, { value: 'none', label: 'None' }]} />
            </Setting>
          </Settings>
          {s.headline === 'custom' && <Line label="Headline words" value={s.headlineText} placeholder="{name} is live" disabled={!on} onChange={(headlineText) => set({ headlineText })} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <Line label="Links label" value={s.watchLabel} placeholder="Watch on" disabled={!on} onChange={(watchLabel) => set({ watchLabel })} />
            <Line label="Footer" value={s.liveFooter} placeholder="Live now" disabled={!on} onChange={(liveFooter) => set({ liveFooter })} />
          </div>
        </Section>
      </fieldset>
    </>
  );
}

type PingPatch = { mention?: Mention; role?: string; custom?: string };

/** Who a post pings: nobody, @here, @everyone, a role, or the streamer's own words. */
function Ping({ roles, addBotUrl, mention, role, custom, disabled, onChange }: {
  roles: Role[]; addBotUrl: string | null; mention: Mention; role: string; custom: string; disabled: boolean; onChange: (p: PingPatch) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <Settings>
        <Setting title="Ping">
          <Choice<Mention> label="Who the post pings" value={mention} className="w-40" disabled={disabled}
            onChange={(m) => onChange({ mention: m, role: m === 'role' ? role || roles[0]?.id || '' : role })}
            options={[{ value: 'none', label: 'Nobody' }, { value: 'here', label: '@here' }, { value: 'everyone', label: '@everyone' }, { value: 'role', label: 'A role' }, { value: 'custom', label: 'My own' }]} />
        </Setting>
        {mention === 'role' && roles.length > 0 && (
          <Setting title="Role">
            <Choice<string> label="Role to ping" value={role} className="w-48" disabled={disabled} onChange={(r) => onChange({ role: r })}
              options={roles.map((r) => ({ value: r.id, label: `@${r.name}` }))} />
          </Setting>
        )}
      </Settings>
      {mention === 'role' && roles.length === 0 && (
        <div className="flex flex-col gap-2">
          <Input label="Role ID" inputMode="numeric" value={role} disabled={disabled} onChange={(x) => onChange({ role: x.replace(/\D/g, '') })} classNames={{ input: 'font-mono' }} className="sm:w-72" />
          <p className="px-1 text-sm leading-5 text-muted-foreground">
            {addBotUrl && <><a href={addBotUrl} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-4">Add moomu to your server</a> to pick from your roles, or paste a role ID. </>}
            In Discord, turn on Developer Mode under Advanced, then right-click the role and choose Copy Role ID.
          </p>
        </div>
      )}
      {mention === 'custom' && (
        <div className="flex flex-col gap-2">
          <Input label="Your ping" maxLength={200} placeholder="@Stream pings" value={custom} disabled={disabled} onChange={(x) => onChange({ custom: x })} />
          <p className="px-1 text-sm leading-5 text-muted-foreground">@here, @everyone, or a role by name, like @Stream pings. For a person, use &lt;@their user ID&gt;.</p>
        </div>
      )}
    </div>
  );
}

function Ended({ view, s, set }: Part) {
  const on = s.ended && s.live;
  return (
    <>
      <OnSwitch title="Update the post when the stream ends" disabled={!s.live}
        desc={s.live ? 'The go-live post turns grey five minutes after you stop, so a dropped connection isn’t an end.' : 'Turn on the go-live post first.'}
        on={s.ended} onChange={(ended) => set({ ended })} />
      <fieldset disabled={!on} className={cn('flex flex-col gap-8', !on && 'opacity-60')}>
        <Section title="The ended post">
          <MessageBox label="Message" value={s.endedMessage} max={view.messageMax} rows={2} vars={END_VARS} disabled={!on} onChange={(endedMessage) => set({ endedMessage })} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Line label="Card text" value={s.endedDescription} placeholder="Streamed for {duration} on {platforms}" disabled={!on} onChange={(endedDescription) => set({ endedDescription })} />
            <Line label="Footer" value={s.endedFooter} placeholder="Stream ended" disabled={!on} onChange={(endedFooter) => set({ endedFooter })} />
          </div>
        </Section>
      </fieldset>
    </>
  );
}

function Recap({ view, s, set }: Part) {
  const on = s.recap;
  return (
    <>
      <OnSwitch title="Post a recap" desc="A new post with your numbers and who to thank, five minutes after the stream ends." on={on} onChange={(recap) => set({ recap })} />
      <fieldset disabled={!on} className={cn('flex flex-col gap-8', !on && 'opacity-60')}>
        <Section title="The recap">
          <MessageBox label="Message" value={s.recapMessage} max={view.messageMax} rows={2} vars={END_VARS} disabled={!on} onChange={(recapMessage) => set({ recapMessage })} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Line label="Title" value={s.recapTitle} placeholder="Stream recap" disabled={!on} onChange={(recapTitle) => set({ recapTitle })} />
            <Line label="Thanks label" value={s.thanksLabel} placeholder="Thanks to" disabled={!on} onChange={(thanksLabel) => set({ thanksLabel })} />
          </div>
          <Settings>
            <Setting title="Skip short streams">
              <Choice<number> label="Shortest stream that gets a recap" value={s.recapMinMinutes} className="w-40" disabled={!on} onChange={(recapMinMinutes) => set({ recapMinMinutes })}
                options={[{ value: 0, label: 'Never skip' }, { value: 10, label: 'Under 10 min' }, { value: 30, label: 'Under 30 min' }, { value: 60, label: 'Under 1 hour' }]} />
            </Setting>
          </Settings>
        </Section>
      </fieldset>
    </>
  );
}

function Videos({ view, s, set, setView, saving }: Part & { saving: boolean; setView: (v: DiscordView) => void }) {
  const { can } = useChannel();
  const { busy, run } = useRun(setView);
  const on = s.videos;
  const canPost = can.edit && !!view.youtube && !!view.videoHook && view.videoHook.channelUrl !== view.channelUrl;
  return (
    <>
      <OnSwitch title="Post each new YouTube video" desc="Moomu checks every 15 minutes. The first check skips existing videos. Only verified public uploads are posted. Livestreams and replays are excluded." on={on} onChange={(videos) => set({ videos })} />
      {view.youtube && <p className="flex items-center gap-2 text-sm"><Mark brand="youtube" className="size-4" />YouTube channel · {view.youtube}</p>}
      {on && view.youtube && view.videoCheckedAt && <p className="-mt-6 text-sm text-muted-foreground">Last checked {new Date(view.videoCheckedAt).toLocaleString()}.</p>}
      {!view.youtube && <Notice>Link or reconnect YouTube on <A href="/app/platforms" className="font-semibold underline underline-offset-4">Connections</A> first, then new videos can be posted here.</Notice>}
      <fieldset disabled={!on} className={cn('flex flex-col gap-8', !on && 'opacity-60')}>
        <Section title="The post">
          <MessageBox label="Message" value={s.videoMessage} max={view.messageMax} rows={2} vars={VIDEO_VARS} disabled={!on} onChange={(videoMessage) => set({ videoMessage })} />
          <Ping roles={view.videoRoles} addBotUrl={null} mention={s.videoMention} role={s.videoMentionRole} custom={s.videoMentionCustom} disabled={!on}
            onChange={(p) => set({ ...(p.mention && { videoMention: p.mention }), ...(p.role !== undefined && { videoMentionRole: p.role }), ...(p.custom !== undefined && { videoMentionCustom: p.custom }) })} />
          <Line label="Footer" value={s.videoFooter} placeholder="New on YouTube" disabled={!on} onChange={(videoFooter) => set({ videoFooter })} />
          <Button variant="secondary" className="self-start" disabled={busy || saving || !on || !canPost} onClick={() => void run('discord/videos/test', 'Test post sent')}>Send a test video post</Button>
          <p className="text-sm text-muted-foreground">A test sends your latest verified upload to the selected Discord channel without pinging anyone.</p>
          {view.videoCheckError && on && <Notice tone="error">{view.videoCheckError}</Notice>}
        </Section>
      </fieldset>
    </>
  );
}

/* ------------------------------------------------------------- Preview */

const EXAMPLE = { title: 'Your stream title', category: 'Just Chatting', took: '2h 14m', video: 'Your new video' };

function listOf(names: string[]) {
  if (names.length < 3) return names.join(' and ');
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}
function fill(t: string, name: string, platforms: string[], duration = '', source?: DiscordView['sources'][number]) {
  return t.replaceAll('{name}', name).replaceAll('{title}', source?.title ?? EXAMPLE.title).replaceAll('{category}', source?.category ?? EXAMPLE.category)
    .replaceAll('{platforms}', listOf(platforms)).replaceAll('{link}', source?.url || (platforms.length === 1 ? ({ Kick: 'kick.com/…', Twitch: 'twitch.tv/…', YouTube: 'youtube.com/…' } as Record<string,string>)[platforms[0]] ?? 'Stream link' : 'Stream link')).replaceAll('{duration}', duration)
    .split(/\s+/).filter(Boolean).join(' ');
}
function pingOf(roles: Role[], mention: Mention, role: string, custom: string) {
  if (mention === 'here' || mention === 'everyone') return `@${mention}`;
  if (mention === 'role' && role) return `@${roles.find((r) => r.id === role)?.name ?? 'role'}`;
  if (mention === 'custom') {
    return custom.trim().replace(/<@&(\d+)>/g, (_, id: string) => `@${roles.find((r) => r.id === id)?.name ?? 'role'}`).replace(/<@!?(\d+)>/g, '@someone');
  }
  return '';
}

/** The post as Discord shows it, in Discord's own dark theme. */
function Preview({ stage, view, s }: { stage: Stage; view: DiscordView; s: DiscordSettings }) {
  const { channel } = useChannel();
  const selected = s.platforms.filter(p => view.available.includes(p));
  const active = view.live.filter(p => selected.includes(p));
  const names = active.length ? active : selected;
  const source = view.sources.find(info => info.platform === (stage === 'video' ? 'youtube' : names[0]));
  const current = active.length ? source : undefined;
  const author = stage === 'video' ? view.youtube || 'YouTube channel' : source?.name || channel.name;
  const avatar = source?.avatar;
  const video = view.latestVideo;
  const videoLink = video ? 'https://www.youtube.com/watch?v=' + video.id : 'youtube.com/watch?v=…';
  const senderName = stage === 'video' ? view.videoHook?.name : stage === 'recap' ? view.recapHook?.name : view.name;
  const sender = senderName?.startsWith("#") ? "Moomu" : senderName;
  const labels = names.map((p) => BRANDS[p].name);
  const time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const off = stage === 'recap' ? !s.recap : stage === 'video' ? !s.videos : !s.live;
  const ended = stage === 'ended' && s.ended;
  const headline = s.headline === 'none' ? '' : s.headline === 'custom' && s.headlineText.trim() ? fill(s.headlineText, author, labels, '', current) : current?.title || EXAMPLE.title;
  const ping = stage === 'video' ? pingOf(view.videoRoles, s.videoMention, s.videoMentionRole, s.videoMentionCustom) : pingOf(view.roles, s.mention, s.mentionRole, s.mentionCustom);

  let content = '';
  if (stage === 'video') content = s.videoMessage.replaceAll('{name}', author).replaceAll('{title}', video?.title || EXAMPLE.video).replaceAll('{link}', videoLink);
  else if (stage === 'recap') content = fill(s.recapMessage, author, labels, EXAMPLE.took, current);
  else if (ended) content = fill(s.endedMessage, author, labels, EXAMPLE.took, current);
  else content = fill(s.message, author, labels, '', current);
  const showPing = (stage === 'live' || stage === 'video' || (stage === 'ended' && !s.ended)) && ping;

  return (
    <figure className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-20">
      {stage !== 'video' && !off && <p className="text-sm text-muted-foreground">
        {active.length ? 'Live on ' + listOf(labels) : names.length ? 'Example for ' + listOf(labels) : 'Select an enabled account in Connections to preview a post.'}
      </p>}
      <div className="rounded-3xl [overflow-wrap:anywhere] bg-[#313338] p-4 text-[15px] leading-[1.375] text-[#dbdee1]" aria-label="Preview of the Discord post">
        {!off && stage !== 'video' && !names.length ? <p>No connected platform selected.</p> : off ? (
          <p className="p-4 text-center text-[#b5bac1]">
            {stage === 'recap' ? 'Recaps are off, so nothing is posted after the stream.' : stage === 'video' ? 'Video posts are off.' : 'Go-live posts are off, so nothing is posted when you go live.'}
          </p>
        ) : (
          <div className="flex gap-4">
            <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"><Symbol className="w-6" /></span>
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-baseline gap-2">
                <b className="font-semibold text-white">{sender || 'moomu'}</b>
                <span className="rounded bg-[#5865f2] px-1 text-[10px] font-semibold leading-4 text-white">APP</span>
                <span className="text-xs text-[#949ba4]">Today at {time}</span>
              </p>
              {(showPing || content) && (
                <p className="break-words">
                  {showPing && <span className="mr-1 rounded bg-[#5865f2]/30 px-0.5 text-[#c9cdfb]">{ping}</span>}{content}
                </p>
              )}
              <div className={cn('mt-1 max-w-[26rem] rounded border-l-4 bg-[#2b2d31] p-4', ended ? 'border-[#4e5058]' : stage === 'video' ? 'border-[#ff0033]' : 'border-primary')}>
                <p className="flex items-center gap-2 text-sm font-semibold text-white">
                  <span aria-hidden className="grid size-6 place-items-center overflow-hidden rounded-full bg-[#4e5058] text-xs">
                    {avatar ? <img src={avatar} alt="" className="size-full object-cover" referrerPolicy="no-referrer" /> : author.charAt(0)}
                  </span>
                  {author}
                </p>
                {stage === 'video' ? <>
                  {video ? <a href={videoLink} target="_blank" rel="noreferrer" className="mt-2 block font-semibold text-[#00a8fc] hover:underline">
                    {video.title}
                    <img className="mt-3 aspect-video w-full rounded object-cover" src={'https://i.ytimg.com/vi/' + video.id + '/hqdefault.jpg'} referrerPolicy="no-referrer" alt="" />
                  </a> : <>
                    <p className="mt-2 font-semibold text-[#00a8fc]">{EXAMPLE.video}</p>
                    <div aria-hidden className="mt-4 grid aspect-video place-items-center rounded bg-[#1e1f22]"><Mark brand="youtube" className="size-10" /></div>
                  </>}
                  <p className="mt-2 text-xs text-[#949ba4]">{s.videoFooter || 'New on YouTube'} · {video ? new Date(video.published).toLocaleString() : 'Today at ' + time}</p>
                </> : stage === 'recap' ? <>
                  <p className="mt-2 font-semibold text-white">{s.recapTitle || 'Stream recap'}</p>
                  <p className="text-sm">{EXAMPLE.took} on {listOf(labels) || 'your channel'} · {EXAMPLE.category}</p>
                  <dl className="mt-2 grid grid-cols-3 gap-2 text-sm">
                    {[['Peak viewers', '128'], ['New followers', '24'], ['New subs', '6'], ['Chat messages', '1,912'], ['Chatters', '87'], ['Raids', '1']].map(([k, v]) => (
                      <div key={k}><dt className="font-semibold text-white">{k}</dt><dd>{v}</dd></div>
                    ))}
                  </dl>
                  <p className="mt-2 text-sm font-semibold text-white">{s.thanksLabel || 'Thanks to'}</p>
                  <p className="text-sm">Most chat: <b>a regular</b> (214 messages)</p>
                  <p className="mt-2 text-xs text-[#949ba4]">{headline ? `${headline} · ` : ''}Today at {time}</p>
                </> : <>
                  {headline && <p className={cn('mt-2 font-semibold', ended ? 'text-white' : 'text-[#00a8fc]')}>{headline}</p>}
                  {ended
                    ? <p className="text-sm">{fill(s.endedDescription || 'Streamed for {duration} on {platforms}', author, labels.length ? labels : ['your channel'], EXAMPLE.took, current)}</p>
                    : <>
                      <p className="text-sm">{current?.category ?? EXAMPLE.category}</p>
                      <p className="mt-2 text-sm font-semibold text-white">{s.watchLabel || 'Watch on'}</p>
                      <p className="flex flex-wrap gap-x-4 text-sm text-[#00a8fc]">{names.map((p) => <span key={p} className="inline-flex items-center gap-1"><Mark brand={p} className="size-3" />{BRANDS[p].name}</span>)}</p>
                    </>}
                  <p className="mt-2 text-xs text-[#949ba4]">{ended ? s.endedFooter || 'Stream ended' : s.liveFooter || 'Live now'} · Today at {time}</p>
                </>}
              </div>
            </div>
          </div>
        )}
      </div>
      <figcaption className="px-2 text-sm text-muted-foreground">
        {stage === 'ended' && !s.ended && s.live ? 'The update is off, so the go-live post stays like this. ' : ''}
        {stage === 'video' ? video && s.videos ? 'Preview using the last verified upload. Tests check YouTube again before posting.' : 'Example only. The title and thumbnail come from the verified upload.' : stage === 'live' ? 'A live test sends a message to Discord without pinging anyone.' : 'Duration and recap numbers are examples.'}
      </figcaption>
    </figure>
  );
}
