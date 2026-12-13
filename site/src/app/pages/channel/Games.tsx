// The Games tab: slots and blackjack played with the points a viewer has on
// this channel. The server deals every card and spins every reel; this page
// sends a bet or a move and draws what came back.
import { useCallback, useEffect, useRef, useState } from 'react';
import { call, Problem } from '@/app/api';
import { Mark, isBrand } from '@/app/brand/platforms';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { Input } from '@/components/motion/input';
import { cn } from '@/lib/utils';
import type { Profile } from './Channel';
import { Card, Empty, Missing, Waiting, num } from './shared';

interface Limits { on: boolean; minBet: number; maxBet: number }
interface Hand { bet: number; player: number[]; playerTotal: number; dealer: number[]; dealerTotal: number; outcome: 'blackjack' | 'win' | 'push' | 'lose' | 'bust' | null; back: number }
interface View {
  key?: string; on: boolean; pointsName: string; cooldown: number; slots: Limits; blackjack: Limits;
  odds: { slotsPair: number; slotsTriple: number; slotsJackpot: number; slotsPayback: number; blackjackNatural: number };
  seats: { platform: string; name: string | null; balance: number }[];
  me: null | { platform: string; name: string | null; balance: number; hand: Hand | null; wait: { slots: number; blackjack: number } };
}
type Result = { game: 'slots'; reels: [number, number, number]; bet: number; back: number } | { game: 'blackjack'; hand: Hand };
type Game = 'slots' | 'blackjack';

const PLATFORM: Record<string, string> = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' };
const FACES = ['Cherry', 'Lemon', 'Grapes', 'Bell', 'Star', 'Diamond'];
const times = (pct: number) => `${(pct / 100).toLocaleString()}x`;

/** Reel faces drawn as solid shapes in two tones. */
function Face({ n }: { n: number }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" className="size-16 sm:size-20">
      {n === 0 && <><path d="M32 10c6 10 14 16 20 18" className="fill-none stroke-foreground" strokeWidth="4" strokeLinecap="round" /><path d="M32 10c-4 10-10 18-14 24" className="fill-none stroke-foreground" strokeWidth="4" strokeLinecap="round" /><circle cx="18" cy="42" r="12" className="fill-danger" /><circle cx="44" cy="40" r="12" className="fill-danger" /></>}
      {n === 1 && <><ellipse cx="32" cy="34" rx="22" ry="16" className="fill-[#e8d400]" /><path d="M12 34h-4M56 34h-4" className="stroke-[#e8d400]" strokeWidth="6" strokeLinecap="round" /></>}
      {n === 2 && <>{[[24, 22], [40, 22], [16, 34], [32, 34], [48, 34], [24, 46], [40, 46], [32, 56]].map(([x, y]) => <circle key={`${x}${y}`} cx={x} cy={y} r="8" className="fill-[#6b3fa0]" />)}<path d="M32 14V6" className="stroke-foreground" strokeWidth="4" strokeLinecap="round" /></>}
      {n === 3 && <><path d="M14 46c4-4 4-12 4-20a14 14 0 0 1 28 0c0 8 0 16 4 20Z" className="fill-[#f0a400]" /><circle cx="32" cy="52" r="5" className="fill-[#f0a400]" /><rect x="10" y="44" width="44" height="6" rx="3" className="fill-foreground" /></>}
      {n === 4 && <path d="m32 6 7.6 16.4 17.9 2-13.4 12.2 3.7 17.7L32 45.3 16.2 54.3l3.7-17.7L6.5 24.4l17.9-2Z" className="fill-blue dark:fill-brand-ink" />}
      {n === 5 && <><path d="M10 24 20 10h24l10 14-22 32Z" className="fill-[#38b6ff]" /><path d="M10 24h44L32 56Z" className="fill-[#1b8fd6]" /></>}
    </svg>
  );
}

const RANK = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const RANK_NAME = ['', 'ace', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'jack', 'queen', 'king'];

