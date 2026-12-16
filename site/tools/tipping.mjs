// After npm run build:site. No network calls, Stripe credentials or real accounts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const origin='https://moomu.test';
const endpoint='/v1/public/maplestream/tip';
const id='tip_test_'+createHash('sha256').update('ctoken_fixture').digest('hex').slice(0,24);
const checkout=origin+'/tip/maplestream';
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL});
const page=await browser.newPage({colorScheme:'dark',viewport:{width:1280,height:950}});
page.setDefaultTimeout(5000);
const errors=[], orders=[];
let open=true, state='paid', challenge=false, broken=true;
page.on('pageerror',e=>errors.push(e.message));
await page.route('**/*',async route=>{
  const req=route.request(), {pathname,origin:host}=new URL(req.url());
  if(host==='https://js.stripe.com'){
    if(broken) return route.abort();
    return route.fulfill({contentType:'application/javascript', body:`
      window.Stripe=(key,{stripeAccount})=>({
        elements:({currency,amount,paymentMethodTypes})=>{
          window.mock={key,stripeAccount,currency,amount,paymentMethodTypes};
          const events={};
          return {create:()=>({
            on:(name,cb)=>{events[name]=cb},
            mount:node=>{node.textContent='Payment fields';events.ready()},
            destroy:()=>{},
          }), submit:async()=>({})};
        },
        createConfirmationToken:async()=>({confirmationToken:{id:'ctoken_fixture'}}),
        handleNextAction:async()=>{window.handled=true;return {}},
      });
    `});
  }
  if(host!==origin) return route.abort();
  if(pathname===endpoint && req.method()==='POST'){
    orders.push(req.postDataJSON());
    return route.fulfill({json:{status:challenge?'requires_action':'processing',clientSecret:'unused',id}});
  }
  if(pathname===endpoint) return route.fulfill({json:{...answer(pathname),open,supportEmail:'creator@example.com'}});
  if(pathname===endpoint+'/'+id) return route.fulfill({json:{status:state,amount:10,currency:'EUR',testMode:true}});
  if(pathname.startsWith('/v1/'))return route.fulfill({json:answer(pathname)??[]});
  for(const dir of ['site/dist','workers/edge/static']){
    const path=dir+(req.isNavigationRequest()?'/index.html':pathname);
    if(existsSync(path)&&statSync(path).isFile())return route.fulfill({path});
  }
  return route.abort();
});
const shot=async(name)=>{ if(process.env.SHOTS)await page.screenshot({path:'target/'+name+'.png',fullPage:true}); };
const overflow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
const button=name=>page.getByRole('button',{name,exact:true});
try {
  await page.goto(checkout);
  await button('Continue to payment').waitFor();
  await shot('checkout');
  for(const width of [320,390,900]){
    await page.setViewportSize({width,height:850});
    await overflow();
    if(width===390)await shot('checkout-mobile');
  }
  await page.getByLabel('Display name').fill('Maple Fan');
  await page.getByLabel('Currency').selectOption('EUR');
  await page.getByLabel('Tip amount').fill('1.001');
  await button('Continue to payment').click();
  await page.getByRole('alert').waitFor();
  await page.getByLabel('Tip amount').fill('10');
  await page.getByLabel('Receipt email',{exact:false}).fill('tipper+tag@example.com');
  await button('Continue to payment').click();
  await button('Reload payment form').waitFor();
  broken=false;
  await button('Reload payment form').click();
  await page.getByText('Payment fields').waitFor();
  await button('Edit tip').click();
  assert.equal(await page.getByLabel('Tip amount').inputValue(),'10');
  await button('Continue to payment').click();
  await page.getByText('Payment fields').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.mock),{key:'pk_test_mock',stripeAccount:'acct_demo',currency:'eur',amount:1000,paymentMethodTypes:['card']});
  await button('Send test tip').click();
  assert.equal(orders.length,0);
  await page.getByRole('checkbox').check();
  challenge=true;
  await page.locator('form').evaluate(form=>{form.requestSubmit();form.requestSubmit()});
  await page.getByText('Thank you',{exact:true}).waitFor();
  assert.equal(orders.length,1);
  assert.equal(orders[0].email,'tipper+tag@example.com');
  assert.equal(orders[0].testMode,true);
  assert.equal(orders[0].account,'acct_demo');
  assert.equal(await page.evaluate(()=>window.handled),true);
  assert.equal(page.url(),checkout+'?tip='+id);
  open=false;
  for(const [status,title] of [['refunded','Tip refunded'],['refund_pending','Refund pending'],['pending','Confirming payment'],['failed','Payment unsuccessful']]){
    state=status;
    await page.goto(checkout+'?tip='+id+'&payment_intent_client_secret=strip-me');
    await page.getByText(title,{exact:true}).waitFor();
    assert.equal(page.url(),checkout+'?tip='+id);
    await overflow();
  }
  await page.goto(checkout);
  await page.getByText(/isn’t accepting tips/).waitFor();
  assert.equal(orders.length,1);
  assert.deepEqual(errors,[]);
  console.log('Checkout, consent, Stripe retry, duplicate submit, bank challenge, receipt recovery and paused tipping passed');
} finally {await browser.close();}
