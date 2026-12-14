// First-party designs. Each install is an editable, self-contained widget.
// The gallery, editor and browser source execute the same HTML/CSS/JS.
import type { Code, Field } from './model';
import { creatorDesign } from './creatorDesign';
import type { Product } from './marketClient';

export const collections = [
  { id:'prism', name:'Prism', colors:['#91caff','#b2a0ff','#86f4dc'], description:'Polished glass, luminous edges and a slow orbital entrance.' },
  { id:'apex', name:'Apex', colors:['#d1ff49','#ff885c','#72e8ff'], description:'A racing stripe, tight type and a quick cut into the action.' },
  { id:'bloom', name:'Bloom', colors:['#ff96b1','#ffb575','#afa1ff'], description:'Soft paper, ink lettering and a flower that opens as you stream.' },
];
export type Collection = typeof collections[number] & {creator?:Product & {sellerId:string;revision:number}};
export const parts = [
  { id:'alert', name:'Alerts', description:'Animated alerts for follows, subs, gifts, cheers, raids, tips, charity and hype trains.' },
  { id:'screen', name:'Stream screen', description:'A full-screen intro or intermission. Edit the headline and subtitle, or set a countdown in Design.' },
  { id:'chat', name:'Chat', description:'A transparent chat stack for Kick, Twitch and YouTube. Choose how many messages stay visible.' },
  { id:'latest', name:'Latest supporter', description:'A live label for your latest follower, subscriber, tipper or raider.' },
] as const;
export type Part = typeof parts[number];
export const installId = (set:Collection,part:Part) =>
  set.id+(set.creator?'-v'+set.creator.revision:'')+'-'+part.id;
export const latestEvents = { follow:'Latest follower', subscriber:'Latest sub', tip:'Latest tip', raid:'Latest raid' };

// The same art direction is used for the gallery backdrops and scene art.
export const artwork: Record<string,string> = {
  prism: 'radial-gradient(ellipse 104% 140% at 87% 132%,#060a2d 33%,#2037c3 46%,#648fff 50%,#accfff 51%,#3554ed 52%,transparent 66%),radial-gradient(ellipse 64% 133% at 27% -44%,#0a113f 42%,#293fc6 67%,#7097ff 70%,#2c47eb 72%,transparent 82%),linear-gradient(118deg,#172072,#050929 55%,#2233b6)',
  apex: 'repeating-linear-gradient(114deg,transparent 0 6%,#ffffff0a 6% 6.18%),linear-gradient(114deg,#12180c 0 28%,#3c4a21 28% 30%,#c5fc34 30% 34%,#10150d 34% 36%,#242922 36% 69%,#cfef57 69% 81%,#202319 81% 85%,#98bb36 85%)',
  bloom: 'radial-gradient(ellipse 40% 68% at 0 84%,#ffad86 68%,transparent 69%),radial-gradient(ellipse 33% 83% at 85% 105%,#ff7192 64%,transparent 65%),radial-gradient(ellipse 46% 75% at 103% 19%,#ffe3a8 64%,transparent 65%),radial-gradient(ellipse 44% 90% at 40% -30%,#ffc6b2 65%,transparent 66%),#e699ae',
};

const frame = `
* { box-sizing:border-box }
#widget { padding:5vmin; display:flex; align-items:center; justify-content:center; font:500 5vmin/1.12 Arial,sans-serif }
#widget[data-at=left] { align-items:flex-end; justify-content:flex-start }
#widget[data-at=right] { align-items:flex-end; justify-content:flex-end }
#widget[data-at=top] { align-items:flex-start; justify-content:flex-start }
main { transform:scale(var(--size)); max-width:60vw }
[data-at=left] main { transform-origin:left bottom }
[data-at=right] main { transform-origin:right bottom }
[data-at=top] main { transform-origin:left top }
article { display:flex; width:max-content; max-width:100%; gap:.65em; padding:.65em 1.05em .68em .75em; align-items:center; position:relative; isolation:isolate }
article>div { min-width:0; max-width:12em }
strong { display:block; font-size:1.52em; letter-spacing:-.055em; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
small { display:block; text-transform:uppercase; letter-spacing:.14em; font-size:.44em; font-weight:750; margin:.25em 0; color:var(--accent) }
p { font-size:.62em; overflow-wrap:anywhere; line-height:1.24; margin:.14em 0 0; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden }
p:empty,[hidden]{display:none!important}
i { position:relative; flex:none; width:2.5em; height:2.5em; display:grid; place-items:center; color:var(--accent) }
i b { position:absolute; display:block }
main.latest { font-size:.76em }
.latest article { border-radius:.2em; padding:.5em .95em; border-bottom:.1em solid var(--accent) }
.latest i { font-size:.53em }
.latest article>div { display:flex; align-items:center; gap:.8em; max-width:18em }
.latest strong { font-size:1.15em }
.latest small { max-width:7em; flex:none; line-height:1.25 }
main.chat { font-size:.76em; display:flex; flex-direction:column; gap:.28em; width:16em; max-height:72vh; overflow:clip; padding:.24em }
.chat article { padding:.46em .85em; flex:none; gap:.45em; max-width:100%; box-shadow:none }
.chat i { font-size:.38em }
.chat p { font:500 .82em/1.23 Arial,sans-serif; margin:0 }
.chat b.name { color:var(--accent); margin-right:.38em; overflow-wrap:anywhere }
#widget[data-at=right] .chat { align-items:flex-end }
#widget[data-at=center] .chat { align-items:center }
`;

