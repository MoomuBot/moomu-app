import { Card } from '@/components/motion/card';
import { Checkbox } from '@/components/motion/checkbox';
import { Input } from '@/components/motion/input';
import { Button } from '@/components/motion/button/base';
// The real checkout and the inert creator preview share their layout.
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight, Check, ChevronDown, Search, X } from 'lucide-react';
import './checkout.css';

export interface TipLook { avatar: string; banner: string; background: string; bgColor: string; bgTile: boolean; tileSize: number }

export function short(amount: number, currency: string, withCode=false) {
  try {
    const formatted=new Intl.NumberFormat(undefined, {
      style:'currency',currency,minimumFractionDigits:0,maximumFractionDigits:2,
    }).format(amount);
    return withCode && !formatted.includes(currency) ? formatted+' '+currency : formatted;
  } catch {
    return `${amount} ${currency}`;
  }
}

export function backdrop(look: Pick<TipLook,'bgColor'|'bgTile'|'tileSize'>, image?: string): CSSProperties {
  const s: CSSProperties = { backgroundColor: look.bgColor || undefined };
  if (image) {
    s.backgroundImage = `url("${image}")`;
    s.backgroundRepeat = look.bgTile ? 'repeat' : 'no-repeat';
    s.backgroundSize = look.bgTile ? `${look.tileSize}px` : 'cover';
    s.backgroundPosition = look.bgTile ? 'center top' : 'center';
  }
  return s;
}

interface Identity { name:string; avatar?:string; banner?:string; note?:string }
export function TipCard({name,avatar,banner,note,children,preview}:Identity & {children:ReactNode;preview?:boolean}) {
  const Heading = preview ? 'h3' : 'h1';
  return <Card className="block gap-0 border-0 p-0 send-card" inert={preview}>
    {banner && <img className="send-cover" src={banner} referrerPolicy="no-referrer" alt=""/>}
    <div className="send-core">
      <header>
        <div className="send-avatar" aria-hidden>{avatar ? <img src={avatar} referrerPolicy="no-referrer" alt=""/> : [...name][0]?.toUpperCase()}</div>
        <Heading>Tip <bdi>{name}</bdi></Heading>
      </header>
      {note && <p className="send-note" dir="auto">{note}</p>}
      {children}
    </div>
  </Card>;
}

interface CurrencyChoice { code:string; countries?:string[] }
interface AmountProps {
  amounts:number[]; currency:string; value:string; currencies?:CurrencyChoice[]; local?:string; base?:string; limits?:string;
  onChange?:(value:string)=>void; onCurrency?:(code:string)=>void;
}
const normalize=(s:string)=>s.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
function names(type:'currency'|'region',locale?:string) {
  try { return new Intl.DisplayNames(locale,{type}); } catch { return null; }
}
function CurrencyMenu({currency,currencies,local,base,onCurrency}:Pick<AmountProps,'currency'|'currencies'|'local'|'base'|'onCurrency'>) {
  const dialog=useRef<HTMLDialogElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const [open,toggle]=useState(false);
  const [query,search]=useState('');
  const options=useMemo(()=>{
    if(!open || !currencies) return [];
    const cur=names('currency'), english=names('currency','en');
    const regions=names('region'), countries=names('region','en');
    return currencies.map(({code,countries:places=[]})=>{
      const title=cur?.of(code) || code;
      const aliases=places.flatMap(p=>[p,regions?.of(p),countries?.of(p),p==='GB'?'UK':'']);
      const index=normalize([code,title,english?.of(code),...aliases].join(' '));
      return {code,title,index,rank:code===local?0:code===base?1:2};
    }).sort((a,b)=>a.rank-b.rank || a.code.localeCompare(b.code));
  },[open,currencies,local,base]);
  const q=normalize(query.trim());
  const matches=options.filter(o=>o.index.includes(q));
  if(q) matches.sort((a,b)=>Number(b.code.toLowerCase()===q)-Number(a.code.toLowerCase()===q));
  const select=(code:string)=>{dialog.current?.close();onCurrency?.(code);};
  return <>
    <Button variant="plain" type="button" className="send-currency" aria-label={'Currency, '+currency} aria-haspopup="dialog"
      disabled={!onCurrency} onClick={()=>{search('');toggle(true);dialog.current?.showModal();}}>
      {currency} <ChevronDown size={15} aria-hidden/>
    </Button>
    <dialog ref={dialog} className="send-currencies" aria-label="Choose currency" onClose={()=>toggle(false)}
      onClick={e=>{if(e.target===e.currentTarget) dialog.current?.close();}}>
      <div>
        <div className="send-search">
          <Search size={17} aria-hidden/>
          <Input classNames={{root:"contents",field:"contents"}} type="search" autoComplete="off" aria-label="Find currency" placeholder="Currency or country"
            value={query} onChange={nextText =>{search(nextText);list.current?.scrollTo(0,0);}}
            onKeyDown={e=>{
              if(e.key==='Enter'){
                e.preventDefault();
                if(!e.nativeEvent.isComposing && matches.length) select(matches[0].code);
              }
              if(e.key==='ArrowDown'){e.preventDefault();list.current?.querySelector('button')?.focus();}
            }}/>
          <Button variant="plain" type="button" aria-label="Close currency list" onClick={()=>dialog.current?.close()}><X size={18}/></Button>
        </div>
        <div className="send-currency-list" ref={list} onKeyDown={e=>{
          if(e.key!=='ArrowUp' && e.key!=='ArrowDown')return;
          e.preventDefault();
          const row=e.target as HTMLButtonElement;
          if(e.key==='ArrowUp' && !row.previousElementSibling) dialog.current?.querySelector('input')?.focus();
          else ((e.key==='ArrowUp'?row.previousElementSibling:row.nextElementSibling) as HTMLElement|null)?.focus();
        }}>
          {matches.map(({code,title})=><Button variant="plain" type="button" key={code} aria-pressed={currency===code} onClick={()=>select(code)}>
            <b>{code}</b><span>{title}{code===base && <small>Creator’s currency</small>}</span>
            {currency===code && <Check size={17} aria-hidden/>}
          </Button>)}
          {open && !matches.length && <p role="status">No currencies found. Try a currency code.</p>}
        </div>
      </div>
    </dialog>
  </>;
}

