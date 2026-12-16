import { useCallback, useEffect, useRef, useState } from 'react';
import { call, Problem } from '@/app/api';
import type { Drop, Move, Reply, View } from './types';

export interface Launch {
  id: number;
  burst: number;
  started: number;
  count: number;
  stake: number;
  result?: Drop;
}

// A tap enters the board immediately. Keep one wallet request in flight and
// pack matching taps behind it into the existing server-validated volley.
// The server still draws every path and settles the exact total once.
const maxPending = 24;
const reserved = (drops: Launch[]) => drops.reduce((n,d) => n + (d.result?.back ?? d.stake), 0);

export function useDrops(key:string|undefined, view: View, take: (v:View)=>void, landed: (r:Drop)=>void, fail: (e:unknown)=>void) {
  const [drops,render] = useState<Launch[]>([]);
  const active = useRef<Launch[]>([]);
  const serial = useRef(0);
  const sending = useRef(0);
  const wallet = useRef(0);
  const sync = useCallback((next: Launch[]) => {
    active.current = next;
    render(next);
  }, []);
  const pending = drops.filter(d=>!d.result).length;
  const available = Math.max(0,(view.me?.balance ?? 0) - reserved(drops));
  const full = pending >= maxPending || (!!view.plinko.cooldown && !!pending);

  useEffect(() => {
    function cancel() {
      // A sent request may already have spent points. Never replay it.
      let keep = sending.current;
      sync(active.current.filter(d=>d.result || keep-- > 0));
    }
    function visibility() { if (document.hidden) cancel(); }
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',cancel);
    return () => {
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',cancel);
      active.current = [];
    };
  },[sync]);

  async function drain(move:Move, v:View) {
    // The board, bet and count stay fixed while any launch is on screen.
    const size = move.balls ?? 1;
    const bet = move.bet!;
    try {
      for (;;) {
        const queue = active.current.filter(d=>!d.result);
        if (!queue.length) return;
        const max = Math.min(v.plinko.maxBet || 10_000_000,10_000_000);
        const count = Math.min(queue.length, Math.floor((v.plinko.maxBalls ?? 1)/size), Math.floor(max/(bet*size)));
        if (!key || !count || !v.plinko.on || !v.me || (sending.current && v.me.wait.plinko) || document.hidden ||
            v.me.balance < reserved(active.current)) {
          throw new Problem('Remaining drops canceled. Check your balance and the channel limits.',409,{view:v});
        }
        sending.current = count;
        const balls = count*size;
        const {result,view:next} = await call<Reply>('POST','/v1/games/'+encodeURIComponent(key)+'/plinko',
          {rows:move.rows,bet,...(balls>1 ? {action:'volley',balls} : {})});
        if (!active.current.length) return;
        if (result.game!=='plinko' || (result.balls?.length ?? 1)!==balls || !next.me ||
            result.rows!==move.rows || result.bet!==bet*balls) throw new Error('Invalid drop receipt');
        const paths = result.balls ?? [result];
        let i = 0;
        sync(active.current.map(d=>{
          if (d.result || i>=balls) return d;
          const group = paths.slice(i,i+size);
          i+=size;
          const receipt:Drop = size===1 ? group[0] : {
            game:'plinko',rows:result.rows,balls:group,bet:d.stake,back:group.reduce((n,b)=>n+b.back,0),
          };
          return {...d,result:receipt};
        }));
        v = next;
        wallet.current = next.me.balance;
        take(next);
      }
    } catch (e) {
      if (!active.current.length) return;
      const updated = e instanceof Problem ? (e.body as {view?:View}|null)?.view : undefined;
      if (updated) wallet.current=updated.me?.balance ?? 0;
      sync(updated && !updated.plinko.on ? [] : active.current.filter(d=>d.result));
      fail(e);
    } finally { sending.current = 0; }
  }

  function launch(move:Move) {
    const count = move.balls ?? 1;
    const stake = move.bet!*count;
    if (!active.current.length) wallet.current = view.me?.balance ?? 0;
    if (document.hidden || full || active.current.filter(d=>!d.result).length>=maxPending ||
        (sending.current && view.plinko.cooldown) || !Number.isSafeInteger(stake) ||
        stake<=0 || stake> wallet.current-reserved(active.current)) return;
    const id = ++serial.current;
    sync([...active.current,{id,burst:active.current[0]?.burst ?? id,started:performance.now(),count,stake}]);
    if (!sending.current) void drain(move,view);
  }

  const land = useCallback((id:number)=>{
    const drop = active.current.find(d=>d.id===id);
    if (!drop?.result) return;
    sync(active.current.filter(d=>d!==drop));
    landed(drop.result);
  },[sync,landed]);

  return { drops, launch, land, pending, available, full };
}
