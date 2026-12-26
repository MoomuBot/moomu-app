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
  console.log('Default sound, persistent mute, fixed stage and four games across six screen sizes passed');

  const state=answer('/v1/public/maplestream/games');
  // Even a stale wait in an older channel snapshot cannot lock Plinko.
  state.plinko.cooldown=3600;
  state.me.wait.plinko=3600000;
  state.me.balance=400;
  let block, fail=false;
  const moves=[];
  await page.route('**/v1/public/maplestream/games',route=>route.fulfill({json:state}));
  await page.route('**/v1/games/demo/plinko',async route=>{
    const {rows,bet,balls=1}=route.request().postDataJSON();
    moves.push(balls);
    await block;
    if(fail) return route.abort();
    assert.ok(bet*balls<=state.me.balance && bet*balls<=state.plinko.maxBet && balls<=10);
    const path=Array.from({length:rows},(_,i)=>i%2);
    const slot=rows/2, multiplier=state.plinko.payouts[rows][slot];
    const ball={game:'plinko',rows,bet,slot,path,multiplier,back:Math.floor(bet*multiplier/100)};
    const result=balls===1?ball:{game:'plinko',rows,bet:bet*balls,back:ball.back*balls,balls:Array(balls).fill(ball)};
    state.me.balance+=result.back-result.bet;
    // Only the initial public GET includes the routing key.
    const {key,...view}=state;
    return route.fulfill({json:{view,result}});
  });
  const drop=page.locator('.game-primary');
  // The animated button also renders hidden copies of its label for sizing.
  const expectDrop=name=>drop.and(page.getByRole('button',{name,exact:true})).waitFor();
  const pick=async (trigger,name)=>{
    await page.locator(trigger).click();
    await page.getByRole('option',{name,exact:true}).click();
  };
  const tap=count=>drop.evaluate((button,n)=>{for(let i=0;i<n;i++) button.click();},count);
  const ready=async()=>{
    await page.reload();
    await page.locator('[data-name=plinko]').click();
    await expectDrop('Drop ball');
  };
  const balls=page.locator('.drop-stage [data-ball]');
  await ready();
  let release;
  block=new Promise(resolve=>{release=resolve;});
  await tap(6);
  await balls.nth(5).waitFor({state:'attached'});
  await expectDrop('Drop ball');
  assert.ok(await drop.isEnabled());
  await page.waitForTimeout(250);
  assert.deepEqual(moves,[1],'Only one request before the first reply');
  await tap(38);
  assert.equal(await balls.count(),40,'Reserve all 40 stakes and reject only the unaffordable taps');
  assert.ok(await drop.isDisabled());
  release();
  await balls.first().waitFor({state:'detached'});
  assert.deepEqual(moves,[1,10,10,10,9]);
  assert.equal(state.me.balance,200);
  assert.equal(await page.locator('.drop-stage circle[fill="url(#ball-sheen)"]').count(),0);
  assert.ok(await drop.isEnabled());
  await pick('#ball-count','2');
  await drop.click();
  await page.waitForTimeout(350);
  await drop.click();
  await expectDrop('Drop 2 balls');
  assert.equal(await balls.count(),4);
  const time=()=>balls.first().evaluate(node=>node.getAnimations()[0].currentTime);
  assert.ok(await time()>250,'Later taps must not restart balls already in motion');
  await balls.first().evaluate(node=>node.getAnimations()[0].finish());
  await page.waitForFunction(()=>document.querySelectorAll('.drop-stage [data-ball]').length===3);
  assert.equal(await page.locator('.drop-stage circle[fill="url(#ball-sheen)"]').count(),3,'No marker stays behind on landing');
  assert.ok(await drop.isEnabled());
  await balls.first().waitFor({state:'detached'});
  assert.equal(await page.locator('.pocket circle').count(),0);
  assert.equal(state.me.balance,180);
  state.me.balance=40;
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:390,height:850});
  await ready();
  await pick('#repeat-count','3 drops');
  await drop.click();
  await expectDrop('Drop ball');
  await page.waitForFunction(()=>document.querySelector('.game-wallet strong').textContent.includes('25'));
  assert.equal(state.me.balance,25);
  fail=true;
  const before=moves.length;
  await tap(2);
  await page.getByRole('button',{name:'Refresh balance'}).waitFor();
  assert.equal(moves.length,before+1,'Never replay an ambiguous request or send the rest of its queue');
  assert.equal(await balls.count(),0);
  assert.deepEqual(errors,[]);
  console.log('Rapid taps, overlapping volleys, spend limits, autoplay, reduced motion and connection loss passed');
} finally { await browser.close(); }
