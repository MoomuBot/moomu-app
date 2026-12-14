import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, ArrowUpRight, Bookmark, Check, ChevronLeft, ChevronRight, Download, RotateCcw, Search, X } from 'lucide-react';
import { Wordmark } from '@/app/brand/logo';
import { A, go, useQuery } from '@/app/router';
import { useChannel } from '../channel';
import { Page } from '../page';
import { useOverlays, type Store } from './data';
import { artwork, collections, latestEvents, makeDesign, parts, type Collection, type Part } from './catalog';
import { EVENTS, freeName, MAX_ITEMS, newId, type Overlay } from './model';
import { Stage, type StageHandle } from './Stage';
import { downloadPack } from './download';
import './marketplace.css';

type Library = { store: Store; editable: boolean; channel: string };
const filters = [['all','All designs'],['alert','Alerts'],['overlay','Overlays'],['saved','Saved']];
const items = parts.flatMap(part => collections.map(set => ({part,set,id:set.id+'-'+part.id})));
const key = 'moomu.market.bookmarks';
const art = (set:Collection) => ({'--art':artwork[set.id]} as CSSProperties);
function bookmarks(): string[] {
  try {
    const ids = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
  } catch { return []; }
}

export function Marketplace() {
  const store = useOverlays();
  const {channel,can} = useChannel();
  return <Page title="Marketplace"><Catalog key={channel.key} library={{store,editable:can.edit,channel:channel.name || channel.login}} /></Page>;
}

export function PublicMarketplace({signedIn}: {signedIn:boolean}) {
  useEffect(() => { document.title = 'Stream alerts and overlays · Moomu Marketplace'; }, []);
  return <main className="public-market">
    <header><A href="/" aria-label="Moomu home"><Wordmark/></A>
      <A href="/app/marketplace">{signedIn ? 'Dashboard' : 'Sign in'} <ArrowUpRight/></A>
    </header>
    <h1>Marketplace</h1>
    <p>Free stream designs for Moomu, StreamElements and OBS. Download without an account.</p>
    <Catalog signedIn={signedIn}/>
  </main>;
}

