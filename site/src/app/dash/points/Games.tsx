// The Games tab: !gamble, !roulette and !duel, the
// public Games page and !raffle. Each opens in a side panel; its changes save
// with the rest of the points settings. crates/moomu-core/src/games.rs checks
// every save again.
import { useEffect, useState } from 'react';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { Switch } from '@/components/motion/switch';
import { A } from '@/app/router';
import { Notice } from '@/app/ui/notice';
import { cn } from '@/lib/utils';
import { channelAddress } from '@/app/api';
import { useChannel } from '../channel';
import { NumberBox, num, seconds, Setting, Settings } from '../kit';
import { Section } from '../page';
import { levelShort, Panel, WhoChoice } from '../commands/parts';
import type { Loyalty } from './Points';
import type { GameKey, GameOdds, GameRule, GameSettings, LoyaltySettings, RaffleSettings } from './types';

const MAX_BET = 10_000_000;
const KEYS: GameKey[] = ['gamble', 'roulette', 'duel'];
const CMD: Record<GameKey, { cmd: string; alias?: string; usage: string }> = {
  gamble: { cmd: '!gamble', usage: '!gamble 100' },
  roulette: { cmd: '!roulette', usage: '!roulette 100 red' },
  duel: { cmd: '!duel', usage: '!duel @name 100, answered with !accept or !deny' },
};

const times = (pct: number) => `${num(pct / 100)}x`;
const pct1 = (n: number) => `${(Math.round(n * 10) / 10).toLocaleString()}%`;

function about(k: GameKey, o: GameOdds) {
  switch (k) {
    case 'gamble': return `Rolls 1 to 100. ${o.gambleWinAt} or more pays ${times(o.gambleWin)}, and 100 pays ${times(o.gambleJackpot)}.`;
    case 'roulette': return `Red, black, even or odd pays ${times(o.rouletteColor)}. One number from 0 to 36 pays ${times(o.rouletteNumber)}.`;
    case 'duel': return `The other viewer has ${seconds(o.duelWait)} to accept. The winner takes both bets.`;
  }
}

/** What a game pays back on average, as a percent of what's bet. */
function payback(k: GameKey, o: GameOdds): number | null {
  switch (k) {
    case 'gamble': return ((100 - o.gambleWinAt) * o.gambleWin + o.gambleJackpot) / 100;
    case 'roulette': return (18 / 37) * o.rouletteColor;
    default: return null;
  }
}

type Limits = { level: GameRule['level']; cooldown: number; globalCooldown: number; minBet: number; maxBet: number };
function limits(g: GameSettings, k: GameKey): Limits {
  const r: GameRule = g.rules?.[k] ?? { level: 'everyone', cooldown: null, globalCooldown: 0, minBet: null, maxBet: null };
  return { level: r.level, cooldown: r.cooldown ?? g.cooldown, globalCooldown: r.globalCooldown, minBet: r.minBet ?? g.minBet, maxBet: r.maxBet ?? g.maxBet };
}

const pageGames = [
  ['crash', 'Crash', 'Collect during a flight or choose a target for automatic collection.'],
  ['mines', 'Mines', 'Find gems on a 5 × 5 board and collect before hitting a mine.'],
  ['plinko', 'Plinko', 'Drop up to ten balls at once through 8, 12 or 16 rows of pegs.'],
  ['slide', 'Slide', 'Choose a multiplier and see if the reel reaches it.'],
] as const;

type Open = GameKey | 'raffle' | null;

