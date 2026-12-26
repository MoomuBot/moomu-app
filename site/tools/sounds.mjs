// Run after build:site with BROWSER_CHANNEL=msedge or a local Playwright Chromium.
// Simulate an imported widget that plays its own clip on every event.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { answer } from './fixtures.mjs';

const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL});
const base = 'https://moomu.test';
const html = readFileSync('workers/edge/overlay/index.html','utf8').replace('/*MOOMU_DEFAULTS*/null','{}');
const designs = structuredClone(answer('/v1/channels/twitch:demo/overlays'));
const [alert, overlay] = designs.filter(o => o.code);
const widgets = { type:'widgets', recent:[], chat:[], overlays: [alert,overlay] };
for (const {code} of widgets.overlays) {
  code.fields = JSON.stringify({
    clip:{type:'sound-input',label:'Chime',value:'https://moomu.test/sample.mp3'},
    clipVolume:{type:'slider',label:'Clip volume',value:60},
    scale:{type:'slider',label:'Scale',value:100},
  });
  code.js = "const a=new Audio(Moomu.fields.clip); Moomu.on('" + (code.alerts ? 'alert' : 'event') + "',()=>a.play())";
}
const errors = [], writes = [], sockets = {};
try {
  const page = await browser.newPage({reducedMotion:'reduce'});
  page.setDefaultTimeout(3500);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.clips = [];
    HTMLMediaElement.prototype.play = async function() {
      window.clips.push([this.src.split('/').pop(), this.volume, this.muted]);
    };
  });
  await page.routeWebSocket(/.*/, ws => ws.onMessage(msg => {
    const {type,role} = JSON.parse(msg);
    if (type !== 'hello') return;
    sockets[role] = obj => ws.send(JSON.stringify(obj));
    if (role === 'widget') sockets.widget(widgets);
    else sockets[role]({type:'ready',state:{paused:false,muted:false,queued:0}});
  }));
  await page.route('**/*', route => {
    const {origin,pathname:path} = new URL(route.request().url());
    if (origin !== base || path.endsWith('.mp3')) return route.abort();
    if (path === '/overlay-frame') return route.fulfill({path:'workers/edge/overlay/frame.html'});
    if (path === '/overlay/demo') return route.fulfill({contentType:'text/html',body:html});
    if (path.startsWith('/v1/')) {
      let json = answer(path);
      if (path.endsWith('/overlays')) {
        if (route.request().method() === 'POST') writes.push(route.request().postDataJSON());
        json = writes.at(-1) ?? designs;
      }
      return route.fulfill({json:json ?? {}});
    }
    return route.fulfill({path:path.startsWith('/assets/') ? 'site/dist'+path : 'site/dist/index.html'});
  });
  const frame = () => page.frames().find(f => f.url().endsWith('/overlay-frame'));
  const check = async (host, muted) => {
    await frame().waitForFunction(() => clips.length > 0);
    if (host) await page.waitForFunction(() => clips.length > 0);
    assert.deepEqual(await frame().evaluate(() => clips.splice(0)), [['sample.mp3',1,muted]]);
    assert.deepEqual(await page.evaluate(() => clips.splice(0)), host ? [host] : []);
  };
  const open = async path => {
    await page.goto(base+path);
    await page.frameLocator('iframe').locator('#widget').waitFor({state:'attached'});
  };
  await open('/app/alerts/o1lime');
  await check(null,true);
  assert.equal(await page.getByText('Chime').count(),0);
  await page.getByText('Scale',{exact:true}).waitFor();
  await page.getByRole('tab',{name:'Events'}).click();
  await page.getByText('Widget audio').click();
  await page.getByRole('button',{name:'Chime'}).getByText('Widget file').waitFor();
  await page.getByRole('switch',{name:'Listen on replay'}).click();
  await page.getByRole('button',{name:'Replay',exact:true}).click();
  await check(['chime.mp3',0.8,false],true);
  await page.getByRole('button',{name:/^Raids/}).click();
  await check(null,false);
  await open('/app/overlays/o2card');
  await page.getByRole('tab',{name:'Events'}).click();
  await page.getByRole('button',{name:/^Raid/}).click();
  assert.equal(writes.length,0);
  await page.getByLabel('Sound',{exact:true}).click();
  const saved = page.waitForResponse(r => r.url().endsWith('/overlays') && r.request().method() === 'POST');
  await page.getByRole('option',{name:'chime.mp3'}).click();
  assert.ok((await saved).ok());
  assert.deepEqual(writes.at(-1).find(o => o.id === overlay.id).sounds.map(r => [r.on,r.media]),[['follow','chime.mp3'],['raid','chime.mp3']]);
  await page.getByLabel('Sound',{exact:true}).click();
  await page.getByRole('option',{name:'Widget default'}).click();
  await page.getByRole('slider',{name:'Volume',exact:true}).waitFor({state:'hidden'});
  await page.waitForLoadState('networkidle');
  assert.deepEqual(writes.at(-1).find(o => o.id === overlay.id).sounds,overlay.sounds);
  console.log('Editor field grouping, preview mute, fallback, assignment and removal passed');
  overlay.sounds.push({on:'any',media:'default.wav',volume:0});
  await open('/overlay/demo?overlay=o2card');
  sockets.widget({type:'event',kind:'follow',seq:1});
  await check(['chime.mp3',0.8,false],true);
  sockets.widget({type:'event',kind:'raid',seq:2});
  await check(['default.wav',0,false],true);
  alert.sounds.push({on:'raid',media:'legacy.ogg',volume:0.5});
  await open('/overlay/demo');
  const play = (id,kind,sound) => sockets.overlay({type:'play',alertId:id,event:{kind,seq:id},view:{sound,volume:40}});
  play(1,'raid','channel.mp3');
  await check(['channel.mp3',0.4,false],true);
  play(2,'raid');
  await check(['legacy.ogg',0.5,false],true);
  play(3,'follow');
  await check(null,false);
  sockets.overlay({type:'state',muted:true});
  play(4,'follow');
  await check(null,true);
  assert.deepEqual(errors,[]);
  console.log('Live browser source priority, zero volume, legacy rules and mute passed');
} finally { await browser.close(); }
