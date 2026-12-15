import { memo, useEffect, useLayoutEffect, useState } from 'react';
import { growth, timeAt } from '@/components/motion/casino/motion';
import { multiplier, short, type Flight } from './types';

export const modes = ['Plane', 'Tower', 'Balloon'] as const;
export type Mode = typeof modes[number];
const clamp = (n:number) => Math.max(0,Math.min(1,n));
const at = (x:number,y:number,a=0) => 'translate('+x+' '+y+') rotate('+a+')';
const ease = (n:number) => 1 - (1-clamp(n))**3;
const range = (n:number) => Array.from({length:n},(_,i)=>i);

interface Frame {
  time:number;
  impact:number; // seconds since impact, negative during flight
  paid?:number; // exact cash-out time in simulation seconds
  target:number;
  reduce:boolean;
}

// A live receipt never contains the stop. Coast only a short distance beyond
// the most recent server sample, even if a poll stalls. After collecting, run
// the unplayed tail as a short replay independent of the fixed payout.
function useFlight(f: Flight | null | undefined, clock:number, reduce:boolean) {
  const [stamp,setStamp] = useState(0);
  useLayoutEffect(()=>{
    if (!f || reduce) return;
    let id = 0;
    const received = performance.now();
    const end = timeAt((f.stop ?? f.multiplier)/100);
    const paid = timeAt(f.multiplier/100);
    const replay = Math.min(3,Math.max(0,end-paid));
    const tick = () => {
      const now = performance.now();
      if (!f.outcome) {
        const cap = Math.min(timeAt(f.target/100), f.elapsed/1000 + .42);
        const t = (now-clock)/1000;
        setStamp(Math.max(0,Math.min(t,cap)));
        if (t<cap) id = requestAnimationFrame(tick);
      } else {
        const elapsed = (now-received)/1000;
        const time = elapsed < replay ? paid + (end-paid)*elapsed/replay : end + elapsed-replay;
        setStamp(time);
        if (elapsed<replay+1.35) id = requestAnimationFrame(tick);
      }
    };
    tick();
    return ()=>cancelAnimationFrame(id);
  },[f,clock,reduce]);
  const end = f?.outcome ? timeAt((f.stop ?? f.multiplier)/100) : Infinity;
  const now = !f ? 0 : reduce ? (f.outcome ? end+2 : Math.max(0,f.elapsed/1000)) : stamp;
  return {time:Math.min(now,end),impact:now-end};
}

export function Crash({ flight, clock, target, reduce, mode, choose }:{
  flight?:Flight|null; clock:number; target:number; reduce:boolean;
  mode:Mode; choose:(mode:Mode)=>void;
}) {
  const [dismissed,dismiss] = useState<string>();
  const receipt = flight?.round;
  if (receipt && receipt===dismissed) flight=null;
  const {time,impact} = useFlight(flight,clock,reduce);
  const active = flight && !flight.outcome;
  const won = !!flight?.outcome && flight.outcome!=='crash';
  const ended = impact>=0;
  useEffect(()=>{
    if (!ended) return;
    const timer = window.setTimeout(()=>dismiss(receipt),3200);
    return ()=>clearTimeout(timer);
  },[ended,receipt]);
  const paid = won ? timeAt(flight!.multiplier/100) : undefined;
  const goal = flight?.target ?? target;
  const value = ended ? flight!.stop ?? flight!.multiplier : Math.min(flight?.outcome ? Infinity : goal,Math.floor(growth(time)*100+1e-7));
  const label = mode==='Tower' ? 'Collapsed' : mode==='Balloon' ? 'Burst' : 'Crashed';
  const scene = {time,impact,paid,target:goal,reduce};
  const Board = mode==='Plane' ? Plane : mode==='Balloon' ? Balloon : Tower;
  return <div className="flight-area" data-mode={mode} data-result={won?'won':ended?'lost':'open'}>
    <div className="flight-copy">
      <span>{ended ? label : !flight ? 'Ready' : won ? 'After collection' : flight.elapsed<0 ? 'Starting' :
        mode==='Tower' ? 'Building' : mode==='Balloon' ? 'Rising' : 'In flight'}</span>
      <strong>{multiplier(value)}</strong>
      <small>{won ? 'Collected at '+multiplier(flight!.multiplier) : 'Auto collect at '+short(goal)}</small>
    </div>
    <svg viewBox="0 0 640 360" className="flight-chart" aria-hidden>
      <Paint/>
      <Board {...scene}/>
    </svg>
    <div className="flight-styles" role="group" aria-label="Crash style">
      {modes.map(m=><button type="button" key={m} aria-pressed={m===mode} disabled={!!active}
        onClick={()=>{ if(m!==mode) { dismiss(receipt); choose(m); } }}>{m}</button>)}
    </div>
  </div>;
}

