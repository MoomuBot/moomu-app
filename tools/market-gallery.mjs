// Run by market-orders.mjs in an isolated Worker. The 16px fixtures contain
// a single color and no identifying data. The WebM padding crosses two SQL chunks.
import assert from 'node:assert/strict';

const poster=Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEwAAQEAAAAAAAAAAAAAAAAAAAAHAQEBAAAAAAAAAAAAAAAAAAAFBxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIABAAEAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AI4Av4p//9k=', 'base64');
const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAABAAAAAQBPJcTWAAAAI0lEQVR4nGNkYPjHQApgIUk1w6gG4gALkergYFQDMYDkUAIAaRMBPMpWW/QAAAAASUVORK5CYII=', 'base64');
const movie=Buffer.concat([
  Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwH/////////EU2bdKtNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEj7AEAAAAAAABoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjMuMS4xMDJXQYxMYXZmNjMuMS4xMDJEiYhAeQAAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIf42IxXztdE2cgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QL68IA4JCwgRC6gRCagQJVsIRVuYEBElTDZ9Zzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYzLjEuMTAyc3OxY8CLY8WIf42IxXztdE1nyKBFo4dFTkNPREVSRIeTTGF2YzYzLjEuMTAyIGxpYnZweB9DtnXY54EAo7yBAACAsAIAnQEqEAAQAABHCIWFiIWEiAICAnWqA/gCDP0oAP7/TRL//FhX8WFfxYV/8WFf/PzO7cX85gCjlYEAyACxAQAFEKwAGAAYWC/0AAgAAA==', 'base64'),
  Buffer.from([0xec,0x30,0,0]), Buffer.alloc(1024*1024,0xa5),
]);
function pack(file) {
  const length=Buffer.alloc(4);
  length.writeUInt32BE(poster.length);
  return Buffer.concat([length,poster,file]);
}

// Seed a still in the same isolated test seller used for simulated checkout.
export async function testCover(mf) {
  const ns=await mf.getDurableObjectNamespace('ACCOUNT');
  const account=ns.get(ns.idFromName('account:shop'));
  const result=await account.fetch('https://account/v1/marketplace/upload',{method:'POST',body:pack(picture)});
  assert.equal(result.status,200);
  const {id}=await result.json();
  return {id,alt:'Test cover'};
}

