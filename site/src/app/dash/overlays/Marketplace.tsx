import { PageLoader } from '@/app/ui/PageLoader';
import { Picker } from '@/app/ui/Picker';
import { Checkbox } from '@/components/motion/checkbox';
import { Input } from '@/components/motion/input';
import { StatefulButton } from '@/components/motion/button/stateful';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Bookmark, Check, Download, RotateCcw, Search, X } from 'lucide-react';
import { SiteHeader } from '@/app/ui/site';
import { Footer } from '@/app/ui/footer';
import { FileDrop } from '@/app/ui/FileDrop';
import { A, go, useQuery } from '@/app/router';
import { useChannel } from '../channel';
import { PreviewPlatforms } from './PreviewPlatforms';
import { Page } from '../page';
import { useOverlays, type Store } from './data';
import { installId, makeDesign, parts, type Collection, type Part } from './catalog';
import { EVENTS, freeName, MAX_ITEMS, newId, type Overlay, previewSource, previewSources, type PreviewSource } from './model';
import { Stage, type StageHandle } from './Stage';
import { downloadPack } from './download';
import { asCollection, market, money, usage, type Listing } from './marketClient';
import { Cover, ListingGallery, slides } from './ListingGallery';
import './marketplace.css';

type Library = { store: Store; editable: boolean; channel: string };
const filters = [['all','All designs'],['alert','Alerts'],['overlay','Overlays'],['saved','Saved']];
const key = 'moomu.market.bookmarks';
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
  return <div className="flex min-h-dvh flex-col">
    <SiteHeader>
      <A href={standalone ? '/app/marketplace/sell' : '/app/marketplace'}
        className="inline-flex min-h-(--control-compact) items-center gap-2 rounded-md border border-border-strong bg-card px-3 font-medium hover:bg-muted">
        {standalone ? 'Seller studio' : signedIn ? 'Dashboard' : 'Sign in'} <ArrowUpRight className="size-4"/>
      </A>
    </SiteHeader>
    <main className="mx-auto w-full max-w-[86rem] flex-1 px-4 pb-16 min-[720px]:px-8">
      <h1 className="my-6 text-[28px] font-semibold tracking-tight sm:my-8 sm:text-[32px]">Marketplace</h1>
      <Catalog signedIn={signedIn} standalone={standalone}/>
    </main>
    <Footer/>
  </div>;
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
  const [remote,update] = useState<{purchases:boolean;rows:Listing[];error?:string}>();
  const [refresh,reload] = useState(0);
  useEffect(()=>{
    let active = true;
    update(undefined);
    market<{listings:Listing[]}>(purchases?'purchases':'catalog')
      .then(data=>{
        if(!active) return;
        const rows = (data.listings ?? []).filter(row=>row.product.parts.length &&
          row.product.parts.every(id=>purchases ? !!row.product.sources?.[id] : row.product.codedParts?.includes(id)));
        update({purchases,rows});
      }).catch(e=>{if(active) update({purchases,rows:[],error:e.message});});
    return ()=>{active=false;};
  },[purchases,member,refresh]);
  const ready = remote?.purchases===purchases;
  const rows = useMemo(()=>ready ? remote.rows.filter(row=>!shop || row.sellerId===shop) : [],[ready,remote,shop]);
  const card = rows.find(r=>r.id===q.get('set') && (!r.product.priceCents || purchases));
  const offer = rows.find(r=>r.id===q.get('item') && r.product.priceCents && !purchases);
  const [downloaded,receive] = useState<{card:Listing;listing?:Listing;error?:string}>();
  useEffect(()=>{
    if (!card || purchases) return;
    let active=true;
    market<{listing:Listing}>('design?id='+card.id+'&revision='+card.revision)
      .then(({listing})=>{
        if (listing.id!==card.id || listing.revision!==card.revision ||
            !card.product.parts.every(id=>listing.product.sources?.[id])) throw Error('The listing changed.');
        if (active) receive({card,listing});
      }).catch(e=>{ if (active) receive({card,error:e.message}); });
    return ()=>{ active=false; };
  },[card,purchases]);
  const listing = purchases ? card : downloaded?.card===card ? downloaded?.listing : undefined;
  const set = useMemo(()=>listing && asCollection(listing),[listing]);
  const item = parts.find(p=>p.id===q.get('part') && set?.creator.parts.includes(p.id));
  const visible = rows.filter(({id,product:p})=>{
    if (filter==='saved' && !saved.includes(id)) return false;
    if (filter==='alert' && !p.parts.includes('alert') || filter==='overlay' && !p.parts.some(k=>k!=='alert')) return false;
    const types=parts.filter(x=>p.parts.includes(x.id)).map(x=>x.name);
    return [p.title,p.seller,p.description,...types,p.parts.some(k=>k!=='alert')?'overlay':'']
      .join(' ').toLowerCase().includes(search.toLowerCase().trim());
  });
  const toggle = (id:string) => {
    const next = saved.includes(id) ? saved.filter(v=>v!==id) : [...saved,id];
    setSaved(next);
    try { localStorage.setItem(key,JSON.stringify(next)); } catch { /* private browsing */ }
  };
  const url = (id:string) => base+(shop?'?shop='+shop:'')+(id==='all'?'':(shop?'&':'?')+'type='+id);
  const back = url(filter);
  const detail = back+(back.includes('?')?'&':'?');
  const close = ()=>go(back,{replace:true});
  return <div className="market">
    <nav className="market-links" aria-label="Marketplace account">
      {(shop || purchases) && <A href={base}>← All designs</A>}
      {member && !purchases && <A href={base+'?type=purchases'}>Purchases</A>}
      {!standalone && <A href={member?'/app/marketplace/sell':'/marketplace/sell'}>{member?'Seller studio':'Sell designs'} <ArrowUpRight/></A>}
    </nav>
    {shop && rows.length>0 && <h2 className="market-shop">{rows[0].product.seller}</h2>}
    {purchases && <h2 className="market-shop">Purchases</h2>}
    {(rows.length>0 || purchases) && <div className="market-tools">
      {purchases ? <Button variant="secondary" onClick={()=>reload(refresh+1)}>Refresh purchases</Button> :
        <div className="market-filters" role="group" aria-label="Filter designs">{filters.map(([id,label])=>
          <Button variant="plain" key={id} aria-pressed={filter===id} onClick={()=>go(url(id),{replace:true})}>{label}</Button>)}</div>}
      {rows.length>0 && <Input className="market-search" leftIcon={<Search/>} type="search" aria-label="Search designs" placeholder="Search designs" value={search} onChange={nextText =>setSearch(nextText)}/>}
    </div>}
    {filter==='saved' && rows.length>0 && <p className="market-note">Bookmarks are saved in this browser.</p>}
    {purchases && q.get('checkout')==='return' && <p className="market-note">Test orders appear after payment confirmation. Refresh if yours is missing.</p>}
    {ready && remote.error && <p className="market-note">Couldn’t load {purchases?'purchases':'designs'}. <Button variant="plain" onClick={()=>reload(refresh+1)}>Retry</Button></p>}
    {rows.length>0 && (q.has('set') || q.has('item')) && !card && !offer && <p className="market-note">This design is unavailable.</p>}
    {card && !set && <div className="market-note">{downloaded?.card===card && downloaded.error ?
      <>Couldn’t load this version. <Button variant="plain" onClick={()=>reload(refresh+1)}>Refresh listing</Button></> : <PageLoader size="inline" label="Loading design"/>}</div>}
    {visible.length>0 && <div className="market-list">{visible.map(row=>{
      const {product,id} = row;
      const installed = library?.store.status==='saved' && parts.filter(p=>product.parts.includes(p.id))
        .every(p=>library.store.list?.some(o=>o.code?.marketId===installId(asCollection(row),p)));
      const test = product.priceCents>0 && !purchases;
      return <article key={id}>
        <Button variant="plain" className="market-card" onClick={()=>go(detail+(test?'item=':'set=')+id)} aria-label={(test?'Test order ':'Preview ')+product.title}>
          {!purchases && <Cover listing={row}/>}
          <div><strong>{product.title}</strong><span>{product.seller}</span></div>
          <span>{parts.filter(p=>product.parts.includes(p.id)).map(p=>p.name).join(' · ')}</span>
          <span>{test?'Test checkout · '+money(product.priceCents):installed?'In library':purchases?'Purchased':'Free'}</span>
        </Button>
        <Button variant="ghost" size="icon" className="market-save" aria-label={'Save '+product.title} aria-pressed={saved.includes(id)} onClick={()=>toggle(id)}>
          <Bookmark fill={saved.includes(id)?'currentColor':'none'}/>
        </Button>
      </article>;
    })}</div>}
    {!ready && <PageLoader size="inline" label="Loading designs" />}
    {ready && !remote.error && !visible.length && <div className="market-empty">
      <p>{!rows.length ? purchases ? 'No purchases yet.' : 'No designs published yet.' :
        filter==='saved' && !saved.length ? 'Bookmark designs to find them here.' : 'No designs match your search.'}</p>
      {rows.length>0 && <Button variant="plain" onClick={()=>{setSearch(''); go(url('all'),{replace:true});}}>Show all designs</Button>}
    </div>}
    {offer && <Checkout listing={offer} member={member} close={close}/>}
    {set && <Details key={set.id} set={set} item={item} library={library} signedIn={signedIn} standalone={standalone} close={close}/>}
  </div>;
}