function Catalog({library,signedIn}: {library?:Library; signedIn?:boolean}) {
  const q = useQuery();
  const base = library ? '/app/marketplace' : '/marketplace';
  const filter = filters.find(([id])=>q.get('type')===id)?.[0] ?? 'all';
  const [search,setSearch] = useState('');
  const [saved,setSaved] = useState(bookmarks);
  const [featured,feature] = useState(0);
  const pick = collections[featured];
  const set = collections.find(s=>s.id===q.get('set'));
  const item = parts.find(p=>p.id===q.get('part'));
  const color = Number(q.get('color'));
  const visible = items.filter(({part,set,id}) => {
    if (filter==='saved' && !saved.includes(id)) return false;
    if (filter==='alert' && part.id!=='alert' || filter==='overlay' && part.id==='alert') return false;
    return [part.name,set.name,part.description,set.description,part.id==='alert'?'':'overlay'].join(' ').toLowerCase().includes(search.toLowerCase().trim());
  });
  const toggle = (id:string) => {
    const next = saved.includes(id) ? saved.filter(v=>v!==id) : [...saved,id];
    setSaved(next);
    try { localStorage.setItem(key,JSON.stringify(next)); } catch { /* private browsing */ }
  };
  const back = base + (filter==='all' ? '' : '?type='+filter);
  const open = (s:Collection,p?:Part) => go(back+(filter==='all'?'?':'&')+'set='+s.id+(p?'&part='+p.id:''));
  return <div className="market">
    {filter==='all' && !search && <section className="market-feature" data-art={pick.id} style={art(pick)} aria-label="Featured collection">
      <div className="feature-text">
        <small>Moomu originals</small>
        <h2>{pick.name}</h2><p>{pick.description}</p>
        <button onClick={()=>open(pick)}>View collection <ArrowRight/></button>
      </div>
      <button className="feature-art" onClick={()=>open(pick)} aria-label={'Preview '+pick.name}>
        <Demo key={pick.id} set={pick} part={parts[0]}/>
      </button>
      <div className="feature-pager">
        <button aria-label="Previous collection" onClick={()=>feature((featured+collections.length-1)%collections.length)}><ChevronLeft/></button>
        <button aria-label="Next collection" onClick={()=>feature((featured+1)%collections.length)}><ChevronRight/></button>
      </div>
    </section>}
    <div className="market-tools">
      <div role="group" aria-label="Filter designs">{filters.map(([id,label])=>
        <button key={id} aria-pressed={filter===id} onClick={()=>go(base+(id==='all'?'':'?type='+id),{replace:true})}>{label}</button>)}</div>
      <label><Search/><input type="search" aria-label="Search designs" placeholder="Search designs" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    </div>
    {filter==='saved' && <p className="market-note">Bookmarks are saved in this browser.</p>}
    <div className="market-grid">{visible.map(({set,part,id}) => {
      const name = set.name+' '+part.name;
      const installed = library?.store.status==='saved' && library.store.list?.some(o=>o.code?.marketId===id);
      return <article key={id}>
        <button className="market-card" onClick={()=>open(set,part)} aria-label={'Preview '+name}>
          <div data-art={set.id} data-piece={part.id} style={art(set)}><Demo set={set} part={part}/></div>
          <strong>{name}</strong>
          <span>{part.id==='alert'?'Alert':'Overlay'} · {installed ? 'In library' : 'Free'}</span>
        </button>
        <button className="market-save" aria-label={'Save '+name} aria-pressed={saved.includes(id)} onClick={()=>toggle(id)}>
          <Bookmark fill={saved.includes(id)?'currentColor':'none'}/>
        </button>
      </article>;
    })}</div>
    {!visible.length && <div className="market-empty">
      <p>{filter==='saved' && !saved.length ? 'Bookmark designs to find them here.' : 'No designs match your search.'}</p>
      <button onClick={()=>{setSearch(''); go(base,{replace:true});}}>Show all designs</button>
    </div>}
    {set && <Details key={set.id} set={set} item={item} library={library} signedIn={signedIn}
      initialColor={set.colors[color] ?? set.colors[0]} close={()=>go(back,{replace:true})}/>}
  </div>;
}

// Static gallery tiles use the actual widget at a readable scale. Only frames
// near the viewport load, and no preview connects to the stream.
function Demo({set,part,color=set.colors[0],event='follow',detail=false,background='art',actual=false}:{
  set:Collection;part:Part;color?:string;event?:string;detail?:boolean;background?:string;actual?:boolean;
}) {
  const ref = useRef<StageHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const [show,setShow] = useState(detail);
  const code = useMemo(()=>makeDesign(set,part,color),[set,part,color]);
  const values = useMemo(()=>({...code.values,...(!actual?{anchor:'center',size:detail ? 122 : part.id==='chat'?155:165}:{}),
    ...(!detail && part.id==='screen'?{motion:false}:{}),
    ...(part.id==='latest'?{track:event}:{})}),[code,detail,part,event,actual]);
  useEffect(()=>{
    if (detail) return;
    const observer = new IntersectionObserver(([entry])=>setShow(entry.isIntersecting),{rootMargin:'180px'});
    observer.observe(box.current!);
    return ()=>observer.disconnect();
  },[detail]);
  function replay() {
    const stage = ref.current!;
    stage.stop();
    if (part.id==='chat') {
      for (let i=0;i<3;i++) stage.play('chat');
    } else if (part.id!=='screen') stage.play(event,{durationMs:600000});
  }
  return <div ref={box} className="market-demo" aria-hidden="true">
    {show && <Stage ref={ref} title={code.name} code={code} values={values} onLoaded={replay}
      backdrop={background==='light'?'light':background==='dark'?'dark':'clear'}/>}
  </div>;
}