function Cards({ who, cards, total, hidden }: { who: string; cards: number[]; total: number; hidden?: boolean }) {
  const said = cards.map((c) => RANK_NAME[c]).join(', ') + (hidden ? ' and one face down' : '');
  return (
    <div className="flex flex-col gap-2">
      <p className="flex items-baseline justify-between text-sm"><span className="font-semibold">{who}</span><b className="font-mono tabular-nums">{hidden ? `${total}+` : total}</b></p>
      <ul className="flex flex-wrap gap-2" aria-label={`${who}: ${said}. ${hidden ? 'Showing' : 'Total'} ${total}.`}>
        {cards.map((c, i) => (
          <li key={i} className="grid h-20 w-14 place-items-center rounded-xl bg-white font-mono text-xl font-bold text-black shadow-[0_1px_0_rgba(0,0,0,0.08)] motion-safe:animate-[deal_200ms_ease-out_both]" style={{ animationDelay: `${i * 60}ms` }}>{RANK[c]}</li>
        ))}
        {hidden && <li aria-hidden="true" className="h-20 w-14 rounded-xl bg-blue" />}
      </ul>
    </div>
  );
}

function outcome(h: Hand, name: string): string {
  const net = h.back - h.bet;
  const money = net > 0 ? `You won ${num(net)} ${name}.` : net === 0 ? 'You got your bet back.' : `You lost ${num(h.bet)} ${name}.`;
  const head = { blackjack: 'Blackjack!', win: 'You beat the dealer.', push: 'It’s a tie.', bust: 'Over 21.', lose: 'The dealer wins.' }[h.outcome ?? 'lose'];
  return `${head} ${money}`;
}

function Bet({ value, onChange, min, max, balance, disabled }: { value: string; onChange(v: string): void; min: number; max: number; balance: number; disabled?: boolean }) {
  const top = max ? Math.min(max, balance) : balance;
  const quick = [['Min', min], ['Half', Math.max(min, Math.floor(top / 2))], ['Max', Math.max(min, top)]] as const;
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
      <Input label="Bet" inputMode="numeric" autoComplete="off" value={value} disabled={disabled}
        onChange={(v) => onChange(v.replace(/\D/g, '').slice(0, 9))} classNames={{ input: 'font-mono' }} className="sm:w-40" />
      <div className="flex gap-2">
        {quick.map(([label, n]) => (
          <button key={label} type="button" disabled={disabled || (label !== 'Min' && top < min)} onClick={() => onChange(String(n))}
            className="min-h-11 rounded-full bg-mist px-4 text-sm font-semibold hover:bg-muted disabled:opacity-50 dark:bg-muted dark:hover:bg-border">{label}</button>
        ))}
      </div>
    </div>
  );
}

