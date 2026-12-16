import { Tooltip } from '@/components/motion/tooltip';
import { Input } from '@/components/motion/input';
import { Button } from '@/components/motion/button/base';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Trash2 } from 'lucide-react';
import { FileDrop } from '@/app/ui/FileDrop';
import { accept, prepareItem, type DraftItem } from './galleryUpload';
import { ListingGallery, slides } from './ListingGallery';
import type { Listing } from './marketClient';

function release(item:DraftItem) {
  if (item.local) {
    URL.revokeObjectURL(item.local.src);
    URL.revokeObjectURL(item.local.preview);
  }
}

export function SellerGallery({items,listing,change,busy,preparing,prepare}:{
  items:DraftItem[]; listing?:Pick<Listing,'id'|'revision'>; change?:(items:DraftItem[])=>void;
  busy:boolean; preparing:boolean; prepare:(on:boolean)=>void;
}) {
  const [index,pick]=useState(0);
  const [error,fail]=useState('');
  const container=useRef<HTMLElement>(null);
  const held=useRef(new Set<DraftItem>());
  useEffect(()=>{
    const files=held.current;
    return ()=>{ files.forEach(release); files.clear(); };
  },[]);
  if (!change && !items.length) return null;
  const item=items[index];
  const views=items.map(file=>file.local ?
    {id:file.id,alt:file.alt,src:file.local.src,preview:file.local.preview} :
    slides(listing!,[file],true)[0]);
  function move(to:number) {
    const next=items.slice();
    next.splice(index,1);
    next.splice(to,0,item);
    change?.(next); pick(to);
  }
  function remove() {
    release(item);
    for (const file of held.current) if (file.id===item.id) held.current.delete(file);
    const next=items.filter(i=>i!==item);
    change?.(next);
    pick(Math.max(0,Math.min(index,next.length-1)));
    fail('');
  }
  async function add(files:File[]) {
    if (!change || busy || !files.length) return;
    if (items.length+files.length>8) { fail('A gallery can have up to 8 items. Choose fewer files.'); return; }
    fail(''); prepare(true);
    const next=items.slice();
    const issues:string[]=[];
    for (const file of files) {
      try {
        const added=await prepareItem(file,next);
        if (!container.current) { release(added); return; }
        held.current.add(added);
        next.push(added);
      } catch (e) { issues.push(file.name+' · '+(e as Error).message); }
    }
    if (!container.current) return;
    if (next.length>items.length) {
      change(next);
      pick(items.length);
    }
    fail(issues.join(' ')); prepare(false);
  }
  return <section ref={container} className="seller-gallery" aria-label="Showcase" aria-busy={preparing}>
    <div className="seller-gallery-head">
      <h3>Listing gallery</h3>
      {change && <span className="text-sm tabular-nums text-muted-foreground">{items.length} / 8</span>}
    </div>
    {item && <ListingGallery items={views} selected={index} select={pick} editing={!!change}/>}
    {change && item && <fieldset disabled={busy} className="gallery-edit">
      <div>
        {index===0 ? <span>Cover</span> : <Button variant="plain" onClick={()=>move(0)}>Make cover</Button>}
        <Tooltip content="Move earlier"><Button variant="plain" disabled={!index} aria-label="Move earlier" onClick={()=>move(index-1)}><ArrowLeft/></Button></Tooltip>
        <Tooltip content="Move later"><Button variant="plain" disabled={index===items.length-1} aria-label="Move later" onClick={()=>move(index+1)}><ArrowRight/></Button></Tooltip>
        <Tooltip content="Remove gallery item"><Button variant="plain" onClick={remove} aria-label="Remove gallery item"><Trash2/></Button></Tooltip>
      </div>
      <label>Caption <span>Also used as alt text</span>
        <Input classNames={{root:"contents",field:"contents"}} maxLength={160} value={item.alt} onChange={nextText =>change(items.map(i=>i===item ? {...i,alt:nextText} : i))}/>
      </label>
    </fieldset>}
    {change && items.length<8 && <div className={item ? 'mt-4' : undefined}>
      <FileDrop label="Gallery files" accept={accept} maxFiles={8-items.length} compact={!!item}
        title={preparing ? 'Preparing files…' : 'Drop images or videos, or browse'}
        description="JPG, PNG or WebP up to 3 MB · MP4 or WebM up to 10 MB"
        disabled={busy || preparing} onFiles={add}/>
    </div>}
    {preparing && <span className="sr-only" role="status">Preparing files…</span>}
    {error && <p role="alert">{error}</p>}
    {change && <p>The first item is the cover. Add up to 8 files, including 2 videos.</p>}
  </section>;
}
