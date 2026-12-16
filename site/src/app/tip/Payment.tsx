import {useEffect, useRef, useState} from 'react';
import {useTheme} from 'next-themes';
import {ArrowLeft, LockKeyhole} from 'lucide-react';
import {call, Problem} from '@/app/api';
import {short} from './TipCard';

type StripeError = {error?:{message?:string}};
interface PaymentElement {
  mount(node:HTMLElement):void;
  destroy():void;
  on(event:'ready'|'loaderror', callback:()=>void):void;
}
interface Elements {
  submit():Promise<StripeError>;
  create(type:'payment',options:object):PaymentElement;
}
interface Stripe {
  elements(options:object):Elements;
  createConfirmationToken(options:object):Promise<StripeError & {confirmationToken?:{id:string}}>;
  handleNextAction(options:{clientSecret:string}):Promise<StripeError>;
}
type Factory = (key:string, options:{stripeAccount:string})=>Stripe;
let loading:Promise<Factory>|undefined;

function loadStripe() {
  const factory = () => (window as Window & {Stripe?:Factory}).Stripe;
  const ready = factory();
  if (ready) return Promise.resolve(ready);
  return loading ??= new Promise<Factory>((resolve,reject)=>{
    const script = document.createElement('script');
    const fail = () => { loading=undefined; script.remove(); reject(new Error('Stripe unavailable')); };
    script.src='https://js.stripe.com/v3/';
    script.onload=()=>{ const create=factory(); if (create) resolve(create); else fail(); };
    script.onerror=fail;
    document.head.appendChild(script);
  });
}

export type Checkout = {
  amount:number; currency:string; name:string; message:string; email:string; account:string; testMode:boolean;
  media?:{video:string;clip:string};
};

// Same opaque ID as the Worker. The Stripe token itself never goes in URLs or storage.
async function reference(token:string, test:boolean) {
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  const hex = Array.from(new Uint8Array(digest,0,12),n=>n.toString(16).padStart(2,'0')).join('');
  return (test?'tip_test_':'tip_')+hex;
}

export function Payment({order,recipient,endpoint,publishableKey,minor,edit,track}:{
  order:Checkout; recipient:string; endpoint:string; publishableKey:string; minor:number;
  edit:()=>void; track:(id:string)=>void;
}) {
  const dark = useTheme().resolvedTheme === 'dark';
  const [retry,setRetry]=useState(0);
  const [ready,setReady]=useState(false);
  const [broken,setBroken]=useState(false);
  const [agreed,setAgreed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const form = useRef<HTMLDivElement>(null);
  const session=useRef<{stripe:Stripe;elements:Elements}|null>(null);
  const lock=useRef(false);
  const total=short(order.amount,order.currency)+' '+order.currency;

  useEffect(()=>{
    setReady(false);
    setBroken(false);
    let current=true;
    let element:PaymentElement|undefined;
    const failed=()=>{ if(current){setBroken(true);setReady(false);} };
    const timer=window.setTimeout(failed, 18000);
    loadStripe().then(create=>{
      if(!form.current || !current) return;
      const stripe=create(publishableKey,{stripeAccount:order.account});
      const elements=stripe.elements({
        mode:'payment', amount:minor, currency:order.currency.toLowerCase(), paymentMethodTypes:['card'],
        appearance:{ theme:dark?'night':'stripe',variables:{
          colorPrimary:dark?'#aabaff':'#2946e9',colorBackground:dark?'#202126':'#f5f6f8',
          colorText:dark?'#fafafa':'#17181a',borderRadius:'10px',fontSizeBase:'16px',
          fontFamily:'system-ui, sans-serif',
        },rules:{'.Input':{boxShadow:'none',border:'1px solid transparent'},'.Label':{fontWeight:'500'}}},
      });
      session.current={stripe,elements};
      element=elements.create('payment',{layout:'tabs',wallets:{applePay:'auto',googlePay:'auto'}});
      element.on('ready',()=>{if(current){clearTimeout(timer);setBroken(false);setReady(true);}});
      element.on('loaderror',failed);
      element.mount(form.current);
    }).catch(failed);
    return ()=>{current=false;clearTimeout(timer);element?.destroy();session.current=null;};
  },[order.account,order.currency,publishableKey,minor,dark,retry]);

  async function pay() {
    if (!ready || !agreed || lock.current || !session.current) return;
    lock.current=true;
    setBusy(true);
    setError('');
    let submitted='';
    try {
      const {stripe,elements}=session.current;
      const validation=await elements.submit();
      if(validation.error) return setError(validation.error.message || 'Check the payment details.');
      const {confirmationToken,error}=await stripe.createConfirmationToken({elements});
      if(error || !confirmationToken) return setError(error?.message || 'Stripe could not verify these details.');
      submitted=await reference(confirmationToken.id,order.testMode);
      // If the tab is refreshed during a bank challenge, open status instead of an empty form.
      history.replaceState(history.state,'',location.pathname+'?tip='+submitted);
      const result=await call<{id:string;status:string;clientSecret?:string}>('POST',endpoint,
        {...order,agreed,confirmationToken:confirmationToken.id});
      if(result.status==='requires_action' && result.clientSecret) {
        // The signed webhook is authoritative even when a challenge closes early.
        await stripe.handleNextAction({clientSecret:result.clientSecret});
      }
      track(result.id);
    } catch (e) {
      if(submitted && (!(e instanceof Problem) || !e.status || e.status>=500 ||
          (e.status===409 && e.message.includes('already submitted')))) return track(submitted);
      if(submitted) history.replaceState(history.state,'',location.pathname);
      setError(e instanceof Error?e.message:'Check your payment details and try again.');
    } finally { lock.current=false;setBusy(false); }
  }
  return <form className="send-form" onSubmit={e=>{e.preventDefault(); void pay();}}>
    <div className="send-recap">
      <div><strong>{total}</strong><div className="send-help">From <bdi>{order.name}</bdi></div></div>
      <button type="button" autoFocus disabled={busy} className="send-back" onClick={edit}><ArrowLeft size={15}/> Edit tip</button>
    </div>
    <div ref={form} hidden={broken}/>
    {broken ? <div role="alert"><p>Stripe couldn’t load. Check your connection or content blocker.</p>
      <button type="button" className="send-back" onClick={()=>setRetry(n=>n+1)}>Reload payment form</button></div> :
      !ready && <p role="status" className="send-help">Loading secure payment form…</p>}
    <label className="send-agree"><input type="checkbox" checked={agreed} disabled={busy} required onChange={e=>setAgreed(e.target.checked)}/>
      <span>I’m sending a voluntary tip. A stream alert or playback isn’t guaranteed.</span></label>
    {error && <p className="send-error" role="alert">{error}</p>}
    <button type="submit" disabled={!ready || busy} className="send-next"><LockKeyhole size={16}/>
      {busy?'Checking payment…':order.testMode?'Send test tip':`Send ${total}`}</button>
    <p className="send-help">Stripe processes this payment for <bdi>{recipient}</bdi>. Contact the creator for refunds. <a href="/terms#tips" target="_blank" rel="noreferrer">Terms</a></p>
  </form>;
}
