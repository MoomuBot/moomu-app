import { useEffect, useRef, useState } from 'react';
import { Blocks, Plane, CircleFadingArrowUp } from 'lucide-react';
import { growth, timeAt } from '@/components/motion/casino/motion';
import { multiplier, short, type Flight } from './types';

const styles = [['Flight',Plane],['Balloon',CircleFadingArrowUp],['Tower',Blocks]] as const;
const width = 640, height = 360;

// One clock for the curve and the readout. The server settles the round.
// Animate SVG attributes directly, keeping frame work out of React.
export function Crash({ flight, clock, target, reduce }:{
  flight?: Flight | null; clock: number; target: number; reduce: boolean;
}) {
  const [mode,setMode] = useState(0);
  const line = useRef<SVGPathElement>(null);
  const area = useRef<SVGPathElement>(null);
  const nose = useRef<SVGGElement>(null);
  const value = useRef<HTMLSpanElement>(null);
  const floors = useRef<SVGGElement>(null);
  const active = flight && !flight.outcome;
  const lost = flight?.outcome === 'crash';
  const goal = flight?.target ?? target;
  const settled = flight?.outcome;
  useEffect(() => {
    let frame = 0;
    let previous = -1;
    const duration = timeAt(goal/100);
    function paint() {
      const seconds = Math.max(0, (performance.now() - clock)/1000);
      const point = active ? Math.min(goal, Math.floor(100 * growth(seconds))) : flight?.multiplier ?? 100;
      if (point !== previous) {
        previous = point;
        const progress = !flight ? .73 : Math.min(1, timeAt(point/100)/duration);
        const k = reduce && active ? 0 : progress;
        const x = 34 + 544*k;
        const y = 304 - 34*k - 205*k*k;
        const curve = 'M34 304 Q' + (34 + 272*k) + ' ' + (304 - 17*k) + ' ' + x + ' ' + y;
        line.current?.setAttribute('d',curve);
        area.current?.setAttribute('d',curve+' V329 H34 Z');
        nose.current?.setAttribute('transform','translate('+x+' '+y+') rotate(' +
          (mode === 0 ? Math.atan2(-34-410*k,544)*180/Math.PI : 0) + ')');
        if (value.current) value.current.textContent = multiplier(point);
        floors.current?.setAttribute('transform','translate(0 '+ (235 - 235*k) + ')');
      }
      if (active && point < goal) frame = requestAnimationFrame(paint);
    }
    paint();
    return () => cancelAnimationFrame(frame);
  }, [flight,clock,mode,active,goal,reduce]);

  return <div className="flight-area" data-mode={mode} data-result={lost?'lost':settled?'won':'open'}>
    <div className="flight-copy">
      <span>{lost ? 'Crashed' : settled ? 'Collected' : active ? 'In flight' : 'Ready'}</span>
      <strong><span ref={value}>{multiplier(flight?.multiplier ?? 100)}</span></strong>
      <small>Auto collect at {short(goal)}</small>
    </div>
    <svg viewBox={'0 0 '+width+' '+height} className="flight-chart" aria-hidden>
      <defs>
        <linearGradient id="trail" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".36"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/>
        </linearGradient>
        <linearGradient id="wing" x1="0" y1="1" x2="1" y2="0">
          <stop stopColor="#547dff"/><stop offset=".69" stopColor="#80d1ff"/><stop offset="1" stopColor="white"/>
        </linearGradient>
        <linearGradient id="fabric"><stop stopColor="#953977"/><stop offset=".55" stopColor="#ff896c"/><stop offset="1" stopColor="#ffe696"/></linearGradient>
        <linearGradient id="stack"><stop stopColor="#4756c0"/><stop offset=".6" stopColor="#8bcfff"/><stop offset="1" stopColor="#afbaff"/></linearGradient>
        <pattern id="chart-grid" width="54" height="44" patternUnits="userSpaceOnUse">
          <path d="M0 44V0H54" fill="none" stroke="#fff" strokeOpacity=".075"/>
        </pattern>
      </defs>
      <rect x="10" y="10" width="620" height="320" fill="url(#chart-grid)"/>
      <path d="M34 329H615" stroke="#ffffff20" />
      {mode !== 2 ? <>
        <path ref={area} fill="url(#trail)"/>
        <path ref={line} fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round"/>
        <g ref={nose}>
          {lost ? <g fill="none" stroke="currentColor" strokeWidth="4">
            <circle r="17"/><path d="M-6 -6L6 6M6 -6L-6 6"/>
          </g> : mode === 0 ? <g transform="scale(1.18)">
            <path d="M-28 -22 L40 0 L-28 22 L-14 0Z" fill="url(#wing)"/>
            <path d="M-14 0 L40 0 L-9 5 L-20 12Z" fill="#3351df"/>
            <path d="M-28 -22 L40 0 L-14 0Z" fill="#f5fbff"/>
            <path d="M-20 12L-13 1L4 1Z" fill="#112a8c"/>
          </g> : <g>
            <path d="M-12 -22L-6 -7H6L12 -22" fill="none" stroke="#edd3b2" strokeWidth="2"/>
            <path d="M-11 -17C-53 -62 -13 -84 8 -75Q36 -66 21 -36L11 -17Z" fill="url(#fabric)"/>
            <path d="M-4 -17C-20 -57 -9 -77 0 -77Q18 -69 4 -17Z" fill="#ffe4ae"/>
            <rect x="-7" y="-8" width="14" height="10" rx="3" fill="#ffad63"/>
          </g>}
        </g>
      </> : <g ref={floors}>{Array.from({length:13},(_,i)=>
        <g key={i} transform={'translate('+(464 + (i%3-1)*4)+' '+(299-i*19)+')'}>
          <path d="M-84 -14 L-28 -35 H79 L23 -14Z" fill={lost?'#ffc2c0':'#deefff'}/>
          <path d="M-84 -14H23V4H-84Z" fill={lost?'#cd4c60':'url(#stack)'}/>
          <path d="M23 -14L79 -35V-17L23 4Z" fill={lost?'#903655':'#3e4f9e'}/>
        </g>)}</g>}
    </svg>
    <div className="flight-styles" role="group" aria-label="Crash style">
      {styles.map(([label,Icon],i)=><button type="button" key={label} aria-pressed={mode===i}
        title={label} aria-label={label} disabled={!!active} onClick={()=>setMode(i)}><Icon size={17}/></button>)}
    </div>
  </div>;
}