export async function checkGallery({base,twitch,buyerSession,buyer}) {
  const api=base+'/v1/marketplace/';
  const as=async (login,id)=>{
    await fetch(twitch+'/_test/as?login='+login+'&id='+id,{method:'POST'});
    return buyerSession();
  };
  const seller=await as('photographer','818181');
  const reviewer=await as('galleryreview','919191');
  const send=async (op,input,cookie=seller,status=200,origin=base)=>{
    const binary=Buffer.isBuffer(input);
    const res=await fetch(api+op,{
      method:'POST',headers:{Cookie:cookie,Origin:origin,'Content-Type':binary?'application/octet-stream':'application/json'},
      body:binary?input:JSON.stringify(input),
    });
    const body=await res.text();
    assert.equal(res.status,status,op+' returned '+res.status+' '+body.slice(0,300));
    if(status===200) return JSON.parse(body);
  };
  const upload=file=>send('upload',pack(file)).then(({id})=>id);
  await send('upload',pack(picture),'',401);
  await send('upload',pack(picture),seller,403,'https://example.invalid');
  await send('upload',pack(Buffer.from('<svg/>')),seller,400);
  await send('upload',pack(Buffer.from('ID3audio')),seller,400);
  await send('upload',pack(Buffer.concat([picture,Buffer.alloc(3_000_000)])),seller,400);
  const image=await upload(picture);
  const video=await upload(movie);
  assert.match(image,/^[0-9a-f]{16}\.png$/);
  assert.match(video,/^[0-9a-f]{16}\.webm$/);
  const product={
    title:'Media test',seller:'Example',description:'A fixture with photos and video.',priceCents:0,parts:['alert'],
    sources:{alert:{format:'moomu',html:'<h1>Sample</h1>',js:'',css:'',fields:'{}'}},
    gallery:[{id:image,alt:'A blue square'},{id:video,alt:'Video demo'}],
  };
  await send('save',{product},buyer,400);
  await send('save',{product:{...product,gallery:[{id:'a'.repeat(16)+'.png'}]}},seller,400);
  const {id}=await send('save',{product});
  const asset=(revision,file)=>api+'media?id='+id+'&revision='+revision+'&file='+file;
  const check=async (url,status=200,cookie='',headers={},method='GET')=>{
    const res=await fetch(url,{method,headers:{Cookie:cookie,...headers}});
    assert.equal(res.status,status,url+' returned '+res.status);
    return res;
  };
  const data=async res=>Buffer.from(await res.arrayBuffer());
  const draft=asset(1,image);
  await check(draft,404);
  await check(draft+'&studio=1',404);
  await check(draft+'&studio=1',404,buyer);
  await check(draft+'&studio=1',404,reviewer);
  const mine=await check(draft+'&studio=1',200,seller);
  assert.equal(mine.headers.get('cache-control'),'no-store');
  assert.equal(mine.headers.get('content-type'),'image/png');
  assert.deepEqual(await data(mine),picture);
  await send('submit',{id,revision:1,rights:true});
  await check(draft+'&studio=1',404,seller);
  await check(asset(2,video),404);
  await check(asset(2,video)+'&studio=1',404,buyer);
  await check(asset(2,video)+'&studio=1',200,reviewer);
  const head=await check(asset(2,video)+'&studio=1&preview=1',200,reviewer,{},'HEAD');
  assert.equal(head.headers.get('content-length'),String(poster.length));
  assert.deepEqual(await data(await check(asset(2,video)+'&studio=1&preview=1',200,reviewer)),poster);
  await send('approve',{id,revision:2,codeReviewed:true},reviewer);
  const approved=asset(3,video);
  const row=(await (await fetch(api+'catalog')).json()).listings.find(r=>r.id===id);
  assert.deepEqual(row.product.gallery,product.gallery);
  assert.equal(row.product.sources,undefined);
  assert.deepEqual(await data(await check(approved+'&preview=1')),poster);
  assert.deepEqual(await data(await check(approved)),movie);
  assert.equal((await check(approved,200,'',{},'HEAD')).headers.get('content-type'),'video/webm');
  for(const [Range,start,end] of [['bytes=524281-524310',524281,524311],['bytes=1048576-',1048576,movie.length],['bytes=-8',movie.length-8,movie.length]]){
    const res=await check(approved,206,'',{Range});
    assert.equal(res.headers.get('content-range'),'bytes '+start+'-'+(end-1)+'/'+movie.length);
    assert.equal(res.headers.get('accept-ranges'),'bytes');
    assert.equal(res.headers.get('x-content-type-options'),'nosniff');
    assert.deepEqual(await data(res),movie.subarray(start,end));
  }
  await check(approved,416,'',{Range:'bytes=9000000-'});
  await check(approved+'&file='+image,404);
  const update=await upload(poster);
  await send('save',{id,revision:3,product:{...product,gallery:[{id:update,alt:''}]}});
  await check(approved);
  await check(asset(3,update),404);
  await check(asset(4,update),404);
  await check(asset(4,update)+'&studio=1',404,reviewer);
  await check(asset(4,video)+'&studio=1',200,reviewer);
  await send('submit',{id,revision:4,rights:true});
  await check(approved);
  await check(asset(5,update)+'&studio=1',200,reviewer);
  await send('approve',{id,revision:5,codeReviewed:true},reviewer);
  await check(approved,404);
  await check(asset(6,video),404);
  await check(asset(6,update));
  await send('archive',{id,revision:6});
  await check(asset(6,update),404);
  await send('save',{id,revision:7,product:{...product,priceCents:1500}});
  await send('submit',{id,revision:8,rights:true});
  await send('approve',{id,revision:9,codeReviewed:true},reviewer);
  // The operator approved it but this shop has no test checkout.
  await check(asset(10,video),404);
  await check(asset(10,video)+'&studio=1',200,seller);
  await send('archive',{id,revision:10});
  await send('delete',{id,revision:11});
  await check(asset(11,video)+'&studio=1',404,seller);
  const deleted=Date.now();
  assert.equal((await (await fetch(api+'catalog')).json()).listings.length,0);
  console.log('Gallery uploads, permissions, review, seeking, replacement and removal passed.');
  if (process.env.MARKET_GALLERY_BROWSER==='1') {
    const { checkGalleryBrowser }=await import('../site/tools/gallery.mjs');
    await checkGalleryBrowser({base,seller,reviewer,webm:movie.subarray(0,-1048580)});
  }
  if (process.env.MARKET_GALLERY_SWEEP==='1') {
    // Exercise the real two-minute hold across the account and directory.
    // Check one file that is still in a draft, and one that lost its last reference.
    const draft=await send('save',{product:{...product,gallery:[{id:image,alt:''}]}});
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,deleted+125_000-Date.now())));
    await send('save',{product:{...product,gallery:[{id:video,alt:''}]}},seller,400);
    await send('save',{id:draft.id,revision:1,product:{...product,gallery:[{id:image,alt:'Still here'}]}});
    console.log('Storage cleanup retired unused gallery files and retained files in drafts.');
  }
}
