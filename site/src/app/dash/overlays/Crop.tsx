import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/motion/button/base';
import { StatefulButton } from '@/components/motion/button/stateful';
import { InlineSlider } from '@/components/motion/range-slider-inline';

export const frames = {
  tipAvatar: [512, 512, '1:1'],
  avatar: [512, 512, '1:1'],
  banner: [1608, 480, '67:20'],
  landscape: [2160, 800, '27:10'],
  backdrop: [1920, 1080, '16:9'],
} as const;
export type Frame = keyof typeof frames;
const center = { x: .5, y: .5, zoom: 100 };
const bound = (n:number) => Math.min(1, Math.max(0, n));

export function Crop({file,frame,close,commit}:{file:File;frame:Frame;close:()=>void;commit:(file:File)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const canvas=useRef<HTMLCanvasElement>(null);
  const phone=useRef<HTMLCanvasElement>(null);
  const [image,loaded]=useState<ImageBitmap>();
  const [pos,set]=useState(center);
  const [error,fail]=useState('');
  const [saving,save]=useState(false);
  const [width,height]=frames[frame];
  const drag=useRef<{x:number;y:number;left:number;top:number}|undefined>(undefined);
  const scale=image ? Math.max(width/image.width,height/image.height)*pos.zoom/100 : 1;
  const dx=image ? Math.max(0,image.width*scale-width) : 0;
  const dy=image ? Math.max(0,image.height*scale-height) : 0;

  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    let disposed=false, bitmap:ImageBitmap|undefined;
    createImageBitmap(file).then(img=>{
      if(disposed) return img.close();
      bitmap=img;
      loaded(img);
    }).catch(()=>{if(!disposed) fail('Couldn’t open this image. Try a JPG or PNG.');});
    return ()=>{disposed=true;bitmap?.close();el.close();};
  },[file]);
  useEffect(()=>{
    if (!image) return;
    const c=canvas.current!;
    const ctx=c.getContext('2d')!;
    ctx.clearRect(0,0,width,height);
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(image,-dx*pos.x,-dy*pos.y,image.width*scale,image.height*scale);
    if(phone.current){
      const p=phone.current, context=p.getContext('2d')!;
      const k=Math.max(p.width/width,p.height/height);
      context.clearRect(0,0,p.width,p.height);
      context.drawImage(c,(p.width-width*k)*.81,(p.height-height*k)*.46,width*k,height*k);
    }
  },[image,width,height,scale,dx,dy,pos]);
  function finish(){
    if(!image || saving) return;
    save(true);
    canvas.current!.toBlob(blob=>{
      if(!dialog.current) return;
      if(!blob || blob.size>3_000_000){
        fail('Couldn’t save this crop under 3 MB. Try a smaller image.');
        save(false);return;
      }
      const name=file.name.replace(/\.[^.]*$/,'').slice(0,48);
      commit(new File([blob],name+(blob.type==='image/webp'?'.webp':'.png'),{type:blob.type}));
    },'image/webp',.93);
  }
  return createPortal(<dialog ref={dialog} onCancel={close} aria-label="Crop image"
    className="m-auto max-h-[92dvh] w-[min(92vw,640px)] overflow-auto rounded-xl bg-card p-5 text-foreground shadow-2xl backdrop:bg-black/70">
    <h2 className="text-lg font-semibold">Crop image</h2>
    <p className="mb-4 mt-1 text-sm text-muted-foreground">Drag or use the arrow keys to position your image. Animated images save as a still.</p>
    <div className="flex flex-wrap items-center justify-center gap-3">
      <canvas ref={canvas} tabIndex={0} width={width} height={height} aria-label="Crop preview. Move with arrow keys."
        className={'block touch-none cursor-grab bg-muted active:cursor-grabbing '+(frame==='avatar' || frame==='tipAvatar' ? 'w-[min(320px,42dvh,100%)] '+(frame==='avatar'?'rounded-full':'rounded-[25%]'):'w-full rounded-lg')}
        onKeyDown={e=>{
          const delta:Record<string,number[]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};
          const d=delta[e.key];if(!d)return;e.preventDefault();
          set({...pos,x:bound(pos.x-d[0]*.03),y:bound(pos.y-d[1]*.03)});
        }}
        onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);drag.current={x:e.clientX,y:e.clientY,left:pos.x,top:pos.y}}}
        onLostPointerCapture={()=>{drag.current=undefined}}
        onPointerMove={e=>{
          const d=drag.current;if(!d || !e.currentTarget.hasPointerCapture(e.pointerId))return;
          const k=width/e.currentTarget.getBoundingClientRect().width;
          set({...pos,x:dx?bound(d.left-(e.clientX-d.x)*k/dx):.5,y:dy?bound(d.top-(e.clientY-d.y)*k/dy):.5});
        }}/>
      {frame==='landscape' && <figure className="flex items-center gap-3 text-sm text-muted-foreground"><canvas className="w-24 rounded-md" ref={phone} width={390} height={365}/><figcaption>Phone preview</figcaption></figure>}
    </div>
    <div className="my-4 grid gap-2">
      <InlineSlider label="Zoom" format={value=>value+"%"} value={pos.zoom} min={100} max={400} step={1} showTicks={false} onValueChange={zoom=>set(p=>({...p,zoom}))}/>
    </div>
    {error && <p className="mb-3 text-sm text-destructive" role="alert">{error}</p>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button type="button" className="mr-auto" variant="ghost" onClick={()=>set(center)}>Reset</Button>
      <Button type="button" variant="secondary" onClick={close}>Cancel</Button>
      <StatefulButton type="button" state={saving?'loading':'idle'} disabled={!image} onClick={finish}>Use crop</StatefulButton>
    </div>
  </dialog>,document.body);
}
