import {useEffect, useState} from 'react';
import {call} from '@/app/api';

interface Entry { name:string; amount:number; currency:string }
export interface Rankings { all:Entry[]; month:Entry[] }

export function TipLeaderboard({initial,endpoint,paid}:{initial:Rankings;endpoint:string;paid:boolean}) {
  const [board,setBoard]=useState<Rankings|null>(initial);
  const [range,select]=useState<keyof Rankings>('all');
  useEffect(()=>{
    let disposed=false, loading=false;
    let last=paid?0:Date.now();
    const refresh=async()=>{
      if(document.hidden || disposed || loading || Date.now()-last<15000) return;
      loading=true;
      try {
        const updated=await call<Rankings|null>('GET',endpoint+'?leaderboard=1');
        if(!disposed) setBoard(updated);
      } catch {
        // A temporary network error should never interrupt checkout.
      } finally {
        last=Date.now();
        loading=false;
      }
    };
    if(paid) void refresh();
    const timer=window.setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh);
    return ()=>{
      disposed=true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[endpoint,paid]);

  const rows=board?.[range]??[];
  const mixed=rows.some(row=>row.currency!==rows[0].currency);
  return <aside className="send-card tip-board" aria-labelledby="top-tips">
    <h2 id="top-tips">Top tips</h2>
    <div className="tip-period" role="group" aria-label="Leaderboard period">
      <button type="button" aria-pressed={range==='all'} onClick={()=>select('all')}>All time</button>
      <button type="button" aria-pressed={range==='month'} onClick={()=>select('month')}>Last 30 days</button>
    </div>
    {rows.length>0 ? <>
      <ol className="tip-ranks" aria-label={range==='all'?'Top tips of all time':'Top tips in the last 30 days'}>
        {rows.map(({name,amount,currency},i)=><li key={i}>
          <span className="tip-place" aria-hidden>{String(i+1).padStart(2,'0')}</span>
          <bdi title={name}>{name}</bdi>
          <span className="tip-value" dir="ltr">
            {amount.toLocaleString(undefined,{maximumFractionDigits:3})} <small>{currency}</small>
          </span>
        </li>)}
      </ol>
      {mixed && <p className="send-help">Ranked using approximate exchange rates. Amounts are shown in the original currency.</p>}
    </> : <div className="tip-board-empty">
      <p>{!board?'Leaderboard unavailable':range==='month'?'No public tips in the last 30 days':'No public tips yet'}</p>
      {board && <p className="send-help">Only tips shared by viewers appear here.</p>}
    </div>}
  </aside>;
}
