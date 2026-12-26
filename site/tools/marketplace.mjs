// npm run build:site, then BROWSER_CHANNEL=msedge node site/tools/marketplace.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

// These tiny seller uploads exist only in the mocked API. The catalog has no
// code. A buyer must open a specific published revision to fetch its files.
const sources = {
  alert: {
    format:'moomu', html:'<b></b><span></span>', css:'b {display:block}', fields:'{}',
    js:`Moomu.on('alert', ({view})=>{
      document.querySelector('b').textContent=view.name;
      document.querySelector('span').textContent=view.detail;
    });`,
  },
  screen: {
    format:'moomu', html:'<h1></h1>', css:'h1 {font-size:64px}',
    fields:'{"heading":{"type":"text","label":"Headline","value":"Starting soon"}}',
    js:"document.querySelector('h1').textContent=Moomu.fields.heading;",
  },
  chat: {
    format:'moomu', html:'<main></main>', css:'article {color:white}', fields:'{}',
    js:`const box=document.querySelector('main');
    function line(e) {
      const row=document.createElement('article');
      row.textContent=e.message;
      box.appendChild(row);
    }
    Moomu.on('chat',line);
    Moomu.on('data',d=>{box.replaceChildren();d.chat.forEach(line)});`,
  },
  latest: {
    format:'streamelements', html:'<strong></strong>', css:'strong {color:white}', fields:'{}',
    js:"addEventListener('onEventReceived',({detail})=>{document.querySelector('strong').textContent=detail.event.name;});",
  },
};
function offer(hex,title,parts=Object.keys(sources)) {
  return {id:'m'+hex.repeat(24),sellerId:'s'+hex.repeat(24),revision:3,
    product:{title,seller:'Test studio '+hex,description:'An uploaded set for streaming.',
      priceCents:0,parts,codedParts:parts,formats:Object.fromEntries(parts.map(p=>[p,sources[p].format]))}};
}
const bundle=offer('a','Signal Pack'), second=offer('b','Skylight Pack');
const rows=[bundle,second,offer('c','Solo Bell',['alert']),offer('d','Chat Strip',['chat'])];

