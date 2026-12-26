import { Tooltip } from '@/components/motion/tooltip';
import { Picker } from '@/app/ui/Picker';
import { Input } from '@/components/motion/input';
import { StatefulButton } from '@/components/motion/button/stateful';
// Viewer games use a single channel balance across linked accounts. Every result,
// including the path through the pegs, comes from the channel Worker.
import { useEffect, useEffectEvent, useState } from 'react';
import { ArrowRight, Gem, Grid2X2, Layers, Plane, RefreshCw, Triangle, Volume2, VolumeX } from 'lucide-react';
import { call, PLATFORM, type Platform } from '@/app/api';
import { isBrand, Mark } from '@/app/brand/platforms';
import { A } from '@/app/router';
import { Button } from '@/components/motion/button/base';
import { NumberTicker } from '@/components/motion/number-ticker';
import { Tabs, TabsList, TabsTrigger } from '@/components/motion/tabs';
import { minesMultiplier, OddsRing } from '@/components/motion/casino/motion';
import type { Profile } from './Channel';
import { Missing, Waiting, num } from './shared';
import { Crash, type Mode } from './arcade/Flight';
import { Mines, Plinko, SlideGame } from './arcade/Boards';
import { type Game, type Move, type View, LAUNCH_GAP, labels, short, multiplier, resultLine } from './arcade/types';
import { useTable, type Table } from './arcade/useTable';
import './arcade/arcade.css';

const icons = {crash:Plane, mines:Grid2X2, plinko:Triangle, slide:Layers};
const description = {
  crash: 'Collect while the multiplier climbs. If you reach your target first, collection is automatic.',
  mines: 'Reveal gems to grow your multiplier. Collect after any gem, before you hit a mine.',
  plinko: 'Each ball pays the multiplier on its pocket.',
  slide: 'Choose a target. If the center card matches or beats it, your bet pays at your target.',
};
const start = {crash:'Start flight', mines:'Start round', plinko:'Drop ball', slide:'Slide'};

export function Games({ p, signedIn }: { p: Profile; signedIn: boolean }) {
  const [view,setView] = useState<View>();
  const [request,load] = useState<{game?:Game}>({});
  const [error,setError] = useState('');
  useEffect(() => {
    let current = true;
    call<View>('GET', '/v1/public/' + encodeURIComponent(p.login) + '/games')
      .then(v => {if (current) setView(v);}, (e:Error) => {if (current) setError(e.message);});
    return () => { current = false; };
  },[p.login,request]);
  function refresh(game?:Game) {
    setView(undefined);
    setError('');
    load({ game });
  }
  if (error) return <div className="arcade-failure"><p role="alert">{error}</p>
    <Button variant="plain" onClick={()=>refresh(request.game)}><RefreshCw size={15}/>Try again</Button></div>;
  if (!view) return <Waiting label="Loading games"/>;
  if (!view.on && !view.me?.mines && !view.me?.crash) return <Missing title="Games are off" lead={p.name + ' hasn’t enabled games on this channel.'}/>;
  return <Room p={p} signedIn={signedIn} initial={view} preferred={request.game} refresh={refresh}/>;
}