const Paint = memo(function Paint(){
  return <defs>
    <linearGradient id="flight-trail" x2="0" y2="1">
      <stop stopColor="#68bdff" stopOpacity=".5"/><stop offset="1" stopColor="#2977ff" stopOpacity="0"/>
    </linearGradient>
    <linearGradient id="flight-hull" x2=".2" y2="1">
      <stop stopColor="white"/><stop offset=".55" stopColor="#cde7ff"/><stop offset="1" stopColor="#7397df"/>
    </linearGradient>
    <linearGradient id="flight-fabric" x1="0" y1=".55" x2=".94" y2=".22">
      <stop stopColor="#b33152"/><stop offset=".45" stopColor="#ff6956"/><stop offset="1" stopColor="#ffb061"/>
    </linearGradient>
    <linearGradient id="flight-floor">
      <stop stopColor="#4c46b7"/><stop offset="1" stopColor="#b0a4ff"/>
    </linearGradient>
    <g id="flight-cloud">
      <path d="M-90 0q10-19 38-16c8-42 69-44 80-3q29-8 37 9q22-3 29 10Z" fill="#ffecd9"/>
    </g>
    <g id="flight-block">
      <path d="M-84-5L-43-22H84L43-5Z" fill="#dfdefe"/>
      <path d="M-84-5H43V17H-84Z" fill="url(#flight-floor)"/>
      <path d="M43-5L84-22V0L43 17Z" fill="#51439c"/>
      <path d="M-74 5H33M48 4L80-9" fill="none" stroke="#1a1b66" strokeWidth="8" strokeDasharray="9 5"/>
      <path d="M-60 5H-51M-18 5H-9M10 5H19" stroke="#ffe69f" strokeWidth="8"/>
      <path d="M-84-5H43L84-22" fill="none" stroke="white" strokeWidth="2"/>
    </g>
  </defs>;
});

function Parachute({x,y,age}:{x:number;y:number;age:number}) {
  const t = Math.min(1.3,age);
  return <g transform={at(x-48*t,y+68*t,Math.sin(t*6)*10)}>
    <path d="M-19-3L0 21L19-3M0 21V-4" stroke="#e9fff7" strokeWidth="1.6" fill="none"/>
    <path d="M-20 0A20 19 0 0 1 20 0Q10-5 0 0Q-10-5-20 0" fill="#71ebcb"/>
    <path d="M-7-2Q-6-19 0-19Q6-19 7-2" fill="#fff"/>
    <rect x="-6" y="18" width="12" height="11" rx="3" fill="#65f1cb"/>
  </g>;
}

function Burst({age,x,y}:{age:number;x:number;y:number}){
  if(age<0 || age>1) return null;
  const spread = ease(age);
  return <g transform={at(x,y)} opacity={1-age}>
    <circle r={12+spread*64} fill="none" stroke="#ffad78" strokeWidth={6*(1-age)}/>
    {range(18).map(i=>{
      const theta=i*2.4, radius=spread*(60+(i%5)*16);
      return <path key={i} transform={at(Math.cos(theta)*radius,Math.sin(theta)*radius+95*age*age,i*67+age*240)}
        d="M-4-4L4-8L2 8Z" fill={['#ff775e','#fff3c8','#ffb358'][i%3]}/>;
    })}
  </g>;
}

const Jet = memo(function Jet(){
  return <g>
    <path d="M-27-4L-52-34L-37-33L7-8Z" fill="#6197ed"/>
    <path d="M-49-6L-67-31L-55-31L-26-10Z" fill="#487af0"/>
    <path d="M-57-6L-42-10H29Q51-10 61 3Q60 11 24 11L-27 8L-57 1Z" fill="url(#flight-hull)"/>
    <path d="M34-9Q46-8 53-2H39Z" fill="#173a88"/>
    <path d="M-18-3H28" stroke="#304c90" strokeWidth="4" strokeDasharray="4 4"/>
    <path d="M-26 4H16L-29 33L-47 33Z" fill="#82b6ff"/>
    <path d="M-47 33L-26 4L4 4Z" fill="#eefaff"/>
    <path d="M-53-1H-35L-56 12H-68Z" fill="#5b90ff"/>
  </g>;
});

