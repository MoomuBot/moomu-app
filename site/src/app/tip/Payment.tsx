import { PageLoader } from '@/app/ui/PageLoader';
import { Checkbox } from '@/components/motion/checkbox';
import { StatefulButton } from '@/components/motion/button/stateful';
import { Button } from '@/components/motion/button/base';
import {useEffect, useRef, useState} from 'react';
import {useTheme} from 'next-themes';
import {stripeFonts} from '@/app/typography';
import {ArrowLeft, LockKeyhole} from 'lucide-react';
import {call, Problem} from '@/app/api';
import {short} from './TipCard';

type StripeError = {error?:{message?:string}};
interface PaymentElement {
  mount(node:HTMLElement):void;
  destroy():void;
  on(event:'ready'|'loaderror', callback:()=>void):void;
  on(event:'change', callback:(event:{value:{type:string}})=>void):void;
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
    script.src='https://js.stripe.com/endive/stripe.js';
    script.onload=()=>{ const create=factory(); if (create) resolve(create); else fail(); };
    script.onerror=fail;
    document.head.appendChild(script);
  });
}

export type Checkout = {
  amount:number; currency:string; name:string; message:string; email:string; account:string; testMode:boolean;
  leaderboard:boolean;
  media?:{video:string;clip:string};
};

// Same opaque ID as the Worker. The Stripe token itself never goes in URLs or storage.
async function reference(token:string, test:boolean) {
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
  const hex = Array.from(new Uint8Array(digest,0,12),n=>n.toString(16).padStart(2,'0')).join('');
  return (test?'tip_test_':'tip_')+hex;
}

export function Payment({order,recipient,endpoint,publishableKey,minor,excluded,delayed,edit,track}:{
  order:Checkout; recipient:string; endpoint:string; publishableKey:string; minor:number;
  excluded?:string[]; delayed?:string[];
  edit:()=>void; track:(id:string)=>void;
}) {
  const dark = useTheme().resolvedTheme === 'dark';
  const [retry,setRetry]=useState(0);
  const [ready,setReady]=useState(false);
  const [broken,setBroken]=useState(false);
  const [slow,setSlow]=useState(false);
  const [agreed,setAgreed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const form = useRef<HTMLDivElement>(null);
  const session=useRef<{stripe:Stripe;elements:Elements}|null>(null);
  const lock=useRef(false);
  const total=short(order.amount,order.currency,true);

  useEffect(()=>{
    setReady(false);
    setBroken(false);
    setSlow(false);
    let current=true;
    let element:PaymentElement|undefined;
    const failed=()=>{ if(current){setBroken(true);setReady(false);} };
    const timer=window.setTimeout(failed, 18000);
    loadStripe().then(create=>{
      if(!form.current || !current) return;
      const stripe=create(publishableKey,{stripeAccount:order.account});
      // Stripe renders in its own document. Resolve our theme tokens before passing them in.
      const styles = getComputedStyle(form.current);
      const color = (name: string) => styles.getPropertyValue('--' + name).trim();
      // Leave eligibility and ordering to Stripe for this creator, viewer and currency.
      const elements=stripe.elements({
        mode:'payment', amount:minor, currency:order.currency.toLowerCase(),
        excludedPaymentMethodTypes:excluded,
        fonts:stripeFonts(),
        appearance:{ theme:dark?'night':'stripe',variables:{
          colorPrimary:color('brand-ink'),colorBackground:color('background'),
          colorText:color('foreground'),colorDanger:color('danger'),
          borderRadius:'4px',fontSizeBase:'16px',fontFamily:styles.fontFamily,
        },rules:{
          '.Input':{boxShadow:'none',border:'1px solid '+color('border-strong')},
          '.Input:focus':{borderColor:color('ring')},
          '.Label':{fontWeight:'500'},
        }},
      });
      session.current={stripe,elements};
      element=elements.create('payment',{
        layout:{type:'accordion',radios:'if_multiple',visibleAccordionItemsCount:5},
        wallets:{applePay:'auto',googlePay:'auto'},
        ...(order.email ? {defaultValues:{billingDetails:{email:order.email}}} : {}),
      });
      element.on('ready',()=>{if(current){clearTimeout(timer);setBroken(false);setReady(true);}});
      element.on('loaderror',failed);
      element.on('change',event=>{if(current) setSlow(delayed?.includes(event.value.type)??false);});
      element.mount(form.current);
    }).catch(failed);
    return ()=>{current=false;clearTimeout(timer);element?.destroy();session.current=null;};
  },[order.account,order.currency,order.email,publishableKey,minor,dark,retry,excluded,delayed]);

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
        {...order,agreed,policy:'final-v1',confirmationToken:confirmationToken.id});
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
      <div><strong>{total}</strong><div className="send-help">From <bdi>{order.name}</bdi></div>
        {order.leaderboard && <div className="send-help">Eligible for the public leaderboard</div>}</div>
      <Button variant="plain" type="button" autoFocus disabled={busy} className="send-back" onClick={edit}><ArrowLeft size={15}/> Edit tip</Button>
    </div>
    <div className="send-methods">
      <p className="send-help">Payment options depend on your location, currency and the creator’s Stripe account.</p>
      <div ref={form} hidden={broken}/>
      {slow && ready && <p role="status" className="send-help">This payment can take several business days. Your tip reaches the creator’s alert queue only after Stripe confirms it.</p>}
    </div>
    {broken ? <div role="alert"><p>Couldn’t load payment options for {order.currency}. Check your connection or edit the tip to try a different currency.</p>
      <Button variant="plain" type="button" className="send-back" onClick={()=>setRetry(n=>n+1)}>Reload payment form</Button></div> :
      !ready && <PageLoader size="inline" label="Loading secure payment form" />}
    <Checkbox className="send-agree" checked={agreed} onCheckedChange={setAgreed} disabled={busy} required
      label="I understand this voluntary tip is final and non-refundable."
      description="An alert or media playback isn’t guaranteed."/>
    <p className="send-help send-terms">Only verified payment errors or refunds required by law are exceptions. <a href="/terms#tips" target="_blank" rel="noreferrer">Tip terms</a></p>
    {error && <p className="send-error" role="alert">{error}</p>}
    <StatefulButton state={busy ? 'loading' : 'idle'} loadingText={'Checking payment…'} type="submit" disabled={!ready || busy || !agreed} className="send-next"><LockKeyhole size={16}/>
      {order.testMode?'Send test tip':`Send ${total}`}</StatefulButton>
    <p className="send-help">Stripe processes this payment for <bdi>{recipient}</bdi>.</p>
  </form>;
}
