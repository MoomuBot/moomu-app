import { Checkbox } from '@/components/motion/checkbox';
import { Input } from '@/components/motion/input';
import { Button, ButtonLink } from '@/components/motion/button/base';
import { PageLoader } from '@/app/ui/PageLoader';
import { Table, type TableColumn } from '@/components/motion/table';
import { Tooltip } from '@/components/motion/tooltip';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Plus, RotateCcw } from 'lucide-react';
import { SiteHeader } from '@/app/ui/site';
import { A, go } from '@/app/router';
import { Demo } from './Marketplace';
import { SellerCode, sourceIssue, emptySource } from './SellerCode';
import { Cover } from './ListingGallery';
import { SellerGallery } from './SellerGallery';
import { uploadGallery, type DraftItem } from './galleryUpload';
import { parts, type Part } from './catalog';
import { asCollection, market, money, usage, type Listing, type Product, type Sale, type Source, type Studio } from './marketClient';
import './seller.css';

const initial:Product = {
  title:'',seller:'',description:'',priceCents:0,parts:[],sources:{},
};
const labels = {draft:'Draft',pending:'In review',changes:'Changes requested',live:'Published',archived:'Unpublished',removed:'Removed'};
const shopPath = (id:string)=>'/marketplace?shop='+id;
const studioPath = '/app/marketplace/sell';
const reference = ({id,revision}:Listing)=>({id,revision});
type Tab = 'Designs'|'Sales'|'Review';

function Shell({children,leave}: {children:ReactNode;leave?:()=>boolean}) {
  useEffect(()=>{ document.title='Seller studio · Moomu Marketplace'; },[]);
  return <>
    <div onClick={e=>{ if ((e.target as Element).closest('a') && leave && !leave()) e.preventDefault(); }}>
      <SiteHeader>
        <A href="/marketplace" className="inline-flex min-h-(--control-compact) items-center gap-2 rounded-md border border-border-strong bg-card px-3 font-medium hover:bg-muted">
          <ArrowLeft className="size-4"/> Marketplace
        </A>
      </SiteHeader>
    </div>
    <main className="seller">{children}</main>
  </>;
}

// Convert from the decimal input without rounding a floating point price.
function cents(value:string) {
  if (!/^\d{1,3}(?:\.\d{0,2})?$/.test(value)) return 0;
  const [whole,decimal=''] = value.split('.');
  const n = Number(whole)*100+Number(decimal.padEnd(2,'0'));
  return n>=500 && n<=15000 ? n : 0;
}
function Split({value,change}:{value:string;change:(price:string)=>void}) {
  const price = cents(value);
  const fee = Math.floor((price+5)/10);
  return <div className="seller-split">
    <div><label htmlFor="seller-price">Price in USD</label>
      <Input className="w-28" classNames={{input:"text-right tabular-nums"}} leftIcon={<span aria-hidden>$</span>} id="seller-price" inputMode="decimal" value={value} maxLength={6} onChange={nextText =>change(nextText)}/>
    </div>
    {!price ? <p role="alert">Enter $5 to $150, with up to two decimal places.</p> :
      <dl aria-live="polite">
        <div><dt>Moomu fee · 10%</dt><dd>{money(fee)}</dd></div>
        <div><dt>Your share</dt><dd>{money(price-fee)}</dd></div>
      </dl>}
    <p>Estimated per sale before processing fees and taxes. No subscription or listing fee.</p>
  </div>;
}
function Pricing() {
  const [price,setPrice] = useState('20');
  return <section className="seller-pricing">
    <div><h2>What you’d earn</h2>
      <p>Try a price to see the proposed split on a one-time sale. Free sets can go live after review. Paid listings stay private until test checkout is enabled for your shop.</p>
      <p>Real payments and payouts are off.</p>
    </div>
    <Split value={price} change={setPrice}/>
  </section>;
}

