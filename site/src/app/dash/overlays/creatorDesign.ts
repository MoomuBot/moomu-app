import type { Part } from './catalog';
import type { Code, Field } from './model';

export interface Creative {
  layout: 'ribbon' | 'folio' | 'orbit';
  accent: string;
  ink: string;
  surface: string;
  font: 'sans' | 'serif' | 'mono';
  motion: 'rise' | 'slide' | 'fade' | 'still';
  motif: 'star' | 'wave' | 'diamond' | 'none';
}

// The listing provides settings only. Markup, styles and scripts belong to
// the renderer. The same strict palette applies in the downloaded widget.
function color(label: string, value: string, fallback: string): Field {
  const valid = typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
  return { type: 'colorpicker', label, value: valid ? value : fallback };
}

function choice(label: string, value: string, options: Record<string, string>): Field {
  const valid = typeof value === 'string' && Object.hasOwn(options, value);
  return { type: 'dropdown', label, options, value: valid ? value : Object.keys(options)[0] };
}

const tracking = { follow:'Latest follower', subscriber:'Latest sub', tip:'Latest tip', raid:'Latest raid' };

export function creatorDesign(style: Creative, part: Part, title: string, id: string): Code {
  const screen = part.id === 'screen';
  const alert = part.id === 'alert';
  const fields: Record<string, Field> = {};
  if (screen) {
    fields.title = {type:'text',label:'Headline',value:'Starting soon'};
    fields.subtitle = {type:'text',label:'Subtitle',value:'Welcome to the stream'};
    fields.minutes = {type:'slider',label:'Countdown minutes (0 to hide)',min:0,max:60,step:1,value:0};
  } else if (alert) {
    fields.message = {type:'checkbox',label:'Include message',value:true};
  } else if (part.id === 'chat') {
    fields.rows = {type:'slider',label:'Messages to keep',min:1,max:6,step:1,value:4};
  } else {
    fields.track = choice('Show','follow',tracking);
  }
  fields.layout = choice('Layout',style.layout,{ribbon:'Ribbon',folio:'Folio',orbit:'Orbit'});
  fields.font = choice('Type',style.font,{sans:'Sans serif',serif:'Serif',mono:'Monospace'});
  fields.motif = choice('Motif',style.motif,{star:'Star',wave:'Wave',diamond:'Diamond',none:'None'});
  fields.accent = color('Accent',style.accent,'#a9cbff');
  fields.ink = color('Text',style.ink,'#ffffff');
  fields.surface = color('Surface',style.surface,'#15182a');
  fields.motion = choice('Motion',style.motion,{rise:'Rise',slide:'Slide',fade:'Fade',still:'Still'});
  if (!screen) {
    fields.anchor = choice('Position',alert ? 'center' : 'left',
      {center:'Center',left:'Bottom left',right:'Bottom right',top:'Top left'});
    fields.size = {type:'slider',label:'Scale (%)',min:50,max:130,step:5,value:100};
  }
  const view = pieces[part.id];
  return {
    name: title, marketId: id, alerts: alert,
    html: view.html, css: commonCss + (screen ? sceneCss : cardCss),
    js: setup + view.js, fields: JSON.stringify(fields, null, 2), values: {accent: fields.accent.value},
  };
}

const emblem = `<svg viewBox="0 0 64 64" aria-hidden="true" fill="currentColor">
  <path class="star" d="M32 0C36 23 41 28 64 32C41 36 36 41 32 64C28 41 23 36 0 32C23 28 28 23 32 0Z"/>
  <path class="wave" fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round"
    d="M5 27v10M14 20v24M23 8v48M32 17v30M41 23v18M50 12v40M59 26v12"/>
  <path class="diamond" fill-rule="evenodd" d="M32 0 62 32 32 64 2 32ZM32 12 15 32 32 52 49 32ZM32 21 41 32 32 43 23 32Z"/>
</svg>`;

