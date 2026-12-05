// Chat announcements: what MoomuBot says in chat when something happens.
// One row per moment with its switch; open a row to edit its messages. The
// rules match crates/moomu-core/src/chat_alerts.rs, which checks them again.
// What plays on stream is the Alerts page.

import { useEffect, useRef, useState } from 'react';
import { api, type ChatAlertGroup, type ChatAlertInfo, type ChatAlertSettings, type ChatAlertsView } from './api';
import { AmountField } from './alertEditor';
import { useChannel } from './channel';
import { PageHead } from './pages';
import { Link } from './router';
import { EventBox, Gate, Icon, SaveState, Skel, Switch, useAutosave } from './ui';

const ICONS: Record<string, [string, string]> = {
  follows: ['ev-follow', 'pf-twitch'], subs: ['ev-sub', 'pf-twitch'], resubs: ['ev-sub', 'pf-twitch'], gifts: ['ev-gift', 'pf-twitch'],
  mass: ['ev-gift', 'pf-twitch'], bits: ['ev-bits', 'pf-twitch'], raids: ['ev-raid', 'pf-twitch'],
  hype: ['ev-hype', 'pf-twitch'], stream: ['ev-stream-live', 'pf-twitch'], predictions: ['ev-prediction', 'pf-twitch'], polls: ['ev-poll', 'pf-twitch'],
  charity: ['ev-charity', 'pf-twitch'], ads: ['ev-ad', 'pf-twitch'], streaks: ['trophy', 'pf-twitch'],
};
const iconOf = (id: string): [string, string] => ICONS[id] ?? ['message', 'neutral'];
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
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    setFailed(false);
    api.chatAlerts(ch.key).then((v) => { setView(v); chat.reset(v.settings); }).catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key]);

  // A link to one moment (?open=raids) opens it.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('open');
    if (id && view?.groups.some((g) => g.id === id)) setOpen(id);
  }, [view]);

  const groups = [...(view?.groups ?? [])].sort((a, b) => rank(a.id) - rank(b.id));
  const setGroup = (g: ChatAlertGroup, on: boolean) => chat.set((s) => {
    const alerts = { ...s.alerts };
    for (const a of g.alerts) if (alerts[a.id]) alerts[a.id] = { ...alerts[a.id], enabled: on };
    return { ...s, alerts };
  }, true);
  const wantsGrant = !!view && !!chat.value && view.permission !== 'ok' &&
    groups.some((g) => view.needsGrant.includes(g.id) && g.alerts.some((a) => chat.value!.alerts[a.id]?.enabled));

  return (
    <div className="page announce-page">
      <PageHead title="Chat announcements" desc="What MoomuBot says in chat when someone follows, subs, raids and more. Everything saves as you type.">
        <SaveState saving={chat.saving} savedAt={chat.savedAt} canUndo={chat.canUndo} onUndo={chat.undo} />
      </PageHead>

      {failed && !view && <div className="notice danger" role="alert">Could not load your chat announcements. Refresh to try again.</div>}
      {wantsGrant && (
        <div className="notice">
          <span>
            {!ch.can.own
              ? `Some announcements need ${ch.name} to allow them on this page.`
              : view!.permission === 'expired'
                ? 'Twitch no longer accepts Moomu’s permission to see charity, ad breaks, hype trains, predictions and polls. Allow it again so those announcements keep working.'
                : 'Charity, ad break, hype train, prediction and poll announcements need your permission on Twitch first.'}
          </span>
          {ch.can.own && <a className="btn primary sm" href={ALLOW_URL}><Icon id="twitch" />Allow on Twitch</a>}
        </div>
      )}

      <div className="grp ev-acc">
        {!view || !chat.value
          ? Array.from({ length: 9 }, (_, i) => (
            <div className="gr ev-item-head" key={i}><Skel w={40} h={40} /><span className="ev-name"><Skel w={140} h={14} /></span><Skel w={40} h={22} round /></div>
          ))
          : groups.map((g) => {
            const on = g.alerts.filter((a) => chat.value!.alerts[a.id]?.enabled).length;
            const isOpen = open === g.id;
            const body = 'announce-' + g.id;
            const [icon, hue] = iconOf(g.id);
            return (
              <div className={'ev-item' + (isOpen ? ' open' : '')} key={g.id}>
                <div className="gr ev-item-head">
                  <EventBox icon={icon} hue={hue} />
                  <button className="ev-name ev-open" type="button" aria-expanded={isOpen} aria-controls={body} onClick={() => setOpen(isOpen ? null : g.id)}>
                    <span className="ev-text">
                      <span className="t1">{g.title}</span>
                      <span className="t2">{on ? (g.alerts.length > 1 ? `${on} of ${g.alerts.length} on` : 'On') : 'Off'}{g.desc ? `, ${lower(g.desc)}` : ''}</span>
                    </span>
                    <Icon id="chevron-down" />
                  </button>
                  <Switch label={`${g.title} in chat`} on={on > 0} disabled={!ch.can.edit} onChange={(v) => setGroup(g, v)} />
                </div>
                {isOpen && (
                  <div className="ev-body" id={body}>
                    <Gate on={ch.can.edit} className="stack">
                      <ChatGroupEditor group={g} chat={chat.value!} onChat={(s) => chat.set(s)} />
                    </Gate>
                  </div>
                )}
              </div>
            );
          })}
      </div>
      {view && (
        <p className="sect-foot">
          Sent by {view.sender.kind === 'sylva' ? 'MoomuBot' : 'your own account'}. What shows on stream is on <Link href="/app/overlays?o=alerts">Overlays</Link>.
        </p>
      )}
    </div>
  );
}

function rank(id: string) {
  const i = FIRST.indexOf(id);
  return i === -1 ? FIRST.length : i;
}
function lower(s: string) {
  return s.charAt(0).toLowerCase() + s.slice(1);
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
          <Switch label={`${info.label} in chat`} on={alert.enabled} onChange={(v) => onChange({ enabled: v })} />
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

