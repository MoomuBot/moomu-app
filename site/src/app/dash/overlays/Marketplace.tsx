import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowRight, ArrowUpRight, Bookmark, Check, ChevronLeft, ChevronRight, Download, RotateCcw, Search, X } from 'lucide-react';
import { Wordmark } from '@/app/brand/logo';
import { A, go, useQuery } from '@/app/router';
import { useChannel } from '../channel';
import { Page } from '../page';
import { useOverlays, type Store } from './data';
import { artwork, collections, installId, latestEvents, makeDesign, parts, type Collection, type Part } from './catalog';
import { EVENTS, freeName, MAX_ITEMS, newId, type Overlay } from './model';
import { Stage, type StageHandle } from './Stage';
import { downloadPack } from './download';
import { asCollection, market, money, usage, type Offer, type Listing } from './marketClient';
import './marketplace.css';

type Library = { store: Store; editable: boolean; channel: string };
const filters = [['all','All designs'],['alert','Alerts'],['overlay','Overlays'],['saved','Saved']];
const items = parts.flatMap(part => collections.map(set => ({part,set,id:set.id+'-'+part.id})));
const key = 'moomu.market.bookmarks';
export const art = (set:Collection) => {
  const c = set.creator?.creative.accent;
  const gradient = c && /^#[a-f0-9]{6}$/i.test(c) ?
    'radial-gradient(ellipse 85% 130% at 15% 145%,#0c0d16 48%,'+c+'80 61%,'+c+' 62%,transparent 63%),'+
    'radial-gradient(ellipse 80% 140% at 106% -44%,#14151e 42%,'+c+'99 55%,transparent 68%),linear-gradient(136deg,#10121d,'+c+'32),#12121b' : artwork[set.id];
  return {'--art':gradient} as CSSProperties;
};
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

export function PublicMarketplace({signedIn,standalone}: {signedIn:boolean;standalone?:boolean}) {
  useEffect(() => { document.title = 'Stream alerts and overlays · Moomu Marketplace'; }, []);
  return <main className="public-market">
    <header><A href="/" aria-label="Moomu home"><Wordmark/></A>
      <A href={standalone?'/app/marketplace/sell':'/app/marketplace'}>{standalone?'Seller studio':signedIn ? 'Dashboard' : 'Sign in'} <ArrowUpRight/></A>
    </header>
    <h1>Marketplace</h1>
    <p>Stream designs for Moomu, StreamElements and OBS. Download free sets without an account.</p>
    <Catalog signedIn={signedIn} standalone={standalone}/>
  </main>;
}