function Plane({time,impact,paid,target}:Frame){
  const limit = Math.max(5.5,time*1.18);
  const scale = Math.max(1.3,(growth(time)-1)*1.24);
  const X = (t:number)=>80+515*t/limit;
  const Y = (n:number)=>305-(n-1)*250/scale;
  const x=X(time), y=Y(growth(time));
  const slope = -Math.atan2(growth(time)*250/4.2/scale,515/limit)*180/Math.PI;
  const curve = 'M80 305'+range(34).map(i=>{
    const t=time*(i+1)/34;
    return 'L'+X(t).toFixed(2)+' '+Y(growth(t)).toFixed(2);
  }).join('');
  const guide = Y(target/100);
  const step = limit<7 ? 1 : limit<14 ? 2 : 5;
  const tick = [0.5,1,2,5,10,20,50].find(n=>n*4>=scale) ?? 100;
  return <>
    <g fontSize="17" fill="#b6c6ea">
      {range(Math.floor(limit/step)+1).map(i=><g key={i} transform={at(X(i*step),305)}>
        <path stroke="#c1d5ff19" d="M0 0V-254"/>
        {(i>0 || time>.8 || impact>=0) && <text y="30" textAnchor="middle">{i*step}s</text>}
      </g>)}
      {range(Math.floor(scale/tick)+1).map(i=><g key={i} transform={at(0,Y(1+i*tick))}>
        <path d="M37 0H605" stroke="#c1d5ff20"/>
        {i>0 && Y(1+i*tick)>176 && <text x="38" y="-8">{1+i*tick}×</text>}
      </g>)}
      {guide>34 && <g transform={at(0,guide)}>
        <path d="M266 0H600" stroke="#a9d5ff99" strokeWidth="2" strokeDasharray="6 7"/>
        <text x="594" y="-10" textAnchor="end">{short(target)}</text>
      </g>}
    </g>
    <path d={curve+' V305Z'} fill="url(#flight-trail)"/>
    <path d={curve} stroke={impact>=0?'#ff8b7a':'#81dbff'} strokeWidth="5" strokeLinecap="round" fill="none"/>
    {paid!==undefined && <>
      <circle cx={X(paid)} cy={Y(growth(paid))} r="7" fill="#65f1cb" stroke="#112a48" strokeWidth="3"/>
      <Parachute x={Math.max(97,X(paid))} y={Math.min(247,Y(growth(paid)))} age={time-paid}/>
    </>}
    {impact<0 ? <g transform={at(x,y,slope)}><Jet/></g> :
      <><Burst age={impact} x={x} y={y}/><circle cx={x} cy={y} r="7" fill="#ff8969"/></>}
  </>;
}

function Sky({time}:{time:number}) {
  return <>
    {range(7).map(i=><use href="#flight-cloud" key={i}
      transform={at(42+(i*261)%560,((470+i*127+time*(i%2?35:65))%495)-65)+' scale('+(i%2?.74:1.14)+')'}
      opacity={i%2?.09:.16}/>)}
    <g transform={at(0,Math.min(125,time*33))}>
      <path d="M-100 340L40 235L128 284L232 222L370 312L478 274L585 220L743 336V440H-100Z" fill="#6979b5" opacity=".34"/>
      <path d="M-90 304L32 274L176 333L308 278L486 325L664 258V456H-90Z" fill="#292e62" opacity=".56"/>
    </g>
  </>;
}

// The scale is logarithmic, so fixed distances correspond to equal time.
function Tape({time,target}:{time:number;target:number}){
  const top = Math.floor(time/.5);
  const y = (t:number)=>188+(time-t)*84;
  const guide = y(timeAt(target/100));
  return <g transform="translate(558 0)" fontSize="17" fill="#e6e7ff">
    {range(10).map(i=>{
      const n = top+i-4, pos = y(n*.5);
      if(n<0 || pos<40 || pos>340) return null;
      return <g key={n} transform={at(0,pos)} opacity={.72}>
        <path d={n%2?'M-8 0H0':'M-21 0H0'} stroke="#edeafd" strokeWidth="2"/>
        {n%2===0 && Math.abs(pos-guide)>20 && <text x="9" y="6">{multiplier(Math.round(growth(n*.5)*100))}</text>}
      </g>;
    })}
    {guide>42 && guide<337 && <g transform={at(0,guide)} fill="#ffdfa5">
      <path d="M-44 0H0" stroke="#ffdfa5" strokeWidth="2" strokeDasharray="5 4"/>
      <text x="9" y="6">{short(target)}</text>
    </g>}
    <path d="M-36 181L-25 188L-36 195Z" fill="white"/>
  </g>;
}

