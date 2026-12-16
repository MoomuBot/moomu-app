// The real checkout and the inert creator preview share their layout.
import type { CSSProperties, ReactNode } from 'react';
import { ArrowRight, ChevronDown } from 'lucide-react';
import './checkout.css';

export interface TipLook { avatar: string; banner: string; background: string; bgColor: string; bgTile: boolean; tileSize: number }

export function short(amount: number, currency: string) {
  try {
    return new Intl.NumberFormat(undefined, {style:'currency',currency,minimumFractionDigits:0}).format(amount);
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
  return <section className="send-card" inert={preview}>
    {banner && <img className="send-cover" src={banner} referrerPolicy="no-referrer" alt=""/>}
    <div className="send-core">
      <header>
        <div className="send-avatar" aria-hidden>{avatar ? <img src={avatar} referrerPolicy="no-referrer" alt=""/> : [...name][0]?.toUpperCase()}</div>
        <Heading>Tip <bdi>{name}</bdi></Heading>
      </header>
      {note && <p className="send-note" dir="auto">{note}</p>}
      {children}
    </div>
  </section>;
}

interface AmountProps {
  amounts:number[]; currency:string; value:string; codes?:string[]; limits?:string;
  onChange?:(value:string)=>void; onCurrency?:(code:string)=>void;
}
export function TipAmount({amounts,currency,value,codes=[currency],limits,onChange,onCurrency}:AmountProps) {
  return <div className="send-amount">
    <label className="send-amount-label" htmlFor="send-amount-input">Tip amount</label>
    <div className="send-figure">
      <input id="send-amount-input" aria-label="Tip amount" inputMode="decimal" autoComplete="off" required placeholder="0"
        value={value} maxLength={12} onChange={e=>onChange?.(e.target.value)} readOnly={!onChange}
        aria-describedby={limits?'send-limits':undefined}/>
      <label>{currency} <ChevronDown size={15} aria-hidden/>
        <select aria-label="Currency" value={currency} onChange={e=>onCurrency?.(e.target.value)}>
          {codes.map(c=><option key={c}>{c}</option>)}
        </select>
      </label>
    </div>
    {amounts.length>0 && <div className="send-options">
      {amounts.map(n=><button type="button" key={n} onClick={()=>onChange?.(String(n))}
        aria-pressed={n===Number(value.replace(',','.'))}>{short(n,currency)}</button>)}
    </div>}
    {limits && <small id="send-limits">{limits}</small>}
  </div>;
}

export function TipPreview({name,avatar,banner,note,amounts,currency}:Identity & Pick<AmountProps,'currency'|'amounts'>) {
  return <TipCard name={name} avatar={avatar} banner={banner} note={note} preview>
    <div className="send-form">
      <TipAmount currency={currency} amounts={[...new Set(amounts)]} value={String(amounts[1]??amounts[0]??'')}/>
      <label>Display name<input className="send-input" placeholder="Your name" readOnly/></label>
      <label>Message <small>Optional</small><textarea className="send-input" rows={2} readOnly placeholder="Leave a note"/></label>
      <p className="send-help">Your name, amount and message may appear on stream.</p>
      <label>Receipt email <small>Optional</small><input className="send-input" placeholder="you@example.com" readOnly/></label>
      <button type="button" className="send-next">Continue to payment <ArrowRight size={16}/></button>
    </div>
  </TipCard>;
}
