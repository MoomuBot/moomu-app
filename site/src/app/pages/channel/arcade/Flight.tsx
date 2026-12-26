import { Button } from '@/components/motion/button/base';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import { GROWTH, PULSE, growth, timeAt } from '@/components/motion/casino/motion';
import { multiplier, short, type Flight } from './types';

export const modes = ['Plane', 'Tower', 'Balloon'] as const;
export type Mode = typeof modes[number];
const clamp = (n:number) => Math.max(0,Math.min(1,n));
const W = 640, H = 360;
type Context = CanvasRenderingContext2D;

interface Frame {
  time: number;
  impact: number; // seconds since impact, negative during flight
  paid?: number; // locked collection time, independent of the replay
  target: number;
  reduce: boolean;
}

export function Crash({ flight, clock, target, reduce, mode, choose }:{
  flight?:Flight|null; clock:number; target:number; reduce:boolean;
  mode:Mode; choose:(mode:Mode)=>void;
}) {
  const [dismissed,dismiss] = useState<string>();
  const [finished,finish] = useState<string>();
  const receipt = flight?.round;
  if (receipt && receipt===dismissed) flight=null;
  const active = flight && !flight.outcome;
  const won = !!flight?.outcome && flight.outcome!=='crash';
  const lost = flight?.outcome==='crash';
  const goal = flight?.target ?? target;
  const stop = flight?.outcome ? flight.stop ?? flight.multiplier : undefined;
  const end = stop ? timeAt(stop/100) : Infinity;
  const paid = won ? timeAt(flight!.multiplier/100) : undefined;
  const replay = paid===undefined || reduce ? 0 : Math.min(3,Math.max(0,end-paid));
  const canvas = useRef<HTMLCanvasElement>(null);
  const display = useRef<HTMLElement>(null);
  const redraw = useRef<() => void>(()=>{});

  // Fit the same scene into every stage. Only allocate a new bitmap when the
  // layout changes, never during a game tick or a network update.
  useLayoutEffect(()=>{
    const panel = canvas.current!;
    const resize = () => {
      const ratio = Math.min(devicePixelRatio,2);
      panel.width = Math.max(1,Math.round(panel.clientWidth*ratio));
      panel.height = Math.max(1,Math.round(panel.clientHeight*ratio));
      redraw.current();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(panel);
    resize();
    return ()=>observer.disconnect();
  },[]);

  // Keep animation out of the React render loop. A live receipt never exposes
  // the stop. Coast at most 420ms beyond the server's last sample if it stalls.
  useLayoutEffect(()=>{
    const panel = canvas.current!;
    const ctx = panel.getContext('2d');
    if (!ctx) return;
    const family = getComputedStyle(panel).fontFamily;
    const received = performance.now();
    const limit = Math.min(timeAt(goal/100), (flight?.elapsed ?? 0)/1000 + .42);
    const draw = mode==='Plane' ? plane : mode==='Tower' ? tower : balloon;
    let raf = 0;
    let value = -1;
    const tick = () => {
      const now = performance.now();
      let t = 0;
      if (flight?.outcome) {
        const age = (now-received)/1000;
        t = reduce ? end+2 : age<replay ? paid!+(end-paid!)*age/replay : end+age-replay;
        if (t<end+1.25) raf=requestAnimationFrame(tick);
      } else if (flight) {
        const elapsed = (now-clock)/1000;
        t = Math.max(0,reduce ? flight.elapsed/1000 : Math.min(elapsed,limit));
        if (!reduce && elapsed<limit) raf=requestAnimationFrame(tick);
      }
      const time = Math.min(t,end);
      const next = flight?.outcome ? flight.multiplier : Math.min(goal,Math.floor(growth(time)*100+1e-7));
      if (value!==next) {
        display.current!.textContent=multiplier(next);
        value=next;
      }
      const {width,height} = panel;
      const scale = Math.min(width/W,height/H);
      ctx.clearRect(0,0,width,height);
      ctx.save();
      ctx.setTransform(scale,0,0,scale,(width-W*scale)/2,(height-H*scale)/2);
      const font = Math.max(16,Math.min(22,10*Math.min(devicePixelRatio,2)/scale));
      ctx.font='500 '+font+'px '+family;
      ctx.lineJoin=ctx.lineCap='round';
      draw(ctx,{time,impact:t-end,target:goal,paid,reduce});
      ctx.restore();
    };
    redraw.current=()=>{cancelAnimationFrame(raf);tick();};
    tick();
    return ()=>cancelAnimationFrame(raf);
  },[flight,clock,mode,goal,paid,replay,end,reduce]);

  useEffect(()=>{
    if (!stop) return;
    const complete = window.setTimeout(()=>finish(receipt),replay*1000);
    const clear = window.setTimeout(()=>dismiss(receipt),3200+replay*1000);
    return ()=>{clearTimeout(complete);clearTimeout(clear);};
  },[stop,receipt,replay]);

  const label = mode==='Tower' ? 'Collapsed' : mode==='Balloon' ? 'Burst' : 'Crashed';
  return <div className="flight-area" data-mode={mode} data-result={won?'won':lost?'lost':'open'}>
    <div className="flight-copy">
      <span>{lost ? label : won ? 'Collected' : !flight ? 'Ready' : flight.elapsed<0 ? 'Starting' :
        mode==='Tower' ? 'Building' : mode==='Balloon' ? 'Rising' : 'In flight'}</span>
      <motion.strong ref={display} initial={false}
        animate={reduce ? {scale:1,x:0} : won ? {scale:[1.06,1],x:0} : lost ? {scale:1,x:[0,-4,3,-1,0]} : {scale:1,x:0}}
        transition={won ? PULSE : {duration:.28}}/>
      <small>{won && stop ? (finished===receipt || !replay ? 'Stopped at '+multiplier(stop) : 'Watching the finish') :
        'Auto collect at '+short(goal)}</small>
    </div>
    <canvas ref={canvas} className="flight-chart" aria-hidden/>
    <div className="flight-styles" role="group" aria-label="Crash style">
      {modes.map(m=><Button variant="plain" type="button" key={m} aria-pressed={m===mode} disabled={!!active}
        onClick={()=>{ if(m!==mode) { dismiss(receipt); choose(m); } }}>{m}</Button>)}
    </div>
  </div>;
}

// Reuse vector paths for the illustrations. Motion uses beUI's logarithmic
// tape and 1.08× tower steps, driven entirely by the channel's receipt.
const paths = new Map<string,Path2D>();
function shape(c:Context,d:string,fill:string|CanvasGradient) {
  let path=paths.get(d);
  if (!path) { path=new Path2D(d); paths.set(d,path); }
  c.fillStyle=fill;
  c.fill(path);
}
function line(c:Context,x:number,y:number,toX:number,toY:number,color:string,width=1) {
  c.strokeStyle=color;
  c.lineWidth=width;
  c.beginPath(); c.moveTo(x,y); c.lineTo(toX,toY); c.stroke();
}
function pin(c:Context,x:number,y:number) {
  c.beginPath(); c.arc(x,y,6,0,Math.PI*2);
  c.fillStyle='#fff'; c.fill();
  c.strokeStyle='#1d1e21'; c.lineWidth=2.5; c.stroke();
}
function fragments(c:Context,x:number,y:number,age:number) {
  if (age<0 || age>1) return;
  for (let i=0;i<12;i++) {
    const a=i*2.4, radius=(1-(1-age)**3)*(40+i%5*16);
    c.save();
    c.globalAlpha=1-age;
    c.translate(x+Math.cos(a)*radius,y+Math.sin(a)*radius+125*age*age);
    c.rotate(a+age*5);
    shape(c,'M-5 -3L6 -7L2 10Z',i%3===0?'#fff':'#aeb5be');
    c.restore();
  }
}

// The camera eases into tracking the plane instead of snapping when it
// reaches an axis limit. The curve and collection mark share the same scale.
function plane(c:Context,{time,impact,paid,target,reduce}:Frame) {
  const m = growth(time);
  const limit = Math.cbrt(Math.hypot(6**3,(time*1.16)**3));
  const scale = Math.cbrt(Math.hypot(1.25**3,((m-1)*1.25)**3));
  const X = (t:number)=>82+504*t/limit;
  const Y = (v:number)=>294-(v-1)*252/scale;
  const x=X(time), y=Y(m);
  const step = limit<8 ? 1 : limit<16 ? 2 : 5;
  const tick = [.5,1,2,5,10,20,50].find(n=>n*4>=scale) ?? 100;
  c.fillStyle='#aaafb8';
  c.textAlign='center';
  for (let i=0;i<=limit;i+=step) {
    const at=X(i);
    line(c,at,294,at,at<270 ? 176 : 52,'#ffffff12');
    if (Math.abs(at-x)>56 || y<267) c.fillText(i+'s',at,337);
  }
  c.textAlign='left';
  for (let i=0;i<=scale;i+=tick) {
    const at=Y(1+i);
    line(c,at<174 ? 270 : 42,at,605,at,'#ffffff17');
    if (i && at>185) c.fillText((1+i)+'×',42,at-9);
  }
  const guide=Y(target/100);
  if (guide>55 && guide<293) {
    c.setLineDash([5,7]);
    line(c,282,guide,597,guide,'#ffffff75',1.5);
    c.setLineDash([]);
    c.textAlign='right'; c.fillStyle='#f2f3f5';
    c.fillText(short(target),596,guide-10);
  }
  if (time>0) {
    c.beginPath(); c.moveTo(82,294);
    for(let i=1;i<=42;i++) {
      const t=time*i/42;
      c.lineTo(X(t),Y(growth(t)));
    }
    c.strokeStyle=impact>=0?'#a6abb4':'#e6e9ef'; c.lineWidth=3.5; c.stroke();
    const trail=c.createLinearGradient(0,y,0,294);
    trail.addColorStop(0,'#f7f9ff48'); trail.addColorStop(1,'#c5cbd904');
    c.lineTo(x,294); c.fillStyle=trail; c.fill();
  }
  if (paid!==undefined) pin(c,X(paid),Y(growth(paid)));
  if (impact>=0 && !reduce) {
    fragments(c,x,y,impact);
    pin(c,x,y);
    return;
  }
  c.translate(x,y);
  c.rotate(-Math.atan2(m*GROWTH*252/scale,504/limit));
  const wing=c.createLinearGradient(-44,0,60,0);
  wing.addColorStop(0,'#98a0ad'); wing.addColorStop(1,'#fdfdff');
  shape(c,'M-58 -30L62 0L-30 1Z','#f8f9fa');
  shape(c,'M-30 1L62 0L-41 18Z','#68717f');
  shape(c,'M-41 18L-16 16L62 0L-29 9Z','#abb1b9');
  shape(c,'M-29 9L62 0L-23 37Z',wing);
  line(c,-29,9,61,0,'#fff',1.5);
}

function altitude(c:Context,f:Frame,center:number,pixelsPerSecond:number) {
  const {time,target,paid}=f;
  const y=(seconds:number)=>center+(time-seconds)*pixelsPerSecond;
  const guide=y(timeAt(target/100));
  const cash=paid===undefined ? Infinity : y(paid);
  c.textAlign='left';
  const start=Math.max(0,Math.floor(time*4-4*H/pixelsPerSecond));
  for (let i=start; i<=start+Math.ceil(8*H/pixelsPerSecond); i++) {
    const at=y(i/4);
    if(at<45 || at>337) continue;
    c.globalAlpha=.9*clamp(Math.min(at-45,337-at)/46);
    line(c,i%4 ? 546 : 533,at,554,at,'#dfe3eb',1.7);
    if(i%4===0 && Math.abs(guide-at)>20 && Math.abs(cash-at)>20) {
      c.fillStyle='#d5d8df';
      c.fillText(multiplier(Math.round(growth(i/4)*100)),562,at+6,76);
    }
  }
  c.globalAlpha=1;
  if(guide>59 && guide<330 && Math.abs(cash-guide)>20) {
    c.setLineDash([5,5]);
    line(c,505,guide,554,guide,'#fff',2);
    c.setLineDash([]);
    c.fillStyle='white';
    c.fillText(short(target),562,guide+6,76);
  }
  if(cash>46 && cash<336) pin(c,540,cash);
  c.save();
  c.translate(516,center);
  shape(c,'M0 -7L12 0L0 7Z','#fff');
  c.restore();
}

function balloon(c:Context,f:Frame) {
  const {time,impact,reduce}=f;
  const lift=1-(1-clamp(time/1.5))**3;
  const sway=reduce ? 0 : lift*Math.sin(time*1.55);
  const x=395+17*sway, y=216-69*lift;
  const distance = reduce ? 0 : 53*time+Math.min(time,16)**2*1.8;
  for (let i=0;i<8;i++) {
    c.save();
    c.translate(109+(i*191)%370,(i*133+distance*(i%2 ? .74 : 1.2))%516-65);
    const size=i%2 ? .7 : 1.2;
    c.scale(size,size);
    shape(c,'M-82 0Q-70 -14 -52 -12C-39 -44 5 -40 12 -15C40 -34 61 -23 62 -7Q81 -6 91 0Z',i%2?'#eef1f914':'#eef1f90b');
    c.restore();
  }
  altitude(c,f,y,74);
  c.fillStyle='rgba(255,255,255,' + .13*(1-lift)+')';
  c.beginPath(); c.ellipse(395,339,57,5,0,0,2*Math.PI); c.fill();
  c.translate(x,y); c.rotate(sway*.063);
  if (impact<0 || reduce) {
    for (const k of [-1,1]) {
      line(c,k*22,54,k*10,94,'#e3e6ec',1.6);
      line(c,k*8,61,k*4,94,'#9ea3ae',1.4);
    }
    const silk=c.createRadialGradient(-29,-61,5,0,-37,103);
    silk.addColorStop(0,'#fff'); silk.addColorStop(.56,'#e1e6ed'); silk.addColorStop(1,'#6e7886');
    shape(c,'M-23 63C-42 26-77 11-77-28C-77-117 77-117 77-28C77 11 42 26 23 63Z',silk);
    shape(c,'M0 -95C-65 -94 -66 -25 -56 3Q-53 17-21 63H-13C-40 0-47-77 0-95M0 -95C65 -94 66 -25 56 3Q53 17 21 63H13C40 0 47-77 0-95','#20252dba');
    shape(c,'M-5 63C-18 4-21-76 0-95C21-76 18 4 5 63Z','#272d37bf');
    shape(c,'M-76-18Q0 11 76-18L74-11Q0 18-74-11Z','#fff5');
    c.fillStyle='#abb1bb'; c.fillRect(-23,61,46,7);
    if (time && !reduce) {
      c.save(); c.translate(0,Math.sin(time*18)*2);
      shape(c,'M0 93Q-9 84 0 70Q9 84 0 93Z','#fff'); c.restore();
    }
  } else fragments(c,0,-18,impact);
  const fall=reduce ? 0 : Math.max(0,impact);
  c.translate(0,95+450*fall*fall);
  c.rotate(fall*2.5);
  shape(c,'M-16 0H16L12 19H-12Z','#999fa9');
  c.fillStyle='#f7f8fa'; c.fillRect(-17,-3,34,6);
}

const floorTime=timeAt(1.08);
function tower(c:Context,f:Frame) {
  const {time,impact,paid,reduce}=f;
  const levels=time/floorTime;
  const top=Math.floor(levels);
  const pitch=24;
  const camera=Math.max(0,levels-7)*pitch;
  const y=(level:number)=>283-level*pitch+camera;
  const flag=paid===undefined ? -1 : Math.floor(paid/floorTime);
  altitude(c,f,y(levels),pitch/floorTime);

  c.save();
  c.translate(387,316+camera);
  shape(c,'M-135 -8L-88 -30H139L91 -8Z','#767e8a');
  shape(c,'M-135 -8H91V14H-135Z','#363a43');
  shape(c,'M91 -8L139 -30V-8L91 14Z','#252830');
  line(c,-135,-8,91,-8,'#f9faff99',1.5);
  c.restore();

  for (let i=Math.max(0,top-12);i<=top;i++) {
    const age=reduce ? 0 : Math.max(0,impact-(top-i)*.05);
    if (age>.86 || y(i)>H+44) continue;
    const side=i%2 ? -1 : 1;
    const sway=reduce ? 0 : Math.min(10,i)*Math.sin(time*2.2-i*.17);
    const bounce=clamp((levels-i)/.8);
    const drop=i===0 || reduce ? 0 : 72*(1-bounce)**3-4*Math.sin(bounce*Math.PI);
    const x=387+sway+side*(3+age*65+age**2*170);
    c.save();
    c.translate(x,y(i)-drop+age**2*760);
    c.rotate(side*age*3);
    c.scale(1-.035*(i%4),1);
    const face=c.createLinearGradient(-96,0,54,0);
    face.addColorStop(0,'#acb3bf'); face.addColorStop(.55,'#585f6a'); face.addColorStop(1,'#8e949f');
    shape(c,'M-95-4L-56-22H95L56-4Z','#dfe3ea');
    shape(c,'M-95-4H56V17H-95Z',face);
    shape(c,'M56-4L95-22V-1L56 17Z','#444a54');
    line(c,-95,-4,56,-4,'#f3f6fd',2);
    line(c,56,-4,95,-22,'#adb5c5',2);
    for(let col=0;col<12;col++) {
      c.fillStyle=(col+i*5)%7===0 ? '#fcfdff' : '#202329';
      c.fillRect(-89+col*12,2,9,9);
    }
    line(c,62,5,90,-8,'#23262d',8);
    if(i===flag) {
      line(c,-91,12,-91,-38,'#fff',2.5);
      shape(c,'M-91-37L-127-33L-121-23L-127-12L-91-16Z','#f4f5f7');
    }
    c.restore();
  }
  if (!reduce) fragments(c,387,y(top),impact);
}
