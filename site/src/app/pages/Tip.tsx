import { Card } from '@/components/motion/card';
import { Picker } from '@/app/ui/Picker';
import { Checkbox } from '@/components/motion/checkbox';
import { Input } from '@/components/motion/input';
import { Button } from '@/components/motion/button/base';
import { PageLoader } from '@/app/ui/PageLoader';
import {useEffect, useState} from 'react';
import {ArrowLeft, ArrowRight, Check, CircleAlert, Clock3, FlaskConical, X} from 'lucide-react';
import {call, Problem} from '@/app/api';
import {CopyButton} from '@/components/motion/copy-button';
import {Wordmark} from '@/app/brand/logo';
import {A} from '@/app/router';
import {Payment, type Checkout} from '@/app/tip/Payment';
import {backdrop, short, TipAmount, TipCard, TipPolicy, type TipLook} from '@/app/tip/TipCard';
import {TipLeaderboard, type Rankings} from '@/app/tip/Leaderboard';

interface Currency {
  code:string; decimals:number; minorFactor?:number; countries?:string[]; min:number; max:number; suggested:number[];
  video?:number|null; clips?:number[];
}
interface Page {
  open:boolean; account:string|null; publishableKey?:string; testMode:boolean;
  name:string; login:string; key:string; avatar:string; banner?:string; look?:TipLook; note:string;
  currencies:Currency[]; currency:string; baseCurrency:string; clips:string[]; nameMax:number; messageMax:number;
  excludedPaymentMethodTypes?:string[]; delayedPaymentMethodTypes?:string[];
  tts:boolean; supportEmail?:string; leaderboard?:Rankings | null; policy?:string; updating?:boolean;
}

const receiptStates = {
  checking:['Checking payment','Waiting for a response from Moomu.','progress'],
  pending:['Confirming payment','Your tip was submitted. Please don’t pay again while we wait for confirmation.','progress'],
  slow:['Waiting for confirmation','Your bank may take several business days. Save this receipt and check back later. Please don’t pay again.','progress'],
  processing:['Payment processing','Stripe is processing your payment. Save this receipt and don’t pay again.','progress'],
  attention:['Payment needs approval','Check your payment app or bank verification window. If you closed it, contact the creator with this reference before trying again.','attention'],
  unconfirmed:['Payment not confirmed yet','Keep this reference. If your bank shows a charge, contact the creator. Please don’t send another tip.','attention'],
  offline:['Reconnecting','We couldn’t check this payment. Keep this receipt and don’t send another tip.','attention'],
  paid:['Payment confirmed','Thank you. Your tip was received.','success'],
  failed:['Payment unsuccessful','This payment didn’t go through. You can start another tip.','error'],
  refunded:['Tip refunded','Stripe confirmed your refund. Your bank may take a few days to show it.','success'],
  partially_refunded:['Partial refund','Part of your tip was returned. Contact the creator for details.','attention'],
  refund_pending:['Refund pending','Stripe is processing your refund. Keep this receipt to track it.','progress'],
  refund_failed:['Refund needs attention','The refund didn’t complete. Contact the creator with the reference below.','error'],
  disputed:['Payment disputed','Check with your bank for the status of this dispute.','attention'],
} as const;
interface Status {
  status:keyof typeof receiptStates; amount:number; currency:string; testMode:boolean;
  delayed?:boolean; actionRequired?:boolean; processing?:boolean; submittedAt?:number; policy?:string|null;
}

