// The Games tab on a channel's public page: slots and blackjack played with
// the loyalty points a viewer has on that channel. The server picks every
// reel and card with secure random numbers and moves the points; this page
// only sends a bet or a move and shows what came back.

import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { api, ApiError, type PageGamesView, type PageHand, type PublicProfile } from './api';
import { Link } from './router';
import { Icon, num, Seg, SkelRows } from './ui';
import './pointsGames.css';

type View = Omit<PageGamesView, 'key'> & { key?: string };
type Wait = { slots: number; blackjack: number };

const PLATFORM: Record<string, string> = { twitch: 'Twitch', kick: 'Kick', youtube: 'YouTube' };
const SYMBOL_NAMES = ['Cherry', 'Lemon', 'Grapes', 'Bell', 'Star', 'Diamond'];
const times = (pct: number) => `${num(pct / 100)}x`;

/** A reel symbol as an outline drawing, so it reads the same everywhere. */
function Symbol({ n }: { n: number }) {
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 2.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className="pg-sym">
      {n === 0 && <g {...common}><circle cx="15" cy="33" r="8" /><circle cx="32" cy="35" r="7" /><path d="M15 25c2-8 8-14 18-17M32 28c-1-8 0-14 1-20M33 8l6 2" /></g>}
      {n === 1 && <g {...common}><ellipse cx="24" cy="26" rx="15" ry="11" /><path d="M9 26c-2-1-3-2-3-3M39 26c2-1 3-2 3-3M19 22c3-2 7-2 10 0" /></g>}
      {n === 2 && <g {...common}><circle cx="18" cy="18" r="5" /><circle cx="30" cy="18" r="5" /><circle cx="24" cy="27" r="5" /><circle cx="14" cy="27" r="4" /><circle cx="34" cy="27" r="4" /><circle cx="24" cy="36" r="5" /><path d="M24 13V6l6-2" /></g>}
      {n === 3 && <g {...common}><path d="M12 34c3-3 3-8 3-13a9 9 0 0 1 18 0c0 5 0 10 3 13Z" /><path d="M24 8v4M20 38a4 4 0 0 0 8 0" /></g>}
      {n === 4 && <g {...common}><path d="m24 6 5 11 12 1-9 8 3 12-11-6-11 6 3-12-9-8 12-1Z" /></g>}
      {n === 5 && <g {...common}><path d="M8 18 16 8h16l8 10-16 22Z" /><path d="M8 18h32M19 8l-3 10 8 22 8-22-3-10" /></g>}
    </svg>
  );
}

const RANK = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const RANK_NAME = ['', 'ace', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'jack', 'queen', 'king'];

function Cards({ who, cards, total, hidden }: { who: string; cards: number[]; total: number; hidden?: boolean }) {
  const said = cards.map((c) => RANK_NAME[c]).join(', ') + (hidden ? ' and a card face down' : '');
  return (
    <div className="pg-hand">
      <div className="pg-hand-head"><span>{who}</span><b className="mono">{hidden ? `${total}+` : total}</b></div>
      <ul className="pg-cards" aria-label={`${who}: ${said}, ${hidden ? 'showing' : 'total'} ${total}`}>
        {cards.map((c, i) => <li key={i} className="pg-card" style={{ '--i': i } as CSSProperties}>{RANK[c]}</li>)}
        {hidden && <li className="pg-card back" aria-hidden="true" />}
      </ul>
    </div>
  );
}

function outcomeText(h: PageHand, name: string): string {
  const net = h.back - h.bet;
  const won = net > 0 ? `You won ${num(net)} ${name}.` : net === 0 ? 'Your bet came back.' : `You lost ${num(h.bet)} ${name}.`;
  switch (h.outcome) {
    case 'blackjack': return `Blackjack! ${won}`;
    case 'win': return `You beat the dealer. ${won}`;
    case 'push': return `A tie. ${won}`;
    case 'bust': return `Over 21. ${won}`;
    case 'lose': return `The dealer wins. ${won}`;
    default: return '';
  }
}