export function Games({ l }: { l: Loyalty }) {
  const { can, channel } = useChannel();
  const { view, s, set, name } = l;
  const g = s.games;
  const ro = !can.edit;
  const arcade = g.arcade;
  const [open, setOpen] = useState<Open>(null);
  // Freeze the legacy limit before a creator edits the other games.
  const plinkoWait = g.plinkoCooldown ?? (g.pageCooldown > 2 ? g.pageCooldown : 0);
  const setGames = (patch: Partial<GameSettings>) => set({ ...s, games: { ...g, plinkoCooldown: plinkoWait, ...patch } });

  const updateArcade = (patch: Partial<GameSettings['arcade']>) => setGames({arcade:{...arcade,...patch}});
  const row = (key: string, title: string, alias: string | undefined, text: string, meta: string, on: boolean, toggle: (v: boolean) => void, which: Open) => (
    <div key={key} className="flex items-center gap-4 py-4">
      <button type="button" onClick={() => setOpen(which)}
        className={cn('flex min-h-11 min-w-0 flex-1 flex-col items-start gap-1 rounded-xl text-left focus-visible:outline-2 focus-visible:outline-ring', !on && 'opacity-60')}>
        <span className="font-mono font-semibold">{title}{alias && <span className="font-normal text-muted-foreground"> {alias}</span>}</span>
        <span className="text-sm leading-6">{text}</span>
        <span className="text-sm text-muted-foreground">{meta}</span>
      </button>
      <Switch checked={on} disabled={ro} ariaLabel={title} onCheckedChange={toggle} />
    </div>
  );

  return (
    <div className="flex flex-col gap-8">
      {(!s.enabled || !view.botOn) && (
        !s.enabled ? (
          <div className="flex flex-col items-start gap-4 rounded-3xl bg-card p-6 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm leading-6">Games are played with {name}, which are off.</p>
            <ButtonLink href="/app/points?tab=earning" variant="secondary" className="min-h-11 shrink-0">Set up earning</ButtonLink>
          </div>
        ) : <Notice>Chat games need the bot turned on under Commands. The Games page works independently.</Notice>
      )}
      <Section title="Games page" lead={`Viewers play with the ${name} they earn across their linked accounts on your channel. These points have no cash value.`}>
        <Settings>
          <Setting title="Show the Games page" desc={channel.profile && g.page && s.enabled && pageGames.some(([key])=>arcade[key])
            ? <A href={'/'+channelAddress(channel)+'/games'} className="font-medium text-brand-ink hover:underline">Open your games ↗</A>
            : 'Turn on loyalty points and at least one game to make this page visible.'}>
            <Switch checked={g.page} disabled={ro} ariaLabel="Show the Games page" onCheckedChange={page=>setGames({page})}/>
          </Setting>
          {g.page && <>
            {pageGames.map(([key,title,desc])=><Setting title={title} desc={desc} key={key}>
              <Switch checked={arcade[key]} disabled={ro} ariaLabel={title} onCheckedChange={on=>updateArcade({[key]:on})}/>
            </Setting>)}
            <Setting title="Smallest bet" desc="Applies to all four page games.">
              <NumberBox label="Smallest page bet" value={arcade.minBet} min={1} max={arcade.maxBet || MAX_BET} disabled={ro} onCommit={minBet=>updateArcade({minBet})}/>
            </Setting>
            <Setting title="Largest bet" desc="Use 0 to allow bets up to the viewer’s balance, capped at 10 million.">
              <NumberBox label="Largest page bet" value={arcade.maxBet} min={0} max={MAX_BET} disabled={ro} onCommit={n=>updateArcade({maxBet:n?Math.max(n,arcade.minBet):0})}/>
            </Setting>
            <Setting title="Seconds between plays" desc="Applies separately to Crash, Mines and Slide for each viewer.">
              <NumberBox label="Seconds between plays" value={g.pageCooldown} min={1} max={3600} disabled={ro} onCommit={pageCooldown=>setGames({pageCooldown})}/>
            </Setting>
            {arcade.plinko && <Setting title="Seconds between Plinko drops" desc="Set to 0 to let viewers drop again immediately.">
              <NumberBox label="Seconds between Plinko drops" value={plinkoWait} min={0} max={3600} disabled={ro} onCommit={plinkoCooldown=>setGames({plinkoCooldown})}/>
            </Setting>}
          </>}
        </Settings>
      </Section>
      <Section title="Chat games" lead={`Viewers bet their ${name} in chat. A bet can be a number, 2k, half, 25% or all.`}>
        <div className="flex flex-col divide-y divide-border">
          {KEYS.map((k) => {
            const lim = limits(g, k);
            const back = payback(k, g.odds);
            const meta = [levelShort(lim.level)];
            if (lim.cooldown) meta.push(`${seconds(lim.cooldown)} each`);
            if (lim.globalCooldown) meta.push(`${seconds(lim.globalCooldown)} for everyone`);
            meta.push(lim.maxBet ? `bets ${num(lim.minBet)} to ${num(lim.maxBet)}` : `bets from ${num(lim.minBet)}`);
            if (back !== null) meta.push(`pays back ${pct1(back)}`);
            return row(k, CMD[k].cmd, CMD[k].alias, about(k, g.odds), meta.join(' · '), g[k], (v) => setGames({ [k]: v }), k);
          })}
        </div>
      </Section>
      <Section title="More ways to play">
        <div className="flex flex-col divide-y divide-border">
          {row('raffle', '!raffle', '!join', `A moderator starts it with an amount, viewers type !join, and one wins ${name} nobody paid in.`,
            `Moderators start it · open ${seconds(s.raffle.duration)} · up to ${num(s.raffle.maxAmount)}`, s.raffle.enabled, (enabled) => set({ ...s, raffle: { ...s.raffle, enabled } }), 'raffle')}
        </div>
      </Section>
      {open && open !== 'raffle' && <GamePanel k={open} s={s} name={name} ro={ro} onClose={() => setOpen(null)} onSave={(next) => { set(next); setOpen(null); }} />}
      {open === 'raffle' && <RafflePanel raffle={s.raffle} ro={ro} onClose={() => setOpen(null)} onSave={(raffle) => { set({ ...s, raffle }); setOpen(null); }} />}
    </div>
  );
}