function Room({p, initial, preferred, signedIn, refresh}: {
  p: Profile; initial:View; preferred?:Game; signedIn:boolean; refresh:(game?:Game)=>void;
}) {
  const table = useTable(initial,preferred);
  const {view,me,game,choose,locked,available,name,reduce,playing,result,wait,busy,rolling,error,uncertain} = table;
  const platforms = me?.platforms ?? [];
  const [stake,setStake] = useState(String(initial[game]?.minBet || 10));
  const [goal,setGoal] = useState('2');
  const [mode,setMode] = useState<Mode>('Plane');
  const [rows,setRows] = useState(12);
  const [balls,setBalls] = useState(1);
  const [runs,setRuns] = useState(1);
  const [queued,setQueued] = useState(0);
  const [count,setMines] = useState(me?.mines?.mines ?? 3);
  const mines = me?.mines?.mines ?? count;
  const cash = playing?.bet ?? Number(stake);
  const ceiling = Math.min(view[game]?.maxBet || 10_000_000, 10_000_000);
  const min = view[game]?.minBet ?? 1;
  const plinko = game === 'plinko';
  const balance = plinko ? table.plinko.available : me?.balance ?? 0;
  const waiting = !!table.plinko.pending;
  const limit = plinko ? Math.max(1, Math.min(10, view.plinko.maxBalls ?? 1, Math.floor(ceiling / min))) : 1;
  const countBalls = plinko ? balls : 1;
  const drops = plinko ? queued || runs : 1;
  // Never assume a return on a future ball. Validate each batch against
  // the balance, and each drop against the creator's limit.
  const max = Math.floor(Math.min(balance / drops, ceiling) / countBalls);
  const targeted = game === 'crash' || game === 'slide';
  const target = me?.crash?.target ?? Math.round(Number(goal) * 100);
  const badGoal = targeted && (!Number.isInteger(target) || target < 110 || target > 10000);
  const amountIssue = !me || playing ? '' :
    countBalls > limit ? 'Choose fewer balls for this channel.' :
    max < min ? 'You need at least ' + num(min*countBalls*drops) + ' ' + name + ' to play.' :
    !Number.isSafeInteger(cash) || cash < min ? 'Minimum bet is ' + num(min) + '.' :
    cash > max ? 'You can bet up to ' + num(max) + ' ' + name + (plinko?' per ball.':'.') : '';
  const invalid = amountIssue || (badGoal ? 'Choose a target between 1.10× and 100×.' : '');
  const mine = me?.mines ?? (result?.game === 'mines' ? result : null);
  const flight = me?.crash ?? (result?.game === 'crash' ? result : null);
  const discovered = mine?.picks.length ?? 0;
  const safe = (25 - mines - discovered) / (25 - discovered);
  const next = me?.mines?.next ?? Math.floor(96 * minesMultiplier(25,mines,1));
  const done = result && !rolling && !playing;
  const controlsLocked = locked || !!playing || uncertain || queued>0;
  const currentTarget = badGoal ? 200 : target;
  const move: Move = game === 'crash' ? {action:'start',target,bet:cash}
    : game === 'slide' ? {target,bet:cash} : plinko ? {rows,bet:cash,...(balls>1 ? {action:'volley' as const,balls} : {})} : {action:'start',mines,bet:cash};
  const action = playing ? {action:'collect' as const,round:playing.round} : move;
  const noGems = playing?.game === 'mines' && !playing.picks.length;
  const flying = !!me?.crash;
  function stopAuto() {
    setQueued(0);
    setRuns(1);
  }
  function submit() {
    if (plinko && runs>1) setQueued(runs-1);
    void table.play(action);
  }
  // Schedule one more play only after the previous receipt has settled.
  // A stopped series is never resumed by a focus change, refresh or retry.
  const cancel = !plinko || !me || !view.plinko.on || !!error || !!invalid || uncertain;
  const nextDrop = useEffectEvent(() => {
    if (!queued || cancel || waiting || document.hidden) return;
    setQueued(queued-1);
    if (queued===1) setRuns(1);
    void table.play(move);
  });
  useEffect(() => {
    if (!queued) return;
    if (cancel || document.hidden) { stopAuto(); return; }
    const hide = () => { if (document.hidden) stopAuto(); };
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('pagehide',stopAuto);
    const timer = !waiting ? window.setTimeout(nextDrop,LAUNCH_GAP*1000) : undefined;
    return () => {
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('pagehide',stopAuto);
      clearTimeout(timer);
    };
  },[queued,cancel,waiting]);
  if (!available.length) return <Missing title="Games are off" lead={'No games are available here right now.'}/>;

  return <section className="arcade" aria-label={'Play for ' + name}>
    <Tabs<Game> variant="underline" value={game} onValueChange={choose}>
    <header className="arcade-bar">
      <TabsList className="game-list" aria-label="Choose game">
        {available.map(id => {
          const Icon = icons[id];
          return <TabsTrigger key={id} value={id} data-name={id} aria-controls="active-game"
            disabled={locked || queued>0 || (flying && game!==id)}>
            <Icon size={18} strokeWidth={1.8}/>{labels[id]}
            {id==='mines' && me?.mines && game!==id && <small>Resume</small>}
          </TabsTrigger>;
        })}
      </TabsList>
      {me && <div className="game-wallet">
        <span aria-label={platforms.map(platform=>PLATFORM[platform as Platform]).join(', ')} role="img">
          {platforms.map(platform=>isBrand(platform) && <Mark key={platform} brand={platform} className="size-4"/>)}
        </span>
        <strong>{reduce ? num(balance) : <NumberTicker value={balance} locale duration={0.24} stagger={0} blur={false}/>} {name}</strong>
        {platforms.length<3 && <A href={'/viewer?channel='+encodeURIComponent(p.login)+'&back='+encodeURIComponent(location.pathname)}>Link accounts</A>}
      </div>}
    </header>
    <div className="arcade-console dark" data-game={game} role="tabpanel" id="active-game" aria-label={labels[game]}>
      <div className="game-stage">
        <Tooltip content={table.sound?'Mute game sounds':'Enable game sounds'}><Button variant="plain" className="arcade-audio" type="button" onClick={table.toggleSound} aria-pressed={table.sound}
          aria-label="Game sounds">
          {table.sound ? <Volume2 size={18}/> : <VolumeX size={18}/>}
        </Button></Tooltip>
        {game==='crash' && <Crash mode={mode} choose={setMode} flight={flight} clock={table.takeoff} target={currentTarget} reduce={reduce}/>}
        {game==='mines' && <Mines board={mine} enabled={!!me?.mines && !locked && !wait && !uncertain}
          pending={busy} onPick={tile=>void table.play({action:'pick',round:mine!.round,tile})}/>}
        {game==='plinko' && <Plinko key={rows} rows={rows} payouts={view.plinko.payouts[rows]}
          drops={table.plinko.drops} land={table.plinko.land} reduce={reduce}/>}
        {game==='slide' && <SlideGame slide={result?.game==='slide'?result:null} target={currentTarget}
          round={table.round} reduce={reduce} rolling={rolling}/>}
      </div>
      <div className="game-controls">
        <div><h2>{labels[game]}</h2><p>{description[game]}</p></div>
        {game==='mines' ? <div className="game-option">
          <label htmlFor="mine-count">Mines</label>
          <div className="game-input">
            <Gem size={17}/><Picker id="mine-count" label="Mines" value={mines} onChange={v=>setMines(Number(v))} disabled={controlsLocked}
              options={Array.from({length:10},(_,i)=>({value:i+1,label:(i+1)+(i?' mines':' mine')+' · '+(24-i)+' gems'}))}/>
          </div>
          <div className="game-projection"><OddsRing safe={me?.mines ? safe : (25-mines)/25} reduce={reduce}/>
            {+(100 * (me?.mines ? safe : (25-mines)/25)).toFixed(1)}% safe · next {multiplier(next)}</div>
        </div> : game==='plinko' ? <div className="game-option">
          <span>Rows</span>
          <div className="row-picker" role="group" aria-label="Rows">
            {[8,12,16].map(n=><Button variant="plain" type="button" key={n} aria-pressed={n===rows} disabled={controlsLocked}
              onClick={()=>setRows(n)}>{n}</Button>)}
          </div>
          {me && <div className="plinko-settings">
            <div>Balls per drop
              <div className="game-input">
                <Picker id="ball-count" label="Balls per drop" value={balls} disabled={controlsLocked || limit===1} onChange={v=>setBalls(Number(v))}
                  options={Array.from({length:limit},(_,i)=>({value:i+1,label:String(i+1)}))}/>
              </div></div>
            <div>Autoplay
              <div className="game-input">
                <Picker id="repeat-count" label="Autoplay" value={runs} disabled={controlsLocked} onChange={v=>setRuns(Number(v))}
                  options={[{value:1,label:'Off'},...[3,5,10].map(n=>({value:n,label:n+' drops'}))]}/>
              </div></div>
          </div>}
        </div> : <div className="game-option">
          <label htmlFor="goal">{game==='crash'?'Auto collect':'Target'}</label>
          <div className="game-input">
            <Input classNames={{root:"contents",field:"contents"}} id="goal" inputMode="decimal" value={flying?String(target/100):goal} disabled={controlsLocked} aria-invalid={badGoal}
              onChange={nextText =>{const v=nextText.replace(',','.'); if (/^\d{0,3}(\.\d{0,2})?$/.test(v)) setGoal(v);}}/>
            <span>×</span>
            {[1.5,2,5].map(n=><Button variant="plain" key={n} type="button" onClick={()=>setGoal(String(n))}
              aria-pressed={target===n*100} disabled={controlsLocked}>{n}×</Button>)}
          </div>
          <span className="game-projection">{badGoal ? 'From 1.10× to 100×' :
            (9600/target).toLocaleString(undefined,{maximumFractionDigits:2}) + '% chance to reach ' + short(target)}</span>
        </div>}
        {me ? <>
          <div className="game-option">
            <div className="bet-head"><label htmlFor="stake">{plinko?'Bet per ball':'Bet'}</label><span>{num(min)} – {num(Math.floor(ceiling/countBalls))}</span></div>
            <div className="game-input">
              <Input classNames={{root:"contents",field:"contents"}} id="stake" inputMode="numeric" autoComplete="off" value={playing?String(cash):stake} disabled={controlsLocked}
                aria-invalid={!!amountIssue} onChange={nextText =>setStake(nextText.replace(/\D/g,'').slice(0,8))}/>
              {([['Min',min],['Half',Math.max(min,Math.floor(max/2))],['Max',max]] as const).map(([label,n])=><Button variant="plain"
                type="button" key={label} disabled={controlsLocked || max<min} onClick={()=>setStake(String(n))}>{label}</Button>)}
            </div>
            {plinko && cash>0 && <span className="game-projection">
              {num(balls*cash)} {name} per drop{runs>1 && ' · '+num(balls*cash*runs)+' total'}
            </span>}
            {!invalid && !playing && targeted && <span className="game-projection">At target, {num(Math.floor(cash*target/100))} {name} back</span>}
          </div>
          <div className="play-area">
            {queued>0 && !cancel ? <Button type="button" className="game-primary" onClick={stopAuto}>
              Stop autoplay · {queued} left
            </Button> : uncertain ? <Button className="game-primary" onClick={()=>refresh(game)}>Refresh balance</Button> :
              <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking…'} className="game-primary" type="button" disabled={(!plinko && locked) || !!invalid || !!wait || noGems || !!(flying && me.crash!.elapsed<0)}
                onClick={submit}>
                {rolling ? 'Sliding…' :
                  playing ? noGems ? 'Pick a tile' : flying && me.crash!.elapsed<0 ? 'Starting…' :
                  'Collect ' + num(playing.back) : wait ? 'Play in ' + wait + 's' :
                  plinko && runs>1 ? 'Start '+runs+' drops' : plinko && balls>1 ? 'Drop '+balls+' balls' :
                  game==='crash' && mode==='Tower' ? 'Start tower' : game==='crash' && mode==='Balloon' ? 'Launch balloon' : start[game]}
              </StatefulButton>}
            <div className="play-note" role="status" data-tone={error ? 'error' : done && result.back>result.bet ? 'win' : undefined}>
              {error || (done ? resultLine(result,name) : '')}
              {invalid && !error && <span>{invalid}</span>}
            </div>
          </div>
        </> : <div className="play-area">
          <A className="game-primary" href={signedIn ? '/viewer?channel='+encodeURIComponent(p.login) : '/signin?next='+encodeURIComponent('/'+p.login+'/games')}>
            {signedIn?'Use a streaming account':'Sign in to play'}<ArrowRight size={17}/>
          </A>
          <p className="play-note">Use the account you watch {p.name} with.</p>
        </div>}
      </div>
    </div>
    </Tabs>
    <footer className="arcade-meta">
      <p>Your linked accounts share one balance on this channel. Points have no cash value. Returns round down to whole points.</p>
      <History table={table}/>
    </footer>
  </section>;
}

function History({table}:{table:Table}) {
  return table.recent.length ? <details>
    <summary>Recent plays</summary>
    <ol>{table.recent.map((entry,i)=><li key={i}><b>{labels[entry.game]}</b>{entry.line}</li>)}</ol>
  </details> : null;
}