const looks: Record<string,string> = {
  prism: `
article { border-radius:1.8em; padding-right:1.45em; color:white;
  background:linear-gradient(162deg,#283254ed,#090d21f5 58%,#192146f5);
  box-shadow:inset 0 0 0 2px #d4eeff62,inset 0 4px 14px #b1caff4a,0 .28em .75em #030b2a4d }
article:before { content:''; position:absolute; inset:1px; border-radius:inherit; background:linear-gradient(118deg,transparent 45%,#fff1 48%,transparent 62%); z-index:-1 }
i { transform:rotate(-32deg) }
i b { width:100%; height:58%; border-radius:100%; transform:translateY(calc(var(--n) * 13%)); border:.055em solid;
  box-shadow:inset 0 .048em .085em white,0 0 .18em #779dff88; background:linear-gradient(166deg,#fdfdff77,transparent 45%,currentColor) }
i b:nth-child(n+6) {display:none}
.chat article { border-radius:.75em }
@media(prefers-reduced-motion:no-preference) { i {animation:orbit .95s cubic-bezier(.18,.78,.2,1)} }
@keyframes orbit {from{transform:rotate(-155deg) scale(.4)}}
`,
  apex: `
article { color:white; background:#121416; padding:.6em 1.7em .64em 1.2em; clip-path:polygon(.68em 0,100% 0,calc(100% - .68em) 100%,0 100%) }
article:before { content:''; position:absolute; z-index:-1; inset:0 .25em 0 auto; width:.46em; transform:skewX(-11deg); background:var(--accent) }
strong { font-family:Impact,'Arial Black',Arial,sans-serif; font-weight:900; font-style:italic; padding-right:.14em; text-transform:uppercase }
small { font:700 .48em monospace; letter-spacing:.055em }
i { transform:skew(-14deg); width:2.1em; background:repeating-linear-gradient(90deg,currentColor 0 25%,transparent 25% 37%); clip-path:polygon(0 55%,100% 5%,100% 80%,0 80%) }
.chat article { padding-inline:1.15em 1.6em }
`,
  bloom: `
article { background:#fff7e7; color:#422439; border-radius:.55em; box-shadow:0 .12em var(--accent),0 .15em .5em #501a322e }
strong { font-family:Georgia,serif; font-weight:600; letter-spacing:-.05em }
small,.chat b.name { color:color-mix(in srgb,var(--accent) 38%,#321329) }
i b { background:currentColor; width:35%; height:52%; border-radius:90%; transform:rotate(calc(var(--n) * 45deg)) translateY(-47%) }
i:after { content:''; position:absolute; inset:32%; background:#49233a; border-radius:50% }
.chat article { border-radius:.45em .45em .45em 0; margin-bottom:.09em }
@media(prefers-reduced-motion:no-preference) { i { animation:unfold .7s cubic-bezier(.14,.87,.29,1.35) } }
@keyframes unfold { from {transform:scale(.25) rotate(-70deg)} }
`,
};

