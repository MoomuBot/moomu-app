import { Button } from '@/components/motion/button/base';
import { memo, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Bomb, Check } from 'lucide-react';
import { animate, useMotionValue, useMotionValueEvent } from 'motion/react';
import { BALL, FIRST_FALL, GAP, PEG, ROW, SLOT, TOP, DETENT, SLIDE_EASE, slidePose, decorativeValue, plan, ringFrom, seeded } from '@/components/motion/casino/motion';
import { LAUNCH_GAP, multiplier, short, type Board, type Slide } from './types';
import type { Launch } from './useDrops';

function Crystal() {
  return <svg viewBox="0 0 48 44" aria-hidden>
    <path fill="#ced2d9" d="M2 16 12 4h24l10 12-22 25Z"/>
    <path fill="#fff" d="M2 16 12 4h10l-8 12Z"/>
    <path fill="#c2c6cc" d="M14 16 22 4l11 12Z"/>
    <path fill="#f7f8fa" d="M22 4h14l-3 12Z"/>
    <path fill="#828891" d="M2 16h12l10 25Z"/>
    <path fill="#edf0f5" d="M14 16h19l-9 25Z"/>
    <path fill="#a3aab5" d="M33 16h13L24 41Z"/>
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
    if (e.repeat && (e.key===' ' || e.key==='Enter')) e.preventDefault();
    const row = Math.floor(i/5)*5;
    const next = ({ArrowRight:row+(i+1)%5, ArrowLeft:row+(i+4)%5, ArrowUp:(i+20)%25, ArrowDown:(i+5)%25,
      Home:row, End:row+4} as Record<string,number>)[e.key];
    if (next===undefined) return;
    e.preventDefault();
    grid.current?.querySelectorAll('button')[next]?.focus({ preventScroll:true });
  }
  return <div className="mine-stage">
    <div className="mine-grid" ref={grid} role="group" aria-label="Mines, five rows of five tiles. Use the arrow keys to move and Enter to reveal." aria-busy={pending}>
      {Array.from({length:25},(_,i)=>{
        const order = board?.picks.indexOf(i) ?? -1;
        const picked = order !== -1;
        const hit = board?.hit === i;
        const bomb = board?.bombs?.includes(i);
        const state = !done && !picked ? 'Hidden' : bomb ? hit ? 'Mine hit' : 'Mine' : picked ? 'Gem '+(order+1) : 'Gem';
        const can = enabled && !pending && !!board && !done && !picked;
        return <Button variant="plain" type="button" key={i} className="mine-tile" data-face={hit?'hit':picked?'gem':done?'open':'hidden'}
          aria-label={'Row '+(Math.floor(i/5)+1)+', column '+(i%5+1)+', '+state} tabIndex={cursor===i && board && !done?0:-1}
          aria-disabled={!can} disabled={!board} onFocus={()=>setCursor(i)} onKeyDown={e=>move(e,i)}
          onClick={()=>{if(can)onPick(i);}} style={{'--ripple':(done&&!picked?ringFrom(last,i,5)*36:0)+'ms'} as CSSProperties}>
          {(done || picked) && <span>{bomb?<Bomb/>:<Crystal/>}{picked && <small>{order+1}</small>}</span>}
        </Button>;
      })}
    </div>
    <div className="mine-status" role="status">{!board ? '5 × 5 board' : <>
      <b>{board.picks.length} {board.picks.length === 1?'gem':'gems'}</b>
      <span>{board.outcome==='mine'?'Mine hit':multiplier(board.multiplier)}</span>
    </>}</div>
  </div>;
}

// Keep the peg field out of React updates as individual balls land.
const PegField = memo(function PegField({rows, width}:{rows:number; width:number}) {
  return <g>{Array.from({length:rows},(_,row)=>Array.from({length:row+3},(_,i)=>{
    const peg = row+'-'+(i-1);
    return <g key={peg} transform={'translate('+(width/2+(i-1-row/2)*GAP)+' '+(TOP+row*ROW)+')'}>
      <circle r={PEG} fill="#afb4be"/>
      <circle r={PEG*3.5} opacity="0" fill="url(#peg-glow)" data-peg={peg}/>
    </g>;
  }))}</g>;
});

type Land = (id:number,index:number)=>void;