const Envelope = memo(function Envelope(){
  return <>
    <path d="M-23 51L-11 94M23 51L11 94M-7 51L-4 94M7 51L4 94" stroke="#ffd6b6" strokeWidth="2"/>
    <path d="M-22 63C-36 35-72 12-72-25A72 68 0 0 1 72-25C72 12 36 35 22 63Z" fill="url(#flight-fabric)"/>
    <path d="M0-93C-60-93-62-36-49 0Q-45 15-18 63H-10C-30 0-42-73 0-93M0-93C60-93 62-36 49 0Q45 15 18 63H10C30 0 42-73 0-93" fill="#ffe2b7"/>
    <path d="M-4 63C-13 6-21-62 0-93C21-62 13 6 4 63Z" fill="#fff4c8"/>
    <path d="M-68-1Q-1 15 68-1L62 11Q0 28-62 11Z" fill="#8b1939" opacity=".25"/>
    <rect x="-22" y="60" width="44" height="8" rx="3" fill="#d55a50"/>
  </>;
});

function Balloon({time,impact,paid,target,reduce}:Frame){
  const sway = reduce ? 0 : Math.sin(time*1.7);
  const x = 398+sway*29;
  const y = 154+69*Math.exp(-time*1.3)+(reduce ? 0 : 6*Math.sin(time*3));
  const fall = Math.max(0,impact);
  return <>
    <Sky time={time}/>
    <Tape time={time} target={target}/>
    {paid!==undefined && <Parachute x={x-85} y={y+48} age={time-paid}/>}
    <g transform={at(x,y,sway*6)}>
      {impact<0 ? <>
        <Envelope/>
        <path d="M0 91Q-10 84 0 71Q10 84 0 91Z" fill="#ffb13c" transform={'translate(0 '+(reduce?0:3*Math.sin(time*21))+')'}/>
      </> : <Burst x={0} y={-10} age={impact}/>}
      <g transform={at(0,94+470*fall**2,fall*165)}>
        <path d="M-14 0H14L10 19H-10Z" fill="#dc7d43"/>
        <rect x="-16" y="-3" width="32" height="7" fill="#ffc87b" rx="2"/>
      </g>
    </g>
  </>;
}

const floorTime = timeAt(1.08);
function Tower({time,impact,paid,target,reduce}:Frame){
  const levels = time/floorTime;
  const count = Math.floor(levels);
  const camera = Math.max(0,(levels-6)*23);
  const floor = paid!==undefined ? Math.floor(paid/floorTime) : -1;
  const floorY = (i:number)=>293-i*23+camera;
  const sway = (i:number)=>reduce ? 0 : Math.min(20,i*1.65)*Math.sin(time*3.7-i*.17);
  return <>
    <Sky time={time*.58}/>
    <Tape time={time} target={target}/>
    <g transform={at(403,320+camera)}>
      <path d="M-127-1L-78-21H128L74 0Z" fill="#9f9de7"/>
      <path d="M-127-1H74V132H-127Z" fill="#433b8c"/>
      <path d="M74-1L128-21V102L74 132Z" fill="#292655"/>
    </g>
    {range(count+1).map(i=>{
      if(floorY(i)>400) return null;
      const age = Math.max(0,impact-Math.min(.52,(count-i)*.055));
      const side = i%2 ? -1 : 1;
      const drop = i===0 || reduce ? 0 : 88*(1-ease((levels-i)/.65));
      const x = 403+sway(i)+side*(age*85+age**2*160);
      const y = floorY(i)-drop+age**2*750;
      return <g key={i} transform={at(x,y,side*age*195)}>
        <use href="#flight-block"/>
        {i===floor && <g transform="translate(-85 3)">
          <path d="M0 18V-42" stroke="#fff" strokeWidth="3"/>
          <path d="M0-43L-40-39L-32-28L-40-16L0-21Z" fill="#64f2c7"/>
        </g>}
      </g>;
    })}
    <Burst x={403} y={floorY(count)} age={impact}/>
  </>;
}
