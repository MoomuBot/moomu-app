// The Moderation page: pick how strict chat should be, tune each filter,
// and read what Moomu did. Saves as you go. The rules match
// crates/moomu-core/src/moderation.rs, which checks every save again.

import { TaskPanel, TaskViews } from './TaskViews';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import {
  api, type ModAction, type ModEntry, type ModFilter, type ModPreset, type ModRule, type ModRules, type ModSettings,
  type ModTrust, type ModTry, type ModTuning, type ModView, type UserLevel,
} from './api';
import { useChannel } from './channel';
import { Card, PageHead } from './pages';
import { errorText, Gate, Icon, SaveState, Skel, SkelRows, Switch, useAutosave, useToast } from './ui';
import { Select } from './dropdown';

const PRESETS: { id: ModPreset; label: string; what: string }[] = [
  { id: 'off', label: 'Off', what: 'Moomu leaves your chat alone. Twitch AutoMod and your moderators still work as usual.' },
  { id: 'relaxed', label: 'Relaxed', what: 'Only links, banned words and glitched text. Subscribers are trusted.' },
  { id: 'standard', label: 'Standard', what: 'Catches the usual spam: links, shouting, symbol walls, emote floods and very long messages.' },
  { id: 'strict', label: 'Strict', what: 'Tighter limits, and a short timeout from the first message that breaks a rule.' },
  { id: 'custom', label: 'Custom', what: 'Your own mix. Change any rule below to start from the preset you had.' },
];

export const RULE_NAMES: Record<ModRule, string> = {
  words: 'Banned words',
  links: 'Links',
  zalgo: 'Glitched text',
  length: 'Long messages',
  repeats: 'Repeated characters',
  caps: 'Capital letters',
  symbols: 'Symbols',
  emotes: 'Emotes',
  nuke: 'Nuke',
};

const STEP_CHOICES = [0, 10, 60, 300, 600, 1800, 3600, 86400];
const EXEMPT: { id: ModTrust; label: string; short: string }[] = [
  { id: 'regular', label: 'Regulars, subscribers, VIPs and moderators', short: 'regulars and up' },
  { id: 'subscriber', label: 'Subscribers, VIPs and moderators', short: 'subscribers and up' },
  { id: 'vip', label: 'VIPs and moderators', short: 'VIPs and up' },
  { id: 'moderator', label: 'Moderators only', short: 'moderators only' },
];
const MAX_REGULARS = 100000;

/** A filter's action as one select value: ladder, remove, ban or t600. */
type ActionKey = 'ladder' | 'remove' | 'ban' | `t${number}`;
const actionKey = (a: ModAction): ActionKey => (a.kind === 'timeout' ? `t${a.seconds}` : a.kind);
const actionOf = (k: ActionKey): ModAction => (k.startsWith('t') ? { kind: 'timeout', seconds: Number(k.slice(1)) } : { kind: k as 'ladder' | 'remove' | 'ban' });

/** "Remove the message only", "Time out for 10 minutes", "Ban". */
function actionText(a: ModAction): string {
  if (a.kind === 'ladder') return 'Follow the timeouts';
  if (a.kind === 'remove') return 'Remove the message only';
  if (a.kind === 'ban') return 'Ban';
  return `Time out for ${lasting(a.seconds)}`;
}

const plain = (t: ModTuning | undefined) => !t || (!t.skip && t.action.kind === 'ladder');

function parts(s: number): [number, string] {
  return s % 86400 === 0 ? [s / 86400, 'day'] : s % 3600 === 0 ? [s / 3600, 'hour'] : s % 60 === 0 ? [s / 60, 'minute'] : [s, 'second'];
}

/** "Remove the message", "5 minute timeout". */
export function timeoutText(s: number): string {
  if (s === 0) return 'Remove the message';
  const [n, unit] = parts(s);
  return `${n} ${unit} timeout`;
}