/** A whole-number bet box with the channel's limits. */
function BetField({ id, value, onChange, min, max, balance, disabled }: {
  id: string; value: string; onChange(v: string): void; min: number; max: number; balance: number; disabled?: boolean;
}) {
  const top = max ? Math.min(max, balance) : balance;
  return (
    <div className="pg-bet">
      <label htmlFor={id}>Bet</label>
      <input id={id} className="input mono" inputMode="numeric" autoComplete="off" value={value} disabled={disabled}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 9))} />
      <div className="pg-quick">
        <button type="button" className="btn sm" disabled={disabled} onClick={() => onChange(String(min))}>Min</button>
        <button type="button" className="btn sm" disabled={disabled || top < min} onClick={() => onChange(String(Math.max(min, Math.floor(top / 2))))}>Half</button>
        <button type="button" className="btn sm" disabled={disabled || top < min} onClick={() => onChange(String(Math.max(min, top)))}>Max</button>
      </div>
    </div>
  );
}

export function PointsGames({ p, signedIn }: { p: PublicProfile; signedIn: boolean }) {
  const [view, setView] = useState<View | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [seat, setSeat] = useState<string | undefined>(undefined);
  const key = useRef<string>('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ game: 'slots' | 'blackjack'; text: string; bad?: boolean } | null>(null);
  const [reels, setReels] = useState<[number, number, number]>([5, 5, 5]);
  const [spin, setSpin] = useState(0);
  const [hand, setHand] = useState<PageHand | null>(null);
  const [slotBet, setSlotBet] = useState('');
  const [bjBet, setBjBet] = useState('');
  const [until, setUntil] = useState<Wait>({ slots: 0, blackjack: 0 });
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
    api.pageGames(p.login, seat)
      .then((v) => live && take(v))
      .catch((x) => live && setFailed(x instanceof ApiError && x.status ? `${x.message} (${x.status})` : x instanceof Error ? x.message : 'Unknown error'));
    return () => { live = false; };
  }, [p.login, seat, take, signedIn, attempt]);

  // Counts down the wait between plays.
  const waiting = Math.max(until.slots, until.blackjack) > Date.now();
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [waiting]);

  if (failed && !view) {
    return (
      <section className="card pg-failed">
        <p className="empty">The games could not be loaded. Moomu said: {failed}</p>
        <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </section>
    );
  }
  if (!view) return <section className="card"><SkelRows n={5} tile={false} /></section>;
  const name = view.pointsName || 'points';
  if (!view.on) return <section className="card"><p className="empty">{p.name} has not turned on the games page.</p></section>;

  const play = async (game: 'slots' | 'blackjack', action?: 'deal' | 'hit' | 'stand') => {
    if (busy || !key.current) return;
    const bet = Number(game === 'slots' ? slotBet : bjBet) || 0;
    setBusy(true);
    try {
      const r = await api.pagePlay(key.current, game, { platform: view.me?.platform, action, bet: action === 'hit' || action === 'stand' ? undefined : bet });
      take(r.view);
      if (r.result.game === 'slots') {
        const res = r.result;
        setReels(res.reels);
        setSpin((n) => n + 1);
        const net = res.back - res.bet;
        const line = res.back === 0 ? `No match. You lost ${num(res.bet)} ${name}.` : net > 0 ? `You won ${num(net)} ${name}.` : `Your bet came back.`;
        setNote({ game, text: `${res.reels.map((n) => SYMBOL_NAMES[n]).join(', ')}. ${line}` });
      } else {
        setHand(r.result.hand);
        setNote(r.result.hand.outcome ? { game, text: outcomeText(r.result.hand, name) } : null);
      }
    } catch (x) {
      const body = x instanceof ApiError ? (x.body as { error?: string; view?: View } | undefined) : undefined;
      if (body?.view) take(body.view);
      setNote({ game, text: body?.error || (x instanceof Error ? x.message : 'That did not work. Try again.'), bad: true });
    } finally {
      setBusy(false);
    }
  };

  const me = view.me;
  const left = (g: 'slots' | 'blackjack') => Math.max(0, Math.ceil((until[g] - Date.now()) / 1000));
  const going = hand && !hand.outcome;
  const shown = hand ?? null;

  return (
    <div className="stack pg">
      <section className="lb-head pg-head">
        <div>
          <h2>Play for {name}</h2>
          <p>Bet the {name} you earn watching {p.name}. {name[0].toUpperCase() + name.slice(1)} are free loyalty points with no cash value. They can’t be bought or cashed out.</p>
        </div>
        {me && (
          <div className="pg-wallet" aria-live="polite">
            <span>{me.name ? `${me.name} on ${PLATFORM[me.platform] ?? me.platform}` : `On ${PLATFORM[me.platform] ?? me.platform}`}</span>
            <b className="mono">{num(me.balance)} {name}</b>
          </div>
        )}
      </section>

      {!me && (
        <section className="card pg-signin">
          <div>
            <h3>Sign in to play</h3>
            <p>Sign in with the account you watch {p.name} on, so your {name} come with you.</p>
          </div>
          <a className="btn primary lg" href={`/signin?next=${encodeURIComponent(`/${p.login}/games`)}`}>Sign in</a>
        </section>
      )}

      {me && view.seats.length > 1 && (
        <Seg label="Play with the points from" value={me.platform} onChange={(v) => { setNote(null); setSeat(v); }}
          options={view.seats.map((s) => ({ id: s.platform, label: `${PLATFORM[s.platform] ?? s.platform} · ${num(s.balance)}` }))} />
      )}

      <div className="pg-games">
        {view.slots.on && (
          <section className="card pg-game" aria-labelledby="pg-slots">
            <div className="card-head"><div><h2 id="pg-slots">Slots</h2>
              <p>Two of a kind pays {times(view.odds.slotsPair)}, three {times(view.odds.slotsTriple)}, three diamonds {times(view.odds.slotsJackpot)}.</p></div></div>
            <div className="card-body">
              <div className="pg-reels" role="img" aria-label={reels.map((n) => SYMBOL_NAMES[n]).join(', ')}>
                {reels.map((n, i) => (
                  <div key={`${spin}-${i}`} className={'pg-reel' + (spin ? ' land' : '')} style={{ '--i': i } as CSSProperties}>
                    <Symbol n={n} />
                  </div>
                ))}
              </div>
              {me && (
                <div className="pg-controls">
                  <BetField id="pg-slots-bet" value={slotBet} onChange={setSlotBet} min={view.slots.minBet} max={view.slots.maxBet} balance={me.balance} disabled={busy} />
                  <button type="button" className="btn primary lg" disabled={busy || left('slots') > 0} onClick={() => play('slots')}>
                    {left('slots') > 0 ? `Spin in ${left('slots')}s` : 'Spin'}
                  </button>
                </div>
              )}
              <p className={'pg-note' + (note?.game === 'slots' && note.bad ? ' bad' : '')} aria-live="polite">{note?.game === 'slots' ? note.text : ''}</p>
              <p className="pg-fine">On average a spin pays back {view.odds.slotsPayback}% of the bet.</p>
            </div>
          </section>
        )}

        {view.blackjack.on && (
          <section className="card pg-game" aria-labelledby="pg-bj">
            <div className="card-head"><div><h2 id="pg-bj">Blackjack</h2>
              <p>Blackjack pays {times(view.odds.blackjackNatural)}, a win 2x, a tie gives the bet back. The dealer stands on 17.</p></div></div>
            <div className="card-body">
              <div className="pg-table">
                {shown ? <>
                  <Cards who="Dealer" cards={shown.dealer} total={shown.dealerTotal} hidden={!shown.outcome} />
                  <Cards who="You" cards={shown.player} total={shown.playerTotal} />
                </> : <p className="pg-idle">Place a bet and deal to start a hand.</p>}
              </div>
              {me && (going ? (
                <div className="pg-controls">
                  <p className="pg-stake">Bet <b className="mono">{num(hand!.bet)}</b></p>
                  <div className="pg-moves">
                    <button type="button" className="btn primary lg" disabled={busy} onClick={() => play('blackjack', 'hit')}>Hit</button>
                    <button type="button" className="btn lg" disabled={busy} onClick={() => play('blackjack', 'stand')}>Stand</button>
                  </div>
                </div>
              ) : (
                <div className="pg-controls">
                  <BetField id="pg-bj-bet" value={bjBet} onChange={setBjBet} min={view.blackjack.minBet} max={view.blackjack.maxBet} balance={me.balance} disabled={busy} />
                  <button type="button" className="btn primary lg" disabled={busy || left('blackjack') > 0} onClick={() => play('blackjack', 'deal')}>
                    {left('blackjack') > 0 ? `Deal in ${left('blackjack')}s` : 'Deal'}
                  </button>
                </div>
              ))}
              <p className={'pg-note' + (note?.game === 'blackjack' && note.bad ? ' bad' : '')} aria-live="polite">{note?.game === 'blackjack' ? note.text : ''}</p>
              <p className="pg-fine">A hand left alone for a while stands by itself. The same hand carries over to !blackjack in chat.</p>
            </div>
          </section>
        )}
      </div>

      <p className="pg-fine pg-foot"><Icon id="shield" />Moomu picks every reel and card on its own side, so the page can’t change the odds. <Link href={`/${p.login}/leaderboard`}>See who has the most {name}</Link>.</p>
    </div>
  );
}