export function Games({ p, signedIn }: { p: Profile; signedIn: boolean }) {
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [seat, setSeat] = useState<string | undefined>();
  const [attempt, setAttempt] = useState(0);
  const key = useRef('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ game: Game; text: string; bad?: boolean } | null>(null);
  const [reels, setReels] = useState<[number, number, number]>([4, 4, 4]);
  const [spin, setSpin] = useState(0);
  const [hand, setHand] = useState<Hand | null>(null);
  const [slotBet, setSlotBet] = useState('');
  const [bjBet, setBjBet] = useState('');
  const [until, setUntil] = useState({ slots: 0, blackjack: 0 });
  const [, tick] = useState(0);

  const take = useCallback((v: View) => {
    setView(v);
    if (v.key) key.current = v.key;
    if (v.me) {
      setHand(v.me.hand ?? null);
      const now = Date.now();
      setUntil({ slots: now + v.me.wait.slots, blackjack: now + v.me.wait.blackjack });
    }
    setSlotBet((b) => b || String(v.slots.minBet));
    setBjBet((b) => b || String(v.blackjack.minBet));
  }, []);

  useEffect(() => {
    let live = true;
    setFailed(null);
    call<View>('GET', `/v1/public/${encodeURIComponent(p.login)}/games${seat ? `?as=${encodeURIComponent(seat)}` : ''}`)
      .then((v) => live && take(v), (x) => live && setFailed(x instanceof Error ? x.message : 'Something went wrong.'));
    return () => { live = false; };
  }, [p.login, seat, take, signedIn, attempt]);

  const waiting = Math.max(until.slots, until.blackjack) > Date.now();
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [waiting]);

  if (failed && !view) {
    return (
      <Card title="The games didn’t load" lead={failed}>
        <Button variant="secondary" size="lg" className="min-h-11 self-start" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
      </Card>
    );
  }
  if (!view) return <Waiting label="Loading the games" />;
  if (!view.on) return <Missing title="No games right now" lead={`${p.name} hasn’t turned the games on.`} />;

  const name = view.pointsName || 'points';
  const me = view.me;
  const left = (g: Game) => Math.max(0, Math.ceil((until[g] - Date.now()) / 1000));
  const going = !!hand && !hand.outcome;

  const play = async (game: Game, action?: 'deal' | 'hit' | 'stand') => {
    if (busy || !key.current) return;
    const bet = Number(game === 'slots' ? slotBet : bjBet) || 0;
    setBusy(true);
    try {
      const r = await call<{ result: Result; view: View }>('POST', `/v1/games/${encodeURIComponent(key.current)}/${game}`,
        { platform: me?.platform, action, bet: action === 'hit' || action === 'stand' ? undefined : bet });
      take(r.view);
      if (r.result.game === 'slots') {
        const res = r.result;
        setReels(res.reels);
        setSpin((n) => n + 1);
        const net = res.back - res.bet;
        const line = res.back === 0 ? `No match. You lost ${num(res.bet)} ${name}.` : net > 0 ? `You won ${num(net)} ${name}.` : 'You got your bet back.';
        setNote({ game, text: `${res.reels.map((n) => FACES[n]).join(', ')}. ${line}` });
      } else {
        setHand(r.result.hand);
        setNote(r.result.hand.outcome ? { game, text: outcome(r.result.hand, name) } : null);
      }
    } catch (x) {
      const body = x instanceof Problem ? (x.body as { view?: View } | undefined) : undefined;
      if (body?.view) take(body.view);
      setNote({ game, text: x instanceof Error ? x.message : 'That didn’t work. Try again.', bad: true });
    } finally {
      setBusy(false);
    }
  };

  const Note = ({ game }: { game: Game }) => (
    <p aria-live="polite" className={cn('min-h-6 text-sm font-semibold leading-6', note?.game === game && note.bad && 'text-danger')}>{note?.game === game ? note.text : ''}</p>
  );

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-4 rounded-[2rem] bg-card p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="max-w-[56ch]">
          <h2 className="text-xl font-bold tracking-tight">Play for {name}</h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">Bet the {name} you earn watching {p.name}. They’re free loyalty points with no cash value, and they can’t be bought or cashed out.</p>
        </div>
        {me && (
          <div aria-live="polite" className="shrink-0 sm:text-right">
            <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
              {isBrand(me.platform) && <Mark brand={me.platform} className="size-4" />}
              {me.name ?? PLATFORM[me.platform] ?? me.platform}
            </p>
            <p className="text-3xl font-extrabold tabular-nums tracking-tight">{num(me.balance)} <span className="text-base font-semibold text-muted-foreground">{name}</span></p>
          </div>
        )}
      </section>

      {!me && (
        <Card title="Sign in to play" lead={`Sign in with the account you watch ${p.name} on, so your ${name} come with you.`}>
          <ButtonLink href={`/signin?next=${encodeURIComponent(`/${p.login}/games`)}`} size="lg" className="min-h-11 self-start">Sign in</ButtonLink>
        </Card>
      )}

      {me && view.seats.length > 1 && (
        <div role="radiogroup" aria-label="Play with the points from" className="flex flex-wrap gap-2">
          {view.seats.map((s) => (
            <button key={s.platform} type="button" role="radio" aria-checked={s.platform === me.platform} onClick={() => { setNote(null); setSeat(s.platform); }}
              className={cn('inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold',
                s.platform === me.platform ? 'bg-foreground text-background' : 'bg-card hover:bg-muted')}>
              {isBrand(s.platform) && <Mark brand={s.platform} className="size-4" />}
              {PLATFORM[s.platform] ?? s.platform}<span className="font-mono tabular-nums opacity-70">{num(s.balance)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {view.slots.on && (
          <Card title="Slots" lead={`Two of a kind pays ${times(view.odds.slotsPair)}, three pays ${times(view.odds.slotsTriple)}, three diamonds pay ${times(view.odds.slotsJackpot)}.`}>
            <div role="img" aria-label={reels.map((n) => FACES[n]).join(', ')} className="grid grid-cols-3 gap-2 rounded-3xl bg-blue p-2">
              {reels.map((n, i) => (
                <div key={`${spin}-${i}`} className="grid aspect-square place-items-center rounded-2xl bg-card motion-safe:animate-[reel_420ms_cubic-bezier(.2,.8,.2,1)_both]" style={{ animationDelay: `${i * 90}ms` }}>
                  <Face n={n} />
                </div>
              ))}
            </div>
            {me && (
              <div className="flex flex-col gap-4">
                <Bet value={slotBet} onChange={setSlotBet} min={view.slots.minBet} max={view.slots.maxBet} balance={me.balance} disabled={busy} />
                <Button size="lg" className="min-h-11" disabled={busy || left('slots') > 0} onClick={() => play('slots')}>
                  {left('slots') > 0 ? `Spin again in ${left('slots')}s` : 'Spin'}
                </Button>
              </div>
            )}
            <Note game="slots" />
            <p className="text-xs leading-5 text-muted-foreground">On average a spin pays back {view.odds.slotsPayback}% of the bet.</p>
          </Card>
        )}
        {view.blackjack.on && (
          <Card title="Blackjack" lead={`Blackjack pays ${times(view.odds.blackjackNatural)}, a win pays 2x and a tie gives the bet back. The dealer stands on 17.`}>
            <div className="flex min-h-56 flex-col justify-center gap-4 rounded-3xl bg-[#0d5c3a] p-4 text-white">
              {hand ? <>
                <Cards who="Dealer" cards={hand.dealer} total={hand.dealerTotal} hidden={!hand.outcome} />
                <Cards who="You" cards={hand.player} total={hand.playerTotal} />
              </> : <p className="text-center text-sm text-white/85">Place a bet and deal to start a hand.</p>}
            </div>
            {me && (going ? (
              <div className="flex flex-col gap-4">
                <p className="text-sm">Bet <b className="font-mono tabular-nums">{num(hand!.bet)}</b></p>
                <div className="grid grid-cols-2 gap-2">
                  <Button size="lg" className="min-h-11" disabled={busy} onClick={() => play('blackjack', 'hit')}>Hit</Button>
                  <Button size="lg" variant="secondary" className="min-h-11" disabled={busy} onClick={() => play('blackjack', 'stand')}>Stand</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <Bet value={bjBet} onChange={setBjBet} min={view.blackjack.minBet} max={view.blackjack.maxBet} balance={me.balance} disabled={busy} />
                <Button size="lg" className="min-h-11" disabled={busy || left('blackjack') > 0} onClick={() => play('blackjack', 'deal')}>
                  {left('blackjack') > 0 ? `Deal again in ${left('blackjack')}s` : 'Deal'}
                </Button>
              </div>
            ))}
            <Note game="blackjack" />
          </Card>
        )}
        {!view.slots.on && !view.blackjack.on && <Empty>Both games are off right now.</Empty>}
      </div>
    </div>
  );
}
