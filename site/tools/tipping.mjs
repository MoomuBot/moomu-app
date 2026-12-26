// After npm run build:site. No network calls, Stripe credentials or real accounts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const origin='https://moomu.test';
const endpoint='/v1/public/maplestream/tip';
const id='tip_test_'+createHash('sha256').update('ctoken_fixture').digest('hex').slice(0,24);
const liveId=id.replace('test_','');
const checkout=origin+'/tip/maplestream';
const browser=await chromium.launch({channel:process.env.BROWSER_CHANNEL});
const page=await browser.newPage({colorScheme:'dark',locale:'en-US',viewport:{width:1280,height:950}});
page.setDefaultTimeout(5000);
const errors=[], orders=[];
const fixture=answer(endpoint);
const currencies=[
  ...fixture.currencies.map(c=>c.code==='EUR'?{...c,countries:['DE','FR']}:c),
  {code:'IDR',countries:['ID'],decimals:0,minorFactor:100,min:20000,max:999999,suggested:[30000,50000,100000]},
];
const excludedPaymentMethodTypes=['customer_balance','klarna'];
let open=true, state='paid', delayed=false, challenge=false, broken=true, progress={};
page.on('pageerror',e=>errors.push(e.message));
await page.route('**/*',async route=>{
  const req=route.request(), {pathname,origin:host}=new URL(req.url());
  if(host==='https://js.stripe.com'){
    if(broken) return route.abort();
    return route.fulfill({contentType:'application/javascript', body:`
      window.Stripe=(key,{stripeAccount})=>({
        elements:options=>{
          window.mock={key,stripeAccount,...options};
          const events={};
          window.chooseMethod=type=>events.change({value:{type}});
          return {create:(type,config)=>({
            on:(name,cb)=>{events[name]=cb},
            mount:node=>{window.element={type,...config};node.textContent='Payment fields';events.ready()},
            destroy:()=>{},
          }), submit:async()=>({})};
        },
        createConfirmationToken:async()=>({confirmationToken:{id:'ctoken_fixture'}}),
        handleNextAction:async({clientSecret})=>{window.handled={clientSecret,url:location.href};return {}},
      });
    `});
  }
  if(host!==origin) return route.abort();
  if(pathname===endpoint && req.method()==='POST'){
    orders.push(req.postDataJSON());
    return route.fulfill({json:{status:challenge?'requires_action':'processing',clientSecret:'unused',id}});
  }
  if(pathname===endpoint) return route.fulfill({json:{...fixture,open,supportEmail:'creator@example.com',
    currencies,excludedPaymentMethodTypes,delayedPaymentMethodTypes:['sepa_debit']}});
  if(pathname===endpoint+'/'+id || pathname===endpoint+'/'+liveId) return route.fulfill({json:{status:state,delayed,...progress,amount:10,currency:'EUR',submittedAt:Date.now()-1000,testMode:pathname.endsWith(id)}});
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
const search=page.getByRole('searchbox',{name:'Find currency'});
const amount=page.getByLabel('Tip amount');
const paymentOptions=async(currency,minor)=>{
  await page.getByText('Payment fields').waitFor();
  const {mock,element}=await page.evaluate(()=>({mock:window.mock,element:window.element}));
  assert.equal(mock.key,'pk_test_mock');
  assert.equal(mock.stripeAccount,'acct_demo');
  assert.equal(mock.mode,'payment');
  assert.equal(mock.currency,currency);
  assert.equal(mock.amount,minor);
  assert.equal(mock.paymentMethodTypes,undefined);
  assert.deepEqual(mock.excludedPaymentMethodTypes,excludedPaymentMethodTypes);
  assert.equal(element.type,'payment');
  assert.equal(element.defaultValues.billingDetails.email,'tipper+tag@example.com');
  await overflow();
};
try {
  await page.goto(checkout+'?tip=invalid&redirect_status=succeeded&payment_intent_client_secret=strip-me');
  await button('Continue to payment').waitFor();
  assert.equal(page.url(),checkout);
  await shot('checkout');
  for(const width of [900,390,320]){
    await page.setViewportSize({width,height:850});
    await overflow();
    if(width===390)await shot('checkout-mobile');
    await button('Currency, USD').click();
    await search.waitFor();
    assert.ok(await page.getByRole('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().right<=innerWidth));
    await search.press('Escape');
    await search.waitFor({state:'hidden'});
  }
  await page.getByLabel('Display name').fill('Maple Fan');
  await button('Currency, USD').click();
  await search.fill('zzzyyy');
  await page.getByText(/No currencies found/).waitFor();
  await search.fill('Germany');
  await search.press('Enter');
  await button('Currency, EUR').waitFor();
  await amount.fill('1.001');
  await button('Continue to payment').click();
  await page.getByRole('alert').waitFor();
  await amount.fill('10');
  await page.getByLabel('Receipt email',{exact:false}).fill('tipper+tag@example.com');
  await button('Continue to payment').click();
  await button('Reload payment form').waitFor();
  broken=false;
  await button('Reload payment form').click();
  await paymentOptions('eur',1000);
  await button('Edit tip').click();
  assert.equal(await amount.inputValue(),'10');
  await button('Currency, EUR').click();
  await search.fill('rupiah');
  await page.getByRole('button',{name:/^IDR/}).click();
  await button('Currency, IDR').waitFor();
  assert.equal(await amount.inputValue(),'50000');
  await amount.fill('50000.01');
  await button('Continue to payment').click();
  await page.getByRole('alert').filter({hasText:'whole numbers'}).waitFor();
  await amount.fill('50000');
  await button('Continue to payment').click();
  await paymentOptions('idr',5000000);
  await button('Edit tip').click();
  await button('Currency, IDR').click();
  await search.fill('eur');
  await search.press('Enter');
  await button('Currency, EUR').waitFor();
  await amount.fill('10');
  await button('Continue to payment').click();
  await paymentOptions('eur',1000);
  const delayNote=page.getByText(/several business days/);
  await page.evaluate(()=>window.chooseMethod('sepa_debit'));
  await delayNote.waitFor();
  await overflow();
  await page.evaluate(()=>window.chooseMethod('ideal'));
  await delayNote.waitFor({state:'hidden'});
  assert.ok(await button('Send test tip').isDisabled());
  await page.locator('form').evaluate(form => form.requestSubmit());
  assert.equal(orders.length,0);
  await page.getByRole('checkbox').check();
  challenge=true;
  await page.locator('form').evaluate(form=>{form.requestSubmit();form.requestSubmit()});
  await page.getByText('Payment confirmed',{exact:true}).waitFor();
  assert.equal(orders.length,1);
  assert.equal(orders[0].email,'tipper+tag@example.com');
  assert.equal(orders[0].testMode,true);
  assert.equal(orders[0].account,'acct_demo');
  assert.equal(orders[0].currency,'EUR');
  assert.equal(orders[0].amount,10);
  assert.deepEqual(await page.evaluate(()=>window.handled),{clientSecret:'unused',url:checkout+'?tip='+id});
  assert.equal(page.url(),checkout+'?tip='+id);
  open=false;
  for(const [status,title,slow=false,extra={}] of [['refunded','Tip refunded'],['refund_pending','Refund pending'],
    ['pending','Confirming payment'],['pending','Waiting for confirmation',true],
    ['pending','Payment needs approval',false,{actionRequired:true}],
    ['pending','Payment processing',false,{processing:true}],['failed','Payment unsuccessful']]){
    state=status;
    progress=extra;
    delayed=slow;
    await page.goto(checkout+'?tip='+id+'&payment_intent_client_secret=strip-me&redirect_status=succeeded');
    await page.getByText(title,{exact:true}).waitFor();
    if(slow) await delayNote.waitFor();
    assert.equal(page.url(),checkout+'?tip='+id);
    await overflow();
  }
  state='pending';
  await page.goto(checkout+'?tip='+liveId);
  await page.getByText('Confirming payment',{exact:true}).waitFor();
  await page.getByText('Updates automatically').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/test mode|test payment|check again/i);
  state='paid';
  await page.getByText('Payment confirmed',{exact:true}).waitFor();
  await page.getByText('Updates automatically').waitFor({state:'detached'});
  await shot('receipt-paid');
  await overflow();
  await page.goto(checkout);
  await page.getByText(/isn’t accepting tips/).waitFor();
  assert.equal(orders.length,1);
  assert.deepEqual(errors,[]);
  console.log('Currency search, whole rupiah, local payment methods, consent, Stripe retry, duplicate submit, bank challenge, delayed receipts and paused tipping passed');
} finally {await browser.close();}
