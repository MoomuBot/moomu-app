import { Button } from '@/components/motion/button/base';
import { useRef, useState } from 'react';
import { Maximize2, Play, X } from 'lucide-react';
import type { GalleryItem, Listing } from './marketClient';
import './gallery.css';

export type Slide = GalleryItem & { src:string; preview:string };
export const isVideo = (id:string) => /\.(mp4|webm)$/i.test(id);

export function slides({id,revision}: Pick<Listing,'id'|'revision'>, items:GalleryItem[] = [], studio=false):Slide[] {
  return items.map(item=>{
    const src = '/v1/marketplace/media?id='+id+'&revision='+revision+'&file='+item.id+(studio?'&studio=1':'');
    return {...item,src,preview:src+'&preview=1'};
  });
}

// A tiny seller-supplied still, including for video. Never mount a player or
// run a widget while scrolling the marketplace or browsing the review queue.
export function Cover({listing,studio=false}:{listing:Listing;studio?:boolean}) {
  const [failed,fail] = useState(false);
  const first=listing.product.gallery?.[0];
  if (!first || failed) return null;
  const [cover]=slides(listing,[first],studio);
  return <div className="listing-cover">
    <img alt={cover.alt} src={cover.preview} loading="lazy" decoding="async" onError={()=>fail(true)}/>
    {isVideo(cover.id) && <Play fill="currentColor" aria-hidden/>}
  </div>;
}

function GalleryImage({src,alt,fail}:{src:string;alt:string;fail:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [zoomed,zoom]=useState(false);
  return <>
    <img src={src} alt={alt} onError={fail}/>
    <Button variant="plain" className="gallery-expand" aria-label="Enlarge image" onClick={()=>dialog.current?.showModal()}>
      <Maximize2/>
    </Button>
    <dialog ref={dialog} className="gallery-viewer" aria-label="Expanded image"
      onCancel={e=>e.stopPropagation()} onClose={()=>zoom(false)}
      onClick={e=>{if(e.target===e.currentTarget) dialog.current?.close();}}>
      <Button variant="plain" className="gallery-dismiss" aria-label="Close image" onClick={()=>dialog.current?.close()}><X/></Button>
      <div className="gallery-pan">
        <Button variant="plain" className="gallery-zoom" aria-label="Actual image size" aria-pressed={zoomed} onClick={()=>zoom(!zoomed)}>
          <img src={src} alt={alt}/>
        </Button>
      </div>
    </dialog>
  </>;
}

function Frame({slide,label}:{slide:Slide;label:string}) {
  const [failed,fail]=useState(false);
  return <div className="gallery-frame">
    {failed ? <div role="alert">Couldn’t load this {isVideo(slide.id)?'video':'image'}. <Button variant="plain" onClick={()=>fail(false)}>Retry</Button></div> :
      isVideo(slide.id) ? <video src={slide.src} poster={slide.preview} aria-label={slide.alt || label} controls playsInline preload="none" onError={()=>fail(true)}/> :
      <GalleryImage src={slide.src} alt={slide.alt || label} fail={()=>fail(true)}/>}
  </div>;
}

export function ListingGallery({items,selected,select,editing=false}:{
  items:Slide[];selected?:number;select?:(index:number)=>void;editing?:boolean;
}) {
  const [view,setView]=useState(0);
  const index=Math.min(selected ?? view,items.length-1);
  const choose=select ?? setView;
  const slide=items[index];
  if (!slide) return null;
  const label=(item:Slide,i:number)=>(isVideo(item.id)?'Video ':'Image ')+(i+1)+' of '+items.length;
  return <div className="listing-gallery" role="group" aria-label="Listing gallery">
    <Frame key={slide.src} slide={slide} label={label(slide,index)}/>
    {(items.length>1 || editing) && <div className="gallery-strip" role="group" aria-label="Gallery items">
      {items.map((item,i)=><Button variant="plain" key={item.id} aria-label={label(item,i)+(i===0?' · Cover':'')}
        aria-pressed={index===i} onClick={()=>choose(i)}
        onKeyDown={e=>{
          if (e.key!=='ArrowLeft' && e.key!=='ArrowRight') return;
          e.preventDefault();
          const next=(i+(e.key==='ArrowRight'?1:-1)+items.length)%items.length;
          choose(next);
          e.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
        }}>
        <img src={item.preview} alt=""/>
        {isVideo(item.id) && <Play fill="currentColor" aria-hidden/>}
      </Button>)}
    </div>}
    {!editing && slide.alt && <p className="gallery-caption">{slide.alt}</p>}
  </div>;
}
