// Chat announcements: what MoomuBot says in chat when something happens.
// Choose a moment to edit its messages and see the result. The
// rules match crates/moomu-core/src/chat_alerts.rs, which checks them again.
// What plays on stream is the Alerts page.

import { useEffect, useRef, useState } from 'react';
import { api, type ChatAlertGroup, type ChatAlertInfo, type ChatAlertSettings, type ChatAlertsView } from './api';
import { Select } from './dropdown';
import { AmountField } from './alertEditor';
import { useChannel } from './channel';
import { PageHead } from './pages';
import { Link, navigate, useSearch } from './router';
import { Gate, Icon, SaveState, Skel, Switch, useAutosave } from './ui';

const ICONS: Record<string, string> = {
  follows: 'ev-follow', subs: 'ev-sub', resubs: 'ev-sub', gifts: 'ev-gift', mass: 'ev-gift',
  bits: 'ev-bits', raids: 'ev-raid', hype: 'ev-hype', stream: 'ev-stream-live',
  predictions: 'ev-prediction', polls: 'ev-poll', charity: 'ev-charity', ads: 'ev-ad', streaks: 'trophy',
};
/** The moments that also have an alert on stream come first, in the Alerts page's order. */
const FIRST = ['follows', 'subs', 'resubs', 'gifts', 'mass', 'bits', 'raids'];
const ALLOW_URL = '/auth/twitch/start?scopes=alerts&next=/app/announcements';

export function AnnouncementsPage() {
  const ch = useChannel();
  const [view, setView] = useState<ChatAlertsView | null>(null);
  const infos = useRef<ChatAlertInfo[]>([]);
  infos.current = view?.groups.flatMap((g) => g.alerts) ?? [];
  const chat = useAutosave<ChatAlertSettings>(
    (v) => api.saveChatAlerts(ch.key, v).then((r) => { setView(r); return r.settings; }),
    600,
    (v) => infos.current.every((i) => !v.alerts[i.id] || !problemOf(i, v.alerts[i.id].message)),
  );
  const [failed, setFailed] = useState(false);
  const search = useSearch();
  const open = new URLSearchParams(search).get('open');
  const setOpen = (id: string) => {
    const query = new URLSearchParams(search);
    query.set('open', id);
    navigate(location.pathname + '?' + query);
  };

  useEffect(() => {
    setFailed(false);
    api.chatAlerts(ch.key).then((v) => { setView(v); chat.reset(v.settings); }).catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key]);

  const [filter, setFilter] = useState('');
  const groups = [...(view?.groups ?? [])].sort((a, b) => rank(a.id) - rank(b.id));
  const matching = groups.filter(g => g.title.toLowerCase().includes(filter.trim().toLowerCase()));
  const selected = groups.find(g => g.id === open) ?? groups[0];
  const setGroup = (g: ChatAlertGroup, on: boolean) => chat.set((s) => {
    const alerts = { ...s.alerts };
    for (const a of g.alerts) if (alerts[a.id]) alerts[a.id] = { ...alerts[a.id], enabled: on };
    return { ...s, alerts };
  }, true);
  const wantsGrant = !!view && !!chat.value && view.permission === 'missing' &&
    groups.some((g) => view.needsGrant.includes(g.id) && g.alerts.some((a) => chat.value!.alerts[a.id]?.enabled));

  return (
    <div className="page announce-page">
      <PageHead title="Chat announcements">
        <SaveState saving={chat.saving} savedAt={chat.savedAt} canUndo={chat.canUndo} onUndo={chat.undo} />
      </PageHead>

      {failed && !view && <div className="notice danger" role="alert">Could not load your chat announcements. Refresh to try again.</div>}
      {wantsGrant && (
        <div className="notice">
          <span>
            {!ch.can.own
              ? `Some announcements need ${ch.name} to allow them on this page.`
              : 'Charity, ad break, hype train, prediction and poll announcements need your permission on Twitch first.'}
          </span>
          {ch.can.own && <a className="btn primary sm" href={ALLOW_URL}><Icon id="twitch" />Allow on Twitch</a>}
        </div>
      )}

      {!view || !chat.value ? (!failed && <Skel w="100%" h={260} />) : selected && (
        <div className="composer">
          <Select className="event-picker" label="Announcement event" value={selected.id} onChange={setOpen}
            options={groups.map(g => ({ value: g.id, label: g.title }))} />
          <nav className="event-index" aria-label="Announcement events">
            <label className="search">
              <Icon id="search" /><span className="sr-only">Find an event</span>
              <input type="search" className="input" placeholder="Find an event" value={filter} onChange={e => setFilter(e.target.value)} />
            </label>
            {!matching.length && <button type="button" onClick={() => setFilter('')}><Icon id="x" />Clear search</button>}
            {matching.map(g => {
              const count = g.alerts.filter(a => chat.value!.alerts[a.id]?.enabled).length;
              return (
                <button key={g.id} type="button" aria-current={selected.id === g.id ? 'true' : undefined}
                  onClick={() => setOpen(g.id)}>
                  <Icon id={ICONS[g.id] ?? 'message'} />{g.title.replace(/ alerts$/i, '')}
                  <small>{count ? count === g.alerts.length ? 'On' : count + '/' + g.alerts.length : 'Off'}</small>
                </button>
              );
            })}
          </nav>
          <section className="message-editor sect" key={selected.id}>
            <div className="sect-head">
              <div><h2>{selected.title}</h2>{selected.desc && <p>{selected.desc}</p>}</div>
              <Switch label={selected.title + ' in chat'} on={selected.alerts.some(a => chat.value!.alerts[a.id]?.enabled)}
                disabled={!ch.can.edit} onChange={v => setGroup(selected, v)} />
            </div>
            <Gate on={ch.can.edit} className="stack">
              <ChatGroupEditor group={selected} chat={chat.value} onChat={s => chat.set(s)} />
            </Gate>
          </section>
        </div>
      )}
      {view && (
        <p className="sect-foot">
          Sent by {view.sender.kind === 'moomu' ? 'MoomuBot' : 'your own account'}. What shows on stream is on <Link href="/app/alerts">Alerts</Link>.
        </p>
      )}
    </div>
  );
}