// Keep each ball on a separate timeline. The first fall needs no random
// outcome. Everything after the first peg follows the confirmed path.
const Falling = memo(function Falling({id,index,started,path,width,reduce,land}:{
  id:number; index:number; started:number; path?:number[]; width:number; reduce:boolean; land:Land;
}) {
  const ref = useRef<SVGGElement>(null);
  useLayoutEffect(()=>{
    const ball = ref.current!;
    const board = ball.ownerSVGElement!;
    const elapsed = performance.now()-started;
    const delay = Math.max(-FIRST_FALL*1000,index*LAUNCH_GAP*1000-elapsed);
    if (reduce || !ball.animate) {
      if (path) land(id,index);
      return;
    }
    if (!path) {
      const intro = ball.animate([
        {transform:'translate('+width/2+'px,'+BALL+'px)',opacity:1},
        {transform:'translate('+width/2+'px,'+(TOP-PEG-BALL)+'px)',opacity:1},
      ],{duration:FIRST_FALL*1000,delay,easing:'cubic-bezier(.55,0,1,.45)',fill:'forwards'});
      return ()=>intro.cancel();
    }
    const route = plan(path,width);
    const duration = route.duration*1000;
    const motion = ball.animate(route.path.map(({x,y},j)=>({
      transform:'translate('+x+'px,'+y+'px)', opacity:1, offset:j===route.path.length-1 ? 1 : route.times[j],
      easing: j%2===1 ? 'cubic-bezier(0,0.55,0.45,1)' : 'cubic-bezier(.55,0,1,.45)',
    })),{duration,delay});
    motion.onfinish=()=>{
      const pocket=board.querySelector('[data-pocket="'+route.slot+'"]');
      pocket?.animate([
        {transform:'translateY(0)',filter:'brightness(1)'},
        {transform:'translateY(3px)',filter:'brightness(1.65)',offset:.22},
        {transform:'translateY(0)',filter:'brightness(1)'},
      ],{duration:190,easing:'ease-out'});
      land(id,index);
    };
    const lights=route.pegs.map((peg,j)=>board.querySelector('[data-peg="'+peg+'"]')!
      .animate([{opacity:0},{opacity:1,offset:.14},{opacity:0}],{
        duration:220,delay:delay+route.times[2*j+1]*duration,composite:'add',
      }));
    return ()=>{motion.onfinish=null;motion.cancel();lights.forEach(a=>a.cancel());};
  },[id,index,started,path,width,reduce,land]);

  return <g ref={ref} data-ball={id+'-'+index} opacity="0">
    <circle r={BALL+3} fill="#e0e4ee" opacity=".18"/>
    <circle r={BALL} fill="url(#ball-sheen)"/>
  </g>;
});

export function Plinko({rows,payouts,drops,land,reduce}:{
  rows:number; payouts:number[]; drops:Launch[]; land:Land; reduce:boolean;
}) {
  const width = (rows + 2) * GAP;
  const baseline = TOP + rows * ROW;
  return <svg className="drop-stage" role="img" aria-label={'Plinko board. Payouts from left to right, '+payouts.map(short).join(', ')}
    viewBox={'0 0 '+width+' '+(baseline+SLOT+10)}>
    <defs>
      <radialGradient id="ball-sheen" cx=".3" cy=".24" r=".84">
        <stop stopColor="white"/><stop offset=".44" stopColor="#e3e7ec"/><stop offset="1" stopColor="#8a919b"/>
      </radialGradient>
      <radialGradient id="peg-glow">
        <stop offset=".3" stopColor="#ffffff"/><stop offset=".36" stopColor="#dfe4eb" stopOpacity=".74"/>
        <stop offset="1" stopColor="#cad1db" stopOpacity="0"/>
      </radialGradient>
    </defs>
    <PegField rows={rows} width={width}/>
    {payouts.map((p,i)=><g key={i} className="pocket"
      transform={'translate('+((i+1)*GAP)+' '+baseline+')'}>
      <title>{short(p)}</title>
      <g data-pocket={i}>
        <rect x={-GAP/2+1} y="3" width={GAP-2} height={SLOT} rx="6" fill={p>=1000?'#edefef':p>=250?'#b9bfc9':p>100?'#555b65':p===100?'#41464e':'#30333a'}/>
        <text y="25" textAnchor="middle" fill={p>=250?'#15171a':'#fff'} fontSize={String(p/100).length>3 ? 14 : 16} fontWeight="650">{p/100}</text>
      </g>
    </g>)}
    {drops.flatMap(({id,started,flying,result})=>flying.map(index=>
      <Falling key={id+'-'+index} id={id} started={started} index={index} width={width}
        path={result?.balls ? result.balls[index].path : result?.path} land={land} reduce={reduce}/>))}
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
      const index = Math.round(at)+n-5;
      const tile = nodes[(index+5)%nodes.length] as HTMLElement;
      const d=index-at;
      const price=strip.current[index+5] ?? 100;
      const pose=slidePose(d);
      tile.style.transform=pose.transform;
      tile.style.opacity=pose.opacity;
      const center=String(Math.abs(d)<.5);
      if(tile.dataset.center!==center)tile.dataset.center=center;
      const qualifies=String(price>=goal.current);
      if(tile.dataset.target!==qualifies)tile.dataset.target=qualifies;
      if(tile.dataset.value!==String(price)){
        tile.dataset.value=String(price);
        tile.dataset.tier=price>=1000?'gold':price>=300?'purple':price>=200?'blue':'slate';
        tile.firstElementChild!.textContent=multiplier(price);
      }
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
      if (strip.current.length) cards.splice(0,11,...strip.current.slice(last.current,last.current+11));
      cards[stop+5]=slide.multiplier;
      last.current=stop;
    } else {
      cards[5]=100;
      last.current=0;
    }
    strip.current=cards;
    const start=slide&&(reduce || !rolling) ? stop : 0;
    offset.jump(start);
    paint(start);
    if (!slide || reduce || !rolling) return;
    let spin=animate(offset,stop+.14,{duration:2.34,ease:SLIDE_EASE,onComplete:()=>{
      spin=animate(offset,stop,DETENT);
    }});
    return ()=>spin.stop();
  },[slide,round,reduce,rolling,offset]);
  return <div className="slide-stage" data-settled={!!slide&&!rolling} data-won={!!slide&&slide.back>0}>
    <div className="slide-track" ref={track} aria-hidden>
      {Array.from({length:11},(_,i)=><div key={i} className="slide-tile"><span/><Check size={15}/></div>)}
    </div>
    <p>{slide&&!rolling ? 'Landed on '+multiplier(slide.multiplier) : 'Target '+multiplier(slide?.target ?? target)}</p>
  </div>;
}