const commonCss = `
#widget { position:relative; display:flex; justify-content:center; align-items:center; overflow:hidden;
  padding:5vmin; color:var(--ink); font:500 5vmin/1.15 Arial,Helvetica,sans-serif; isolation:isolate }
#widget, #widget * { box-sizing:border-box }
#widget [hidden], #widget :is(p,time,small):empty { display:none }
#widget[data-font=serif] { font-family:Georgia,'Times New Roman',serif }
#widget[data-font=mono] { font-family:Consolas,'Courier New',monospace }
#widget strong { display:block; font-size:1.5em; font-weight:700; letter-spacing:-.055em; line-height:1.08 }
#widget small { display:block; font:700 .44em/1.3 Arial,sans-serif; text-transform:uppercase; letter-spacing:.16em }
#widget svg { width:100%; height:100%; display:block; color:var(--accent) }
#widget path { display:none }
[data-motif=star] .star, [data-motif=wave] .wave, [data-motif=diamond] .diamond { display:block!important }
#widget[data-motif=none] i { display:none }
`;

const cardCss = `
#widget[data-at=left] { justify-content:flex-start; align-items:flex-end }
#widget[data-at=right] { justify-content:flex-end; align-items:flex-end }
#widget[data-at=top] { justify-content:flex-start; align-items:flex-start }
main { transform:scale(var(--scale)); max-width:min(68vw,var(--width)); min-width:0 }
[data-at=left] main { transform-origin:bottom left }
[data-at=right] main { transform-origin:bottom right }
[data-at=top] main { transform-origin:top left }
article { position:relative; width:max-content; max-width:100%; background:var(--surface); display:flex; gap:.78em;
  align-items:center; padding:.7em 1.1em; box-shadow:0 .3em .7em #0002 }
article i { flex:none; display:grid; place-items:center; width:2.1em; height:2.1em; position:relative }
article div { min-width:0; max-width:13em }
article small, article strong { text-overflow:ellipsis; overflow:hidden; white-space:nowrap }
article small { margin-bottom:.3em }
article p { font:500 .62em/1.3 Arial,sans-serif; margin:.3em 0 0; overflow-wrap:anywhere;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden }
[data-layout=ribbon] article { padding-inline:1.25em 1.65em; border-left:.15em solid var(--accent);
  clip-path:polygon(0 0,100% 0,calc(100% - .65em) 100%,0 100%) }
[data-layout=ribbon] article::after { content:''; position:absolute; inset:0 .4em 0 auto; width:.48em;
  background:var(--accent); transform:skewX(-11deg) }
[data-layout=ribbon] strong { font-style:italic; padding-right:.12em }
[data-layout=folio] article { border-radius:.08em; border-bottom:.14em solid var(--accent);
  background:linear-gradient(225deg,var(--accent) 0 .42em,transparent .43em),var(--surface) }
[data-layout=folio] article i { order:1; width:1.25em; height:1.25em; margin-left:.22em }
[data-layout=folio] article small { padding-bottom:.5em; border-bottom:.055em solid currentColor }
[data-layout=orbit] article { border-radius:2.5em; padding:.65em 1.4em;
  background:radial-gradient(ellipse at 8% 0%,color-mix(in srgb,var(--accent) 20%,transparent),transparent 70%),var(--surface) }
[data-layout=orbit] article i { border:.04em solid var(--accent); border-radius:50%; padding:.43em }
[data-layout=orbit] article i::after { content:''; position:absolute; width:119%; height:75%; border-radius:50%;
  transform:rotate(-39deg); border:.035em solid var(--accent); opacity:.6 }
.latest { font-size:.78em }
.latest article { padding-block:.5em }
.latest article i { font-size:.55em }
.latest div { max-width:18em; display:flex; align-items:center; gap:.8em }
#widget .latest small { flex:none; max-width:7em; margin:0; white-space:normal; padding:0; border:0 }
#widget .latest strong { font-size:1.12em }
.chat { display:flex; flex-direction:column; align-items:flex-start; gap:.28em; font-size:.76em; width:16em; max-height:var(--height) }
[data-at=center] .chat { align-items:center }
[data-at=right] .chat { align-items:flex-end }
.chat article { flex:none; gap:.52em; padding-block:.55em }
.chat article i { font-size:.5em }
.chat article p { font:400 .82em/1.3 Arial,sans-serif; margin:0; -webkit-line-clamp:3 }
.chat b { font-family:var(--chat-face,Arial,sans-serif); font-weight:700; font-size:1.06em; margin-right:.38em }
[data-font=mono] .chat b { --chat-face:Consolas,'Courier New',monospace }
[data-font=serif] .chat b { --chat-face:Georgia,'Times New Roman',serif }
`;