function Checkout({listing,member,close}:{listing:Listing;member:boolean;close:()=>void}) {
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
  return <dialog className="market-details market-payment" data-gallery={!!product.gallery?.length} ref={dialog} onCancel={close} aria-label="Test order">
    <div>
      <header><div><h2>{product.title}</h2><p>By {product.seller}</p></div><Button variant="ghost" size="icon" aria-label="Close" onClick={close}><X/></Button></header>
      <ListingGallery items={slides(listing,product.gallery)}/>
      <p>{product.description}</p>
      <p>{parts.filter(p=>product.parts.includes(p.id)).map(p=>p.name).join(' · ')}</p>
      <p>{usage}</p>
      <p>Stripe test mode only. Use test card details. No real money changes hands.</p>
      {error && <p role="alert">{error}</p>}
      {member ? <StatefulButton variant="primary" state={busy ? 'loading' : 'idle'} loadingText={'Opening Stripe…'} className="market-action" disabled={busy} onClick={checkout}>{'Test purchase · '+money(product.priceCents)+' USD'}</StatefulButton>
        : <ButtonLink className="market-action" href={'/signin?next='+encodeURIComponent('/marketplace?item='+id)}>Sign in for test checkout</ButtonLink>}
    </div>
  </dialog>;
}

// Only mount a seller widget in an explicit preview, never in catalog rows.
export function Demo({set,part,event='follow',source,background='dark',onProblem}:{
  set:Collection;part:Part;event?:string;source?:PreviewSource;background?:string;onProblem?:(msg:string)=>void;
}) {
  const ref = useRef<StageHandle>(null);
  const code = useMemo(()=>makeDesign(set,part),[set,part]);
  function replay() {
    const stage = ref.current!;
    stage.stop();
    if (part.id==='chat') {
      for (const platform of previewSources('chat')) stage.play('chat',undefined,platform);
    } else if (part.id!=='screen') stage.play(event,{durationMs:600000},previewSource(event,source));
  }
  return <div className="market-demo" aria-hidden="true">
    <Stage ref={ref} title={code.name} code={code} values={code.values} onLoaded={replay} onProblem={onProblem}
      backdrop={background==='light'?'light':background==='dark'?'dark':'clear'}/>
  </div>;
}