function Catalog({library,signedIn,standalone}: {library?:Library; signedIn?:boolean;standalone?:boolean}) {
  const q = useQuery();
  const base = library ? '/app/marketplace' : '/marketplace';
  const member = !!library || !!signedIn;
  const purchases = member && q.get('type')==='purchases';
  const shop = !purchases && /^s[0-9a-f]{24}$/.test(q.get('shop') ?? '') ? q.get('shop') : null;
  const filter = purchases ? 'purchases' : filters.find(([id])=>q.get('type')===id)?.[0] ?? 'all';
  const [search,setSearch] = useState('');
  const [saved,setSaved] = useState(bookmarks);
  const [featured,feature] = useState(0);
  const pick = collections[featured];
  const [remote,update] = useState<{purchases:boolean;rows:Offer[];error?:string}>();
  const [refresh,reload] = useState(0);
  useEffect(()=>{
    let active = true;
    update(undefined);
    market<{listings:Offer[]}>(purchases?'purchases':'catalog')
      .then(data=>{if(active) update({purchases,rows:data.listings ?? []});})
      .catch(e=>{if(active) update({purchases,rows:[],error:e.message});});
    return ()=>{active=false;};
  },[purchases,member,refresh]);
  const ready = remote?.purchases===purchases;
  const rows = useMemo(()=>ready ? remote.rows.filter(row=>!shop || row.sellerId===shop) : [],[ready,remote,shop]);
  const designs = useMemo(()=>rows.filter((row):row is Listing=>!!row.product.creative).map(asCollection),[rows]);
  const card:Collection|undefined = designs.find(s=>s.id===q.get('set')) ?? (!shop && !purchases ? collections.find(s=>s.id===q.get('set')) : undefined);
  const needsSource = !!card?.creator?.codedParts?.length && !card.creator.sources;
  const [downloaded,receive] = useState<{card:Collection;set?:Collection;error?:string}>();
  useEffect(()=>{
    if (!card || !needsSource) return;
    let active=true;
    market<{listing:Listing}>('design?id='+card.id+'&revision='+card.creator!.revision)
      .then(({listing})=>{
        if (listing.id!==card.id || listing.revision!==card.creator!.revision ||
            !card.creator!.codedParts!.every(id=>listing.product.sources?.[id])) throw Error('The listing changed.');
        if (active) receive({card,set:asCollection(listing)});
      }).catch(e=>{ if (active) receive({card,error:e.message}); });
    return ()=>{ active=false; };
  },[card,needsSource]);
  const set = needsSource ? downloaded?.card===card ? downloaded?.set : undefined : card;
  const item = parts.find(p=>p.id===q.get('part') && (!set?.creator || set.creator.parts.includes(p.id)));
  const testOffer = rows.find(row=>row.id===q.get('item') && !row.product.creative);
  const color = Number(q.get('color'));
  const matches = (p:Part)=>filter==='alert' ? p.id==='alert' : filter==='overlay' ? p.id!=='alert' : true;
  const creatorItems = designs.flatMap(set=>{
    const part = parts.find(p=>set.creator!.parts.includes(p.id) && matches(p));
    return part ? [{part,set,id:set.id}] : [];
  });
  const tests = rows.filter(r=>!r.product.creative && r.product.parts.some(id=>parts.some(p=>p.id===id && matches(p))) &&
    (filter!=='saved' || saved.includes(r.id)) && [r.product.title,r.product.description,r.product.seller,r.product.parts.join(' ')].join(' ').toLowerCase().includes(search.toLowerCase().trim()));
  const visible = [...creatorItems,...(shop || purchases ? [] : items)].filter(({part,set,id}:{part:Part;set:Collection;id:string}) => {
    if (filter==='saved' && !saved.includes(id)) return false;
    if (filter==='alert' && part.id!=='alert' || filter==='overlay' && part.id==='alert') return false;
    return [part.name,set.name,part.description,set.description,set.creator?.seller,set.creator?.parts.join(' '),part.id==='alert'?'':'overlay'].join(' ').toLowerCase().includes(search.toLowerCase().trim());
  });
  const toggle = (id:string) => {
    const next = saved.includes(id) ? saved.filter(v=>v!==id) : [...saved,id];
    setSaved(next);
    try { localStorage.setItem(key,JSON.stringify(next)); } catch { /* private browsing */ }
  };
  const url = (id:string) => base+(shop?'?shop='+shop:'')+(id==='all'?'':(shop?'&':'?')+'type='+id);
  const back = url(filter);
  const detail = back+(back.includes('?')?'&':'?');
  const open = (s:Collection,p?:Part) => go(detail+'set='+s.id+(p?'&part='+p.id:''));
  return <div className="market">
    <nav className="market-links" aria-label="Marketplace account">
      {shop || purchases ? <A href={base}>← All designs</A> : null}
      {member && !purchases && <A href={base+'?type=purchases'}>Purchases</A>}
      <A href={member?'/app/marketplace/sell':'/marketplace/sell'}>{member?'Seller studio':'Sell designs'} <ArrowUpRight/></A>
    </nav>
    {shop && rows.length>0 && <h2 className="market-shop">{rows[0].product.seller}</h2>}
    {purchases && <h2 className="market-shop">Purchases</h2>}
    {filter==='all' && !shop && !search && <section className="market-feature" data-art={pick.id} style={art(pick)} aria-label="Featured collection">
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
      {purchases ? <button onClick={()=>reload(refresh+1)}>Refresh purchases</button> :
        <div role="group" aria-label="Filter designs">{filters.map(([id,label])=>
          <button key={id} aria-pressed={filter===id} onClick={()=>go(url(id),{replace:true})}>{label}</button>)}</div>}
      <label><Search/><input type="search" aria-label="Search designs" placeholder="Search designs" value={search} onChange={e=>setSearch(e.target.value)}/></label>
    </div>
    {filter==='saved' && <p className="market-note">Bookmarks are saved in this browser.</p>}
    {purchases && q.get('checkout')==='return' && <p className="market-note">Test orders appear after payment confirmation. Refresh if yours is missing.</p>}
    {ready && remote.error && <p className="market-note">Couldn’t load {purchases?'purchases':'creator designs'}. <button onClick={()=>reload(refresh+1)}>Retry</button></p>}
    {ready && (q.has('set') || q.has('item')) && !card && !testOffer && <p className="market-note">This design is unavailable.</p>}
    {needsSource && !set && <p className="market-note" role="status">{downloaded?.card===card && downloaded?.error ?
      <>Couldn’t load this version. <button onClick={()=>reload(refresh+1)}>Refresh listing</button></> : 'Loading design…'}</p>}
    <div className="market-grid">{visible.map(({set,part,id}:{part:Part;set:Collection;id:string}) => {
      const name = set.name+(set.creator?'':' '+part.name);
      const installed = library?.store.status==='saved' && parts.filter(p=>set.creator ? set.creator.parts.includes(p.id) : part===p)
        .every(p=>library.store.list?.some(o=>o.code?.marketId===installId(set,p)));
      return <article key={id}>
        <button className="market-card" onClick={()=>open(set,set.creator?undefined:part)} aria-label={'Preview '+name}>
          <div data-art={set.id} data-piece={part.id} style={art(set)}><Cover set={set} part={part}/></div>
          <strong>{name}</strong>
          <span>{set.creator ? set.creator.seller+' · '+set.creator.parts.length+(set.creator.parts.length===1?' piece':' pieces') : part.id==='alert'?'Alert':'Overlay'} · {purchases?'Purchased' : installed ? 'In library' : 'Free'}</span>
        </button>
        <button className="market-save" aria-label={'Save '+name} aria-pressed={saved.includes(id)} onClick={()=>toggle(id)}>
          <Bookmark fill={saved.includes(id)?'currentColor':'none'}/>
        </button>
      </article>;
    })}{tests.map(({id,product})=><article key={id}>
      <button className="market-card" onClick={()=>go(detail+'item='+id)}>
        <div className="market-test">Test checkout · {money(product.priceCents)}</div>
        <strong>{product.title}</strong><span>{product.seller} · {product.parts.join(' / ')}</span>
      </button>
      <button className="market-save" aria-label={'Save '+product.title} aria-pressed={saved.includes(id)} onClick={()=>toggle(id)}><Bookmark/></button>
    </article>)}</div>
    {!ready && !visible.length && <p role="status">Loading designs…</p>}
    {ready && !remote.error && !visible.length && !tests.length && <div className="market-empty">
      <p>{purchases && !search ? 'Your purchases will be available here.' : filter==='saved' && !saved.length ? 'Bookmark designs to find them here.' : shop && !rows.length ? 'This shop has no published designs.' : 'No designs match your search.'}</p>
      <button onClick={()=>{setSearch(''); go(base,{replace:true});}}>Show all designs</button>
    </div>}
    {testOffer && <Checkout listing={testOffer} member={member} close={()=>go(back,{replace:true})}/>}
    {set && <Details key={set.id} set={set} item={item} library={library} signedIn={signedIn} standalone={standalone}
      initialColor={set.colors[color] ?? set.colors[0]} close={()=>go(back,{replace:true})}/>}
  </div>;
}

function Checkout({listing,member,close}:{listing:Offer;member:boolean;close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error,fail] = useState('');
  const [busy,wait] = useState(false);
  const {id,revision,product} = listing;
  useEffect(()=>{
    const node=dialog.current!;
    node.showModal();
    return ()=>node.close();
  },[]);
  async function checkout() {
    wait(true);
    try {
      const {url} = await market<{url:string}>('checkout',{id,revision});
      if (new URL(url).origin!=='https://checkout.stripe.com') throw Error('Checkout unavailable.');
      location.assign(url);
    } catch(e) { fail((e as Error).message); wait(false); }
  }
  return <dialog className="market-details market-payment" ref={dialog} onCancel={close} aria-label="Test order">
    <div>
      <header><div><h2>{product.title}</h2><p>By {product.seller}</p></div><button aria-label="Close" onClick={close}><X/></button></header>
      <p>{product.description}</p>
      <p>{parts.filter(p=>product.parts.includes(p.id)).map(p=>p.name).join(' · ')}</p>
      <p>{usage}</p>
      <p>Stripe test mode only. Use test card details. No real money changes hands.</p>
      {error && <p role="alert">{error}</p>}
      {member ? <button className="market-action" disabled={busy} onClick={checkout}>{busy?'Opening Stripe…':'Test purchase · '+money(product.priceCents)+' USD'}</button>
        : <A className="market-action" href={'/signin?next='+encodeURIComponent('/marketplace?item='+id)}>Sign in for test checkout</A>}
    </div>
  </dialog>;
}

// Never execute third-party code while scrolling a catalog or review queue.
export function Cover({set,part}:{set:Collection;part:Part}) {
  if (!set.creator?.sources?.[part.id] && !set.creator?.codedParts?.includes(part.id)) return <Demo set={set} part={part}/>;
  return <div className="market-cover"><div>{set.name}</div><small>{part.name} · Custom code</small></div>;
}

// Static gallery tiles use the actual widget at a readable scale. Only frames
// near the viewport load, and no preview connects to the stream.
export function Demo({set,part,color=set.colors[0],event='follow',detail=false,background='art',actual=false,onProblem}:{
  set:Collection;part:Part;color?:string;event?:string;detail?:boolean;background?:string;actual?:boolean;onProblem?:(message:string)=>void;
}) {
  const ref = useRef<StageHandle>(null);
  const box = useRef<HTMLDivElement>(null);
  const [show,setShow] = useState(detail);
  const code = useMemo(()=>makeDesign(set,part,color),[set,part,color]);
  const values = useMemo(()=>code.marketSource ? code.values : ({...code.values,...(!actual?{anchor:'center',size:detail ? 122 : part.id==='chat'?155:165}:{}),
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
    {show && <Stage ref={ref} title={code.name} code={code} values={values} onLoaded={replay} onProblem={onProblem}
      backdrop={background==='light'?'light':background==='dark'?'dark':'clear'}/>}
  </div>;
}

function Details({set,item,library,signedIn,initialColor,close,standalone}:{
  set:Collection;item?:Part;library?:Library;signedIn?:boolean;initialColor:string;close:()=>void;standalone?:boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const available = parts.filter(p=>!set.creator || set.creator.parts.includes(p.id));
  const [part,pick] = useState(item ?? available[0]);
  const custom = set.creator?.sources?.[part.id];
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
  const owned = (p:Part) => store?.list?.find(o=>o.code?.marketId===installId(set,p));
  const [selected,select] = useState(() => {
    const include = q.get('include')?.split('-');
    return new Set(available.filter(p=>include ? include.includes(p.id) : !item || item===p).map(p=>p.id));
  });
  const pieces = available.filter(p=>selected.has(p.id));
  const formats = [pieces.some(p=>p.id!=='screen') && 'StreamElements custom widgets',
    selected.has('screen') && 'a local OBS screen'].filter(Boolean).join(' and ');
  const adding = pieces.filter(p=>!owned(p));
  const [submitted,submit] = useState(false);
  const [track,setTrack] = useState(Object.keys(latestEvents).find(id=>id===q.get('track')) ?? 'follow');
  const done = submitted && store?.status==='saved' && adding.length===0;
  const full = (store?.list?.length ?? 0)+adding.length>MAX_ITEMS;
  const choice = part.id==='latest' ? track : event;
  const next = '/app/marketplace?set='+set.id+'&color='+set.colors.indexOf(color)+'&part='+part.id+
    '&include='+pieces.map(p=>p.id).join('-')+'&track='+track+(set.creator?.priceCents?'&type=purchases':'');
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
        if (p.id==='latest' && !code.marketSource) code.values.track = track;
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
      <header><div><h2 id="collection-title">{set.name}</h2><p>By {set.creator ? <A href={'/marketplace?shop='+set.creator.sellerId}>{set.creator.seller}</A> : 'Moomu'} · {set.creator?.priceCents?'Test purchase':'Free collection'}</p></div>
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
          {set.creator && <p className="market-description">{set.description}</p>}
          {custom ? <p>Custom {custom.format==='moomu'?'Moomu':'StreamElements'} code by {set.creator?.seller}. Preview uses sample events in a restricted frame.</p> : <p>{part.description}</p>}
          {part.id==='screen' ? !custom && <p>Countdown starts when the source loads.</p> : <>
            <div className="market-fit">
              {!custom && <button aria-pressed={actual} onClick={()=>trueSize(!actual)}>{actual ? 'Enlarge preview' : 'Show at installed size'}</button>}
              <button onClick={()=>local.current?.click()}>{scene ? 'Change screenshot' : 'Try my scene'}</button>
              {scene && <button onClick={()=>{setScene(''); background('art'); setProblem('');}}>Remove screenshot</button>}
              <input ref={local} type="file" hidden aria-label="Scene screenshot" accept="image/png,image/jpeg,image/webp"
                onChange={e=>{previewScene(e.target.files?.[0]); e.target.value='';}}/>
            </div>
            <p>{actual || custom ? 'Installed size and position.' : 'Enlarged for preview.'} Scene screenshots stay in this browser.</p>
            {problem && <p role="alert">{problem}</p>}
          </>}
        </div>
        <section>
          <h3>In this collection</h3>
          <p className="mb-2">Choose a name to preview. Check the pieces you want to add.</p>
          {available.map(p=>{
            const existing = owned(p);
            return <div key={p.id} className="market-part" data-current={p===part}>
              {existing && store?.status==='saved' ? <Check/> :
                <input type="checkbox" aria-label={'Include '+p.name} checked={selected.has(p.id)} disabled={store?.status==='saving'}
                  onChange={()=>{const n = new Set(selected); if(!n.delete(p.id)) n.add(p.id); select(n);submit(false);}}/>}
              <button onClick={()=>pick(p)} aria-pressed={p===part}>{p.name}</button>
              {existing && store?.status==='saved' && <A href={'/app/'+(p.id==='alert'?'alerts':'overlays')+'/'+existing.id}>Edit <ArrowUpRight/></A>}
            </div>;
          })}
          {set.creator ? <p>{usage}</p> : <><h3>Accent</h3>
          <div className="market-colors">{set.colors.map(c=><button key={c} aria-pressed={color===c} style={{'--swatch':c} as CSSProperties}
            aria-label={'Accent '+c} onClick={()=>tint(c)}>{color===c && <Check/>}</button>)}</div></>}
          {!library ? <>
            <p>{formats ? 'Includes '+formats+'. Setup guide inside.' : 'Choose at least one piece to download.'}</p>
            <button className="market-action" disabled={!pieces.length} onClick={()=>downloadPack(set,pieces,color,track)}><Download/> {set.creator?.priceCents?'Download ZIP':'Download free ZIP'}</button>
            {selected.size>0 && !standalone && <A className="market-alt" href={signedIn ? next : '/signin?next='+encodeURIComponent(next)}>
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
                (available.every(owned) ? 'In your library' : 'Select designs to add') :
                'Add '+adding.length+(adding.length===1?' design':' designs')+' to library'}
            </button></>}
          {library && <A className="market-alt" href={next.replace('/app/marketplace','/marketplace')}>Get standalone files <ArrowUpRight/></A>}
        </section>
      </div>
    </div>
  </dialog>;
}
