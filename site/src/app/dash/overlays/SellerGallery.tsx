import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ImagePlus, Trash2 } from 'lucide-react';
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
  const [drag,over]=useState(false);
  const input=useRef<HTMLInputElement>(null);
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
        if (!input.current) { release(added); return; }
        held.current.add(added);
        next.push(added);
      } catch (e) { issues.push(file.name+' · '+(e as Error).message); }
    }
    if (next.length>items.length) {
      change(next);
      pick(items.length);
    }
    fail(issues.join(' ')); prepare(false);
  }
  return <section className="seller-gallery" aria-label="Showcase" aria-busy={preparing}
    onDragOver={e=>{ if(change) {e.preventDefault(); over(!busy);} }}
    onDragLeave={e=>{ if (!e.currentTarget.contains(e.relatedTarget as Node|null)) over(false); }}
    onDrop={e=>{ e.preventDefault(); over(false); void add(Array.from(e.dataTransfer.files)); }}
    data-dragging={drag}>
    <div className="seller-gallery-head">
      <h3>Listing gallery</h3>
      {change && <>
        <input ref={input} type="file" multiple hidden disabled={busy} aria-label="Gallery files" accept={accept}
          onChange={e=>{void add(Array.from(e.target.files??[])); e.target.value='';}}/>
        {items.length>0 && <button disabled={busy || items.length>=8} onClick={()=>input.current?.click()}><ImagePlus/> Add files</button>}
      </>}
    </div>
    {!items.length && change && <button className="gallery-drop" disabled={busy} onClick={()=>input.current?.click()}>
      <ImagePlus/> Add images or videos
      <small>Drop files here or choose from your device</small>
    </button>}
    {item && <ListingGallery items={views} selected={index} select={pick} editing={!!change}/>}
    {change && item && <fieldset disabled={busy} className="gallery-edit">
      <div>
        {index===0 ? <span>Cover</span> : <button onClick={()=>move(0)}>Make cover</button>}
        <button disabled={!index} aria-label="Move earlier" title="Move earlier" onClick={()=>move(index-1)}><ArrowLeft/></button>
        <button disabled={index===items.length-1} aria-label="Move later" title="Move later" onClick={()=>move(index+1)}><ArrowRight/></button>
        <button onClick={remove} aria-label="Remove gallery item" title="Remove gallery item"><Trash2/></button>
      </div>
      <label>Caption <span>Also used as alt text</span>
        <input maxLength={160} value={item.alt} onChange={e=>change(items.map(i=>i===item ? {...i,alt:e.target.value} : i))}/>
      </label>
    </fieldset>}
    {preparing && <p role="status">Preparing files…</p>}
    {error && <p role="alert">{error}</p>}
    {change && <p>First item is the cover. Add up to 8 files, including 2 videos. JPG, PNG or WebP up to 3 MB each. MP4 or WebM up to 10 MB each.</p>}
  </section>;
}
