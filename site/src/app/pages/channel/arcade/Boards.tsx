import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { Bomb, Check } from 'lucide-react';
import { animate, useMotionValue, useMotionValueEvent } from 'motion/react';
import { BALL, GAP, PEG, ROW, SLOT, TOP, DETENT, SLIDE_EASE, slidePose, decorativeValue, plan, ringFrom, seeded } from '@/components/motion/casino/motion';
import { LAUNCH_GAP, multiplier, short, type Board, type Drop, type Slide } from './types';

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

function PlinkoBall({count=1}:{count?:number}) {
  const radius = count>1 ? BALL+4 : BALL;
  return <>
    <circle r={radius+3} fill="#e0e4ee" opacity=".18"/>
    <circle r={radius} fill="url(#ball-sheen)"/>
    {count>1 && <text y="5" textAnchor="middle" fill="#15161a" fontSize={count>9 ? 13 : 15} fontWeight="760">{count}</text>}
  </>;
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

export function Plinko({rows,payouts,drop,round,reduce,rolling}:{
  rows:number; payouts:number[]; drop:Drop|null; round:number; reduce:boolean; rolling:boolean;
}) {
  const width = (rows + 2) * GAP;
  const baseline = TOP + rows * ROW;
  const panel = useRef<SVGSVGElement>(null);
  const routes = useMemo(()=>(drop ? drop.balls ? drop.balls : [drop] : []).map(b=>plan(b.path,width)),[drop,width]);
  const [landed,setLanded] = useState({round:-1,count:0});
  const moving = rolling && !reduce;
  const arrived = !moving ? routes.length : landed.round===round ? landed.count : 0;
  const hits = payouts.map(()=>0);
  for (const route of routes.slice(0,arrived)) hits[route.slot]++;
  useLayoutEffect(()=>{
    const board=panel.current;
    if (!moving || !board || !routes.length) return;
    const balls=board.querySelectorAll('[data-ball]');
    const pockets=board.querySelectorAll('[data-pocket]');
    const animations:Animation[]=[];
    const lights = new Map<string, SVGCircleElement>();
    const contacts = new Map<string, number[]>();
    board.querySelectorAll<SVGCircleElement>('[data-peg]').forEach(node=>lights.set(node.dataset.peg!,node));
    routes.forEach((route,index)=>{
      const delay = index*(LAUNCH_GAP*1000);
      const duration = route.duration*1000;
      const frames = route.path.map(({x,y},i)=>({
        transform:'translate('+x+'px,'+y+'px)', opacity:1, offset:i===route.path.length-1 ? 1 : route.times[i],
        easing: i%2===1 ? 'cubic-bezier(0,0.55,0.45,1)' : 'cubic-bezier(.55,0,1,.45)',
      }));
      const motion = balls[index].animate(frames,{duration,delay});
      // Every path has the same number of rows, so balls arrive in launch order.
      motion.onfinish=()=>setLanded(last=>last.round===round && last.count>index ? last : {round,count:index+1});
      animations.push(motion);
      route.pegs.forEach((peg,i)=>{
        const instant=delay+route.times[2*i+1]*duration;
        const hits=contacts.get(peg);
        if (hits) hits.push(instant);
        else contacts.set(peg,[instant]);
      });
      animations.push(pockets[route.slot].animate([
        {transform:'translateY(0)'},{transform:'translateY(3px)',offset:.28},{transform:'translateY(0)'},
      ],{duration:190,delay:delay+duration,easing:'ease-out'}));
    });
    // A single timeline per peg keeps repeated hits from fighting over opacity.
    for (const [peg,hits] of contacts) {
      const end=hits.at(-1)!+220;
      const frames=hits.flatMap((hit,i)=>{
        const until=Math.min(hit+220,hits[i+1] ?? end);
        return [{opacity:0,offset:hit/end},{opacity:1,offset:(hit+30)/end},{opacity:0,offset:until/end}];
      });
      animations.push(lights.get(peg)!.animate(frames,{duration:end}));
    }
    return ()=>animations.forEach(a=>{a.onfinish=null;a.cancel();});
  },[round,routes,moving]);

  const results = hits.flatMap((n,i)=>n ? [n+' '+(n===1?'ball':'balls')+' at '+short(payouts[i])] : []);
  return <svg className="drop-stage" role="img" ref={panel} aria-label={'Plinko board. Payouts from left to right, '+payouts.map(short).join(', ')+'. '+results.join(', ')}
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
    {payouts.map((p,i)=><g key={i} className="pocket" data-landed={hits[i]>0} data-hits={hits[i]}
      transform={'translate('+((i+1)*GAP)+' '+baseline+')'}>
      <title>{short(p)}{hits[i]>0 ? ' · '+hits[i]+(hits[i]===1?' ball':' balls') : ''}</title>
      <g data-pocket={i}>
        <rect x={-GAP/2+1} y="3" width={GAP-2} height={SLOT} rx="6" fill={p>=1000?'#edefef':p>=250?'#b9bfc9':p>100?'#555b65':p===100?'#41464e':'#30333a'}/>
        <text y="25" textAnchor="middle" fill={p>=250?'#15171a':'#fff'} fontSize={String(p/100).length>3 ? 14 : 16} fontWeight="650">{p/100}</text>
      </g>
      {hits[i]>0 && <g transform={'translate(0 '+(3-BALL)+')'}><PlinkoBall count={hits[i]}/></g>}
    </g>)}
    {!routes.length && <g transform={'translate('+(width/2)+' '+BALL+')'}><PlinkoBall/></g>}
    {moving && routes.map((_,i)=><g key={i} data-ball={i} opacity="0"><PlinkoBall/></g>)}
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
