// npm run build:site, then BROWSER_CHANNEL=msedge node site/tools/marketplace.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL});
try {
  const origin = 'https://moomu.test';
  const page = await browser.newPage({reducedMotion:'reduce'});
  const initial = structuredClone(answer('/v1/channels/twitch:demo/overlays'));
  let list = initial, signed = false, fail = false, viewer = false;
  const errors = [], posts = [];
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.routeWebSocket(/.*/,ws=>ws.onMessage(m=>{
    if (JSON.parse(m).type==='hello') ws.send(JSON.stringify({type:'ready',state:{queued:0,paused:false,muted:false,overlaysConnected:0}}));
  }));
  await page.route('**/*', async route=>{
    const req=route.request();
    const url = new URL(req.url());
    if(url.origin!==origin) return route.abort();
    const path=url.pathname;
    if(path==='/overlay-frame') return route.fulfill({path:'workers/edge/overlay/frame.html'});
    if(path.startsWith('/v1/')) {
      if(!signed) return route.fulfill({status:401,json:{}});
      let json=structuredClone(answer(path+url.search));
      if(viewer && json?.channels) for(const c of json.channels)c.role='viewer';
      if(req.method()==='POST') posts.push(path);
      if(path.endsWith('/overlays')) {
        if(req.method()==='POST') {
          if(fail) return route.fulfill({status:400,json:{error:'Save failed'}});
          await new Promise(resolve=>setTimeout(resolve,150));
          list=req.postDataJSON();
        }
        json=list;
      }
      return route.fulfill({json:json??{}});
    }
    return route.fulfill({path:path.startsWith('/assets/')?'site/dist'+path:'site/dist/index.html'});
  });
  const visit = async path=>{
    await page.goto(origin+path);
    await page.getByRole('heading',{name:'Marketplace',exact:true}).waitFor();
  };
  const click = name=>page.getByRole('button',{name,exact:true}).click();
  const modal=page.getByRole('dialog');
  const widget=modal.frameLocator('iframe');
  async function download() {
    const [file] = await Promise.all([page.waitForEvent('download'),click('Download free ZIP')]);
    const zip = unzipSync(readFileSync(await file.path()));
    return Object.fromEntries(Object.entries(zip).map(([k,v])=>[k,strFromU8(v)]));
  }
  const checkWidth=async()=>{
    assert.ok(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open]')].every(el=>el.scrollWidth<=el.clientWidth+1)));
  };
  for(const width of [320,390,768,1024,1440]){
    await page.setViewportSize({width,height:840});
    await visit('/marketplace');
    await checkWidth();
    await click('View collection');
    await widget.getByText('Pebble').waitFor();
    await checkWidth();
    await click('Close preview');
  }
  await click('Save Prism Alerts');
  await page.reload();
  await click('Saved');
  assert.equal(await page.locator('.market-card').count(),1);
  await click('All designs');
  const search=page.getByRole('searchbox');
  await search.fill('bloom');
  assert.equal(await page.locator('.market-card').count(),4);
  await search.fill('');
  const external = await browser.newPage();
  external.setDefaultTimeout(2500);
  external.on('pageerror',e=>errors.push(e.message));
  await external.route('**/*',r=>r.abort());
  for(const name of ['Prism','Apex','Bloom']) {
    await visit('/marketplace?set='+name.toLowerCase());
    await modal.getByText('Download free ZIP').waitFor();
    const files = await download();
    assert.equal(Object.keys(files).length,14);
    assert.ok(files['README.txt'].includes('StreamElements'));
    await external.goto('about:blank');
    await external.setContent(files['OBS/'+name+' screen.html']);
    await external.getByText('Starting soon').waitFor();
    for(const part of ['Alerts','Chat','Latest supporter']) {
      const src = 'StreamElements/'+name+' '+part+'/';
      const fields = JSON.parse(files[src+'FIELDS.json']);
      await external.goto('about:blank');
      await external.setContent('<style>'+files[src+'CSS.txt']+'</style>'+files[src+'HTML.txt']);
      await external.addScriptTag({content:files[src+'JS.txt']});
      await external.evaluate(data=>{
        window.dispatchEvent(new CustomEvent('onWidgetLoad',{detail:{fieldData:data}}));
      },Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.value])));
      const send = (listener,event)=>external.evaluate(detail=>{
        window.dispatchEvent(new CustomEvent('onEventReceived',{detail}));
      },{listener,event});
      if(part==='Chat'){
        await send('message',{data:{displayName:'Maple',text:'<b>hey</b>',msgId:'one',userId:'a'}});
        await external.getByText('<b>hey</b>').waitFor();
        await send('delete-message',{msgId:'one'});
        assert.equal(await external.locator('article').count(),0);
      } else {
        await send('follower-latest',{name:'Maple'});
        await external.getByText('Maple',{exact:true}).waitFor();
        if(part==='Alerts'){
          await send('raid-latest',{name:'Lotus',amount:42});
          await send('event:skip',{});
          await external.getByText('Lotus').waitFor();
          await external.getByText('42 viewers').waitFor();
        }
      }
    }
    await click('Close preview');
    for(const [part,text] of [['Alerts','Pebble'],['Chat','Saffron'],['Stream screen','Starting soon'],['Latest supporter','Pebble']]) {
      await click('Preview '+name+' '+part);
      await widget.getByText(text,{exact:true}).first().waitFor();
      await click('Close preview');
    }
  }
  await external.close();
  console.log('Three standalone OBS screens and nine exported widgets passed simulated StreamElements events');
  await click('View collection');
  await click('Accent #86f4dc');
  await modal.getByLabel('Include Chat').uncheck();
  await modal.getByRole('button',{name:'Alerts',exact:true}).click();
  await modal.getByLabel('Preview event').selectOption('raid');
  await widget.getByText('Comet').waitFor();
  const image = await page.screenshot();
  await modal.getByLabel('Scene screenshot').setInputFiles({name:'scene.png',mimeType:'image/png',buffer:image});
  await modal.locator('.market-stage>img').waitFor();
  await modal.getByText('Enlarge preview').waitFor();
  await click('Latest supporter');
  await modal.getByLabel('Preview event').selectOption('tip');
  await widget.getByText('Marlo').waitFor();
  const pack=await download();
  assert.equal(Object.keys(pack).length,10);
  assert.ok(!JSON.stringify(pack).includes('data:image'));
  const prefs=JSON.parse(pack['StreamElements/Prism Latest supporter/FIELDS.json']);
  assert.equal(prefs.track.value,'tip');
  assert.equal(prefs.accent.value,'#86f4dc');
  const href=await modal.getByRole('link',{name:/Sign in to add/}).getAttribute('href');
  const next = new URL(href,origin).searchParams.get('next');
  assert.match(next,/^\/app\/marketplace\?[A-Za-z0-9?=&_-]+$/);
  assert.equal(posts.length,0);
  console.log('Public browsing, all 12 widgets, bookmarks, samples and responsive layout passed');
  signed=true;
  await visit(next);
  await click('Add 3 designs to library');
  await modal.getByText(/Added to Maple/).waitFor();
  assert.deepEqual(list.slice(0,initial.length),initial);
  assert.deepEqual(list.slice(-3).map(o=>o.code.marketId),['prism-alert','prism-screen','prism-latest']);
  assert.ok(list.slice(-3).every(o=>o.code.values.accent==='#86f4dc' && !o.active && !o.sounds.length));
  assert.equal(list.at(-1).code.values.track,'tip');
  assert.ok(!JSON.stringify(list).includes('data:image'));
  await page.reload();
  await modal.getByLabel('Include Chat').check();
  await click('Add 1 design to library');
  await modal.getByText(/Added to Maple/).waitFor();
  assert.equal(list.length,initial.length+4);
  await modal.getByRole('link',{name:'Edit'}).first().click();
  await page.frameLocator('.studio iframe').getByText('Pebble').waitFor();
  assert.equal(list.find(o=>o.active).id,'spotlight');
  await visit('/app/marketplace?set=bloom');
  fail=true;
  await click('Add 4 designs to library');
  await click('Reload library');
  await modal.getByRole('button',{name:'Add 4 designs to library'}).waitFor();
  assert.equal(list.length,initial.length+4);
  fail=false;
  await click('Add 4 designs to library');
  await modal.getByText(/Added to Maple/).waitFor();
  assert.equal(list.length,initial.length+8);
  list=Array.from({length:23},(_,i)=>({...initial[0],id:'example'+i}));
  await visit('/app/marketplace?set=apex');
  await modal.getByText(/Your library holds/).waitFor();
  assert.ok(await modal.getByRole('button',{name:'Add 4 designs to library'}).isDisabled());
  viewer=true;
  await visit('/app/marketplace?set=bloom');
  await modal.getByText(/Only owners and editors/).waitFor();
  assert.equal(posts.length,4);
  assert.ok(posts.every(path=>path.endsWith('/overlays')));
  assert.deepEqual(errors,[]);
  console.log('Partial and repeat install, editor handoff, failed save, slot limit and permissions passed');
} finally { await browser.close(); }
