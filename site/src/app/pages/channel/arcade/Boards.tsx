import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Bomb, Check } from 'lucide-react';
import { animate, useMotionValue, useMotionValueEvent } from 'motion/react';
import { BALL, GAP, PEG, ROW, SLOT, TOP, SLIDE_EASE, decorativeValue, plan, ringFrom, seeded } from '@/components/motion/casino/motion';
import { multiplier, short, type Board, type Drop, type Slide } from './types';

function Crystal() {
  return <svg viewBox="0 0 48 44" aria-hidden>
    <path fill="#4ad7cb" d="M2 16 12 4h24l10 12-22 25Z"/>
    <path fill="#fff" d="M2 16 12 4h10l-8 12Z"/>
    <path fill="#7cf9ed" d="M14 16 22 4l11 12Z"/>
    <path fill="#bcfff9" d="M22 4h14l-3 12Z"/>
    <path fill="#169f9c" d="M2 16h12l10 25Z"/>
    <path fill="#5ae9e7" d="M14 16h19l-9 25Z"/>
    <path fill="#248cb3" d="M33 16h13L24 41Z"/>
  </svg>;
}

export function Mines({board,enabled,pending,onPick}:{
  board:Board|null;enabled:boolean;pending:boolean;onPick:(tile:number)=>void;
}) {
  const [cursor,setCursor] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const done = !!board?.outcome;
  const activeRound = done ? undefined : board?.round;
  useLayoutEffect(() => {
    if (!activeRound) return;
    const tiles = grid.current?.querySelectorAll('button');
    const first = Array.from(tiles ?? []).find(tile => tile.dataset.face === 'hidden');
    first?.focus({ preventScroll: true });
    first?.closest('.mine-stage')?.scrollIntoView({ block: 'nearest' });
  }, [activeRound]);
  const last = board?.hit ?? board?.picks.at(-1) ?? 12;
  function move(e:KeyboardEvent<HTMLButtonElement>,i:number) {
    const row = Math.floor(i/5)*5;
    const next = ({ArrowRight:row+(i+1)%5, ArrowLeft:row+(i+4)%5, ArrowUp:(i+20)%25, ArrowDown:(i+5)%25,
      Home:row, End:row+4} as Record<string,number>)[e.key];
    if (next===undefined) return;
    e.preventDefault();
    grid.current?.querySelectorAll('button')[next]?.focus();
  }
  return <div className="mine-stage">
    <div className="mine-grid" ref={grid} role="group" aria-label="Mines, five rows of five tiles. Use the arrow keys to move and Enter to reveal." aria-busy={pending}>
      {Array.from({length:25},(_,i)=>{
        const order = board?.picks.indexOf(i) ?? -1;
        const picked = order !== -1;
        const hit = board?.hit === i;
        const bomb = board?.bombs?.includes(i);
        const state = !done && !picked ? 'Hidden' : bomb ? hit ? 'Mine hit' : 'Mine' : picked ? 'Gem '+(order+1) : 'Gem';
        const can = enabled && !picked;
        return <button type="button" key={i} className="mine-tile" data-face={hit?'hit':picked?'gem':done?'open':'hidden'}
          aria-label={'Row '+(Math.floor(i/5)+1)+', column '+(i%5+1)+', '+state} tabIndex={cursor===i && board && !done?0:-1}
          aria-disabled={!can} disabled={!board} onFocus={()=>setCursor(i)} onKeyDown={e=>move(e,i)}
          onClick={()=>{if(can)onPick(i);}} style={{'--ripple':(done&&!picked?ringFrom(last,i,5)*36:0)+'ms'} as CSSProperties}>
          {(done || picked) && <span>{bomb?<Bomb/>:<Crystal/>}{picked && <small>{order+1}</small>}</span>}
        </button>;
      })}
    </div>
    <div className="mine-status" role="status">{!board ? '5 × 5 board' : <>
      <b>{board.picks.length} {board.picks.length === 1?'gem':'gems'}</b>
      <span>{board.outcome==='mine'?'Mine hit':multiplier(board.multiplier)}</span>
    </>}</div>
  </div>;
}