function GamePanel({ k, s, name, ro, onClose, onSave }: { k: GameKey; s: LoyaltySettings; name: string; ro: boolean; onClose: () => void; onSave: (s: LoyaltySettings) => void }) {
  const [lim, setLim] = useState(() => limits(s.games, k));
  const [odds, setOdds] = useState(s.games.odds);
  useEffect(() => { setLim(limits(s.games, k)); setOdds(s.games.odds); }, [k]); // eslint-disable-line react-hooks/exhaustive-deps
  const changed = JSON.stringify(lim) !== JSON.stringify(limits(s.games, k)) || JSON.stringify(odds) !== JSON.stringify(s.games.odds);
  const back = payback(k, odds);
  const odd = (key: keyof GameOdds, label: string, min: number, max: number, kind: 'x' | 'n') => (
    <Setting key={key} title={label}>
      {kind === 'x'
        ? <NumberBox label={label} value={odds[key] / 100} min={min / 100} max={max / 100} decimals={2} suffix="x" disabled={ro} onCommit={(n) => setOdds({ ...odds, [key]: Math.round(n * 100) })} />
        : <NumberBox label={label} value={odds[key]} min={min} max={max} disabled={ro} onCommit={(n) => setOdds({ ...odds, [key]: n })} />}
    </Setting>
  );
  const save = () => onSave({ ...s, games: { ...s.games, odds, rules: { ...s.games.rules, [k]: lim } } });
  return (
    <Panel open title={<span className="font-mono">{CMD[k].cmd}</span>} onClose={onClose}
      footer={<>
        <Button variant="ghost" className="ml-auto min-h-11" onClick={onClose}>Cancel</Button>
        <Button variant="primary" className="min-h-11" disabled={ro || !changed} onClick={save}>Save</Button>
      </>}>
      <p className="text-sm leading-6">Viewers type <code className="rounded-lg bg-muted px-2 py-1 font-mono">{CMD[k].usage}</code></p>
      <Settings>
        <Setting title="Who can play"><WhoChoice label="Who can play" value={lim.level} disabled={ro} onChange={(level) => setLim({ ...lim, level })} /></Setting>
        <Setting title="Seconds between plays" desc="For each viewer.">
          <NumberBox label="Seconds between plays for each viewer" value={lim.cooldown} max={3600} disabled={ro} onCommit={(cooldown) => setLim({ ...lim, cooldown })} />
        </Setting>
        <Setting title="Seconds for everyone" desc="After anyone plays.">
          <NumberBox label="Seconds for everyone" value={lim.globalCooldown} max={3600} disabled={ro} onCommit={(globalCooldown) => setLim({ ...lim, globalCooldown })} />
        </Setting>
        <Setting title="Smallest bet"><NumberBox label="Smallest bet" value={lim.minBet} min={1} max={MAX_BET} disabled={ro} onCommit={(minBet) => setLim({ ...lim, minBet })} /></Setting>
        <Setting title="Largest bet" desc="0 for no limit."><NumberBox label="Largest bet" value={lim.maxBet} max={MAX_BET} disabled={ro} onCommit={(maxBet) => setLim({ ...lim, maxBet })} /></Setting>
      </Settings>
      <section className="flex flex-col gap-2" aria-labelledby="pay-title">
        <h3 id="pay-title" className="font-semibold">{k === 'duel' ? 'Answer time' : 'Payouts'}</h3>
        {k !== 'duel' && <p className="text-sm text-muted-foreground">How many times the bet comes back, so 2x doubles it.</p>}
        <Settings>
          {k === 'gamble' && [odd('gambleWinAt', 'Lowest winning roll', 2, 100, 'n'), odd('gambleWin', 'A win pays', 101, 1000, 'x'), odd('gambleJackpot', 'A roll of 100 pays', 101, 100000, 'x')]}
          {k === 'roulette' && [odd('rouletteColor', 'Red, black, even or odd', 101, 1000, 'x'), odd('rouletteNumber', 'One number', 101, 10000, 'x')]}
          {k === 'duel' && odd('duelWait', 'Seconds to accept', 15, 600, 'n')}
        </Settings>
        {back !== null && (
          <p className={cn('text-sm leading-6', back > 100 ? 'font-semibold text-danger' : 'text-muted-foreground')}>
            On average a bet pays back {pct1(back)}. {back > 100 ? `Viewers come out ahead over time, so ${name} keep growing.` : `Over time ${pct1(100 - back)} of what’s bet leaves the economy.`}
          </p>
        )}
      </section>
    </Panel>
  );
}

