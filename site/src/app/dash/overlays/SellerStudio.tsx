import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, Plus, RotateCcw } from 'lucide-react';
import { Wordmark } from '@/app/brand/logo';
import { A, go } from '@/app/router';
import { art, Cover, Demo } from './Marketplace';
import { SellerCode, sourceIssue } from './SellerCode';
import { parts, type Part } from './catalog';
import type { Creative } from './creatorDesign';
import { asCollection, market, money, usage, type Listing, type Product, type Sale, type Source, type Studio } from './marketClient';
import './seller.css';

const initial:Product = {
  title:'',seller:'',description:'',priceCents:0,parts:parts.map(p=>p.id),
  creative:{layout:'orbit',font:'sans',motion:'rise',motif:'star',accent:'#98caff',ink:'#ffffff',surface:'#101628'},
};
const labels = {draft:'Draft',pending:'In review',changes:'Changes requested',live:'Published',archived:'Unpublished',removed:'Removed'};
const shopPath = (id:string)=>'/marketplace?shop='+id;
const studioPath = '/app/marketplace/sell';
const reference = ({id,revision}:Listing)=>({id,revision});
type Tab = 'Designs'|'Sales'|'Review';

function Shell({children,leave}: {children:ReactNode;leave?:()=>boolean}) {
  useEffect(()=>{ document.title='Seller studio · Moomu Marketplace'; },[]);
  return <main className="seller">
    <header onClick={e=>{ if ((e.target as Element).closest('a') && leave && !leave()) e.preventDefault(); }}>
      <A href="/" aria-label="Moomu home"><Wordmark/></A>
      <A href="/marketplace"><ArrowLeft/> Marketplace</A>
    </header>
    {children}
  </main>;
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
      <div><span>$</span><input id="seller-price" inputMode="decimal" value={value} maxLength={6} onChange={e=>change(e.target.value)}/></div>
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

function Preview({product,editable,change,selection,pick,running,restart,problem}:{product:Product;editable?:boolean;change?:(p:Product)=>void;
  selection?:Part;pick?:(p:Part)=>void;running?:boolean;restart?:number;problem?:(msg:string)=>void}) {
  const [local,choose] = useState<Part>(parts[0]);
  const piece=selection ?? local;
  const setPiece=pick ?? choose;
  const [replay,repeat] = useState(0);
  const options = parts.filter(p=>product.parts.includes(p.id));
  const part = options.includes(piece) ? piece : options[0];
  const custom = product.sources?.[part.id];
  const set = useMemo(()=>asCollection({id:'sample',revision:0,sellerId:'',product:{...initial,creative:product.creative,sources:product.sources}}),[product.creative,product.sources]);
  return <div className="seller-preview market">
    <div data-art="sample" style={art(set)}>
      {custom && !running ? <div className="seller-hold"><h3>{part.name}</h3><span>Use Run preview to test the code.</span></div>
        : <Demo set={set} part={part} key={part.id+replay+'-'+restart} detail onProblem={problem}/>}
    </div>
    <div className="seller-tabs" role="group" aria-label="Preview piece">
      {options.map(p=><button key={p.id} aria-pressed={part===p} onClick={()=>setPiece(p)}>{p.name}</button>)}
      {(!custom || running) && <button aria-label="Replay design" onClick={()=>repeat(replay+1)}><RotateCcw/></button>}
    </div>
    {editable && <div className="seller-includes"><h3>Included in the set</h3>
      <div>{parts.map(p=>{
        const on=product.parts.includes(p.id);
        return <label key={p.id}><input type="checkbox" checked={on} disabled={on && options.length===1} onChange={()=>{
          if (on && product.sources?.[p.id] && !confirm('Remove '+p.name+' and its custom code from this set?')) return;
          const ids = on ? product.parts.filter(id=>id!==p.id) : [...product.parts,p.id];
          const sources = {...product.sources};
          if (on) delete sources[p.id];
          change?.({...product,parts:ids,sources:Object.keys(sources).length ? sources : undefined});
          if (!on) setPiece(p);
        }}/>{p.name}</label>;
      })}</div>
    </div>}
  </div>;
}

function Invitation({start}:{start?:()=>void}) {
  const [example,show] = useState(initial);
  return <>
    <section className="seller-invitation">
      <div>
        <h2>Design a set.<br/>Share it anywhere.</h2>
        <p>Pair alerts with chat, a starting screen or a supporter label. Streamers can add your set to Moomu or download it for StreamElements and OBS.</p>
        {start ? <button className="seller-primary" onClick={start}>Create your first set <ArrowRight/></button>
          : <A className="seller-primary" href={studioPath}>Open seller studio <ArrowRight/></A>}
        <p className="seller-fine">Bring your own HTML, CSS and JavaScript, import a StreamElements widget or start with a layout.</p>
      </div>
      <div>
        <Preview product={example}/>
        <div className="seller-looks">{(['orbit','folio','ribbon'] as const).map((layout,i)=>
          <button key={layout} aria-pressed={example.creative.layout===layout} onClick={()=>show({...example,creative:{...initial.creative,
            layout,accent:['#98caff','#ffbc90','#d3ff69'][i],font:i===1?'serif':i===2?'mono':'sans',motif:i===0?'star':i===1?'diamond':'wave'}})}>
            <i style={{background:['#98caff','#ffbc90','#d3ff69'][i]}}/>{layout[0].toUpperCase()+layout.slice(1)}</button>)}</div>
      </div>
    </section>
    <Pricing/>
  </>;
}
export function SellerIntro({signedIn}:{signedIn:boolean}) {
  return <Shell><h1>Sell on Moomu</h1>
    <Invitation start={signedIn ? ()=>go(studioPath) : undefined}/>
  </Shell>;
}

function Appearance({value,change}:{value:Creative;change:(v:Creative)=>void}) {
  const choices = {
    layout:['ribbon','folio','orbit'],font:['sans','serif','mono'],
    motif:['star','wave','diamond','none'],motion:['rise','slide','fade','still'],
  };
  const colors = {accent:'Accent',ink:'Text',surface:'Surface'};
  return <>
    <div className="seller-choices">{(Object.keys(choices) as (keyof typeof choices)[]).map(key=>
      <label key={key}>{key}<select value={value[key]} onChange={e=>change({...value,[key]:e.target.value})}>
        {choices[key].map(x=><option key={x} value={x}>{x[0].toUpperCase()+x.slice(1)}</option>)}
      </select></label>)}</div>
    <div className="seller-palette">{(Object.keys(colors) as (keyof typeof colors)[]).map(key=>
      <label key={key}><input type="color" value={value[key]} onChange={e=>change({...value,[key]:e.target.value})}/>
        <span>{colors[key]}<small>{value[key]}</small></span></label>)}</div>
  </>;
}

function Editor({studio,row,review,close,finish,dirty}:{
  studio:Studio;row?:Listing;review:boolean;close:()=>void;finish:(msg:string)=>void;dirty:(on:boolean)=>void;
}) {
  const [product,setProduct] = useState<Product>(()=>row?.product ?? {...initial,seller:studio.listings[0]?.product.seller ?? ''});
  const [paid,charge] = useState(product.priceCents>0);
  const [price,setPrice] = useState(product.priceCents ? (product.priceCents/100).toFixed(2) : '20');
  const [rights,acknowledge] = useState(false);
  const [note,setNote] = useState('');
  const [busy,wait] = useState(false);
  const [error,fail] = useState('');
  const [saved,remember] = useState(row && reference(row));
  const [selected,pick] = useState<Part>(parts[0]);
  const [executed,run] = useState<Source>();
  const [restart,bump] = useState(0);
  const [runtime,report] = useState('');
  const [codeReviewed,confirmReview] = useState(false);
  const part = product.parts.includes(selected.id) ? selected : parts.find(p=>product.parts.includes(p.id))!;
  const source = product.sources?.[part.id];
  const coded = product.parts.filter(id=>product.sources?.[id]);
  const custom = coded.length>0;
  function select(p:Part) { pick(p); run(undefined); report(''); }
  function updateCode(value?:Source) {
    const sources = {...product.sources};
    if (!value) delete sources[part.id];
    else sources[part.id]=value;
    report(''); run(undefined); fail('');
    change({...product,sources:Object.keys(sources).length ? sources : undefined});
  }
  const pending = row?.status==='pending';
  const editable = !review && !pending;
  function change(p:Product) { setProduct(p); dirty(true); }
  async function action(op:string,message:string) {
    wait(true); fail('');
    try {
      if (op==='save' || op==='submit') {
        for (const p of parts) {
          const src = product.sources?.[p.id];
          if (src && sourceIssue(src)) { select(p); throw Error(p.name+' · '+sourceIssue(src)); }
        }
        if (paid && !cents(price)) throw Error('Choose a price between $5 and $150 USD.');
        if (op==='submit' && product.description.trim().length<20) throw Error('Describe this set in at least 20 characters.');
        const next = {...product,priceCents:paid?cents(price):0};
        let draft = saved;
        if (!draft || row?.status!=='draft' || JSON.stringify(next)!==JSON.stringify(row.product)) {
          const {id} = await market<{id:string}>('save',{...draft,product:next});
          draft = {id,revision:(draft?.revision ?? 0)+1};
          remember(draft);
        }
        if (op==='submit') await market('submit',{...draft,rights});
      } else {
        await market(op,{...saved,...(note ? {note}: {}),...(op==='approve' && custom ? {codeReviewed} : {})});
      }
      finish(message);
    } catch(e) { fail((e as Error).message); wait(false); }
  }
  return <>
    <button className="seller-back" disabled={busy} onClick={close}><ArrowLeft/> {review?'Review queue':'My designs'}</button>
    <div className={'seller-editor'+(source?' has-source':'')}>
      <div>
        <Preview product={product} editable={editable && !busy} change={change} selection={part} pick={select}
          running={!!source && source===executed} restart={restart} problem={report}/>
        {runtime && <p role="alert">{runtime}</p>}
        {custom && <p>Custom code · {parts.filter(p=>coded.includes(p.id)).map(p=>p.name).join(', ')}</p>}
        {row?.published && !review && <p>The approved version stays available while you edit. Unpublish it from My designs to take it down.</p>}
      </div>
      <fieldset disabled={busy} className="seller-fields" onChange={()=>fail('')}>
        <h2>{review ? pending?'Review submission':'Published version' : editable ? row?'Edit set':'New set' : 'In review'}</h2>
        {row?.note && <p className="seller-feedback">Reviewer feedback · {row.note}</p>}
        <SellerCode key={part.id} part={part} product={product} readOnly={!editable} change={updateCode}
          run={()=>{report('');run(source);bump(restart+1);}} running={!!source && source===executed}/>
        {editable ? <>
          {!source && <Appearance value={product.creative} change={creative=>change({...product,creative})}/>}
          <label>Set name<input maxLength={40} placeholder="Name your set" value={product.title} onChange={e=>change({...product,title:e.target.value})}/></label>
          <label>Public designer name<input maxLength={40} placeholder="Your name or studio" value={product.seller} onChange={e=>change({...product,seller:e.target.value})}/></label>
          <label>Description<textarea rows={3} placeholder="What makes it yours? Use 20–320 characters." maxLength={320} value={product.description}
            onChange={e=>change({...product,description:e.target.value.replace(/[\r\n]+/g,' ')})}/></label>
          <div className="seller-price" role="group" aria-label="Pricing">
            <button aria-pressed={!paid} onClick={()=>{charge(false);fail('');dirty(true);}}>Free</button>
            <button aria-pressed={paid} onClick={()=>{charge(true);dirty(true);}}>One-time price</button>
          </div>
          {paid && <><Split value={price} change={v=>{setPrice(v);dirty(true);}}/>
            <p>{studio.checkout==='test' ? 'Test checkout only. No real money changes hands.' : 'You can submit a paid set for review. It stays private while checkout is closed.'}</p></>}
          <p>{usage}</p>
          <label className="seller-rights"><input type="checkbox" checked={rights} onChange={e=>acknowledge(e.target.checked)}/>
            I have the rights to distribute this set and authorize Moomu to offer it under these terms.</label>
          <div className="seller-actions">
            <button onClick={()=>action('save','Draft saved.')}>Save draft</button>
            <button className="seller-primary" disabled={!rights} onClick={()=>action('submit','Sent for review. Check My designs for feedback.')}>Submit for review</button>
          </div>
        </> : <>
          <h3>{product.title} · {product.seller}</h3>
          <p>{product.description}</p>
          <p>{product.parts.length} {product.parts.length===1?'piece':'pieces'} · {product.priceCents ? money(product.priceCents)+' USD · Test only' : 'Free'}</p>
          {review ? <>
            <p>Check each piece for readability, accurate descriptions and brand misuse. Approved free sets are public immediately.</p>
            {custom && pending && <label className="seller-rights">
              <input type="checkbox" checked={codeReviewed} onChange={e=>confirmReview(e.target.checked)}/>
              I inspected the source for every custom piece, checked for hidden behavior and tested the previews.
            </label>}
            <label>Feedback for the designer<textarea rows={4} value={note} maxLength={300} onChange={e=>setNote(e.target.value)}/></label>
            <div className="seller-actions">
              {pending ? <><button disabled={note.trim().length<3} onClick={()=>action('return','Changes requested.')}>Request changes</button>
                <button className="seller-primary" disabled={!!note.trim() || (custom && !codeReviewed)} onClick={()=>action('approve','Set approved.')}>Approve set</button></>
              : <button disabled={note.trim().length<3} onClick={()=>action('remove','Removed from the marketplace.')}>Remove listing</button>}
            </div>
          </> : <>
            <p>A reviewer will check your set before publication. Withdraw it to make more changes.</p>
            <button onClick={()=>action('withdraw','Returned to drafts.')}>Withdraw submission</button>
          </>}
        </>}
        {busy && <p role="status">Saving…</p>}
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </div>
  </>;
}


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
      {error ? <p role="alert">{error}</p> : !sales ? <p>Loading orders…</p> :
        sales.length>0 && <>
          <p>Up to 100 recent orders. Amounts show the original sale before processing fees and taxes.</p>
          <table><thead><tr><th>Set</th><th>Status</th><th>Price</th><th>Fee</th></tr></thead>
            <tbody>{sales.map(s=><tr key={s.id}>
              <td>{s.title}<small>{new Date(s.createdAt).toLocaleDateString()}</small></td>
              <td>{s.status}</td><td>{money(s.priceCents)}</td><td>{money(s.feeCents)}</td>
            </tr>)}</tbody>
          </table>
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
    {error && <p role="alert">{error} <button onClick={()=>finish('')}>Refresh studio</button></p>}
    {!studio ? !error && <p role="status">Opening seller studio…</p> :
      editing ? <Editor studio={studio} row={editing==='new'?undefined:editing} review={review}
        close={()=>{if (leave()) switchView();}} finish={finish} dirty={mark}/> :
      <>
        <div className="seller-head">
          <h1>Seller studio</h1>
          {studio.listings.some(visible) && <A href={shopPath(studio.sellerId)}>View shop <ArrowUpRight/></A>}
          {!review && studio.listings.length>0 && <button className="seller-primary" onClick={()=>switchView('new')}><Plus/> New set</button>}
        </div>
        <nav className="seller-tabs" aria-label="Seller studio">
          {(['Designs','Sales','Review'] as const).filter(t=>t!=='Review'||studio.operator).map(t=>
            <button key={t} aria-pressed={tab===t} onClick={()=>{show(t);notify('');}}>{t}</button>)}
        </nav>
        {message && <p role="status">{message}</p>}
        {tab==='Sales' ? <Sales studio={studio}/> :
          !rows.length ? (review ? <p>No submissions to review.</p> : <Invitation start={()=>switchView('new')}/>) :
          <div className="seller-list">
            {rows.map(row=>{
              const p = row.product;
              const set = asCollection(row);
              const piece = parts.find(part=>p.parts.includes(part.id))!;
              const status = row.status==='live' && p.priceCents ? review ? 'Approved' : visible(row) ? 'Test checkout' : 'Approved · Checkout closed' : labels[row.status];
              return <article key={row.id}>
                <button className="seller-item" onClick={()=>switchView(row)}>
                  <div className="market"><div data-art="sample" style={art(set)}><Cover set={set} part={piece}/></div></div>
                  <div>
                    <h3>{p.title}</h3>
                    <p>{p.seller} · {p.priceCents?money(p.priceCents):'Free'}</p>
                    <span>{status}</span>
                    {row.note && <p className="seller-feedback">{row.note}</p>}
                  </div>
                </button>
                <div className="seller-actions">
                  {!review && visible(row) && <A href={'/marketplace?set='+row.id}>View listing <ArrowUpRight/></A>}
                  {!review && (row.published || row.status!=='pending') && <button disabled={busy} onClick={()=>remove(row)}>{row.published?'Unpublish':'Delete'}</button>}
                  <button onClick={()=>switchView(row)}>{review?'Review set':row.status==='pending'?'View submission':'Edit set'}</button>
                </div>
              </article>;
            })}
          </div>}
      </>}
  </Shell>;
}