export function TipAmount({amounts,currency,value,currencies,local,base,limits,onChange,onCurrency}:AmountProps) {
  return <div className="send-amount">
    <label className="send-amount-label" htmlFor="send-amount-input">Tip amount</label>
    <div className="send-figure">
      <Input classNames={{root:"contents",field:"contents"}} id="send-amount-input" aria-label="Tip amount" inputMode="decimal" autoComplete="off" required placeholder="0"
        value={value} data-long={value.length>7} maxLength={12} onChange={nextText =>onChange?.(nextText)} readOnly={!onChange}
        aria-describedby={limits?'send-limits':undefined}/>
      <CurrencyMenu {...{currency,currencies,local,base,onCurrency}}/>
    </div>
    {amounts.length>0 && <div className="send-options">
      {amounts.map(n=><Button variant="plain" type="button" key={n} onClick={()=>onChange?.(String(n))}
        aria-pressed={n===Number(value.replace(',','.'))}>{short(n,currency)}</Button>)}
    </div>}
    {limits && <small id="send-limits">{limits}</small>}
  </div>;
}

export function TipPolicy() {
  return <p className="send-help send-policy"><strong>Tips are final and non-refundable.</strong>{' '}
    Check the amount and currency before continuing. <a href="/terms#tips" target="_blank" rel="noreferrer">Tip terms</a></p>;
}

export function TipPreview({name,avatar,banner,note,amounts,currency}:Identity & Pick<AmountProps,'currency'|'amounts'>) {
  return <TipCard name={name} avatar={avatar} banner={banner} note={note} preview>
    <div className="send-form">
      <TipAmount currency={currency} amounts={[...new Set(amounts)]} value={String(amounts[1]??amounts[0]??'')}/>
      <label>Display name<Input className="mt-2" classNames={{field:"rounded-xl bg-muted border-transparent",input:"text-base"}}  placeholder="Your name" readOnly/></label>
      <label>Message <small>Optional</small><textarea className="send-input" rows={2} readOnly placeholder="Leave a note"/></label>
      <p className="send-help">Your name, amount and message may appear on stream.</p>
      <label>Receipt email <small>Optional</small><Input className="mt-2" classNames={{field:"rounded-xl bg-muted border-transparent",input:"text-base"}}  placeholder="you@example.com" readOnly/></label>
      <Checkbox className="send-agree" checked={false} onCheckedChange={()=>{}}
      label="Show my tip on the leaderboard" description="Publish my display name and amount if this tip ranks."/>
      <TipPolicy/>
      <Button type="button" className="send-next">Continue to payment <ArrowRight size={16}/></Button>
    </div>
  </TipCard>;
}