function RafflePanel({ raffle, ro, onClose, onSave }: { raffle: RaffleSettings; ro: boolean; onClose: () => void; onSave: (r: RaffleSettings) => void }) {
  const [d, setD] = useState(raffle);
  const changed = JSON.stringify(d) !== JSON.stringify(raffle);
  const msgs: [keyof Pick<RaffleSettings, 'start' | 'running' | 'end'>, string][] = [['start', 'When it starts'], ['running', 'Halfway'], ['end', 'When it ends']];
  return (
    <Panel open title={<span className="font-mono">!raffle</span>} onClose={onClose}
      footer={<>
        <Button variant="ghost" className="ml-auto min-h-11" onClick={onClose}>Cancel</Button>
        <Button variant="primary" className="min-h-11" disabled={ro || !changed} onClick={() => onSave(d)}>Save</Button>
      </>}>
      <p className="text-sm leading-6">A moderator starts a raffle with <code className="rounded-lg bg-muted px-2 py-1 font-mono">!raffle 1000</code>. Viewers type <code>!join</code> in that same chat. Only that chat receives the reminder and winner announcement.</p>
      <Settings>
        <Setting title="Seconds open"><NumberBox label="Seconds open" value={d.duration} min={10} max={3600} disabled={ro} onCommit={(duration) => setD({ ...d, duration })} /></Setting>
        <Setting title="Largest amount"><NumberBox label="Largest amount" value={d.maxAmount} min={1} max={MAX_BET} disabled={ro} onCommit={(maxAmount) => setD({ ...d, maxAmount })} /></Setting>
      </Settings>
      {msgs.map(([key, label]) => (
        <Input key={key} label={label} value={d[key]} maxLength={300} disabled={ro} onChange={(x) => setD({ ...d, [key]: x })} classNames={{ input: 'min-h-11' }} />
      ))}
      <p className="text-sm text-muted-foreground">Messages can use {'{points}'}, {'{pointsname}'}, {'{time}'} and {'{winner}'}.</p>
    </Panel>
  );
}