function Invitation({start}:{start?:()=>void}) {
  return <section className="seller-invitation">
    <p>Publish your own alerts and overlays. Bring your widget code, choose a cover and show the set in action with screenshots and video.</p>
    {start ? <Button variant="primary" onClick={start}><Plus/> New set</Button>
      : <ButtonLink href={studioPath}>Open seller studio <ArrowRight/></ButtonLink>}
  </section>;
}
export function SellerIntro({signedIn}:{signedIn:boolean}) {
  return <Shell><h1>Sell on Moomu</h1>
    <Invitation start={signedIn ? ()=>go(studioPath) : undefined}/>
    <Pricing/>
  </Shell>;
}

function draft(row?:Listing,byline=''):Product {
  if (!row) return {...initial,seller:byline};
  const {title,seller,description,priceCents,parts:ids,sources} = row.product;
  return {title,seller,description,priceCents,parts:ids,
    sources:Object.fromEntries(ids.map(id=>[id,sources?.[id] ?? {...emptySource}]))};
}

function Editor({studio,row,review,close,finish,modified,dirty}:{
  studio:Studio;row?:Listing;review:boolean;close:()=>void;finish:(msg:string)=>void;modified:boolean;dirty:(on:boolean)=>void;
}) {
  const [product,setProduct] = useState<Product>(()=>draft(row,studio.listings[0]?.product.seller));
  const [gallery,setGallery] = useState<DraftItem[]>(row?.product.gallery ?? []);
  const [preparing,prepare] = useState(false);
  const [progress,reportProgress] = useState('');
  const [paid,charge] = useState(product.priceCents>0);
  const [price,setPrice] = useState(product.priceCents ? (product.priceCents/100).toFixed(2) : '20');
  const [rights,acknowledge] = useState(false);
  const [note,setNote] = useState('');
  const [saving,wait] = useState(false);
  const busy=saving || preparing;
  const [error,fail] = useState('');
  const [saved,remember] = useState(row && reference(row));
  const [selected,pick] = useState<Part>();
  const [executed,run] = useState<Source>();
  const [restart,bump] = useState(0);
  const [runtime,report] = useState('');
  const [codeReviewed,confirmReview] = useState(false);
  const included = parts.filter(p=>product.parts.includes(p.id));
  const part = selected && included.includes(selected) ? selected : included[0];
  const source = part && product.sources?.[part.id];
  const set = useMemo(()=>asCollection({id:'preview',revision:0,sellerId:'',product}),[product]);
  function select(p?:Part) { pick(p); run(undefined); report(''); }
  function addPiece(p:Part) {
    change({...product,parts:[...product.parts,p.id],sources:{...product.sources,[p.id]:{...emptySource}}});
    select(p);
  }
  function removePiece(p:Part) {
    const sources = {...product.sources};
    if (!confirm('Remove '+p.name+' and its files from the set?')) return;
    delete sources[p.id];
    change({...product,parts:product.parts.filter(id=>id!==p.id),sources});
    select();
  }
  function updateCode(value:Source) {
    report(''); run(undefined); fail('');
    change({...product,sources:{...product.sources,[part.id]:value}});
  }
  const pending = row?.status==='pending';
  const editable = !review && !pending;
  function change(p:Product) { setProduct(p); dirty(true); }
  async function action(op:string,message:string) {
    wait(true); fail(''); reportProgress('');
    try {
      if (op==='save' || op==='submit') {
        for (const p of parts) {
          const src = product.sources?.[p.id];
          if (product.parts.includes(p.id) && (!src || sourceIssue(src))) { select(p); throw Error(p.name+' · '+(src ? sourceIssue(src) : 'Add source files.')); }
        }
        if (paid && !cents(price)) throw Error('Choose a price between $5 and $150 USD.');
        if (op==='submit' && product.description.trim().length<20) throw Error('Describe this set in at least 20 characters.');
        if (!product.title.trim() || !product.seller.trim()) throw Error('Add a set name and public designer name.');
        let draft = saved;
        if (!draft || row?.status!=='draft' || modified) {
          const next:Product = {...product,priceCents:paid?cents(price):0};
          if (gallery.length) next.gallery=await uploadGallery(gallery,reportProgress);
          const {id} = await market<{id:string}>('save',{...draft,product:next});
          draft = {id,revision:(draft?.revision ?? 0)+1};
        }
        if (op==='submit') {
          // The intermediate draft is superseded immediately on success.
          // Only point the gallery at that revision if submission fails.
          try { await market('submit',{...draft,rights}); }
          catch (e) { remember(draft); throw e; }
        }
      } else {
        await market(op,{...saved,...(note ? {note}: {}),...(op==='approve' ? {codeReviewed} : {})});
      }
      finish(message);
    } catch(e) { fail((e as Error).message); wait(false); }
  }
  return <>
    <Button variant="ghost" className="seller-back" disabled={busy} onClick={close}><ArrowLeft/> {review?'Review queue':'My designs'}</Button>
    <div className="seller-editor">
      <div>
        <h2>{review ? pending?'Review submission':'Published version' : editable ? row?'Edit set':'New set' : 'In review'}</h2>
        {included.length>0 && <div className="seller-tabs" role="group" aria-label="Edit piece">
          {included.map(p=><Button variant="plain" key={p.id} aria-pressed={p===part} onClick={()=>select(p)}>{p.name}</Button>)}
        </div>}
        {editable && included.length<parts.length && <section className="seller-add">
          {!included.length && <p>Choose what to add to your set.</p>}
          <div className="seller-actions">
            {parts.filter(p=>!included.includes(p)).map(p=>
              <Button variant="secondary" key={p.id} disabled={busy} onClick={()=>addPiece(p)}><Plus/> Add {p.name}</Button>)}
          </div>
        </section>}
        {source && executed===source && <div className="seller-preview">
          <Demo set={set} part={part} key={part.id+restart} onProblem={report}/>
          <Button variant="secondary" aria-label="Replay design" onClick={()=>bump(restart+1)}><RotateCcw/> Replay</Button>
        </div>}
        {runtime && <p role="alert">{runtime}</p>}
        <SellerGallery items={gallery} listing={saved} busy={busy} preparing={preparing} prepare={prepare}
          change={editable ? items=>{setGallery(items);dirty(true);fail('');} : undefined}/>
        {row?.published && !review && <p>The approved version stays available while you edit. Unpublish it from My designs to take it down.</p>}
      </div>
      <fieldset disabled={busy} className="seller-fields">
        {row?.note && <p className="seller-feedback">Reviewer feedback · {row.note}</p>}
        {source && <SellerCode key={part.id} part={part} src={source} readOnly={!editable} change={updateCode}
          run={()=>{report('');run(source);bump(restart+1);}} running={source===executed}/>}
        {editable ? <>
          {part && <Button variant="ghost" className="seller-reset" onClick={()=>removePiece(part)}>Remove {part.name}</Button>}
          <Input label="Set name" maxLength={40} value={product.title} onChange={nextText =>change({...product,title:nextText})}/>
          <Input label="Public designer name" maxLength={40} value={product.seller} onChange={nextText =>change({...product,seller:nextText})}/>
          <label>Description<textarea rows={3} maxLength={320} value={product.description}
            onChange={e=>change({...product,description:e.target.value.replace(/[\r\n]+/g,' ')})}/></label>
          <div className="seller-price" role="group" aria-label="Pricing">
            <Button variant="plain" aria-pressed={!paid} onClick={()=>{charge(false);fail('');dirty(true);}}>Free</Button>
            <Button variant="plain" aria-pressed={paid} onClick={()=>{charge(true);dirty(true);}}>One-time price</Button>
          </div>
          {paid && <><Split value={price} change={v=>{setPrice(v);dirty(true);}}/>
            <p>{studio.checkout==='test' ? 'Test checkout only. No real money changes hands.' : 'You can submit a paid set for review. It stays private while checkout is closed.'}</p></>}
          <p>{usage}</p>
          <Checkbox className="seller-rights" checked={rights} onCheckedChange={acknowledge}
              label={<span>I have the rights to distribute this set under these terms{gallery.length>0?' and to show its gallery files publicly on Moomu':''}.</span>}/>
          <div className="seller-actions">
            <Button variant="secondary" disabled={!part} onClick={()=>action('save','Draft saved.')}>Save draft</Button>
            <Button variant="primary" disabled={!rights || !part} onClick={()=>action('submit','Sent for review. Check My designs for feedback.')}>Submit for review</Button>
          </div>
        </> : <>
          <h3>{product.title} · {product.seller}</h3>
          <p>{product.description}</p>
          <p>{product.parts.length} {product.parts.length===1?'piece':'pieces'} · {product.priceCents ? money(product.priceCents)+' USD · Test only' : 'Free'}</p>
          {review ? <>
            <p>Check each piece for readability, accurate descriptions and brand misuse. Approved free sets are public immediately.</p>
            {pending && <Checkbox className="seller-rights" checked={codeReviewed} onCheckedChange={confirmReview}
              label={<span>I inspected the source for every custom piece, checked for hidden behavior and tested the previews.{gallery.length>0?' I checked that the gallery accurately shows the set.':''}</span>}/>}
            <label>Feedback for the designer<textarea rows={4} value={note} maxLength={300} onChange={e=>setNote(e.target.value)}/></label>
            <div className="seller-actions">
              {pending ? <><Button variant="secondary" disabled={note.trim().length<3} onClick={()=>action('return','Changes requested.')}>Request changes</Button>
                <Button variant="primary" disabled={!!note.trim() || !codeReviewed} onClick={()=>action('approve','Set approved.')}>Approve set</Button></>
              : <Button variant="secondary" disabled={note.trim().length<3} onClick={()=>action('remove','Removed from the marketplace.')}>Remove listing</Button>}
            </div>
          </> : <>
            <p>A reviewer will check your set before publication. Withdraw it to make more changes.</p>
            <Button variant="secondary" onClick={()=>action('withdraw','Returned to drafts.')}>Withdraw submission</Button>
          </>}
        </>}
        {saving && <p role="status">{progress || 'Saving…'}</p>}
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </div>
  </>;
}