const sceneCss = `
#widget { background:var(--surface); text-align:center }
#widget::before, #widget::after { position:absolute; z-index:-1; content:''; pointer-events:none }
main { display:grid; place-items:center; gap:3vmin; width:100%; max-height:90vh }
main i { display:block; width:13vmin; height:13vmin }
#widget main strong { font-size:min(10vw,16vmin); overflow-wrap:anywhere; line-height:1; max-width:100%;
  text-wrap:balance; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden }
#widget main small { font-size:.6em; max-width:90%; overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
time { font:600 5vmin/1.15 Consolas,monospace; letter-spacing:-.04em; font-variant-numeric:tabular-nums }
#widget[data-layout=ribbon] { padding-inline:10vw; text-align:left }
[data-layout=ribbon] main { justify-items:start }
[data-layout=ribbon] strong { font-style:italic; padding-right:.12em }
#widget[data-layout=ribbon]::before { inset:-45% -24% -45% 64%; transform:skewX(-26deg);
  background:repeating-linear-gradient(90deg,var(--accent) 0 4%,transparent 4% 7%); opacity:.16 }
#widget[data-layout=ribbon]::after { width:6vw; right:3vw; height:150%; transform:skewX(-26deg); background:var(--accent) }
#widget[data-layout=folio]::before { inset:4.5vmin; border-block:2px solid var(--accent) }
#widget[data-layout=folio]::after { inset:0 0 auto auto; width:17vmin; aspect-ratio:1; background:var(--accent);
  clip-path:polygon(0 0,100% 0,100% 100%) }
[data-layout=folio] main i { width:10vmin; height:10vmin }
[data-layout=folio] main strong { margin:.05em 0 }
#widget[data-layout=orbit]::before { width:128vmax; height:74vmin; border-radius:100%; transform:rotate(-22deg);
  box-shadow:0 0 0 1px var(--accent),0 0 0 4vmin var(--surface),0 0 0 calc(4vmin + 1px) var(--accent); opacity:.48 }
#widget[data-layout=orbit]::after { inset:-20%; background:radial-gradient(ellipse at 20% 85%,var(--accent),transparent 42%),
  radial-gradient(ellipse at 70% 0%,var(--accent),transparent 34%); opacity:.42 }
@media(prefers-reduced-motion:no-preference) {
  #widget:not([data-motion=still])::before { animation:breathe 12s ease-in-out alternate infinite }
  #widget:not([data-motion=still]) i { animation:drift 4s ease-in-out alternate infinite }
}
@keyframes breathe { to {scale:1.07} }
@keyframes drift { from {translate:0 -.35vmin} to {translate:0 .55vmin} }
`;

// The installed fields can change without a frame reload. Constrain them a
// second time at the point where they become custom properties.
const setup = `
const root = document.getElementById('widget');
const main = root.querySelector('main');
const limited = (value, min, max, fallback) => Number.isFinite(Number(value)) ? Math.min(max,Math.max(min,Number(value))) : fallback;
const select = (value, list) => list.includes(value) ? value : list[0];
const palette = (value, fallback) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
function appearance(f) {
  root.dataset.at = select(f.anchor,['center','left','right','top']);
  root.dataset.layout = select(f.layout,['ribbon','folio','orbit']);
  root.dataset.font = select(f.font,['sans','serif','mono']);
  root.dataset.motion = f.motion === false ? 'still' : select(f.motion,['rise','fade','slide','still']);
  root.dataset.motif = select(f.motif,['star','wave','diamond','none']);
  root.style.setProperty('--surface',palette(f.surface,'#15182a'));
  root.style.setProperty('--ink',palette(f.ink,'#ffffff'));
  root.style.setProperty('--accent',palette(f.accent,'#a9cbff'));
  const scale = limited(f.size,50,180,100)/100;
  root.style.setProperty('--scale',scale);
  root.style.setProperty('--width',88/scale+'vw');
  root.style.setProperty('--height',88/scale+'vh');
}
appearance(Moomu.fields);
Moomu.on('fields',appearance);
const who = e => e.actor?.displayName || e.actor?.login || 'Anonymous';
const moves = () => root.dataset.motion !== 'still' && !matchMedia('(prefers-reduced-motion:reduce)').matches;
function enter(node) {
  if (!moves()) return;
  const from = {rise:'translateY(.7em)', slide:'translateX(-1.3em)', fade:'none'};
  node.animate([{opacity:0,transform:from[root.dataset.motion]},{opacity:1,transform:'none'}],
    {duration:420,easing:'cubic-bezier(.17,.86,.24,1)'});
}
`;

