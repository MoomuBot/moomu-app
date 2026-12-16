import {useEffect, useState} from 'react';
import {ArrowLeft, ArrowRight, FlaskConical} from 'lucide-react';
import {call, Problem} from '@/app/api';
import {CopyButton} from '@/components/motion/copy-button';
import {Wordmark} from '@/app/brand/logo';
import {A} from '@/app/router';
import {Payment, type Checkout} from '@/app/tip/Payment';
import {backdrop, short, TipAmount, TipCard, type TipLook} from '@/app/tip/TipCard';

interface Currency {
  code:string; decimals:number; minorFactor?:number; countries?:string[]; min:number; max:number; suggested:number[];
  video?:number|null; clips?:number[];
}
interface Page {
  open:boolean; account:string|null; publishableKey?:string; testMode:boolean;
  name:string; login:string; key:string; avatar:string; banner?:string; look?:TipLook; note:string;
  currencies:Currency[]; currency:string; baseCurrency:string; clips:string[]; nameMax:number; messageMax:number;
  excludedPaymentMethodTypes?:string[]; delayedPaymentMethodTypes?:string[];
  tts:boolean; supportEmail?:string;
}

const receiptStates = {
  pending:['Confirming payment','Your bank or Stripe may still be processing this tip. Please don’t send it again.'],
  paid:['Thank you','Your payment was received. The creator decides which tips appear on stream.'],
  failed:['Payment unsuccessful','This payment didn’t go through. You can start another tip.'],
  refunded:['Tip refunded','Stripe confirmed the refund. How long it takes to arrive depends on the payment method.'],
  partially_refunded:['Partially refunded','Part of this tip has been returned. Contact the creator for details.'],
  refund_pending:['Refund pending','Stripe is processing the refund. You can check back here.'],
  refund_failed:['Refund needs attention','The refund didn’t complete. Contact the creator with the reference below.'],
  disputed:['Payment disputed','A dispute was recorded for this payment. Check with your bank for its status.'],
};
interface Status {
  status:keyof typeof receiptStates; amount:number; currency:string; testMode:boolean;
  delayed?:boolean; actionRequired?:boolean; processing?:boolean;
}

function Receipt({endpoint,id}:{endpoint:string;id:string}) {
  const [result,setResult]=useState<Status>();
  const [refresh,retry]=useState(0);
  const [paused,pause]=useState(false);
  useEffect(()=>{
    let current=true, tries=0, timer=0;
    pause(false);
    const poll=async()=>{
      let wait=2500;
      try {
        const state=await call<Status>('GET',endpoint+'/'+encodeURIComponent(id));
        if (!current) return;
        setResult(state);
        if(state.status!=='pending' && state.status!=='refund_pending') return;
      } catch { wait=4000; }
      if(!current) return;
      if(++tries<16) timer=window.setTimeout(poll,tries<8?wait:10000);
      else pause(true);
    };
    void poll();
    return ()=>{current=false;clearTimeout(timer);};
  },[id,endpoint,refresh]);
  function message(){
    if(!result) return paused ?
      ['Payment status unavailable','Please check your bank or contact the creator before sending another tip.'] :
      ['Checking your payment','Please keep this page open.'];
    if(result.status==='pending'){
      if(result.actionRequired) return ['Payment needs approval','Stripe is waiting for another step. Check your payment app or bank verification window. If you closed it, contact the creator with this reference before trying again.'];
      if(result.delayed) return ['Waiting for confirmation','This payment can take several business days. Save this page to check the result. Please don’t pay again.'];
      if(result.processing) return ['Payment processing','Stripe is still processing this payment. Save this page and check again later. Please don’t send another tip.'];
      if(paused) return ['Payment not confirmed yet','Save this receipt and check again later. If your bank shows a charge, contact the creator with the reference below. Please don’t pay again.'];
    }
    return receiptStates[result.status] ?? ['Checking your payment','Please keep this page open.'];
  }
  const [title,body]=message();
  return <div className="send-result">
    <div role="status">
      <h2>{title}</h2>
      {result && <strong>{short(result.amount,result.currency,true)}</strong>}
    </div>
    <p>{body}</p>
    <div><p className="send-help">Private tip reference</p><div className="send-row"><code>{id}</code><CopyButton value={id} labels={{copy:'Copy tip reference',copied:'Copied'}}/></div></div>
    {paused && <button type="button" className="send-next" onClick={()=>retry(n=>n+1)}>Check again</button>}
    {result?.status==='failed' && <a href={location.pathname}>Start a new tip</a>}
  </div>;
}