/** "5 minutes", "1 hour". */
function lasting(s: number): string {
  const [n, unit] = parts(s);
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

const ALLOW_URL = '/auth/twitch/start?scopes=moderation&next=/app/moderation';
const MAX_WORDS = 200;
const MAX_WORD_LEN = 50;
const MAX_SITES = 50;

/** A banned word as Moomu stores it: trimmed, lower case, single spaces. */
function cleanWord(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

/** The site name from whatever was typed: no https://, www., path or port. */
function cleanSite(raw: string): string {
  let h = raw.trim().toLowerCase().replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  h = h.split(/[/?#]/)[0].replace(/:\d+$/, '').replace(/^www\./, '').replace(/\.$/, '');
  return h;
}

export function ModerationPage() {
  const ch = useChannel();
  const [view, setView] = useState<ModView | null>(null);
  const [failed, setFailed] = useState(false);
  const mod = useAutosave<ModSettings>((v) => api.saveModeration(ch.key, v).then((r) => { setView(r); return r.settings; }));

  useEffect(() => {
    setFailed(false);
    api.moderation(ch.key).then((v) => {
      setView(v);
      mod.reset(v.settings);
    }).catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch.key]);

  const draft = mod.value;
  const presetInfo = (p: ModPreset) => view?.presets.find(([id]) => id === p)?.[1];
  const pick = (p: ModPreset) => {
    if (!draft) return;
    const info = presetInfo(p);
    mod.set(info ? { ...draft, preset: p, ...info } : { ...draft, preset: p }, true);
  };
  // Changing any rule by hand makes it Custom.
  const tune = (patch: Partial<ModSettings>, now = true) => draft && mod.set({ ...draft, ...patch, preset: 'custom' }, now);
  const rule = <K extends keyof ModRules>(k: K, v: ModRules[K]) => draft && tune({ rules: { ...draft.rules, [k]: v } });
  // A filter's own skip or action. Going back to the channel's drops it.
  const tuneFilter = (f: ModFilter, patch: Partial<ModTuning>) => {
    if (!draft) return;
    const next: ModTuning = { action: { kind: 'ladder' }, ...draft.tuning[f], ...patch };
    const tuning = { ...draft.tuning };
    if (plain(next)) delete tuning[f]; else tuning[f] = next;
    tune({ tuning });
  };
  const [open, setOpen] = useState<ModFilter | null>(null);
  const tuneProps = (f: ModFilter) => draft && {
    filter: f, tuning: draft.tuning[f], exempt: draft.exempt, open: open === f,
    onOpen: (v: boolean) => setOpen(v ? f : null), onTune: (patch: Partial<ModTuning>) => tuneFilter(f, patch),
  };
  // Each word or site saves the moment it is added or removed.
  const setWords = (words: string[]) => draft && mod.set({ ...draft, words }, true);
  const setSites = (allowedLinks: string[]) => draft && mod.set({ ...draft, allowedLinks }, true);

  const off = draft?.preset === 'off';
  const what = PRESETS.find((p) => p.id === draft?.preset)?.what;
  const steps = ['First time', 'Second time', 'Third time and after'] as const;

  return (
    <div className="page moderation-page">
      <PageHead title="Moderation" desc="Filter messages and set timeouts for repeat violations.">
        <SaveState saving={mod.saving} savedAt={mod.savedAt} canUndo={mod.canUndo} onUndo={mod.undo} />
      </PageHead>
      {failed && !view && <div className="notice danger" role="alert">Could not load moderation. Refresh to try again.</div>}
      {view?.permission === 'notMod' && (
        <div className="notice">
          <span>
            Moomu moderates as <b>MoomuBot</b>, so deletes, timeouts and bans never show as {ch.can.own ? 'you' : ch.name}.
            Make it a moderator first: type <code>/mod {view.botLogin}</code> in {ch.can.own ? 'your' : `${ch.name}'s`} chat.
          </span>
        </div>
      )}
      {view?.permission === 'botMissing' && (view.operator && ch.can.own ? (
        <div className="notice">
          <span>
            Your rules are paused because MoomuBot has not given Moomu permission to moderate yet.
            Sign in to Twitch as <b>{view.botLogin}</b> (a private window is easiest), then open Set up MoomuBot and choose Authorize.
          </span>
          <a className="btn primary sm" href="/auth/twitch/bot" target="_blank" rel="noopener"><Icon id="twitch" />Set up MoomuBot</a>
        </div>
      ) : (
        <div className="notice"><span>Rules are paused until MoomuBot is connected. You can still test messages here.</span></div>
      ))}
      {view?.permission === 'missing' && (
        <div className="notice">
          <span>
            {!ch.can.own
              ? `Moomu cannot moderate ${ch.name}'s chat until ${ch.name} allows it on this page.`
              : 'Moomu needs your permission to remove messages and time out chatters in your chat.'}
          </span>
          {ch.can.own && <a className="btn primary sm" href={ALLOW_URL}><Icon id="twitch" />Allow moderation</a>}
        </div>
      )}

      <TaskViews label="Moderation">
        <TaskPanel id="rules" label="Rules and testing">
          <div className="mod-cols">
            <div className="stack">
              <Gate on={ch.can.edit} className="stack">
                <section className="sect" aria-labelledby="mod-filters">
                  <div className="sect-head">
                    <div><h2 id="mod-filters">Filters</h2>{what && <p>{what}</p>}</div>
                    <div className="page-actions">
                      {draft ? <Select<ModPreset> label="Filter preset" className="sm" options={PRESETS.map(({ id, label }) => ({ value: id, label }))} value={draft.preset} onChange={pick} /> : <Skel w={300} h={32} round />}
                    </div>
                  </div>
                  {!draft ? <div className="grp"><SkelRows n={7} tile={false} /></div> : (
                    <fieldset className="grp mod-rules" disabled={off}>
                      <legend className="sr-only">Filters</legend>
                      <RuleRow name="Links" desc="Any website that is not on your allowed list" on={draft.rules.links} onToggle={(v) => rule('links', v)} {...tuneProps('links')!} />
                      <RuleRow name="All caps" on={draft.rules.caps.on} onToggle={(v) => rule('caps', { ...draft.rules.caps, on: v })} {...tuneProps('caps')!}>
                        <NumberField label="Percent capitals" value={draft.rules.caps.percent} min={10} max={100} onChange={(n) => rule('caps', { ...draft.rules.caps, percent: n })} />
                        <span>% or more, from</span>
                        <NumberField label="Letters" value={draft.rules.caps.min} min={1} max={500} onChange={(n) => rule('caps', { ...draft.rules.caps, min: n })} />
                        <span>letters</span>
                      </RuleRow>
                      <RuleRow name="Symbols" on={draft.rules.symbols.on} onToggle={(v) => rule('symbols', { ...draft.rules.symbols, on: v })} {...tuneProps('symbols')!}>
                        <NumberField label="Percent symbols" value={draft.rules.symbols.percent} min={10} max={100} onChange={(n) => rule('symbols', { ...draft.rules.symbols, percent: n })} />
                        <span>% or more, from</span>
                        <NumberField label="Characters" value={draft.rules.symbols.min} min={1} max={500} onChange={(n) => rule('symbols', { ...draft.rules.symbols, min: n })} />
                        <span>characters</span>
                      </RuleRow>
                      <RuleRow name="Emote spam" on={draft.rules.emotes.on} onToggle={(v) => rule('emotes', { ...draft.rules.emotes, on: v })} {...tuneProps('emotes')!}>
                        <span>More than</span>
                        <NumberField label="Most emotes" value={draft.rules.emotes.max} min={1} max={100} onChange={(n) => rule('emotes', { ...draft.rules.emotes, max: n })} />
                        <span>emotes</span>
                      </RuleRow>
                      <RuleRow name="Long messages" on={draft.rules.length.on} onToggle={(v) => rule('length', { ...draft.rules.length, on: v })} {...tuneProps('length')!}>
                        <span>More than</span>
                        <NumberField label="Most characters" value={draft.rules.length.max} min={20} max={500} onChange={(n) => rule('length', { ...draft.rules.length, max: n })} />
                        <span>characters</span>
                      </RuleRow>
                      <RuleRow name="Repeated characters" on={draft.rules.repeats.on} onToggle={(v) => rule('repeats', { ...draft.rules.repeats, on: v })} {...tuneProps('repeats')!}>
                        <span>More than</span>
                        <NumberField label="Most in a row" value={draft.rules.repeats.max} min={3} max={100} onChange={(n) => rule('repeats', { ...draft.rules.repeats, max: n })} />
                        <span>of one character in a row</span>
                      </RuleRow>
                      <RuleRow name="Glitched text" desc="Letters with stacked marks, often used to cover up chat" on={draft.rules.zalgo} onToggle={(v) => rule('zalgo', v)} {...tuneProps('zalgo')!} />
                    </fieldset>
                  )}
                </section>

                <section className="sect" aria-labelledby="mod-steps">
                  <div className="sect-head"><div><h2 id="mod-steps">Timeouts</h2></div></div>
                  {!draft ? <div className="grp"><SkelRows n={4} tile={false} /></div> : (
                    <fieldset className="grp" disabled={off}>
                      <legend className="sr-only">Timeouts</legend>
                      {steps.map((label, i) => (
                        <div className="gr" key={label}>
                          <div className="gr-main"><label className="t1" htmlFor={`mod-step-${i}`}>{label}</label></div>
                          <div className="gr-ctl">
                            <Select<number> id={`mod-step-${i}`} className="sm" value={draft.steps[i]}
                              onChange={(v) => { const next = [...draft.steps] as ModSettings['steps']; next[i] = v; tune({ steps: next }); }}
                              options={(STEP_CHOICES.includes(draft.steps[i]) ? STEP_CHOICES : [...STEP_CHOICES, draft.steps[i]].sort((a, b) => a - b)).map((x) => ({ value: x, label: timeoutText(x) }))} />
                          </div>
                        </div>
                      ))}
                      <div className="gr">
                        <div className="gr-main"><label className="t1" htmlFor="mod-exempt">Never moderated</label><div className="t2">You and your moderators never are</div></div>
                        <div className="gr-ctl">
                          <Select<ModTrust> id="mod-exempt" className="sm" value={draft.exempt} onChange={(v) => tune({ exempt: v })}
                            options={EXEMPT.map((x) => ({ value: x.id, label: x.label }))} />
                        </div>
                      </div>
                      <div className="gr">
                        <div className="gr-main">
                          <div className="t1">Regulars</div>
                          <div className="t2">Chatters without a badge count as regulars once Moomu has seen this many of their messages</div>
                        </div>
                        <div className="gr-ctl">
                          <NumberField label="Messages to be a regular" value={draft.regulars} min={1} max={MAX_REGULARS} onChange={(n) => mod.set({ ...draft, regulars: n }, true)} />
                        </div>
                      </div>
                      <div className="gr">
                        <div className="gr-main"><div className="t1">Say why in chat</div><div className="t2">Such as &ldquo;@Maple, links are not allowed here (message removed)&rdquo;</div></div>
                        <div className="gr-ctl"><Switch label="Say why in chat" on={draft.notice} onChange={(v) => mod.set({ ...draft, notice: v }, true)} /></div>
                      </div>
                    </fieldset>
                  )}
                  <p className="sect-foot">Strikes are forgotten after an hour without one. Adjust on a filter sets who it skips and what it does.</p>
                </section>

                <section className="sect" aria-labelledby="mod-lists">
                  <div className="sect-head"><div><h2 id="mod-lists">Words and sites</h2><p>Banned words apply whatever the filters, and match whole words, ignoring capitals.</p></div></div>
                  <fieldset className="grp mod-lists" disabled={!draft || off}>
                    <legend className="sr-only">Words and sites</legend>
                    <TagList
                      id="mod-words"
                      label="Banned words and phrases"
                      placeholder={draft?.words.length ? 'Add another' : 'A word or a whole phrase'}
                      items={draft?.words ?? []}
                      max={MAX_WORDS}
                      hint={`${draft?.words.length ?? 0} / ${MAX_WORDS}`}
                      clean={(raw) => {
                        const w = cleanWord(raw);
                        return w.length > MAX_WORD_LEN ? { error: `Banned words can be up to ${MAX_WORD_LEN} characters.` } : { value: w };
                      }}
                      onChange={setWords}
                    />
                    {draft && <TuneLine {...tuneProps('words')!} name="Banned words" />}
                    <TagList
                      id="mod-sites"
                      label="Allowed sites"
                      placeholder={draft?.allowedLinks.length ? 'Add another' : 'Such as clips.twitch.tv'}
                      items={draft?.allowedLinks ?? []}
                      max={MAX_SITES}
                      hint="Their subdomains count too"
                      mono
                      clean={(raw) => {
                        const h = cleanSite(raw);
                        return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? { value: h } : { error: 'Use a site name, such as clips.twitch.tv.' };
                      }}
                      onChange={setSites}
                    />
                  </fieldset>
                  <p className="sect-foot">Press Enter to add one. Each change saves right away.</p>
                </section>
              </Gate>
            </div>
            <div className="stack">
              <TryBox draft={draft} />
            </div>
          </div>
        </TaskPanel>
        <TaskPanel id="history" label="Action log">
          <ActionLog permission={view?.permission ?? 'ok'} />
        </TaskPanel>
      </TaskViews>
    </div>
  );
}

interface TuneProps {
  filter: ModFilter; tuning?: ModTuning; exempt: ModTrust; open: boolean;
  onOpen(v: boolean): void; onTune(patch: Partial<ModTuning>): void;
}

/** "Skips regulars and up · Time out for 10 minutes", or nothing when the filter follows the channel. */
function tuneSummary(t: ModTuning | undefined): string {
  if (plain(t)) return '';
  const parts: string[] = [];
  if (t!.skip) parts.push(t!.skip === 'moderator' ? 'Checks everyone but moderators' : `Skips ${EXEMPT.find((x) => x.id === t!.skip)?.short}`);
  if (t!.action.kind !== 'ladder') parts.push(actionText(t!.action));
  return parts.join(' · ');
}

function RuleRow({ name, desc, on, onToggle, children, ...tune }: TuneProps & {
  name: string; desc?: string; on: boolean; onToggle(v: boolean): void; children?: ReactNode;
}) {
  const summary = tuneSummary(tune.tuning);
  return (
    <div className={'mod-rule' + (on ? '' : ' off') + (tune.open ? ' open' : '')}>
      <div className="gr">
        <div className="gr-main">
          <div className="t1">{name}</div>
          {desc ? <div className="t2">{desc}</div> : <div className="mod-limits">{children}</div>}
          {summary && !tune.open && <div className="mod-tuned">{summary}</div>}
        </div>
        <div className="gr-ctl">
          <button className="btn sm ghost" type="button" aria-expanded={tune.open} aria-controls={`mod-tune-${tune.filter}`}
            onClick={() => tune.onOpen(!tune.open)}>{tune.open ? 'Done' : 'Adjust'}</button>
          <Switch label={name} on={on} onChange={onToggle} />
        </div>
      </div>
      {tune.open && <TuneFields {...tune} />}
    </div>
  );
}

/** A filter's own skip and action, without a switch (banned words). */
function TuneLine(props: TuneProps & { name: string }) {
  const summary = tuneSummary(props.tuning);
  return (
    <div className={'mod-rule' + (props.open ? ' open' : '')}>
      <div className="gr">
        <div className="gr-main">
          <div className="t1">Who and what happens</div>
          <div className="t2">{summary || 'Same as the other filters'}</div>
        </div>
        <div className="gr-ctl">
          <button className="btn sm ghost" type="button" aria-expanded={props.open} aria-controls={`mod-tune-${props.filter}`}
            onClick={() => props.onOpen(!props.open)}>{props.open ? 'Done' : 'Adjust'}</button>
        </div>
      </div>
      {props.open && <TuneFields {...props} />}
    </div>
  );
}

function TuneFields({ filter, tuning, exempt, onTune }: TuneProps) {
  const action = tuning?.action ?? { kind: 'ladder' as const };
  const channel = EXEMPT.find((x) => x.id === exempt)?.label ?? '';
  const timeouts = STEP_CHOICES.filter((x) => x > 0);
  if (action.kind === 'timeout' && !timeouts.includes(action.seconds)) timeouts.push(action.seconds);
  timeouts.sort((a, b) => a - b);
  return (
    <div className="mod-tune" id={`mod-tune-${filter}`}>
      <label className="field" htmlFor={`mod-skip-${filter}`}>
        Never checks
        <Select<ModTrust | ''> id={`mod-skip-${filter}`} value={tuning?.skip ?? ''}
          onChange={(v) => onTune({ skip: v || null })}
          options={[{ value: '' as const, label: `Same as the rest: ${channel}` }, ...EXEMPT.map((x) => ({ value: x.id, label: x.label }))]} />
      </label>
      <label className="field" htmlFor={`mod-act-${filter}`}>
        What happens
        <Select<ActionKey> id={`mod-act-${filter}`} value={actionKey(action)} onChange={(v) => onTune({ action: actionOf(v) })}
          options={[
            { value: 'ladder', label: 'Follow the timeouts' },
            { value: 'remove', label: 'Remove the message only' },
            ...timeouts.map((x) => ({ value: `t${x}` as ActionKey, label: `Time out for ${lasting(x)}` })),
            { value: 'ban', label: 'Ban' },
          ]} />
      </label>
      <p className="field-hint">
        {action.kind === 'ladder' && 'Removes the message, then times out chatters who keep going.'}
        {action.kind === 'remove' && 'Never times anyone out, and does not count towards the timeouts.'}
        {action.kind === 'timeout' && 'From the first message. It counts towards the timeouts of the other filters.'}
        {action.kind === 'ban' && 'From the first message. You can unban from Recent actions.'}
      </p>
    </div>
  );
}

const TRY_AS: { id: string; label: string; level: UserLevel; regular: boolean; who: string }[] = [
  { id: 'new', label: 'A new chatter', level: 'everyone', regular: false, who: 'new chatters' },
  { id: 'regular', label: 'A regular', level: 'everyone', regular: true, who: 'regulars' },
  { id: 'subscriber', label: 'A subscriber', level: 'subscriber', regular: false, who: 'subscribers' },
  { id: 'vip', label: 'A VIP', level: 'vip', regular: false, who: 'VIPs' },
];

/** What the rules on screen, saved or not, would do to a message. */
function TryBox({ draft }: { draft: ModSettings | null }) {
  const ch = useChannel();
  const [text, setText] = useState('');
  const [as, setAs] = useState('new');
  const [result, setResult] = useState<{ r: ModTry; who: string } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { setResult(null); }, [draft, as]);

  const run = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft || !text.trim()) return;
    const who = TRY_AS.find((x) => x.id === as) ?? TRY_AS[0];
    try {
      setError('');
      setResult({ r: await api.tryModeration(ch.key, text, who.level, who.regular, draft), who: who.who });
    } catch (x) {
      setError(errorText(x));
    }
  };

  let answer: ReactNode = null;
  if (result && draft) {
    const { r, who } = result;
    const ladder = r.steps.map((x, i) => (i === 0 ? timeoutText(x) : timeoutText(x).toLowerCase())).join(', then ');
    if (draft.preset === 'off') answer = 'Moderation is off, so nothing happens.';
    else if (r.skipped && r.rule) answer = <>{RULE_NAMES[r.rule]} would catch this, but that filter skips {who}.</>;
    else if (r.skipped) answer = <>Moomu never moderates {who} with these settings.</>;
    else if (r.rule) answer = <><b>{RULE_NAMES[r.rule]}</b> catches this. {r.action ? actionText(r.action) + '.' : ladder + '.'}</>;
    else answer = 'Nothing catches this.';
  }

  return (
    <Card id="mod-try" title="Try a message" desc="Uses the settings on this page, saved or not.">
      <form className="card-body mod-try" onSubmit={(e) => void run(e)}>
        <label className="sr-only" htmlFor="mod-try-text">Message</label>
        <input id="mod-try-text" className="input" placeholder="Type a chat message" value={text} maxLength={500}
          autoComplete="off" spellCheck={false} onChange={(e) => { setText(e.target.value); setResult(null); }} />
        <div className="mod-try-row">
          <Select<string> id="mod-try-as" className="sm" value={as} onChange={setAs}
            options={TRY_AS.map((x) => ({ value: x.id, label: x.label }))} />
          <button className="btn sm" type="submit" disabled={!draft || !text.trim()}>Try</button>
        </div>
        {(answer || error) && <p className={'mod-answer' + (error ? ' bad-text' : '')} role="status">{error || answer}</p>}
      </form>
    </Card>
  );
}

export function NumberField({ label, value, min, max, onChange }: {
  label: string; value: number; min: number; max: number; onChange(n: number): void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Math.round(Number(text));
    const v = Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : value;
    setText(String(v));
    if (v !== value) onChange(v);
  };
  return (
    <input
      className="input num-input"
      type="number"
      inputMode="numeric"
      aria-label={label}
      min={min}
      max={max}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
    />
  );
}

function when(at: number): string {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  const d = new Date(at);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function ActionLog({ permission }: { permission: ModView['permission'] }) {
  const ch = useChannel();
  const toast = useToast();
  const [entries, setEntries] = useState<ModEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [, tick] = useState(0);
  const loaded = useRef(false);

  const load = useCallback(async () => {
    try {
      const { entries: fresh } = await api.modLog(ch.key);
      if (!loaded.current) setMore(fresh.length === 50);
      loaded.current = true;
      // Keep older pages that were shown below the newest one.
      const oldest = fresh.at(-1)?.id ?? Infinity;
      setEntries((old) => [...fresh, ...(old ?? []).filter((e) => e.id < oldest)]);
    } catch {
      setEntries((old) => old ?? []);
    }
  }, [ch.key]);

  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) { void load(); tick((n) => n + 1); } }, 15_000);
    return () => clearInterval(t);
  }, [load]);

  const older = async () => {
    if (!entries?.length) return;
    try {
      const { entries: page } = await api.modLog(ch.key, entries[entries.length - 1].id);
      setEntries([...entries, ...page]);
      setMore(page.length === 50);
    } catch (x) {
      toast(errorText(x), true);
    }
  };

  const lift = async (e: ModEntry) => {
    try {
      const done = await api.undoModAction(ch.key, e.id);
      setEntries((list) => list?.map((x) => (x.id === e.id ? done : x)) ?? null);
      toast(`${e.user} can chat again`);
    } catch (x) {
      toast(errorText(x), true);
    }
  };

  const now = Date.now();
  return (
    <Card
      id="mod-log"
      title="Recent actions"
      action={<button className="btn sm ghost" type="button" onClick={() => void load()}><Icon id="refresh" />Refresh</button>}
    >
      {entries === null && <SkelRows n={4} tile={false} />}
      {entries?.length === 0 && (
        <p className="empty">
          <Icon id="shield" />
          {permission === 'ok' ? 'Nothing yet. When a message breaks a rule, it shows here.' : 'Nothing yet. Allow moderation and turn on a preset, and actions show here.'}
        </p>
      )}
      {!!entries?.length && (
        <ul className="types mod-log">
          {entries.map((e) => {
            const active = e.result === 'done' && !e.undoneAt && (e.action === 'ban' || (e.action === 'timeout' && e.at + e.seconds * 1000 > now));
            return (
              <li key={e.id} className="type">
                <div className="type-row">
                  <div className="type-main">
                    <b>{e.user}<span className="mod-tag">{RULE_NAMES[e.rule]}</span></b>
                    <span className="mod-msg">{e.message}</span>
                    <span className={'mod-what' + (e.result === 'failed' ? ' bad-text' : '')}>
                      {e.result === 'failed'
                        ? `Not done: ${e.detail ?? 'Twitch said no'}`
                        : e.action === 'delete' ? 'Message removed' : e.action === 'ban' ? 'Banned' : `Timed out for ${lasting(e.seconds)}`}
                      {e.undoneAt ? (e.action === 'ban' ? ' · unbanned' : ' · lifted') : ''}
                      {' · '}
                      <time dateTime={new Date(e.at).toISOString()}>{when(e.at)}</time>
                    </span>
                  </div>
                  {active && ch.can.moderate && <button className="btn sm" type="button" onClick={() => void lift(e)}><Icon id="undo" />{e.action === 'ban' ? 'Unban' : 'Lift timeout'}</button>}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {more && <div className="card-body load-more"><button className="btn sm" type="button" onClick={() => void older()}>Show older</button></div>}
    </Card>
  );
}

/**
 * A list you add to one item at a time, like a command's other names: each
 * item is a chip you can remove, and the box at the end takes the next one.
 */
function TagList({ id, label, placeholder, items, max, hint, mono, clean, onChange }: {
  id: string; label: string; placeholder: string; items: string[]; max: number; hint: string; mono?: boolean;
  clean: (raw: string) => { value?: string; error?: string }; onChange: (items: string[]) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const full = items.length >= max;
  const add = () => {
    if (!text.trim()) { setError(''); return; }
    const r = clean(text);
    if (r.error || !r.value) { setError(r.error ?? ''); return; }
    if (items.includes(r.value)) { setError(`${r.value} is already on the list.`); return; }
    if (full) { setError(`Up to ${max}.`); return; }
    onChange([...items, r.value]);
    setText('');
    setError('');
  };
  return (
    <div className="field tag-list">
      <span className="field-row"><label htmlFor={id}>{label}</label><span className="field-hint">{hint}</span></span>
      <div className={'alias-box' + (mono ? '' : ' words')}>
        {items.map((w) => (
          <span className="alias" key={w}>{w}<button type="button" aria-label={`Remove ${w}`} onClick={() => onChange(items.filter((x) => x !== w))}><Icon id="x" /></button></span>
        ))}
        {!full && (
          <input id={id} className="alias-input" placeholder={placeholder} value={text} autoComplete="off" spellCheck={false}
            aria-invalid={error ? true : undefined} aria-describedby={error ? id + '-error' : undefined}
            onChange={(e) => { setText(e.target.value); if (error) setError(''); }}
            onBlur={add}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || (mono && (e.key === ' ' || e.key === ','))) { e.preventDefault(); add(); }
              if (e.key === 'Escape') { setText(''); setError(''); }
            }} />
        )}
      </div>
      {error && <span className="form-error" id={id + '-error'} role="alert">{error}</span>}
    </div>
  );
}