const icon = '<i>' + Array.from({length:8}, (_,i) => '<b style="--n:' + (i-2) + '"></b>').join('') + '</i>';
const common = `
const root = document.getElementById('widget');
const main = root.querySelector('main');
const reduce = matchMedia('(prefers-reduced-motion:reduce)').matches;
function style(f) {
  root.dataset.motion = f.motion ? 'on' : 'off';
  root.dataset.at = f.anchor;
  root.style.setProperty('--size', f.size / 100);
  root.style.setProperty('--accent', f.accent);
}
style(Moomu.fields);
Moomu.on('fields',style);
const who = e => e.actor?.displayName || e.actor?.login || 'Anonymous';
function enter(el) {
  if (reduce || !Moomu.fields.motion) return;
  el.animate([{opacity:0,transform:'FROM'},{opacity:1,transform:'none'}],
    {duration:SPEED,easing:'cubic-bezier(.15,.85,.23,1)'});
}
`;
const alertJs = `
let finish;
function stop() {
  clearTimeout(finish);
  main.hidden = true;
  main.querySelector('article').getAnimations().forEach(a => a.cancel());
}
Moomu.on('stop',stop);
Moomu.on('alert',({id,view}) => {
  stop();
  const card = main.querySelector('article');
  card.querySelector('small').textContent = view.label;
  card.querySelector('strong').textContent = view.name;
  card.querySelector('p').textContent = [view.detail, Moomu.fields.message && view.message].filter(Boolean).join(' · ');
  main.hidden = false;
  enter(card);
  const duration = view.durationMs || 5000;
  if (!reduce && Moomu.fields.motion) card.animate([{opacity:1},{opacity:0,translate:'0 .22em'}],
    {delay:Math.max(0,duration-260),duration:260,fill:'forwards'});
  finish = setTimeout(() => { stop(); Moomu.done(id); },duration);
});
`;
const chatJs = `
let lines = [];
function render(animate) {
  main.replaceChildren();
  for (const e of lines.slice(-Moomu.fields.rows)) {
    const row = document.querySelector('template').content.firstElementChild.cloneNode(true);
    row.querySelector('.name').textContent = who(e);
    row.querySelector('p').append(document.createTextNode(e.message || ''));
    main.append(row);
  }
  while (main.scrollHeight > main.clientHeight && main.childElementCount > 1) main.firstElementChild.remove();
  if (animate && main.lastElementChild) enter(main.lastElementChild);
}
function load(data) { lines = (data.chat || []).slice(-6).sort((a,b)=>a.seq-b.seq); render(false); }
load(Moomu.data || {});
Moomu.on('data',load);
Moomu.on('fields',()=>render(false));
Moomu.on('chat', e => {
  lines = [...lines.filter(l => l.seq !== e.seq),e].slice(-6);
  render(true);
});
`;
const latestJs = `
let recent = [];
function render() {
  const kind = Moomu.fields.track;
  const e = recent.find(x=>x.kind === kind);
  main.hidden = !e;
  if (!e) return;
  main.querySelector('small').textContent = LABELS[kind];
  main.querySelector('strong').textContent = who(e);
  enter(main.querySelector('article'));
}
function load(data) { recent = data.latest || []; render(); }
load(Moomu.data || {});
Moomu.on('data',load);
Moomu.on('fields',render);
Moomu.on('event',e=>{
  if (!(e.kind in LABELS)) return;
  recent = [e,...recent.filter(x=>x.kind !== e.kind)];
  if (e.kind === Moomu.fields.track) render();
});
`;