function rank(id: string) {
  const i = FIRST.indexOf(id);
  return i === -1 ? FIRST.length : i;
}
/** One group's messages, each with its switch and variables. */
function ChatGroupEditor({ group, chat, onChat }: {
  group: ChatAlertGroup; chat: ChatAlertSettings; onChat(s: ChatAlertSettings | ((s: ChatAlertSettings) => ChatAlertSettings)): void;
}) {
  const setAlert = (id: string, patch: Partial<{ enabled: boolean; message: string }>) =>
    onChat((s) => ({ ...s, alerts: { ...s.alerts, [id]: { ...s.alerts[id], ...patch } } }));
  const setNum = (patch: Partial<ChatAlertSettings>) => onChat((s) => ({ ...s, ...patch }));
  return (
    <>
      {group.alerts.map((a) => <ChatMessage key={a.id} info={a} alert={chat.alerts[a.id]} many={group.alerts.length > 1} onChange={(p) => setAlert(a.id, p)} />)}
      {group.id === 'raids' && <NumRow label="Fewest raiders" value={chat.raidMin} max={1_000_000} onChange={(n) => setNum({ raidMin: n })} />}
      {group.id === 'bits' && <NumRow label="Fewest bits" value={chat.bitsMin} max={1_000_000} onChange={(n) => setNum({ bitsMin: n })} />}
      {group.id === 'streaks' && <NumRow label="Fewest streams in a row" value={chat.watchStreakMin} max={10_000} onChange={(n) => setNum({ watchStreakMin: n })} />}
      {group.id === 'charity' && (
        <div className="grp">
          <div className="gr">
            <div className="gr-main"><label className="t1" htmlFor="charity-min">Smallest donation</label><div className="t2">In US dollars</div></div>
            <div className="gr-ctl"><AmountField id="charity-min" value={chat.charityMin} money="USD" onChange={(n) => setNum({ charityMin: n })} /></div>
          </div>
        </div>
      )}
      {group.id === 'ads' && (
        <div className="grp">
          <div className="gr">
            <div className="gr-main"><div className="t1">Automated ad breaks</div><div className="t2">Also announce the ads Twitch runs on your schedule</div></div>
            <div className="gr-ctl"><Switch label="Automated ad breaks" on={chat.adAutomatic} onChange={(v) => setNum({ adAutomatic: v })} /></div>
          </div>
        </div>
      )}
    </>
  );
}