export function Plinko({rows,payouts,drop,round,reduce,rolling}:{
  rows:number; payouts:number[]; drop:Drop|null; round:number; reduce:boolean; rolling:boolean;
}) {
  const width = (rows + 2) * GAP;
  const baseline = TOP + rows * ROW;
  const ball = useRef<SVGGElement>(null);
  const panel = useRef<SVGSVGElement>(null);
  const route = useMemo(()=>drop && plan(drop.path,width),[drop,width]);
  useLayoutEffect(()=>{
    const el=ball.current;
    if (!route || !el) return;
    const frames = route.path.map(({x,y},i)=>({
      transform:'translate('+x+'px,'+y+'px)', offset: i===route.path.length-1 ? 1 : route.times[i],
      easing: i%2===1 ? 'cubic-bezier(0,0.55,0.45,1)' : 'cubic-bezier(.55,0,1,.45)',
    }));
    if (reduce) { el.style.transform=frames.at(-1)!.transform;return; }
    el.style.transform='';
    const motion = el.animate(frames,{duration:route.duration*1000, fill:'both'});
    const flashes = route.pegs.map((peg,i)=>panel.current?.querySelector('[data-peg="'+peg+'"]')?.animate(
      [{opacity:0},{opacity:1,offset:.18},{opacity:0}], {duration:340,delay:route.times[2*i+1]*route.duration*1000}));
    return ()=>{ motion.cancel(); flashes.forEach(f=>f?.cancel()); };
  },[round,route,reduce]);

  return <svg className="drop-stage" role="img" ref={panel} aria-label={'Plinko board. Payouts from left to right, '+payouts.map(short).join(', ')}
    viewBox={'0 0 '+width+' '+(baseline+SLOT+10)}>
    <defs><radialGradient id="ball-sheen" cx=".3" cy=".24" r=".84">
      <stop stopColor="white"/><stop offset=".44" stopColor="#ffda93"/><stop offset="1" stopColor="#ff7643"/>
    </radialGradient></defs>
    {Array.from({length:rows},(_,row)=>Array.from({length:row+3},(_,i)=>{
      const peg = row+'-'+(i-1);
      return <g key={peg} transform={'translate('+(width/2+(i-1-row/2)*GAP)+' '+(TOP+row*ROW)+')'}>
        <circle r={PEG} fill="#c0c9e9"/>
        <circle r={PEG+4} opacity="0" fill="#ffcf86" data-peg={peg}/>
      </g>;
    }))}
    {payouts.map((p,i)=><g key={i} className="pocket" data-landed={!!drop && !rolling && i===drop.slot}
      transform={'translate('+((i+1)*GAP)+' '+baseline+')'}>
      <rect x={-GAP/2+1} y="3" width={GAP-2} height={SLOT} rx="6" fill={p>=1000?'#ff9066':p>=250?'#ffbf7e':p>100?'#907bed':p===100?'#7060be':'#36345b'}/>
      <text y="25" textAnchor="middle" fill={p>=250?'#1b1323':'white'} fontSize={p%10===0?13:11} fontWeight="650">{p/100}</text>
    </g>)}
    <g key={rows} ref={ball} transform={'translate('+(width/2)+' '+BALL+')'}>
      <circle r={BALL+3} fill="#ffc05a" opacity=".18"/><circle r={BALL} fill="url(#ball-sheen)"/>
    </g>
  </svg>;
}

// Slide uses beUI's seeded filler and cover-flow geometry. Only render visible
// cards so even a long spin updates a fixed number of transforms each frame.
export function SlideGame({slide,target,round,rolling,reduce}:{
  slide:Slide|null; target:number; round:number; rolling:boolean; reduce:boolean;
}) {
  const track = useRef<HTMLDivElement>(null);
  const offset = useMotionValue(0);
  const strip = useRef<number[]>([]);
  const goal = useRef(target);
  const last = useRef(0);
  const stop = 32;
  function paint(at:number) {
    const nodes=track.current?.children;
    if(!nodes)return;
    for(let n=0;n<nodes.length;n++){
      const tile = nodes[n] as HTMLElement;
      const index = Math.round(at)+n-5;
      const d=index-at;
      const price=strip.current[index+5] ?? 100;
      const scale=Math.max(.72,1.1-.115*Math.abs(d));
      tile.style.transform='translate(-50%,-50%) translateX('+(d*96)+'px) rotateY('+Math.max(-53,Math.min(53,-d*28))+'deg) scale('+scale+')';
      tile.style.opacity=String(Math.max(0,1-.185*Math.abs(d)));
      tile.dataset.tier=price>=1000?'gold':price>=300?'purple':price>=200?'blue':'slate';
      tile.dataset.target=String(price>=goal.current);
      tile.dataset.center=String(Math.abs(d)<.5);
      const label=multiplier(price);
      if(tile.firstElementChild!.textContent!==label)tile.firstElementChild!.textContent=label;
    }
  }
  useMotionValueEvent(offset,'change',paint);
  useLayoutEffect(()=>{
    goal.current = slide?.target ?? target;
    paint(offset.get());
  },[target,slide,offset]);
  useLayoutEffect(()=>{
    const random=seeded('moomu-'+round+'-'+(slide?.multiplier??0));
    const cards=Array.from({length:stop+11},()=>Math.min(10000,Math.round(decorativeValue(random)*100)));
    if (slide) {
      cards.splice(0,11,...strip.current.slice(last.current,last.current+11));
      cards[stop+5]=slide.multiplier;
      last.current=stop;
    } else {
      cards[5]=100;
      last.current=0;
    }
    strip.current=cards;
    const start=slide&&reduce ? stop : 0;
    offset.jump(start);
    paint(start);
    if (!slide || reduce) return;
    let spin=animate(offset,stop+.14,{duration:2.34,ease:SLIDE_EASE,onComplete:()=>{
      spin=animate(offset,stop,{type:'spring',duration:.28,bounce:.16});
    }});
    return ()=>spin.stop();
  },[slide,round,reduce,offset]);
  return <div className="slide-stage" data-settled={!!slide&&!rolling} data-won={!!slide&&slide.back>0}>
    <div className="slide-track" ref={track} aria-hidden>
      {Array.from({length:11},(_,i)=><div key={i} className="slide-tile"><span/><Check size={15}/></div>)}
    </div>
    <p>{slide&&!rolling ? 'Landed on '+multiplier(slide.multiplier) : 'Target '+multiplier(slide?.target ?? target)}</p>
  </div>;
}