const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL});
try {
  const origin = 'https://moomu.test';
  const page = await browser.newPage({reducedMotion:'reduce'});
  const initial = structuredClone(answer('/v1/channels/twitch:demo/overlays'));
  let list = initial, signed = false, fail = false, viewer = false, published = false;
  const errors = [], posts = [], opened = [];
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
    if(path==='/overlay-frame') return route.fulfill({path:'workers/edge/overlay/frame.html',
      headers:url.searchParams.get('market')==='1'?{
        'Content-Security-Policy':"sandbox allow-scripts; frame-ancestors 'self'; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
        'Referrer-Policy':'no-referrer',
      }:{}});
    if(path==='/v1/marketplace/catalog' && req.method()==='GET') {
      return route.fulfill({json:{listings:published?rows:[]}});
    }
    if(path==='/v1/marketplace/design' && req.method()==='GET') {
      const card=rows.find(r=>r.id===url.searchParams.get('id'));
      if (!published || !card || String(card.revision)!==url.searchParams.get('revision')) {
        return route.fulfill({status:404,json:{}});
      }
      opened.push(card.id);
      const files=Object.fromEntries(card.product.parts.map(id=>[id,sources[id]]));
      return route.fulfill({json:{listing:{...card,product:{...card.product,sources:files}}}});
    }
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
  const cards=page.getByRole('button',{name:/^Preview /});
  const previews=async names=>{
    if (names.length) await page.getByRole('button',{name:'Preview '+names[0],exact:true}).waitFor();
    assert.deepEqual((await cards.evaluateAll(els=>els.map(el=>el.getAttribute('aria-label')))).sort(),
      names.map(title=>'Preview '+title).sort());
    assert.equal(await page.locator('iframe').count(),0,'catalog must not run seller code');
  };
  for (const path of ['/marketplace','/app/marketplace']) {
    signed=path.startsWith('/app/');
    await visit(path);
    await page.getByText('No designs published yet.',{exact:true}).waitFor();
    await previews([]);
    await checkWidth();
  }
  assert.deepEqual(opened,[]);
  assert.deepEqual(posts,[]);
  console.log('Empty public and dashboard catalogs contain no designs or running widgets');

  signed=false;
  published=true;
  const names=rows.map(row=>row.product.title);
  for (const width of [320,390,768,1024,1440]) {
    await page.setViewportSize({width,height:840});
    const before=opened.length;
    await visit('/marketplace');
    await previews(names);
    await checkWidth();
    assert.equal(opened.length,before,'browsing only requests metadata');
    await click('Preview Signal Pack');
    await widget.getByText('Pebble').waitFor();
    assert.equal(opened.at(-1),bundle.id);
    assert.equal(await modal.locator('iframe').getAttribute('src'),'/overlay-frame?market=1');
    await checkWidth();
    await click('Close preview');
  }
  const openedCount=opened.length;
  await click('Save Signal Pack');
  await page.reload();
  await click('Saved');
  await previews(['Signal Pack']);
  await click('Alerts');
  await previews(['Signal Pack','Skylight Pack','Solo Bell']);
  await click('Overlays');
  await previews(['Signal Pack','Skylight Pack','Chat Strip']);
  await click('All designs');
  const search=page.getByRole('searchbox');
  await search.fill('skylight');
  await previews(['Skylight Pack']);
  await search.fill('');
  await previews(names);
  assert.equal(opened.length,openedCount,'bookmarks and filters do not request source');

  await click('Preview Signal Pack');
  await widget.getByText('Pebble').waitFor();
  const files=await download();
  assert.match(files['README.txt'],/StreamElements/);
  assert.equal(files['OBS/Source/JS.txt'],sources.screen.js);
  assert.deepEqual(JSON.parse(files['OBS/SETTINGS.json']),{heading:'Starting soon'});
  const external=await browser.newPage();
  external.setDefaultTimeout(3000);
  external.on('pageerror',e=>errors.push(e.message));
  const offline='https://offline.test/screen.html';
  await external.route('**/*',r=>r.request().url()===offline
    ? r.fulfill({contentType:'text/html',body:files['OBS/Signal Pack screen.html']})
    : r.abort());
  await external.goto(offline);
  await external.frameLocator('iframe').getByText('Starting soon').waitFor();
  for (const part of ['Alerts','Chat','Latest supporter']) {
    const src='StreamElements/Signal Pack '+part+'/';
    const fields=JSON.parse(files[src+'FIELDS.json']);
    if (part==='Latest supporter') {
      for(const [file,key] of [['HTML.txt','html'],['CSS.txt','css'],['JS.txt','js'],['FIELDS.json','fields']]) {
        assert.equal(files[src+file],sources.latest[key],'StreamElements upload is exported verbatim');
      }
    }
    await external.goto('about:blank');
    await external.setContent('<style>'+files[src+'CSS.txt']+'</style>'+files[src+'HTML.txt']);
    await external.addScriptTag({content:files[src+'JS.txt']});
    await external.evaluate(data=>{
      window.dispatchEvent(new CustomEvent('onWidgetLoad',{detail:{fieldData:data}}));
    },Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.value])));
    const send=(listener,event)=>external.evaluate(detail=>{
      window.dispatchEvent(new CustomEvent('onEventReceived',{detail}));
    },{listener,event});
    if (part==='Chat') {
      await send('message',{data:{displayName:'Maple',text:'<b>hey</b>',msgId:'one',userId:'a'}});
      await external.getByText('<b>hey</b>').waitFor();
      await send('delete-message',{msgId:'one'});
      assert.equal(await external.locator('article').count(),0);
    } else {
      await send('follower-latest',{name:'Maple'});
      await external.getByText('Maple',{exact:true}).waitFor();
      if (part==='Alerts') {
        await send('raid-latest',{name:'Lotus',amount:42});
        await send('event:skip',{});
        await external.getByText('Lotus').waitFor();
        await external.getByText('42 viewers').waitFor();
      }
    }
  }
  await external.close();
  console.log('Offline screen, unmodified seller files and adapted StreamElements events passed');

  const previewPart=name=>modal.getByRole('button',{name,exact:true}).click();
  const previewEvent=async name=>{
    await modal.getByRole('button',{name:'Preview event',exact:true}).click();
    await modal.getByRole('option',{name,exact:true}).click();
  };
  await previewPart('Stream screen');
  await widget.getByText('Starting soon').waitFor();
  await previewPart('Chat');
  await widget.locator('article').first().waitFor();
  await modal.getByLabel('Include Chat').uncheck();
  await previewPart('Alerts');
  await previewEvent('Raids');
  await widget.getByText('Comet').waitFor();
  const image=await page.screenshot();
  await modal.getByLabel('Scene screenshot').setInputFiles({name:'scene.png',mimeType:'image/png',buffer:image});
  await modal.locator('.market-stage>img').waitFor();
  await previewPart('Latest supporter');
  await previewEvent('Tips & Super Chats');
  await widget.getByText('Marlo').waitFor();
  const pack=await download();
  assert.deepEqual(Object.keys(pack).sort(),Object.keys(files).filter(k=>!k.includes('Signal Pack Chat/')).sort());
  assert.equal(pack['StreamElements/Signal Pack Latest supporter/JS.txt'],sources.latest.js);
  assert.ok(!JSON.stringify(pack).includes('data:image'));
  const href=await modal.getByRole('link',{name:/Sign in to add/}).getAttribute('href');
  const next=new URL(href,origin).searchParams.get('next');
  assert.match(next,/^\/app\/marketplace\?[A-Za-z0-9?=&_-]+$/);
  assert.equal(posts.length,0);
  console.log('Seller-only browsing, bookmarks, filtering, sample events, guest ZIP and responsive layout passed');

  signed=true;
  await visit(next);
  await click('Add 3 designs to library');
  await modal.getByText(/Added to Maple/).waitFor();
  assert.deepEqual(list.slice(0,initial.length),initial);
  const installed=(row,part)=>row.id+'-v'+row.revision+'-'+part;
  const pieces=['alert','screen','latest'];
  assert.deepEqual(list.slice(-3).map(o=>o.code.marketId),pieces.map(part=>installed(bundle,part)));
  for (const [i,overlay] of list.slice(-3).entries()) {
    assert.equal(overlay.code.marketSource,true);
    assert.ok(!overlay.active && !overlay.sounds.length);
    for (const key of ['html','css','js','fields']) assert.equal(overlay.code[key],sources[pieces[i]][key]);
  }
  assert.ok(!JSON.stringify(list).includes('data:image'));
  await page.reload();
  await modal.getByLabel('Include Chat').check();
  await click('Add 1 design to library');
  await modal.getByText(/Added to Maple/).waitFor();
  assert.equal(list.length,initial.length+4);
  assert.equal(list.at(-1).code.marketId,installed(bundle,'chat'));
  assert.equal(list.at(-1).code.marketSource,true);
  await modal.getByRole('link',{name:'Edit'}).first().click();
  await page.frameLocator('.studio iframe').getByText('Pebble').waitFor();
  assert.equal(await page.locator('.studio iframe').getAttribute('src'),'/overlay-frame?market=1');
  assert.equal(list.find(o=>o.active).id,'spotlight');
  await visit('/app/marketplace?set='+second.id);
  fail=true;
  await click('Add 4 designs to library');
  await modal.getByRole('alert').getByRole('button',{name:'Check library',exact:true}).click();
  await modal.getByRole('button',{name:'Add 4 designs to library'}).waitFor();
  assert.equal(list.length,initial.length+4);
  fail=false;
  await click('Add 4 designs to library');
  await modal.getByText(/Added to Maple/).waitFor();
  assert.equal(list.length,initial.length+8);
  list=Array.from({length:23},(_,i)=>({...initial[0],id:'example'+i}));
  await visit('/app/marketplace?set='+bundle.id);
  await modal.getByText(/Your library holds/).waitFor();
  assert.ok(await modal.getByRole('button',{name:'Add 4 designs to library'}).isDisabled());
  viewer=true;
  await visit('/app/marketplace?set='+second.id);
  await modal.getByText(/Only owners and editors/).waitFor();
  assert.equal(posts.length,4);
  assert.ok(posts.every(path=>path.endsWith('/overlays')));
  assert.deepEqual(errors,[]);
  console.log('Partial and repeat install, editor handoff, failed save, slot limit and permissions passed');
} finally { await browser.close(); }