export function makeDesign(set: Collection, part: Part, color: string): Code {
  if (set.creator) {
    const source = set.creator.sources?.[part.id];
    if (source) {
      const {html,css,js,fields} = source;
      return {html,css,js,fields,values:{},name:set.name+' '+part.name,
        marketSource:true,marketId:installId(set,part),alerts:part.id==='alert'};
    }
    if (set.creator.codedParts?.includes(part.id)) throw Error('Open the listing to load this piece.');
    return creatorDesign({...set.creator.creative,accent:color},part,set.name+' '+part.name,installId(set,part));
  }
  const alert = part.id === 'alert', chat = part.id === 'chat';
  const fields: Record<string,Field> = {
    accent:{ type:'colorpicker', label:'Accent', value:set.colors[0] },
    anchor:{ type:'dropdown', label:'Position', value:alert ? 'center' : 'left',
      options:{center:'Center',left:'Bottom left',right:'Bottom right',top:'Top left'} },
    size:{ type:'slider', label:'Scale (%)', min:50, max:130, step:5, value:100 },
    motion:{type:'checkbox', label:'Animate entrance',value:true},
  };
  if (part.id==='screen') {
    return {
      name:set.name+' Stream screen', marketId:set.id+'-screen', alerts:false, values:{accent:color},
      fields:JSON.stringify({
        title:{type:'text',label:'Headline',value:'Starting soon'},
        subtitle:{type:'text',label:'Subtitle',value:'Welcome to the stream'},
        minutes:{type:'slider',label:'Countdown minutes (0 to hide)',min:0,max:60,step:1,value:0},
        accent:fields.accent, motion:fields.motion,
      },null,2),
      html:'<main><article>'+icon+'<div><small></small><strong></strong><time></time></div></article></main>',
      css:frame+looks[set.id]+`
#widget { overflow:hidden; isolation:isolate; text-align:center }
#widget:before { content:''; position:absolute; inset:-3%; z-index:-1; background:${artwork[set.id]} }
main { width:100%; max-width:none; transform:none }
article { margin:auto; width:100%; max-width:100%; flex-direction:column; gap:.6em; padding:0; background:none; box-shadow:none; clip-path:none }
article:before { display:none }
article>div { max-width:98%; width:100% }
strong { font-size:clamp(4vw,8vw,15vmin); white-space:normal; overflow-wrap:anywhere; line-height:1 }
small { font:600 .5em/1.4 Arial,sans-serif; margin:0 0 .9em; letter-spacing:.26em }
i { font-size:1.1em }
time { display:block; font-variant-numeric:tabular-nums; font-size:.94em; margin-top:.65em; letter-spacing:-.04em }
time:empty { display:none }
${set.id==='apex' ? '#widget:before { filter:brightness(.26) } strong {font-size:10vw; letter-spacing:-.025em} i{width:3em}' :
  set.id==='prism' ? '#widget:before { filter:brightness(.68) } strong {font-weight:600; letter-spacing:-.072em}' :
  '#widget:before { filter:brightness(1.1) } strong {font-style:italic} i b {box-shadow:0 0 0 .055em #fff8e5}'}
[data-motion=off] i { animation:none }
@media(prefers-reduced-motion:no-preference) {
  [data-motion=on]:before { animation:drift 14s ease-in-out infinite alternate }
  [data-motion=on] i { animation:float 4s ease-in-out infinite alternate }
}
@keyframes drift { to { transform:translate(2%,1%) scale(1.09) } }
@keyframes float { from {translate:0 -.08em} to {translate:0 .08em} }
`,
      js:`
const root = document.getElementById('widget');
const timer = root.querySelector('time');
let until, minutes;
function tick() {
  const left = Math.max(0,Math.ceil((until-Date.now())/1000));
  timer.textContent = left ? String(Math.floor(left/60)).padStart(2,'0')+':'+String(left%60).padStart(2,'0') : '';
}
function render(f) {
  root.dataset.motion = f.motion ? 'on' : 'off';
  root.style.setProperty('--accent',f.accent);
  root.querySelector('strong').textContent = f.title;
  root.querySelector('small').textContent = f.subtitle;
  if (minutes !== f.minutes) { minutes=f.minutes; until=Date.now()+minutes*60000; }
  tick();
}
render(Moomu.fields);
Moomu.on('fields',render);
setInterval(tick,1000);
`,
    };
  }
  if (alert) fields.message = {type:'checkbox', label:'Include message', value:true};
  else if (chat) fields.rows = {type:'slider',label:'Messages to keep',min:1,max:6,value:4,step:1};
  else fields.track = {type:'dropdown',label:'Show',value:'follow',options:latestEvents};
  const from = {prism:'translateY(.55em) scale(.91)',apex:'translateX(-1.6em) skew(-8deg)',bloom:'rotate(-4deg) translateY(.5em)'}[set.id]!;
  return {
    name:set.name + ' ' + part.name, marketId:set.id+'-'+part.id, alerts:alert, values:{accent:color}, fields:JSON.stringify(fields,null,2),
    html:chat ? '<main class="chat"></main><template><article>'+icon+'<p><b class="name"></b></p></article></template>'
      : '<main hidden class="'+part.id+'"><article>'+icon+'<div><small></small><strong></strong><p></p></div></article></main>',
    css:frame + looks[set.id] + '\n[data-motion=off] i {animation:none}',
    js:common.replace('FROM',from).replace('SPEED',set.id === 'apex' ? '280' : '500') +
      (alert ? alertJs : chat ? chatJs : 'const LABELS = '+ JSON.stringify(latestEvents) + ';\n' + latestJs),
  };
}
