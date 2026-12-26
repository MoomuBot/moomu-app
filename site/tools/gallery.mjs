// Run with MARKET_GALLERY_BROWSER=1 node tools/market-orders.mjs after building
// the site and the Worker. Uses separate sessions and real media endpoints.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

export async function checkGalleryBrowser({base,seller,reviewer,webm}) {
  const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL});
  const errors=[];
  const studio=base+'/app/marketplace/sell';
  let page;
  const shot=async name=>{
    if(process.env.SELLER_SHOTS) await page.screenshot({path:process.env.SELLER_SHOTS+'/gallery-'+name+'.png',fullPage:true});
  };
  const open=async (url,cookie)=>{
    await page?.close();
    // Keep any late review responses out of the next visitor's media checks.
    const requests=[];
    page=await browser.newPage({viewport:{width:1440,height:950},colorScheme:'dark'});
    page.setDefaultTimeout(8000);
    if(cookie) {
      const [name,...value]=cookie.split('=');
      await page.context().addCookies([{name,value:value.join('='),url:base}]);
    }
    page.on('pageerror',e=>errors.push(e.message));
    page.on('console',m=>{if(/Content Security Policy|Refused to (load|connect)/i.test(m.text())) errors.push(m.text());});
    page.on('response',r=>{
      if(r.url().includes('/v1/marketplace/')) {
        requests.push(new URL(r.url()));
        if(r.status()>=400) errors.push([r.url(),r.status()]);
      }
    });
    await page.goto(url);
    return requests;
  };
  const button=name=>page.getByRole('button',{name,exact:true});
  const click=name=>button(name).click();
  const fit=async (width,height=880)=>{
    await page.setViewportSize({width,height});
    assert.ok(await page.evaluate(()=>[document.documentElement,...document.querySelectorAll('dialog[open]')].every(el=>el.scrollWidth<=el.clientWidth+1)),'Overflow at '+width);
  };
  const loadImage=async selector=>{
    await page.waitForFunction(selector=>document.querySelector(selector)?.naturalWidth>0,selector);
  };
  const mediaInput=()=>page.getByLabel('Gallery files');
  const fixture=async (mimeType,color,name)=>{
    const data=await page.evaluate(({mimeType,color})=>{
      const canvas=document.createElement('canvas');
      canvas.width=960; canvas.height=540;
      const ctx=canvas.getContext('2d');
      const g=ctx.createLinearGradient(0,0,960,540);
      g.addColorStop(0,'#12141a');g.addColorStop(1,color);
      ctx.fillStyle=g;ctx.fillRect(0,0,960,540);
      ctx.fillStyle='#ffffff';ctx.font='bold 44px Arial';ctx.textAlign='center';
      ctx.fillText('Gallery test',480,285);
      return canvas.toDataURL(mimeType).split(',')[1];
    },{mimeType,color});
    return {name,mimeType,buffer:Buffer.from(data,'base64')};
  };
  try {
    const sellerRequests=await open(studio,seller);
    await click('New set');
    await click('Add Alerts');
    await page.getByLabel('HTML source').fill('<main style="color:white">Review test</main>');
    await page.getByLabel('Set name').fill('Gallery Check');
    await page.getByLabel('Public designer name').fill('Test Studio');
    await page.getByLabel('Description').fill('Local listing for the media flow test.');
    await mediaInput().setInputFiles({name:'not-a-photo.png',mimeType:'image/png',buffer:Buffer.from('invalid')});
    await page.getByText(/Choose a readable JPG/).waitFor();
    const png=await fixture('image/png','#37418d','one.png');
    const jpg=await fixture('image/jpeg','#683d86','two.jpg');
    const webp=await fixture('image/webp','#25695e','three.webp');
    const demo={name:'demo.webm',mimeType:'video/webm',buffer:webm};
    const files=[png,jpg,webp,demo];
    if (process.env.GALLERY_MP4) files.push({name:'also.mp4',mimeType:'video/mp4',buffer:readFileSync(process.env.GALLERY_MP4)});
    const n=files.length;
    await mediaInput().setInputFiles(files);
    await button('Image 1 of '+n+' · Cover').waitFor();
    await page.getByLabel('Caption').fill('Initial wide shot');
    await click('Image 3 of '+n);
    await page.getByLabel('Caption').fill('The new cover');
    await click('Make cover');
    await click('Move later');
    await click('Move earlier');
    assert.equal(await page.getByLabel('Caption').inputValue(),'The new cover');
    await click('Image 3 of '+n);
    await click('Remove gallery item');
    const cover='Image 1 of '+(n-1)+' · Cover';
    const video='Video 3 of '+(n-1);
    await click(cover);
    await loadImage('.gallery-frame img');
    assert.equal(sellerRequests.filter(r=>r.pathname.endsWith('upload')).length,0);
    await page.evaluate(()=>window.scrollTo(0,0));
    await shot('editor');
    for(const w of [320,390,768,940,1440]) {
      await fit(w);
      if(w===390) await shot('edit-mobile');
    }
    await click('Save draft');
    await button('Edit set').waitFor();
    assert.equal(sellerRequests.filter(r=>r.pathname.endsWith('upload')).length,n-1);
    await loadImage('.listing-cover img');
    await click('Edit set');
    await loadImage('.gallery-frame img');
    assert.equal(await page.getByLabel('Caption').inputValue(),'The new cover');
    await page.getByLabel(/I have the rights/).check();
    await click('Submit for review');
    await button('View submission').waitFor();
    assert.equal(sellerRequests.filter(r=>r.pathname.endsWith('upload')).length,n-1);
    await open(studio,reviewer);
    await click('Review');
    await click('Review set');
    await loadImage('.gallery-frame img');
    assert.equal(await mediaInput().count(),0);
    await click(video);
    await page.locator('.gallery-frame video').waitFor();
    assert.equal(await page.locator('iframe').count(),0);
    await page.getByLabel(/I inspected the source/).check();
    await click('Approve set');
    await page.getByText('Set approved.').waitFor();

    const publicRequests=await open(base+'/marketplace');
    await loadImage('.listing-cover img');
    assert.equal(await page.locator('video,iframe').count(),0);
    const covers=publicRequests.filter(r=>r.pathname.endsWith('media'));
    assert.ok(covers.length>0);
    assert.ok(covers.every(r=>r.searchParams.get('preview')==='1' && !r.searchParams.has('studio')));
    await shot('browse');
    for(const w of [320,390,480,768,1440]) await fit(w);
    await click('Preview Gallery Check');
    await loadImage('dialog .gallery-frame img');
    assert.equal(await page.locator('iframe').count(),0);
    await page.getByText('The new cover',{exact:true}).waitFor();
    await shot('detail');
    await click('Enlarge image');
    await click('Actual image size');
    assert.equal(await button('Actual image size').getAttribute('aria-pressed'),'true');
    await page.keyboard.press('Escape');
    await button('Close image').waitFor({state:'hidden'});
    assert.ok(await button('Interactive preview').isVisible());
    for(const w of [320,390,768,810,1440]) {
      await fit(w);
      if(w===390) await shot('detail-mobile');
    }
    await button(cover).press('ArrowRight');
    await page.getByText('Initial wide shot').waitFor();
    const videos=[video];
    if(process.env.GALLERY_MP4) videos.push('Video 4 of '+(n-1));
    for(const name of videos) {
      await click(name);
      const player=page.locator('dialog video');
      assert.ok(await player.evaluate(v=>v.paused && v.controls && !v.autoplay && v.playsInline));
      await player.evaluate(async v=>{v.muted=true;await v.play();});
      await page.waitForFunction(()=>document.querySelector('dialog video')?.currentTime>0);
      await player.evaluate(v=>v.pause());
    }
    await click('Interactive preview');
    assert.equal(await page.locator('video').count(),0);
    await page.frameLocator('dialog iframe').getByText('Review test').waitFor();
    await click('Gallery');
    await page.locator('dialog video').waitFor();
    await click(cover);
    await loadImage('dialog .gallery-frame img');
    await click('Close preview');
    assert.deepEqual(errors,[]);
    console.log('Browser gallery passed. Local files, seller save, review, catalog, playback, keyboard, responsive sizes and live widget confirmed.');
  } catch(error) {
    await shot('failure');
    console.error((await page?.locator('body').innerText())?.slice(-800),errors);
    throw error;
  } finally {
    await browser.close();
  }
}
