import { market, type GalleryItem } from './marketClient';
import { isVideo } from './ListingGallery';

const types:Record<string,string> = {
  'image/png':'png','image/jpeg':'jpg','image/webp':'webp','video/webm':'webm','video/mp4':'mp4',
};
export const accept = Object.keys(types).join(',');
export type DraftItem = GalleryItem & {
  local?:{ file:File; poster:Blob; src:string; preview:string; uploaded?:{id:string;at:number} };
};

function until(video:HTMLVideoElement,event:'loadeddata'|'seeked',start:()=>void) {
  return new Promise<void>((resolve,reject)=>{
    const finish=(ok:boolean)=>{
      clearTimeout(timer);
      video.removeEventListener(event,ready);
      video.removeEventListener('error',failed);
      if (ok) resolve(); else reject(Error('Use a video this browser can play.'));
    };
    const ready=()=>finish(true);
    const failed=()=>finish(false);
    const timer=setTimeout(failed,15000);
    video.addEventListener(event,ready);
    video.addEventListener('error',failed);
    start();
  });
}

async function poster(source:HTMLVideoElement|HTMLImageElement) {
  const [w,h] = source instanceof HTMLVideoElement ? [source.videoWidth,source.videoHeight] : [source.naturalWidth,source.naturalHeight];
  if (!w || !h || w>8192 || h>8192 || w*h>32_000_000) throw Error('Use a smaller image or video frame, up to 32 megapixels and 8192 pixels per side.');
  const scale=Math.min(720/w,540/h,1);
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(w*scale));
  canvas.height=Math.max(1,Math.round(h*scale));
  const ctx=canvas.getContext('2d')!;
  ctx.fillStyle='#101115';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.drawImage(source,0,0,canvas.width,canvas.height);
  for (const quality of [.86,.68,.48]) {
    const jpeg=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if (jpeg && jpeg.size<=256_000) return jpeg;
  }
  throw Error('Couldn’t create a cover for this file.');
}

async function still(src:string,video:boolean) {
  if (!video) {
    const image=new Image();
    image.src=src;
    try { await image.decode(); }
    catch { throw Error('Choose a readable JPG, PNG or WebP image.'); }
    return poster(image);
  }
  const player=document.createElement('video');
  player.muted=true;
  player.playsInline=true;
  player.preload='auto';
  try {
    await until(player,'loadeddata',()=>{player.src=src;});
    // Pick an early frame past a typical fade-in. Some recorded WebMs
    // have no duration, so use their first decoded frame.
    if (Number.isFinite(player.duration) && player.duration>0.25 && player.seekable.length) {
      await until(player,'seeked',()=>{player.currentTime=Math.min(1,player.duration*.2);});
    }
    return await poster(player);
  } finally {
    player.removeAttribute('src');
    player.load();
  }
}

export async function prepareItem(file:File,items:DraftItem[]):Promise<DraftItem> {
  const ext=types[file.type];
  if (!ext) throw Error('Choose a JPG, PNG, WebP, MP4 or WebM file.');
  const id=crypto.randomUUID()+'.'+ext;
  const video=isVideo(id);
  if (items.length>=8) throw Error('A gallery can have up to 8 items.');
  if (video && items.filter(item=>isVideo(item.id)).length>=2) throw Error('A gallery can have up to 2 videos.');
  if (!file.size) throw Error('This file is empty.');
  if (file.size>(video?10_000_000:3_000_000)) throw Error(video?'Videos can be up to 10 MB.':'Images can be up to 3 MB.');
  const src=URL.createObjectURL(file);
  try {
    const poster=await still(src,video);
    return {id,alt:'',local:{src,file,poster,preview:URL.createObjectURL(poster)}};
  } catch (error) {
    URL.revokeObjectURL(src);
    throw error;
  }
}

// Files stay local until Save or Submit. Retry a partial upload without
// charging the seller's storage for another copy of each successful file.
export async function uploadGallery(items:DraftItem[],progress:(message:string)=>void) {
  const gallery:GalleryItem[]=[];
  const files=items.filter(item=>item.local);
  let sent=0;
  for (const item of items) {
    const {local,alt}=item;
    let id=item.id;
    if (local) {
      sent++;
      if (!local.uploaded || Date.now()-local.uploaded.at>90_000) {
        progress('Uploading gallery file '+sent+' of '+files.length+'…');
        const size=new DataView(new ArrayBuffer(4));
        size.setUint32(0,local.poster.size);
        const body=new Blob([size,local.poster,local.file]);
        try {
          const saved=await market<{id:string}>('upload',body);
          local.uploaded={id:saved.id,at:Date.now()};
        } catch (error) {
          throw Error(local.file.name+' · '+(error as Error).message);
        }
      }
      id=local.uploaded.id;
    }
    gallery.push({id,alt:alt.trim()});
  }
  progress('');
  return gallery;
}