const pick = (c:Currency)=>String(c.suggested[1]??c.suggested[0]??c.min);
function Form({p,endpoint,track}:{p:Page;endpoint:string;track:(id:string)=>void}) {
  const [cur,choose]=useState(()=>p.currencies.find(c=>c.code===p.currency)??p.currencies[0]);
  const [text,change]=useState(()=>pick(cur));
  const [name,setName]=useState('');
  const [message,setMessage]=useState('');
  const [email,setEmail]=useState('');
  const [video,setVideo]=useState('');
  const [clip,setClip]=useState('');
  const [review,setReview]=useState<Checkout>();
  const [error,setError]=useState('');
  const currency=cur.code;
  const amount=Number(text.trim().replace(',','.'));
  const factor=10**cur.decimals;
  const minor=Math.round(amount*(cur.minorFactor??factor));
  const limits=short(cur.min,currency)+' – '+short(cur.max,currency,true);
  const offers=(p.clips||[]).map((name,i)=>({name,min:cur.clips?.[i]??Infinity})).filter(c=>c.min<=cur.max);
  const showVideo=!!cur.video && cur.video<=cur.max;
  function next(){
    if(!/^\d+(?:[.,]\d+)?$/.test(text.trim()) || !Number.isSafeInteger(minor) ||
        Number(amount.toFixed(cur.decimals))!==amount ||
        amount<cur.min || amount>cur.max) {
      setError(`Enter an amount in the range ${limits}${cur.decimals===0?' using whole numbers':' with up to '+cur.decimals+' decimal places'}.`);
      return;
    }
    if(!name.trim()) return setError('Add the name you’d like to show on stream.');
    if(video.trim() && cur.video && amount<cur.video) return setError('A video request needs at least '+short(cur.video,currency)+'.');
    if(clip && !offers.some(c=>c.name===clip && c.min<=amount)) return setError('Choose an available clip or increase the tip.');
    setError('');
    setReview({amount,currency,name:name.trim(),message:message.trim(),email:email.trim(),account:p.account!,
      testMode:p.testMode,media:video.trim() || clip ? {video:video.trim(),clip}:undefined});
  }
  if(review) return <Payment order={review} recipient={p.name} endpoint={endpoint} publishableKey={p.publishableKey!}
    excluded={p.excludedPaymentMethodTypes} delayed={p.delayedPaymentMethodTypes}
    minor={minor} edit={()=>setReview(undefined)} track={track}/>;
  return <form className="send-form" onSubmit={e=>{e.preventDefault();next();}}>
    <TipAmount amounts={cur.suggested} currency={currency} currencies={p.currencies} local={p.currency} base={p.baseCurrency} value={text}
      onChange={v=>{change(v);setError('');}} limits={limits}
      onCurrency={code=>{
        const other=p.currencies.find(c=>c.code===code);
        if(other && other!==cur){choose(other);change(pick(other));setClip('');setVideo('');setError('');}
      }}/>
    <label>Display name<input className="send-input" placeholder="Your name" autoComplete="nickname" required
      maxLength={p.nameMax} dir="auto" value={name} onChange={e=>setName(e.target.value)}/></label>
    <label>Message <small>{message?message.length+' / '+p.messageMax:'Optional'}</small>
      <textarea rows={2} className="send-input" placeholder="Leave a note" dir="auto" maxLength={p.messageMax}
        value={message} onChange={e=>setMessage(e.target.value)}/></label>
    <p className="send-help">Your name, amount and message may appear on stream{p.tts?' or be read aloud':''}.</p>
    {(showVideo || offers.length>0) && <details open={!!clip || !!video}>
      <summary>Request media on stream</summary>
      {showVideo && <label>YouTube link · {short(cur.video!,currency)} minimum
        <input className="send-input" type="url" maxLength={200} placeholder="https://youtu.be/…" value={video} onChange={e=>setVideo(e.target.value)}/></label>}
      {offers.length>0 && <label>Clip
        <select className="send-input" value={clip} onChange={e=>setClip(e.target.value)}>
          <option value="">No clip</option>
          {offers.map(o=><option key={o.name} value={o.name} disabled={amount<o.min}>{o.name} · {short(o.min,currency)} minimum</option>)}
        </select></label>}
    </details>}
    <label>Receipt email <small>Optional</small>
      <input className="send-input" type="email" autoComplete="email" maxLength={254} placeholder="you@example.com"
        value={email} onChange={e=>setEmail(e.target.value)}/></label>
    {error && <p className="send-error" role="alert">{error}</p>}
    <button className="send-next" type="submit">Continue to payment <ArrowRight size={16}/></button>
  </form>;
}