const MAX_CHAT = 500;
/** What stops a message from saving, the same checks the server makes. */
function problemOf(info: ChatAlertInfo, message: string): string | null {
  const text = message.trim();
  if (!text) return 'Write a message, or press Default for Moomu’s.';
  if ([...text].length > MAX_CHAT) return `The most is ${MAX_CHAT} characters.`;
  const unknown = [...text.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1].trim()).find((v) => !info.variables.includes(v));
  if (unknown !== undefined) {
    const can = info.variables.length ? `It can use ${info.variables.map((v) => `\${${v}}`).join(', ')}.` : 'It has no variables.';
    return `\${${unknown}} isn’t a variable here. ${can}`;
  }
  return null;
}
function ChatMessage({ info, alert, many, onChange }: {
  info: ChatAlertInfo; alert?: { enabled: boolean; message: string }; many: boolean; onChange(p: Partial<{ enabled: boolean; message: string }>): void;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  if (!alert) return null;
  const id = 'chat-msg-' + info.id;
  const example = alert.message.replace(/\$\{([^}]*)\}/g, (_, variable: string) => {
    const samples: Record<string, string> = { user: 'Cedar', target: 'Rowan', count: '3', amount: '100', months: '6', viewers: '42', bits: '100', tier: '1' };
    return samples[variable.trim()] ?? '[' + variable.trim() + ']';
  });
  const used = [...alert.message].length;
  const problem = problemOf(info, alert.message);
  const insert = (v: string) => {
    const el = box.current;
    const text = `\${${v}}`;
    if (!el) return onChange({ message: alert.message + text });
    const start = el.selectionStart ?? alert.message.length;
    const end = el.selectionEnd ?? start;
    onChange({ message: alert.message.slice(0, start) + text + alert.message.slice(end) });
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + text.length, start + text.length); });
  };
  return (
    <div className="grp chat-msg">
      <div className="gr">
        <div className="gr-main"><label className="t1" htmlFor={id}>{many ? info.label : 'Message'}</label></div>
        <div className="gr-ctl">
          {alert.message !== info.default && <button className="btn sm ghost" type="button" onClick={() => onChange({ message: info.default })}><Icon id="undo" />Default</button>}
          {many && <Switch label={`${info.label} in chat`} on={alert.enabled} onChange={(v) => onChange({ enabled: v })} />}
        </div>
      </div>
      <div className="chat-msg-body">
        <textarea id={id} ref={box} className="input" rows={2} maxLength={MAX_CHAT} value={alert.message}
          aria-invalid={problem ? true : undefined} aria-describedby={problem ? id + '-error' : undefined}
          onChange={(e) => onChange({ message: e.target.value.replace(/[\r\n]+/g, ' ') })} />
        <div className="chat-msg-foot">
          <span className="vars" aria-label="Insert a variable">
            {info.variables.map((v) => <button key={v} type="button" className="var" onClick={() => insert(v)}>{`\${${v}}`}</button>)}
          </span>
          <span className={'faint mono count' + (used > MAX_CHAT ? ' over' : '')}>{used}/{MAX_CHAT}</span>
        </div>
        {!problem && <div className="chat-example"><small>Chat preview</small><p>{example}</p></div>}
        {problem && <span className="form-error" id={id + '-error'} role="alert">{problem} Changes save once it’s fixed.</span>}
      </div>
    </div>
  );
}

function NumRow({ label, value, max, onChange }: { label: string; value: number; max: number; onChange(n: number): void }) {
  const id = 'num-' + label.replace(/\W+/g, '-').toLowerCase();
  return (
    <div className="grp">
      <div className="gr">
        <div className="gr-main"><label className="t1" htmlFor={id}>{label}</label></div>
        <div className="gr-ctl"><AmountField id={id} value={value} max={max} onChange={onChange} /></div>
      </div>
    </div>
  );
}

