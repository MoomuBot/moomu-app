import { useCallback, useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'motion/react';
import { call, Problem } from '@/app/api';
import { createGameSounds, type GameSounds } from '@/components/motion/casino/game-sounds';
import { useDrops } from './useDrops';
import { games, resultLine, type Drop, type Game, type Move, type Reply, type Result, type View } from './types';

const active = (v: View, g: Game) => g === 'mines' ? v.me?.mines : g === 'crash' ? v.me?.crash : null;

function initialGame(v: View, preferred?: Game): Game {
  const visible = games.filter(g => v[g]?.on || active(v, g));
  if (v.me?.crash) return 'crash';
  if (preferred && visible.includes(preferred)) return preferred;
  return visible.find(g => active(v, g)) ?? visible[0] ?? 'crash';
}

// Run only one paid request at a time. A failed request may already have
// settled, so recovery always re-reads the balance instead of replaying a bet.
export function useTable(initial: View, preferred?: Game) {
  const [view, setView] = useState(initial);
  const [game, setGame] = useState(() => initialGame(initial, preferred));
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const [rolling, setRolling] = useState(false);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [sound, setSound] = useState(() => {
    try { return localStorage.getItem('moomu.games.sound') !== 'off'; }
    catch { return true; }
  });
  const [recent, setRecent] = useState<{line:string; game:Game}[]>([]);
  const [round, setRound] = useState(0);
  const [now, setNow] = useState(() => performance.now());
  const [snapshot, setSnapshot] = useState(now);
  const [takeoff, setTakeoff] = useState(() => now - (initial.me?.crash?.elapsed ?? 0));
  const speaker = useRef<GameSounds | undefined>(undefined);
  const lock = useRef(false);
  const alive = useRef(true);
  const sequence = useRef(0);
  const current = useRef(initial);
  const timer = useRef<number | undefined>(undefined);
  const reduce = !!useReducedMotion();
  const me = view.me;
  const playing = active(view, game);
  const wait = game==='plinko' ? 0 : playing ? (game === 'crash' ? 0 : me?.wait.action) : me?.wait[game];
  const deadline = snapshot + (wait || 0);
  const delay = Math.max(0, deadline - now);
  const name = view.pointsName || 'points';
  const available = games.filter(g => view[g]?.on || active(view,g));

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
      speaker.current?.dispose();
      speaker.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (!delay) return;
    const tick = window.setTimeout(() => setNow(performance.now()), Math.min(delay + 5, 250));
    return () => clearTimeout(tick);
  }, [delay]);

  function toggleSound() {
    if (sound) {
      speaker.current?.dispose();
      speaker.current = undefined;
    } else {
      speaker.current = createGameSounds();
      speaker.current.prepare();
      speaker.current.gem(1);
    }
    try { localStorage.setItem('moomu.games.sound', sound ? 'off' : 'on'); } catch { /* private browsing */ }
    setSound(!sound);
  }
  function choose(next: Game) {
    if (lock.current || plinko.drops.length || me?.crash || next === game) return;
    setNow(performance.now());
    setGame(next);
    setResult(undefined);
    if (!uncertain) setError('');
  }
  const take = useCallback((v: View, latency = 0, received = performance.now()) => {
    const stamp = performance.now();
    const f = v.me?.crash;
    if (f) {
      const estimate = stamp - f.elapsed - Math.min(latency / 2, 150);
      if (current.current.me?.crash?.round !== f.round) setTakeoff(estimate);
      else setTakeoff(prev => Math.min(prev, estimate));
    }
    current.current = v;
    setView(v);
    setSnapshot(received);
    setNow(stamp);
  }, []);

  const record = useCallback((r: Result) => {
    const ended = r.game === 'mines' || r.game === 'crash' ? r.outcome : true;
    if (ended) {
      const line = resultLine(r, current.current.pointsName || 'points');
      setRecent(old => [{line, game:r.game}, ...old].slice(0,6));
      const {bet,back} = r;
      if (back > bet) speaker.current?.cashOut();
      else if (r.game === 'mines' && r.outcome === 'mine') speaker.current?.mine();
      else speaker.current?.land();
    } else if (r.game === 'mines' && r.picks.length) speaker.current?.gem(r.picks.length);
  }, []);

  const fail = useCallback((e: unknown, which: Game, polling = false) => {
    const next = e instanceof Problem ? (e.body as {view?:View} | null)?.view : undefined;
    if (next) {
      take(next);
      setResult(undefined);
      if (!next[which]?.on && !active(next,which)) setGame(initialGame(next));
    }
    if (!next && (polling || !(e instanceof Problem) || e.status === 0 || e.status >= 500)) {
      setUncertain(true);
      setError('Connection interrupted. Check your balance and any open round before playing again.');
    } else setError(e instanceof Error ? e.message : 'Couldn’t complete that play.');
  }, [take]);
  const landed = useCallback((drop: Drop) => {
    setResult(drop);
    record(drop);
  }, [record]);
  const plinko = useDrops(initial.key, view, take, landed, e=>fail(e,'plinko'));

  const request = useCallback(async (which: Game, move: Move) => {
    const polling = move.action === 'check';
    const sent = performance.now();
    const id = ++sequence.current;
    try {
      const answer = await call<Reply>('POST', '/v1/games/' + encodeURIComponent(initial.key!) + '/' + which,
        move);
      if (!alive.current || sequence.current !== id) return;
      const {view:v, result:r} = answer;
      if (r.game === 'crash' && !r.outcome) {
        take(v, performance.now() - sent);
        setResult(undefined);
        return;
      }
      setResult(r);
      setRound(n => n + 1);
      const duration = !reduce && r.game === 'slide' ? 2650 : 0;
      if (duration) {
        const received = performance.now();
        setRolling(true);
        timer.current = window.setTimeout(() => {
          take(v,0,received);
          record(r);
          timer.current = undefined;
          setRolling(false);
          lock.current = false;
        }, duration + 35);
      } else {
        take(v);
        record(r);
      }
    } catch (e) {
      if (!alive.current || sequence.current !== id) return;
      fail(e,which,polling);
    }
  }, [fail, initial, record, reduce, take]);

  // The browser animates between checks. The Worker alone knows the stopping
  // point. Stop the polling loop as soon as a manual collect is requested.
  useEffect(() => {
    const flight = me?.crash;
    if (!flight || busy || uncertain) return;
    const timeout = window.setTimeout(() => {
      if (!lock.current) void request('crash', {action:'check', round:flight.round});
    }, flight.elapsed < 0 ? Math.max(50, 5 - flight.elapsed) : 220);
    return () => clearTimeout(timeout);
  }, [me?.crash, busy, request, uncertain]);

  async function play(move: Move) {
    if (lock.current || uncertain || !initial.key || !initial.me || delay > 0) return;
    setError('');
    // Browsers unlock Web Audio only during a user gesture. A denied
    // audio context must never stop a play or a time-sensitive collection.
    if (sound && !speaker.current) {
      try {
        speaker.current = createGameSounds();
        speaker.current.prepare();
      } catch { speaker.current?.dispose(); speaker.current = undefined; }
    }
    if (game==='plinko') return plinko.launch(move);
    lock.current = true;
    setBusy(true);
    try {
      // Don't queue a time-sensitive collection behind a slow status request.
      // The new sequence number discards its stale reply.
      await request(game,move);
    } finally {
      setBusy(false);
      if (timer.current === undefined) lock.current = false;
    }
  }

  return { view, game, available, choose, me, name, wait: Math.ceil(delay/1000), playing, play,
    busy, locked: busy || rolling || !!plinko.drops.length, plinko, rolling, result, round, recent, error, uncertain, sound, toggleSound, reduce, takeoff };
}
export type Table = ReturnType<typeof useTable>;