const card = '<article><i>'+emblem+'</i><div><small></small><strong></strong><p></p></div></article>';
const pieces: Record<Part['id'], Pick<Code,'html'|'js'>> = {
  alert: {
    html:'<main hidden>'+card+'</main>',
    js:`
const card = main.querySelector('article');
let currentView, finish;
function stop() {
  clearTimeout(finish);
  card.getAnimations().forEach(a => a.cancel());
  main.hidden = true;
  currentView = null;
}
function display(f) {
  if (!currentView) return;
  card.querySelector('small').textContent = currentView.label || '';
  card.querySelector('strong').textContent = currentView.name || 'Anonymous';
  const message = f.message === true || f.message === 'true' ? currentView.message : '';
  card.querySelector('p').textContent = [currentView.detail,message].filter(Boolean).join(' · ');
}
Moomu.on('fields',display);
Moomu.on('stop',stop);
Moomu.on('alert',({id,view})=>{
  stop();
  currentView = view;
  display(Moomu.fields);
  main.hidden = false;
  enter(card);
  const duration = view.durationMs || 5000;
  if (moves()) card.animate([{opacity:1},{opacity:0}],{delay:Math.max(0,duration-250),duration:250,fill:'forwards'});
  finish = setTimeout(()=>{ stop(); Moomu.done(id); },duration);
});
`,
  },
  latest: {
    html:'<main class="latest" hidden>'+card+'</main>',
    js:'const kinds = '+JSON.stringify(tracking)+';\n'+`
let historyByKind = new Map();
function display() {
  const kind = Moomu.fields.track;
  const recent = historyByKind.get(kind);
  main.hidden = !recent;
  if (!recent) return;
  main.querySelector('small').textContent = kinds[kind];
  main.querySelector('strong').textContent = who(recent);
}
function load(data) {
  historyByKind = new Map((data.latest || []).filter(e=>Object.hasOwn(kinds,e.kind)).map(e=>[e.kind,e]));
  display();
}
load(Moomu.data || {});
Moomu.on('data',load);
Moomu.on('fields',display);
Moomu.on('event', e=>{
  if (!Object.hasOwn(kinds,e.kind)) return;
  historyByKind.set(e.kind,e);
  if (e.kind===Moomu.fields.track) { display(); enter(main.querySelector('article')); }
});
`,
  },
  chat: {
    html:'<main class="chat"></main><template><article><i>'+emblem+'</i><p><b class="name"></b></p></article></template>',
    js:`
const template = root.querySelector('template');
let messages = [];
function display() {
  main.replaceChildren();
  const count = limited(Moomu.fields.rows,1,6,4);
  for (const msg of messages.slice(-count)) {
    const row = template.content.firstElementChild.cloneNode(true);
    row.querySelector('b').textContent = who(msg);
    row.querySelector('p').append(document.createTextNode(msg.message || ''));
    main.append(row);
  }
  while (main.scrollHeight>main.clientHeight && main.childElementCount>1) main.firstElementChild.remove();
}
function load(data) {
  messages = (data.chat || []).slice().sort((a,b)=>a.seq-b.seq).slice(-6);
  display();
}
load(Moomu.data || {});
Moomu.on('data',load);
Moomu.on('fields',display);
Moomu.on('chat',msg=>{
  messages = [...messages.filter(m=>m.seq!==msg.seq),msg].slice(-6);
  display();
  if (main.lastElementChild) enter(main.lastElementChild);
});
`,
  },
  screen: {
    html:'<main><i>'+emblem+'</i><small></small><strong></strong><time></time></main>',
    js:`
const timer = main.querySelector('time');
let deadline, minutes, clock;
function tick() {
  const remaining = Math.max(0,Math.ceil((deadline-Date.now())/1000));
  timer.textContent = remaining ? String(Math.floor(remaining/60)).padStart(2,'0')+':'+String(remaining%60).padStart(2,'0') : '';
  if (!remaining) clearInterval(clock);
}
function display(f) {
  main.querySelector('small').textContent = f.subtitle || '';
  main.querySelector('strong').textContent = f.title || '';
  const length = Math.round(limited(f.minutes,0,60,0));
  if (length===minutes) return;
  minutes = length;
  deadline = Date.now()+minutes*60000;
  clearInterval(clock);
  if (minutes) clock = setInterval(tick,500);
  tick();
}
display(Moomu.fields);
Moomu.on('fields',display);
enter(main);
`,
  },
};