function Receipt({endpoint,id,onPaid}:{endpoint:string;id:string;onPaid:(paid:boolean)=>void}) {
  const [result,setResult]=useState<Status>();
  const [checked,setChecked]=useState(0);
  const [interrupted,interrupt]=useState(false);
  useEffect(()=>{
    let current=true, timer=0, busy=false, done=false, attempts=0;
    const poll=async()=>{
      if(!current || done || busy || document.hidden) return;
      clearTimeout(timer);
      busy=true;
      let delay=10000;
      try {
        const state=await call<Status>('GET',endpoint+'/'+encodeURIComponent(id));
        if(!current) return;
        setResult(state);
        if(state.status==='paid') onPaid(true);
        setChecked(Date.now());
        interrupt(false);
        done=state.status!=='pending' && state.status!=='refund_pending';
        delay=attempts<6?2500:attempts<14?10000:60000;
        if(state.delayed || state.status==='refund_pending') delay=Math.max(delay,15000);
      } catch {
        if(current) interrupt(true);
        delay=attempts<6?5000:30000;
      } finally { busy=false; }
      attempts++;
      if(current && !done) timer=window.setTimeout(poll,delay);
    };
    const resume=()=>{if(!document.hidden) void poll();};
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('online',resume);
    void poll();
    return ()=>{
      current=false;clearTimeout(timer);
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('online',resume);
    };
  },[id,endpoint,onPaid]);
  const waiting=!result || result.status==='pending' || result.status==='refund_pending';
  const phase=interrupted?'offline':!result?'checking':result.status!=='pending'?result.status:
    result.actionRequired?'attention':result.delayed?'slow':result.processing?'processing':
    result.submittedAt && checked-result.submittedAt>=60000?'unconfirmed':'pending';
  const [title,body,tone]=receiptStates[phase] ?? receiptStates.pending;
  const Icon=tone==='success'?Check:tone==='error'?X:tone==='attention'?CircleAlert:Clock3;
  return <div className="send-result" data-tone={tone}>
    <div className="receipt-summary" role="status" aria-atomic="true">
      <div className="receipt-title"><span aria-hidden><Icon size={17} strokeWidth={2.4}/></span><h2>{title}</h2></div>
      {result && <strong>{short(result.amount,result.currency,true)}</strong>}
      <p>{body}</p>
    </div>
    {waiting && <div className="receipt-watch">
      <span>{interrupted?'Retrying automatically':'Updates automatically'}</span>
      {!!checked && <time dateTime={new Date(checked).toISOString()}>Last checked {new Date(checked).toLocaleTimeString([],{hour:'numeric',minute:'2-digit',second:'2-digit'})}</time>}
    </div>}
    <div className="receipt-info">
      {result?.status==='paid' && result.policy==='final-v1' && <p className="send-policy"><strong>Tips are final and non-refundable.</strong> <a href="/terms#tips" target="_blank" rel="noreferrer">Tip terms</a></p>}
      {result?.submittedAt && <div className="send-row"><span>Submitted</span><time dateTime={new Date(result.submittedAt).toISOString()}>{new Date(result.submittedAt).toLocaleString([],{dateStyle:'medium',timeStyle:'short'})}</time></div>}
      <div className="send-row">
        <div><span>Private tip reference</span><code>{id}</code></div>
        <CopyButton value={id} labels={{copy:'Copy tip reference',copied:'Copied'}}/>
      </div>
      <p className="receipt-privacy">For payment help, share this reference privately. Never post it or your card details in chat.</p>
    </div>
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
  const [leaderboard,share]=useState(false);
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
      testMode:p.testMode,leaderboard:!!p.leaderboard && leaderboard,media:video.trim() || clip ? {video:video.trim(),clip}:undefined});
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
    <label>Display name<Input className="mt-2" classNames={{field:"rounded-xl bg-muted border-transparent",input:"text-base"}}  placeholder="Your name" autoComplete="nickname" required
      maxLength={p.nameMax} dir="auto" value={name} onChange={nextText =>setName(nextText)}/></label>
    <label>Message <small>{message?message.length+' / '+p.messageMax:'Optional'}</small>
      <textarea rows={2} className="send-input" placeholder="Leave a note" dir="auto" maxLength={p.messageMax}
        value={message} onChange={e=>setMessage(e.target.value)}/></label>
    <p className="send-help">Your name, amount and message may appear on stream{p.tts?' or be read aloud':''}.</p>
    {(showVideo || offers.length>0) && <details open={!!clip || !!video}>
      <summary>Request media on stream</summary>
      {showVideo && <label>YouTube link · {short(cur.video!,currency)} minimum
        <Input className="mt-2" classNames={{field:"rounded-xl bg-muted border-transparent",input:"text-base"}}  type="url" maxLength={200} placeholder="https://youtu.be/…" value={video} onChange={nextText =>setVideo(nextText)}/></label>}
      {offers.length>0 && <div>Clip
        <Picker className="mt-2" label="Clip" value={clip} onChange={setClip}
          options={[{value:"",label:"No clip"}, ...offers.map(o=>({value:o.name,label:o.name+" · "+short(o.min,currency)+" minimum",disabled:amount<o.min}))]}/></div>}
    </details>}
    <label>Receipt email <small>Optional</small>
      <Input className="mt-2" classNames={{field:"rounded-xl bg-muted border-transparent",input:"text-base"}}  type="email" autoComplete="email" maxLength={254} placeholder="you@example.com"
        value={email} onChange={nextText =>setEmail(nextText)}/></label>
    {p.leaderboard && <Checkbox className="send-agree" checked={leaderboard} onCheckedChange={share}
      label="Show my tip on the leaderboard" description="Publish my display name and amount if this tip ranks."/>}
    <TipPolicy/>
    {error && <p className="send-error" role="alert">{error}</p>}
    <Button className="send-next" type="submit">Continue to payment <ArrowRight size={16}/></Button>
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
  const [paid,setPaid]=useState(false);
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
  if(!page && !error) return <PageLoader label="Loading tip page" size="screen"/>;
  const look=page?.look;
  const file=(name?:string)=>name && page?.key?'/media/'+encodeURIComponent(page.key)+'/'+encodeURIComponent(name):'';
  const isTest=id?id.startsWith('tip_test_'):page?.testMode;
  const channel='/'+login;
  return <div className="send-page" data-default={!look?.background && !look?.bgColor} style={look?backdrop(look,file(look.background)):undefined}>
    <main id="content" data-ranked={!!page?.leaderboard && page.open && !isTest}>
      {page ? <TipCard name={page.name} avatar={file(look?.avatar)||page.avatar}
        banner={look?.banner==='none'?'':file(look?.banner)||page.banner} note={id||!page.open?undefined:page.note}>
        {isTest && (id||page.open) && <p className="send-test"><FlaskConical size={16}/>Test mode. Only use Stripe test payment details.</p>}
        {id ? <Receipt key={endpoint+id} endpoint={endpoint} id={id} onPaid={setPaid}/> :
          page.updating || (page.open && page.policy!=='final-v1') ?
            <div className="send-result" role="status"><p>Checkout is updating. Please reload in a few minutes to review the current tip terms.</p>
              <Button type="button" className="send-next" onClick={()=>location.reload()}>Reload checkout</Button></div> :
          page.open && page.account && page.publishableKey && page.currencies?.length ?
            <Form p={page} endpoint={endpoint} track={ref=>{
              history.replaceState(history.state,'',location.pathname+'?tip='+ref);
              setId(ref);
            }}/> :
            <div className="send-result"><p>This creator isn’t accepting tips right now.</p></div>}
        <div className="send-row send-help mt-4">
          <A href={channel} className="send-back"><ArrowLeft size={14}/> Channel</A>
          {page.supportEmail?<a href={'mailto:'+page.supportEmail+'?subject='+encodeURIComponent('Tip question '+id)}>Payment help</a>:
            <a href={'mailto:contact@moomu.live?subject='+encodeURIComponent('Tip help for '+page.name+' '+id)}>Payment help</a>}
        </div>
      </TipCard> :
        <Card className="block gap-0 border-0 p-0 send-card send-core"><p role="alert">{error}</p>
          {error && <Button className="send-next mt-4" onClick={()=>reload(n=>n+1)}>Try again</Button>}</Card>}
      {page?.open && page.leaderboard && !isTest &&
        <TipLeaderboard initial={page.leaderboard} endpoint={endpoint} paid={paid}/>}
      <footer className="send-foot">
        <A href="/" aria-label="moomu"><Wordmark className="h-4 w-auto"/></A>
        <A href="/privacy">Privacy</A><A href="/terms">Terms</A><a href="mailto:contact@moomu.live">Help</a>
      </footer>
    </main>
  </div>;
}