const saleColumns:TableColumn<Sale>[] = [
  { key:'title', header:'Set', rowHeader:true, width:'34%', sortable:true,
    cell:s=><Tooltip content={s.title}><span className="block truncate">{s.title}</span></Tooltip> },
  { key:'createdAt', header:'Date', width:'20%', sortable:true,
    cell:s=><time dateTime={new Date(s.createdAt).toISOString()}>{new Date(s.createdAt).toLocaleDateString()}</time> },
  { key:'status', header:'Status', width:'18%', sortable:true,
    cell:s=><span className="capitalize">{s.status}</span> },
  { key:'priceCents', header:'Price', width:'15%', align:'right', sortable:true, cell:s=>money(s.priceCents) },
  { key:'feeCents', header:'Fee', width:'13%', align:'right', sortable:true, cell:s=>money(s.feeCents) },
];

function Sales({studio}:{studio:Studio}) {
  const [sales,load] = useState<Sale[]>();
  const [error,fail] = useState('');
  useEffect(()=>{
    market<{sales:Sale[]}>('sales').then(data=>load(data.sales),e=>fail(e.message));
  },[]);
  return <>
    <Pricing/>
    <div className="seller-orders">
      <h2>Test orders</h2>
      <p>{studio.checkout==='test' ? 'Stripe test checkout is enabled for your shop.' : 'Test checkout is closed for your shop.'}</p>
      {error ? <p role="alert">{error}</p> : !sales ? <PageLoader size="inline" label="Loading orders" /> :
        sales.length>0 && <>
          <p>Up to 100 recent orders. Amounts show the original sale before processing fees and taxes.</p>
          <Table data={sales} columns={saleColumns} getRowId={s=>s.id} label="Recent test orders"
            defaultSort={{key:'createdAt',direction:'desc'}} minColumnWidth={138}
            rowHeight={48} height={Math.min(sales.length+1,10)*48+1}
            className="my-6 rounded-xl tabular-nums [&_table]:w-full"/>
        </>}
      <p>Seller ID <code>{studio.sellerId}</code></p>
    </div>
  </>;
}

