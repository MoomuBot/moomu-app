// Run after npm run build:site. Check the real public shell with fixture balances.
import assert from 'node:assert/strict';
import { existsSync,statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL});
const page=await browser.newPage({colorScheme:'dark'});
const errors=[];
page.on('pageerror',e=>errors.push(e.message));
page.setDefaultTimeout(4500);
const base='https://moomu.test';
await page.route('**/*',route=>{
  const req=route.request(), {pathname,origin}=new URL(req.url());
  if(origin!==base) return route.abort();
  if(pathname.startsWith('/v1/')) return route.fulfill({json:answer(pathname)??[]});
  for(const folder of ['site/dist','workers/edge/static']){
    const path=folder+(req.isNavigationRequest()?'/index.html':pathname);
    if(existsSync(path)&&statSync(path).isFile())return route.fulfill({path});
  }
  return route.abort();
});
try {
  await page.goto(base+'/maplestream/games');
  const sound=page.getByRole('button',{name:'Game sounds'});
  await sound.waitFor();
  assert.equal(await sound.getAttribute('aria-pressed'),'true');
  await sound.click();
  await page.reload();
  await sound.waitFor();
  assert.equal(await sound.getAttribute('aria-pressed'),'false');
  await sound.click();
  for(const width of [1280,320,390,660,801,1060]){
    await page.setViewportSize({width,height:900});
    let previous;
    for(const game of ['crash','mines','plinko','slide']){
      await page.locator('[data-name='+game+']').click();
      await page.locator('.arcade-console[data-game='+game+']').waitFor();
      await page.evaluate(()=>document.fonts.ready);
      const bounds=await page.locator('.game-stage').boundingBox();
      const dims=[bounds.x,bounds.y+await page.evaluate(()=>scrollY),bounds.width,bounds.height];
      if(previous) assert.deepEqual(dims,previous,'Stage moved at '+width+' on '+game);
      previous=dims;
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      if(process.env.SHOTS && [320,390,1280].includes(width)) {
        await page.waitForTimeout(220);
        await page.locator('.arcade').screenshot({path:'target/game-'+game+'-'+width+'.png'});
      }
    }
  }
  assert.deepEqual(errors,[]);
  console.log('Default sound, persistent mute, fixed stage and four games across six screen sizes passed');
} finally { await browser.close(); }