function Details({set,item,library,signedIn,close,standalone}:{
  set:Collection;item?:Part;library?:Library;signedIn?:boolean;close:()=>void;standalone?:boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const available = parts.filter(p=>set.creator.parts.includes(p.id));
  const [part,pick] = useState(item ?? available[0]);
  // Purchased snapshots can outlive the listing. Their preview runs from
  // the files in the order and never requests a retired gallery.
  const gallery=set.creator.priceCents ? [] : slides({id:set.id,revision:set.creator.revision},set.creator.gallery);
  const [interactive,showPreview] = useState(!gallery.length || !!item);
  const [view,selectMedia]=useState(0);
  const custom = set.creator.sources?.[part.id];
  const [event,sample] = useState('follow');
  const [source,setSource] = useState<PreviewSource>();
  const [bg,background] = useState('dark');
  const [scene,setScene] = useState('');
  const [problem,setProblem] = useState('');
  const [reading,readScene] = useState(false);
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
    readScene(true);
    const fail = () => { readScene(false); setProblem('Couldn’t open this screenshot. Try another image.'); };
    reader.onerror = fail;
    reader.onload = () => {
      const image = new Image();
      image.onerror = fail;
      image.onload = () => {
        setScene(image.src); background('scene'); setProblem(''); readScene(false);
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
  const done = submitted && store?.status==='saved' && adding.length===0;
  const full = (store?.list?.length ?? 0)+adding.length>MAX_ITEMS;
  const next = '/app/marketplace?set='+set.id+'&part='+part.id+
    '&include='+pieces.map(p=>p.id).join('-')+(set.creator.priceCents?'&type=purchases':'');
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
        const code = makeDesign(set,p);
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
      <header><div><h2 id="collection-title">{set.name}</h2><p>By <A href={'/marketplace?shop='+set.creator.sellerId}>{set.creator.seller}</A> · {set.creator.priceCents?'Test purchase':'Free collection'}</p></div>
        <Button variant="ghost" size="icon" onClick={close} aria-label="Close preview"><X/></Button></header>
      <div className="market-body">
        <div>
          {gallery.length>0 && <div className="gallery-modes" role="group" aria-label="View design">
            <Button variant="plain" aria-pressed={!interactive} onClick={()=>showPreview(false)}>Gallery</Button>
            <Button variant="plain" aria-pressed={interactive} onClick={()=>showPreview(true)}>Interactive preview</Button>
          </div>}
          {!interactive ? <ListingGallery items={gallery} selected={view} select={selectMedia}/> : <>
          <div className="market-stage">
            {sceneVisible && <img src={scene} alt="" />}
            <Demo key={part.id+seq+event+source} set={set} part={part} event={event} source={source} background={bg}/>
          </div>
          {part.id!=='screen' && part.id!=='chat' && <div className="mt-3 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
            Preview platform <PreviewPlatforms kind={event} preferred={source} choose={setSource} />
          </div>}
          {part.id!=='screen' && <div className="demo-tools">
            <Button variant="secondary" onClick={()=>replay(seq+1)}><RotateCcw/> Replay</Button>
            {part.id!=='chat' && <Picker label="Preview event" value={event} onChange={sample} options={EVENTS.map(e=>({value:e.kind,label:e.name}))}/>}
            <Picker label="Preview background" value={bg} onChange={background}
              options={[{value:'light',label:'Light'},{value:'dark',label:'Dark'},...(scene?[{value:'scene',label:'My scene'}]:[])]}/>
          </div>}
          {custom && <p>Custom {custom.format==='moomu'?'Moomu':'StreamElements'} code by {set.creator.seller}. Preview uses sample events in a restricted frame.</p>}
          {part.id!=='screen' && <>
            <div className="mt-4">
              <FileDrop compact label="Scene screenshot" accept="image/png,image/jpeg,image/webp"
                title={reading ? 'Reading screenshot…' : scene ? 'Drop a new screenshot or browse' : 'Try my scene'}
                description="PNG, JPEG or WebP up to 12 MB · Stays in your browser"
                maxBytes={12_000_000} disabled={reading} onFiles={([file])=>previewScene(file)}/>
              {scene && <div className="market-fit"><Button variant="plain" disabled={reading} onClick={()=>{setScene(''); background('dark'); setProblem('');}}>Remove screenshot</Button></div>}
            </div>
            {problem && <p role="alert">{problem}</p>}
          </>}
          </>}
          <p className="market-description">{set.description}</p>
        </div>
        <section>
          <h3>In this collection</h3>
          <p className="mb-2">Choose a name to preview. Check the pieces you want to add.</p>
          {available.map(p=>{
            const existing = owned(p);
            return <div key={p.id} className="market-part" data-current={interactive && p===part}>
              {existing && store?.status==='saved' ? <Check/> :
                <Checkbox aria-label={'Include '+p.name} checked={selected.has(p.id)} disabled={store?.status==='saving'}
                  onCheckedChange={()=>{const n = new Set(selected); if(!n.delete(p.id)) n.add(p.id); select(n);submit(false);}}/>}
              <Button variant="plain" onClick={()=>{pick(p);showPreview(true);}} aria-pressed={interactive && p===part}>{p.name}</Button>
              {existing && store?.status==='saved' && <A href={'/app/'+(p.id==='alert'?'alerts':'overlays')+'/'+existing.id}>Edit <ArrowUpRight/></A>}
            </div>;
          })}
          <p>{usage}</p>
          {!library ? <>
            <p>{formats ? 'Includes '+formats+'. Setup guide inside.' : 'Choose at least one piece to download.'}</p>
            <Button variant="primary" className="market-action" disabled={!pieces.length} onClick={()=>downloadPack(set,pieces)}><Download/> {set.creator.priceCents?'Download ZIP':'Download free ZIP'}</Button>
            {selected.size>0 && !standalone && <A className="market-alt" href={signedIn ? next : '/signin?next='+encodeURIComponent(next)}>
              {signedIn ? 'Continue in dashboard' : 'Sign in to add to Moomu'} <ArrowRight/></A>}
          </>
          : !library.editable ? <p>Only owners and editors can add designs.</p>
          : store?.status==='error' && !submitted ? <div role="alert">
            <p>A previous edit hasn’t saved. {store.saveError}</p>
            <Button variant="primary" className="market-action" onClick={store.retry}>Try again</Button></div>
          : store?.error || store?.status==='error' ? <div role="alert">
            <p>Couldn’t confirm your library. Reload to check your designs.</p>
            <Button variant="primary" className="market-action" onClick={store.error ? store.reload : store.retry}>Check library</Button></div>
          : done ? <p role="status">Added to {library.channel}. Choose Edit to customize or set up a browser source.</p>
          : <><p>Works with OBS and Meld Studio. Your active alert and browser sources stay unchanged.</p>
            {full && <p role="alert">Your library holds {MAX_ITEMS} designs. Choose fewer pieces or remove an unused design.</p>}
            <StatefulButton variant="primary" className="market-action" state={!store?.list || store.status==='saving' ? 'loading' : 'idle'} loadingText={!store?.list?'Loading library':'Saving'} disabled={full || !adding.length || !store?.list || store.status!=='saved'} onClick={install}>
              {!adding.length ?
                (available.every(owned) ? 'In your library' : 'Select designs to add') :
                'Add '+adding.length+(adding.length===1?' design':' designs')+' to library'}
            </StatefulButton></>}
          {library && <A className="market-alt" href={next.replace('/app/marketplace','/marketplace')}>Get standalone files <ArrowUpRight/></A>}
        </section>
      </div>
    </div>
  </dialog>;
}