export function SellerStudio() {
  const [studio,setStudio] = useState<Studio>();
  const [tab,show] = useState<Tab>('Designs');
  const [editing,edit] = useState<Listing|'new'>();
  const [dirty,mark] = useState(false);
  const [refresh,reload] = useState(0);
  const [error,fail] = useState('');
  const [message,notify] = useState('');
  const [busy,wait] = useState(false);
  useEffect(()=>{
    let active = true;
    market<Studio>('studio').then(s=>{ if(active) setStudio(s); },e=>{ if(active) fail(e.message); });
    return ()=>{active=false;};
  },[refresh]);
  useEffect(()=>{
    if (!dirty) return;
    const warn = (e:BeforeUnloadEvent)=>{ e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  function switchView(row?:Listing|'new') {
    edit(row); mark(false); fail(''); notify(''); window.scrollTo(0,0);
  }
  function finish(status:string) {
    switchView(); notify(status); setStudio(undefined); reload(refresh+1);
  }
  async function remove(row:Listing) {
    const action = row.published?'Unpublish':'Delete';
    if (!confirm(action+' “'+row.product.title+'”? '+(row.published?'Your draft will be kept.':'This cannot be undone.'))) return;
    wait(true);
    try {
      await market(row.published?'archive':'delete',reference(row));
      finish(row.published?'Set unpublished.':'Set deleted.');
    } catch(e) { fail((e as Error).message); }
    finally { wait(false); }
  }
  const leave = ()=>!dirty || confirm('Discard your unsaved changes?');
  const review = tab==='Review';
  const rows = (review ? studio?.review : studio?.listings) ?? [];
  const visible = (r:Listing)=>r.published && (!r.publishedPriceCents || studio?.checkout==='test');
  return <Shell leave={leave}>
    {error && <p role="alert">{error} <Button variant="secondary" onClick={()=>finish('')}>Refresh studio</Button></p>}
    {!studio ? !error && <PageLoader label="Opening seller studio" /> :
      editing ? <Editor studio={studio} row={editing==='new'?undefined:editing} review={review}
        close={()=>{if (leave()) switchView();}} finish={finish} modified={dirty} dirty={mark}/> :
      <>
        <div className="seller-head">
          <h1>Seller studio</h1>
          {studio.listings.some(visible) && <A href={shopPath(studio.sellerId)}>View shop <ArrowUpRight/></A>}
          {!review && studio.listings.length>0 && <Button variant="primary" onClick={()=>switchView('new')}><Plus/> New set</Button>}
        </div>
        <nav className="seller-tabs" aria-label="Seller studio">
          {(['Designs','Sales','Review'] as const).filter(t=>t!=='Review'||studio.operator).map(t=>
            <Button variant="plain" key={t} aria-pressed={tab===t} onClick={()=>{show(t);notify('');}}>{t}</Button>)}
        </nav>
        {message && <p role="status">{message}</p>}
        {tab==='Sales' ? <Sales studio={studio}/> :
          !rows.length ? (review ? <p>No submissions to review.</p> : <Invitation start={()=>switchView('new')}/>) :
          <div className="seller-list">
            {rows.map(row=>{
              const p = row.product;
              const status = row.status==='live' && p.priceCents ? review ? 'Approved' : visible(row) ? 'Test checkout' : 'Approved · Checkout closed' : labels[row.status];
              return <article key={row.id}>
                <Button variant="plain" className="seller-item" onClick={()=>switchView(row)}>
                  <Cover listing={row} studio/>
                  <div>
                    <h3>{p.title}</h3>
                    <p>{p.seller} · {p.priceCents?money(p.priceCents):'Free'}</p>
                    <span>{status}</span>
                    {row.note && <p className="seller-feedback">{row.note}</p>}
                  </div>
                </Button>
                <div className="seller-actions">
                  {!review && visible(row) && <A href={'/marketplace?'+(row.publishedPriceCents?'item=':'set=')+row.id}>View listing <ArrowUpRight/></A>}
                  {!review && (row.published || row.status!=='pending') && <Button variant="ghost" disabled={busy} onClick={()=>remove(row)}>{row.published?'Unpublish':'Delete'}</Button>}
                  <Button variant="secondary" onClick={()=>switchView(row)}>{review?'Review set':row.status==='pending'?'View submission':'Edit set'}</Button>
                </div>
              </article>;
            })}
          </div>}
      </>}
  </Shell>;
}
