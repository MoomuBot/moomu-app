// Build the site first. This never contacts a live payment service or channel.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL});
try {
  const page = await browser.newPage({reducedMotion:'reduce'});
  page.setDefaultTimeout(5000);
  const origin = 'https://moomu.test';
  const sellerId = 's'+'a'.repeat(24);
  const id = 'm'+'b'.repeat(24);
  const errors = [];
  let user = '', row, live, paid, receipt, sales=[], conflict=false;
  const shot = async name=>{
    if(process.env.SELLER_SHOTS) await page.screenshot({path:process.env.SELLER_SHOTS+'/'+name+'.png',fullPage:true});
  };
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket(/.*/,ws=>ws.onMessage(msg=>{
    if (JSON.parse(msg).type==='hello') ws.send(JSON.stringify({type:'ready',state:{queued:0,paused:false,muted:false,overlaysConnected:0}}));
  }));
  let library = structuredClone(answer('/v1/channels/twitch:demo/overlays'));
  await page.route('**/*',async route=>{
    const req=route.request();
    const url=new URL(req.url()), path=url.pathname;
    if(url.origin!==origin) return route.abort();
    const ok = json=>route.fulfill({json});
    if(path==='/overlay-frame') return route.fulfill({path:'workers/edge/overlay/frame.html',headers:url.searchParams.get('market')==='1'?{
      'Content-Security-Policy':"sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy':'no-referrer',
    }:{}});
    if(path.startsWith('/v1/marketplace/')){
      const action=path.split('/').at(-1);
      if(action==='media') {
        assert.equal(url.searchParams.get('id'),paid.id);
        assert.equal(url.searchParams.get('revision'),String(paid.revision));
        assert.equal(url.searchParams.get('file'),paid.product.gallery[0].id);
        return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAABAAAAAQBPJcTWAAAAI0lEQVR4nGNkYPjHQApgIUk1w6gG4gALkergYFQDMYDkUAIAaRMBPMpWW/QAAAAASUVORK5CYII=','base64')});
      }
      if(action==='catalog') {
        const card=structuredClone(live);
        if(card?.product.sources) {
          card.product.codedParts=Object.keys(card.product.sources);
          delete card.product.sources;
        }
        return ok({listings:[card,paid].filter(Boolean)});
      }
      if(action==='design'){
        assert.equal(url.searchParams.get('id'),live.id);
        assert.equal(url.searchParams.get('revision'),String(live.revision));
        return ok({listing:live});
      }
      assert.ok(user);
      if(action==='studio') return ok({listings:user==='seller' && row?[row]:[],review:user==='reviewer' && row?[row]:[],
        sellerId,operator:user==='reviewer',checkout:'closed'});
      if(action==='sales') return ok({sales});
      if(action==='purchases') return ok({listings:receipt?[receipt]:[]});
      const input=req.postDataJSON();
      if(action==='checkout') {
        assert.deepEqual(input,{id:paid.id,revision:paid.revision});
        return route.fulfill({status:409,body:'Checkout unavailable in this test.'});
      }
      if(conflict) return route.fulfill({status:409,body:'This listing changed.'});
      assert.equal(input.revision,row?.revision);
      assert.equal(input.id,row?.id);
      if(action==='save') {
        row={id,revision:(row?.revision??0)+1,product:input.product,status:'draft',published:!!live,sellerId,updatedAt:Date.now(),note:''};
      } else {
        row.revision++;
        if(action==='submit') { assert.ok(input.rights); row.status='pending'; }
        if(action==='withdraw') row.status='draft';
        if(action==='return') {row.status='changes'; row.note=input.note;}
        if(action==='approve') {
          if(row.product.sources) assert.ok(input.codeReviewed);
          row.status='live'; row.published=true; live=structuredClone(row);
        }
        if(action==='archive') {row.status='archived'; row.published=false; live=undefined;}
        if(action==='delete') row=undefined;
      }
      return ok({id});
    }
    if(path.startsWith('/v1/')){
      if(!user) return route.fulfill({status:401,json:{}});
      if(path.endsWith('/overlays')){
        if(req.method()==='POST') library=req.postDataJSON();
        return ok(library);
      }
      const data=structuredClone(answer(path+url.search));
      if(path==='/v1/me' && user==='seller') data.channels=[];
      return ok(data??{});
    }
    return route.fulfill({path:path.startsWith('/assets/')?'site/dist'+path:'site/dist/index.html'});
  });
  const visit=async (path,identity)=>{user=identity; await page.goto(origin+path);};
  const button=name=>page.getByRole('button',{name,exact:true});
  const click=name=>button(name).click();
  const fits=async()=>assert.ok(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open]')].every(e=>e.scrollWidth<=e.clientWidth+1)),'Horizontal overflow at '+page.viewportSize().width);
  const studio='/app/marketplace/sell';
  const resize=async width=>{await page.setViewportSize({width,height:895}); await fits();};
  const submit=async()=>{
    assert.ok(await button('Submit for review').isDisabled());
    await page.getByLabel(/I have the rights/).check();
    await click('Submit for review');
    await button('View submission').waitFor();
  };
  await visit('/marketplace/sell','');
  await page.getByLabel('Price in USD').fill('20.05');
  await page.getByText('$18.04').waitFor();
  assert.equal(await page.locator('iframe').count(),0);
  await shot('intro');
  for(const w of [320,390,768,1024,1440]) await resize(w);
  await visit(studio,'seller');
  await click('New set');
  assert.equal(await page.locator('iframe').count(),0);
  assert.ok(await button('Save draft').isDisabled());
  await click('Add Alerts');
  assert.equal(await page.getByLabel('HTML source').inputValue(),'');
  await page.getByLabel('HTML source').fill('<main>Test alert</main>');
  await click('Add Stream screen');
  await page.getByLabel('HTML source').fill('<main>Test screen</main>');
  await click('Alerts');
  await click('Run preview');
  await page.getByLabel('Set name').fill('Night Sky');
  await page.getByLabel('Public designer name').fill('Night Studio');
  await page.getByLabel('Description').fill('An inky two-piece design for night streams.');
  await click('One-time price');
  await page.getByLabel('Price in USD').fill('4');
  await click('Save draft');
  await page.getByRole('alert').first().waitFor();
  assert.equal(row,undefined);
  await page.getByLabel('Price in USD').fill('18.25');
  await page.frameLocator('iframe').getByText('Test alert').waitFor();
  await shot('edit');
  for(const w of [320,390,768,1024,1440]) {
    await resize(w);
    await page.frameLocator('iframe').getByText('Test alert').waitFor();
    if(w===390) await shot('mobile');
  }
  await click('Save draft');
  await button('Edit set').waitFor();
  assert.equal(row.product.priceCents,1825);
  assert.deepEqual(row.product.parts,['alert','screen']);
  await shot('list');
  await click('Edit set');
  await click('Free');
  conflict=true;
  await click('Save draft');
  await page.getByText('This listing changed.').waitFor();
  conflict=false;
  await submit();
  await click('View submission');
  await click('Withdraw submission');
  await click('Edit set');
  await submit();
  await visit(studio,'reviewer');
  await click('Review');
  await click('Review set');
  assert.ok(await button('Request changes').isDisabled());
  await page.getByLabel('Feedback for the designer').fill('Please clarify the colors.');
  await click('Request changes');
  await button('Review set').waitFor();
  await visit(studio,'seller');
  await page.getByText('Please clarify the colors.').waitFor();
  await click('Edit set');
  await page.getByLabel('Description').fill('An inky two-piece design with a blue accent.');
  await submit();
  await visit(studio,'reviewer');
  await click('Review');
  await click('Review set');
  await page.getByLabel(/I inspected the source/).check();
  await click('Approve set');
  await page.getByText('Set approved.').waitFor();
  await visit('/marketplace?shop='+sellerId,'');
  await click('Preview Night Sky');
  await page.locator('.market-part').first().waitFor();
  assert.equal(await page.locator('.market-part').count(),2);
  const [zip] = await Promise.all([page.waitForEvent('download'),click('Download free ZIP')]);
  const files=unzipSync(readFileSync(await zip.path()));
  assert.ok(Object.keys(files).length>=6);
  assert.match(strFromU8(files['README.txt']),/by Night Studio/);
  assert.ok(files['OBS/Night Sky screen.html']);
  assert.match(strFromU8(files['StreamElements/Night Sky Alerts/HTML.txt']),/Test alert/);
  await visit('/app/marketplace?set='+id+'&part=chat&include=chat-alert-screen','buyer');
  await click('Add 2 designs to library');
  await page.getByText(/Added to /).first().waitFor();
  await visit(studio,'seller');
  page.on('dialog',d=>d.accept());
  await click('Unpublish');
  await click('Delete');
  await button('New set').waitFor();
  assert.equal(row,undefined);
  receipt={id,revision:3,product:{title:'Sky',seller:'Night Studio',description:'Single alert set.',priceCents:2000,parts:['alert'],
    sources:{alert:{html:'<main>Paid alert</main>',css:'',js:'',fields:'{}',format:'moomu'}}},sellerId};
  paid=structuredClone(receipt);
  delete paid.product.sources;
  paid.product.codedParts=['alert'];
  paid.product.gallery=[{id:'a'.repeat(16)+'.png',alt:'Paid design photo'}];
  await visit('/marketplace?item='+id,'buyer');
  await page.getByText('Paid design photo',{exact:true}).waitFor();
  await page.locator('dialog.market-payment .gallery-frame>img').evaluate(img=>img.decode());
  assert.equal(await page.locator('iframe').count(),0);
  await resize(320);
  await resize(1440);
  await click('Test purchase · $20.00 USD');
  await page.getByText('Checkout unavailable in this test.').waitFor();
  await visit('/app/marketplace?type=purchases&checkout=return','buyer');
  await click('Preview Sky');
  await button('Add 1 design to library').waitFor();
  await page.getByText('Get standalone files').click();
  await button('Download ZIP').waitFor();
  sales=[{id:'a',title:'Sky',priceCents:2000,feeCents:200,createdAt:Date.now(),status:'paid'}];
  await visit(studio,'seller');
  await click('Sales');
  await page.getByRole('cell',{name:'paid'}).waitFor();
  await resize(320);
  await resize(1440);
  await visit(studio,'seller');
  await click('New set');
  const source={
    html:'<main id="custom">Waiting</main>',css:'main {color: white; font: 92px Arial}',
    js:"window.addEventListener('onEventReceived',e=>{document.querySelector('#custom').textContent='Hello '+e.detail.event.name;});",
    fields:'{"accent":{"label":"Color","type":"colorpicker","value":"#ffffff"}}',
  };
  await click('Add Alerts');
  await click('Widget format');
  await page.getByRole('option',{name:'StreamElements',exact:true}).click();
  await page.getByLabel('HTML source').fill(source.html);
  await click('CSS');
  await page.getByLabel('CSS source').fill(source.css);
  await click('JS');
  await page.getByLabel('JS source').fill(source.js);
  await click('Fields');
  await page.getByLabel('Fields source').fill('bad json');
  assert.equal(await button('Run preview').isDisabled(),true);
  await page.getByLabel('Fields source').fill(source.fields);
  assert.equal(await page.locator('iframe').count(),0);
  await click('Run preview');
  await page.frameLocator('iframe').getByText('Hello Pebble').waitFor();
  assert.match(await page.locator('iframe').getAttribute('src'),/market=1/);
  await click('JS');
  await shot('code');
  await resize(320);
  await resize(1440);
  await click('Add Stream screen');
  await page.getByLabel('Source files').setInputFiles([{name:'HTML.txt',mimeType:'text/plain',buffer:Buffer.from('<h1>Offline studio</h1>')}]);
  await click('Run preview');
  await page.frameLocator('iframe').getByText('Offline studio').waitFor();
  await click('Alerts');
  await click('JS');
  assert.equal(await page.getByLabel('JS source').inputValue(),source.js);
  await page.getByLabel('Set name').fill('Horizon');
  await page.getByLabel('Public designer name').fill('Event Studio');
  await page.getByLabel('Description').fill('Custom alerts and a matching screen.');
  await submit();
  assert.equal(row.product.sources.alert.js,source.js);
  await visit(studio,'reviewer');
  await click('Review');
  await button('Review set').waitFor();
  assert.equal(await page.locator('iframe').count(),0);
  await click('Review set');
  await button('Run preview').waitFor();
  assert.equal(await page.locator('iframe').count(),0);
  assert.equal(await button('Approve set').isDisabled(),true);
  assert.ok(await page.getByLabel('HTML source').evaluate(el=>el.readOnly));
  await click('Run preview');
  await page.frameLocator('iframe').getByText('Hello Pebble').waitFor();
  await page.getByLabel(/I inspected the source/).check();
  await click('Approve set');
  await page.getByText('Set approved.').waitFor();
  paid=undefined;
  await visit('/marketplace?shop='+sellerId,'');
  await button('Preview Horizon').waitFor();
  assert.equal(await page.locator('iframe').count(),0);
  await click('Preview Horizon');
  await page.frameLocator('dialog iframe').getByText('Hello Pebble').waitFor();
  const [customZip]=await Promise.all([page.waitForEvent('download'),click('Download free ZIP')]);
  const exported=unzipSync(readFileSync(await customZip.path()));
  assert.equal(strFromU8(exported['StreamElements/Horizon Alerts/JS.txt']),source.js);
  assert.match(strFromU8(exported['OBS/Horizon screen.html']),/sandbox/);
  await visit('/app/marketplace?set='+id+'&part=alert','buyer');
  await click('Add 1 design to library');
  await page.getByText(/Added to /).first().waitFor();
  assert.ok(JSON.stringify(library).includes('"marketSource":true'));
  assert.deepEqual(errors,[]);
  console.log('Seller studio, review, account-free creator ZIP, library, purchase and sales fixtures passed.');
} finally { await browser.close(); }