function referenceFromUrl(){
  const value=new URLSearchParams(location.search).get('tip')||'';
  return /^tip_(?:test_)?[a-f0-9]{24}$/.test(value)?value:'';
}

export function Tip({login}:{login:string}) {
  return <TipPage login={login} key={login}/>;
}

function TipPage({login}:{login:string}) {
  const endpoint='/v1/public/'+encodeURIComponent(login)+'/tip';
  const [page,setPage]=useState<Page>();
  const [error,setError]=useState('');
  const [retry,reload]=useState(0);
  const [id,setId]=useState(referenceFromUrl);
  useEffect(()=>{
    let current=true;
    setError('');
    // Strip Stripe redirect parameters such as payment_intent_client_secret immediately.
    if(location.search) history.replaceState(history.state,'',location.pathname+(id?'?tip='+id:''));
    call<Page>('GET',endpoint).then(p=>{
      if(!current) return;
      setPage(p);
      document.title='Tip '+p.name+' · moomu';
    },e=>{
      if(current) setError(e instanceof Problem && e.status===404?'This tip page doesn’t exist.':'Couldn’t load this tip page.');
    });
    return ()=>{current=false;};
  },[endpoint,retry]);
  const look=page?.look;
  const file=(name?:string)=>name && page?.key?'/media/'+encodeURIComponent(page.key)+'/'+encodeURIComponent(name):'';
  const isTest=id?id.startsWith('tip_test_'):page?.testMode;
  const channel='/'+login;
  return <div className="send-page" data-default={!look?.background && !look?.bgColor} style={look?backdrop(look,file(look.background)):undefined}>
    <main id="content">
      {page ? <TipCard name={page.name} avatar={file(look?.avatar)||page.avatar}
        banner={look?.banner==='none'?'':file(look?.banner)||page.banner} note={id||!page.open?undefined:page.note}>
        {isTest && (id||page.open) && <p className="send-test"><FlaskConical size={16}/>Test mode. Only use Stripe test payment details.</p>}
        {id ? <Receipt endpoint={endpoint} id={id}/> :
          page.open && page.account && page.publishableKey && page.currencies?.length ?
            <Form p={page} endpoint={endpoint} track={ref=>{
              history.replaceState(history.state,'',location.pathname+'?tip='+ref);
              setId(ref);
            }}/> :
            <div className="send-result"><p>This creator isn’t accepting tips right now.</p></div>}
        <div className="send-row send-help mt-4">
          <A href={channel} className="send-back"><ArrowLeft size={14}/> Channel</A>
          {page.supportEmail?<a href={'mailto:'+page.supportEmail+'?subject='+encodeURIComponent('Tip question '+id)}>Questions &amp; refunds</a>:
            <a href={'mailto:contact@moomu.live?subject='+encodeURIComponent('Tip help for '+page.name+' '+id)}>Payment help</a>}
        </div>
      </TipCard> :
        <div className="send-card send-core" role="status">{error || 'Loading tip page…'}
          {error && <button className="send-next mt-4" onClick={()=>reload(n=>n+1)}>Try again</button>}</div>}
      <footer className="send-foot">
        <A href="/" aria-label="moomu"><Wordmark className="h-4 w-auto"/></A>
        <A href="/privacy">Privacy</A><A href="/terms">Terms</A><a href="mailto:contact@moomu.live">Help</a>
      </footer>
    </main>
  </div>;
}