function Details({set,item,library,signedIn,initialColor,close}:{
  set:Collection;item?:Part;library?:Library;signedIn?:boolean;initialColor:string;close:()=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [part,pick] = useState(item ?? parts[0]);
  const [event,sample] = useState('follow');
  const [color,tint] = useState(initialColor);
  const [bg,background] = useState('art');
  const [scene,setScene] = useState('');
  const [problem,setProblem] = useState('');
  const [actual,trueSize] = useState(false);
  const local = useRef<HTMLInputElement>(null);
  const sceneVisible = bg==='scene' && part.id!=='screen';
  // The local screenshot stays behind the sandbox. Never pass it into
  // a widget, a URL, browser storage or the installed design.
  function previewScene(file?:File) {
    if (!file) return;
    if (!['image/png','image/jpeg','image/webp'].includes(file.type) || file.size>12000000) {
      setProblem('Choose a PNG, JPEG or WebP screenshot up to 12 MB.');
      return;
    }
    const reader = new FileReader();
    const fail = () => setProblem('Couldn’t open this screenshot. Try another image.');
    reader.onerror = fail;
    reader.onload = () => {
      const image = new Image();
      image.onerror = fail;
      image.onload = () => {
        setScene(image.src); background('scene'); trueSize(true); setProblem('');
      };
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }
  const q = useQuery();
  const [seq,replay] = useState(0);
  const { store } = library ?? {};
  const owned = (p:Part) => store?.list?.find(o=>o.code?.marketId===set.id+'-'+p.id);
  const [selected,select] = useState(() => {
    const include = q.get('include')?.split('-');
    return new Set(parts.filter(p=>include ? include.includes(p.id) : !item || item===p).map(p=>p.id));
  });
  const pieces = parts.filter(p=>selected.has(p.id));
  const formats = [pieces.some(p=>p.id!=='screen') && 'StreamElements custom widgets',
    selected.has('screen') && 'a local OBS screen'].filter(Boolean).join(' and ');
  const adding = parts.filter(p=>selected.has(p.id) && !owned(p));
  const [submitted,submit] = useState(false);
  const [track,setTrack] = useState(Object.keys(latestEvents).find(id=>id===q.get('track')) ?? 'follow');
  const done = submitted && store?.status==='saved' && adding.length===0;
  const full = (store?.list?.length ?? 0)+adding.length>MAX_ITEMS;
  const choice = part.id==='latest' ? track : event;
  const next = '/app/marketplace?set='+set.id+'&color='+set.colors.indexOf(color)+'&part='+part.id+
    '&include='+parts.filter(p=>selected.has(p.id)).map(p=>p.id).join('-')+'&track='+track;
  useEffect(()=>{
    const node = dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  const install = () => {
    if (!library?.editable || !store?.list || store.status!=='saved' || !adding.length || full) return;
    store.change(list=>{
      const next = [...list];
      for (const p of adding) {
        const code = makeDesign(set,p,color);
        if (p.id==='latest') code.values.track = track;
        const copy:Overlay = {id:newId(),name:freeName(next,code.name),code,sounds:[]};
        next.push(copy);
      }
      return next;
    },{now:true,confirmedOnly:true});
    submit(true);
  };
  return <dialog className="market-details" ref={dialog} aria-labelledby="collection-title" onCancel={close}
    onClick={e=>{if(e.target===e.currentTarget) close();}}>
    <div>
      <header><div><h2 id="collection-title">{set.name}</h2><p>By Moomu · Free collection</p></div>
        <button onClick={close} aria-label="Close preview"><X/></button></header>
      <div className="market-body">
        <div>
          <div className="market-stage" data-art={set.id} style={art(set)}>
            {sceneVisible && <img src={scene} alt="" />}
            <Demo key={part.id+seq+choice} set={set} part={part} color={color} event={choice} detail background={bg} actual={actual}/>
          </div>
          {part.id!=='screen' && <div className="demo-tools">
            <button onClick={()=>replay(seq+1)}><RotateCcw/> Replay</button>
            {part.id!=='chat' && <select aria-label="Preview event" value={choice}
              onChange={e=>part.id==='latest'?setTrack(e.target.value):sample(e.target.value)}>
              {part.id==='alert' ? EVENTS.map(e=><option key={e.kind} value={e.kind}>{e.name}</option>) :
                Object.entries(latestEvents).map(([id,name])=><option key={id} value={id}>{name}</option>)}
            </select>}
            <select aria-label="Preview background" value={bg} onChange={e=>background(e.target.value)}>
              <option value="art">Studio</option><option value="light">Light</option><option value="dark">Dark</option>
              {scene && <option value="scene">My scene</option>}
            </select>
          </div>}
          <p>{part.description}</p>
          {part.id==='screen' ? <p>Countdown starts when the source loads.</p> : <>
            <div className="market-fit">
              <button aria-pressed={actual} onClick={()=>trueSize(!actual)}>{actual ? 'Enlarge preview' : 'Show at installed size'}</button>
              <button onClick={()=>local.current?.click()}>{scene ? 'Change screenshot' : 'Try my scene'}</button>
              {scene && <button onClick={()=>{setScene(''); background('art'); setProblem('');}}>Remove screenshot</button>}
              <input ref={local} type="file" hidden aria-label="Scene screenshot" accept="image/png,image/jpeg,image/webp"
                onChange={e=>{previewScene(e.target.files?.[0]); e.target.value='';}}/>
            </div>
            <p>{actual ? 'Installed size and position.' : 'Enlarged for preview.'} Scene screenshots stay in this browser.</p>
            {problem && <p role="alert">{problem}</p>}
          </>}
        </div>
        <section>
          <h3>In this collection</h3>
          <p className="mb-2">Choose a name to preview. Check the pieces you want to add.</p>
          {parts.map(p=>{
            const existing = owned(p);
            return <div key={p.id} className="market-part" data-current={p===part}>
              {existing && store?.status==='saved' ? <Check/> :
                <input type="checkbox" aria-label={'Include '+p.name} checked={selected.has(p.id)} disabled={store?.status==='saving'}
                  onChange={()=>{const n = new Set(selected); if(!n.delete(p.id)) n.add(p.id); select(n);submit(false);}}/>}
              <button onClick={()=>pick(p)} aria-pressed={p===part}>{p.name}</button>
              {existing && store?.status==='saved' && <A href={'/app/'+(p.id==='alert'?'alerts':'overlays')+'/'+existing.id}>Edit <ArrowUpRight/></A>}
            </div>;
          })}
          <h3>Accent</h3>
          <div className="market-colors">{set.colors.map(c=><button key={c} aria-pressed={color===c} style={{'--swatch':c} as CSSProperties}
            aria-label={'Accent '+c} onClick={()=>tint(c)}>{color===c && <Check/>}</button>)}</div>
          {!library ? <>
            <p>{formats ? 'Includes '+formats+'. Setup guide inside.' : 'Choose at least one piece to download.'}</p>
            <button className="market-action" disabled={!pieces.length} onClick={()=>downloadPack(set,pieces,color,track)}><Download/> Download free ZIP</button>
            {selected.size>0 && <A className="market-alt" href={signedIn ? next : '/signin?next='+encodeURIComponent(next)}>
              {signedIn ? 'Continue in dashboard' : 'Sign in to add to Moomu'} <ArrowRight/></A>}
          </>
          : !library.editable ? <p>Only owners and editors can add designs.</p>
          : store?.status==='error' && !submitted ? <p role="alert">A previous edit hasn’t saved. Retry that edit before adding designs.</p>
          : store?.error || store?.status==='error' ? <div role="alert">
            <p>Couldn’t confirm your library. Reload to check your designs.</p>
            <button className="market-action" onClick={()=>store.reload()}>Reload library</button></div>
          : done ? <p role="status">Added to {library.channel}. Choose Edit to customize or set up a browser source.</p>
          : <><p>Works with OBS and Meld Studio. Your active alert and browser sources stay unchanged.</p>
            {full && <p role="alert">Your library holds {MAX_ITEMS} designs. Choose fewer pieces or remove an unused design.</p>}
            <button className="market-action" disabled={full || !adding.length || !store?.list || store.status!=='saved'} onClick={install}>
              {!store?.list ? 'Loading library…' : store.status==='saving' ? 'Saving…' : !adding.length ?
                (parts.every(owned) ? 'In your library' : 'Select designs to add') :
                'Add '+adding.length+(adding.length===1?' design':' designs')+' to library'}
            </button></>}
          {library && <A className="market-alt" href={next.replace('/app/marketplace','/marketplace')}>Get standalone files <ArrowUpRight/></A>}
        </section>
      </div>
    </div>
  </dialog>;
}
