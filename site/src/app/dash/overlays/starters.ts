import { CHAT, NEW_ALERT, NEW_OVERLAY, SPOTLIGHT, type Code, type Field } from './model';

export interface Starter {
  code: Code;
  description: string;
  builtin?: 'chat' | 'spotlight';
  sample: string;
}

const palette: Record<string, Field> = {
  accent: { type: 'colorpicker', label: 'Accent', value: '#b2ff87' },
  ink: { type: 'colorpicker', label: 'Text', value: '#ffffff' },
  panel: { type: 'colorpicker', label: 'Background', value: '#141724' },
  anchor: { type: 'dropdown', label: 'Position', value: 'bottom',
    options: { top: 'Top left', middle: 'Center', bottom: 'Bottom left', right: 'Bottom right' } },
  size: { type: 'slider', label: 'Scale (%)', min: 50, max: 150, step: 5, value: 100 },
};

// Stored as editable widget code so creators can extend these in the Code tab.
const placement = `
#widget { font-family: Arial,sans-serif; display:flex; padding:5vmin; box-sizing:border-box; color:var(--ink); }
#widget[data-at=middle] { align-items:center; justify-content:center; }
#widget[data-at=bottom] { align-items:flex-end; }
#widget[data-at=right] { align-items:flex-end; justify-content:flex-end; }
#widget[data-at=bottom] section { transform-origin:left bottom; }
#widget[data-at=top] section { transform-origin:left top; }
#widget[data-at=right] section { transform-origin:right bottom; }
section { font-size:4vmin; transform:scale(var(--size)); max-width:59vw; }
strong { display:block; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; line-height:1.04; letter-spacing:-.055em; }
span { font-weight:700; letter-spacing:.11em; text-transform:uppercase; font-size:.64em; color:var(--accent); }
`;
const appearance = `
const root = document.getElementById('widget');
const panel = root.querySelector('section');
function style(f) {
  for (const key of ['accent','ink','panel']) root.style.setProperty('--'+key, f[key]);
  root.style.setProperty('--size', f.size / 100);
  root.dataset.at = f.anchor;
}
style(Moomu.fields);
Moomu.on('fields', style);
`;

const relay: Code = {
  name: 'Relay', alerts: true, values: {},
  fields: JSON.stringify({ ...palette,
    motion: { type:'dropdown', label:'Entrance', value:'slide', options:{slide:'Slide', rise:'Rise', fade:'Fade'} },
    message: { type:'checkbox', label:'Include message', value:true },
  }, null, 2),
  html: '<section hidden><span></span><strong></strong><div></div><p></p></section>',
  css: placement + `
section { position:relative; background:var(--panel); padding:.65em 1em; border-radius:.22em;
  box-shadow:0 .3em 1em #0004; min-width:12em; border-left:.16em solid var(--accent); }
strong { margin:.08em 0; font-size:1.85em; }
p,section>div { margin:.32em 0 0; font-size:.8em; line-height:1.3; overflow-wrap:anywhere;
  display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
section>div { color:var(--accent); font-weight:bold; }
p:empty,section>div:empty {display:none}
section :is(img,video) { display:block; width:auto; height:2.6em; max-width:100%; object-fit:contain; margin-bottom:.4em; }
section::after { content:''; position:absolute; inset:auto 0 0 0; height:.07em;
  background:var(--accent); transform-origin:left; animation:elapsed var(--duration) linear both; }
@keyframes elapsed {to{transform:scaleX(0)}}
@media (prefers-reduced-motion:reduce){section::after{display:none}}
`,
  js: appearance + `
let exit, finish;
function stop() {
  clearTimeout(exit);
  clearTimeout(finish);
  panel.getAnimations().forEach(a => a.cancel());
  panel.querySelector('img,video')?.remove();
  panel.hidden = true;
}
Moomu.on('stop', stop);
Moomu.on('alert', ({id,view}) => {
  stop();
  const duration = view.durationMs || 5000;
  if (view.imageUrl) {
    const video = /[.](mp4|mov|webm)([?#]|$)/i.test(view.imageUrl);
    const media = document.createElement(video ? 'video' : 'img');
    if (video) { media.muted = media.autoplay = media.playsInline = true; }
    media.onerror = () => media.remove();
    media.src = view.imageUrl;
    panel.prepend(media);
  }
  panel.querySelector('span').textContent = view.label;
  panel.querySelector('strong').textContent = view.name;
  panel.querySelector('div').textContent = view.detail || '';
  panel.querySelector('p').textContent = Moomu.fields.message ? view.message || '' : '';
  panel.style.setProperty('--duration', duration+'ms');
  void panel.offsetWidth;
  panel.hidden = false;
  const offset = {slide:'-1.2em 0',rise:'0 .8em',fade:'0 0'}[Moomu.fields.motion];
  const reduced = matchMedia('(prefers-reduced-motion:reduce)').matches;
  if (!reduced) panel.animate([{opacity:0,translate:offset},{opacity:1,translate:'0 0'}],
    {duration:450,easing:'cubic-bezier(.16,1,.3,1)'});
  if (!reduced) exit = setTimeout(() => panel.animate([{opacity:1},{opacity:0}],{duration:280,fill:'forwards'}), duration-280);
  finish = setTimeout(() => { stop(); Moomu.done(id); }, duration);
});
`,
};

const feed: Code = {
  name: 'Activity stack', alerts:false, values:{},
  fields: JSON.stringify({ ...palette,
    rows:{type:'slider', label:'Events to keep', value:4, min:1, max:6, step:1},
    filter:{type:'dropdown', label:'Show', value:'all', options:{all:'All supported events',follow:'Follows',subscriber:'Subscriptions',raid:'Raids',tip:'Tips'}},
  },null,2),
  html:'<section></section>',
  css:placement + `
section { width:16em; display:flex; flex-direction:column; gap:.14em; }
article { display:flex; align-items:center; gap:.7em; justify-content:space-between; background:var(--panel);
  border-radius:.18em; padding:.48em .6em; box-shadow:0 .18em .35em #0003; }
span { white-space:nowrap; font-size:.52em; }
`,
  js:appearance + `
const labels = { follow:'Follow', subscriber:'Subscription', raid:'Raid', cheer:'Cheer',
  tip:'Tip', communityGift:'Gift', charity:'Charity', redemption:'Reward' };
let recent = [];
function render(animate) {
  const f = Moomu.fields;
  const shown = recent.filter(e => labels[e.kind] && (f.filter === 'all' || f.filter === e.kind)).slice(0,f.rows);
  panel.replaceChildren(...shown.map(e => {
    const row = document.createElement('article');
    const name = document.createElement('strong');
    const kind = document.createElement('span');
    name.textContent = e.actor?.displayName || e.actor?.login || 'Anonymous';
    kind.textContent = labels[e.kind];
    row.append(name,kind);
    return row;
  }));
  if (animate && !matchMedia('(prefers-reduced-motion:reduce)').matches)
    panel.firstElementChild?.animate([{opacity:0,translate:'0 -.4em'},{opacity:1,translate:'0 0'}],{duration:280});
}
function load(data) {
  recent = (data.recent || []).filter(e => labels[e.kind]).slice(0,50);
  render(false);
}
load(Moomu.data || {});
Moomu.on('data', load);
Moomu.on('fields', () => render(false));
Moomu.on('event', e => {
  if (!labels[e.kind]) return;
  recent = [e,...recent.filter(x => x.seq !== e.seq)].slice(0,50);
  if (Moomu.fields.filter === 'all' || Moomu.fields.filter === e.kind) render(true);
});
`,
};

export const alertStarters: Starter[] = [
  { code:relay, description:'Compact lower third with a countdown', sample:'subscriber' },
  { code:{ ...SPOTLIGHT, name:'Signal', values:{theme:'signal',align:'center',animIn:'iris',animOut:'wipe',nameIn:'rise',backdrop:'echo'} },
    builtin:'spotlight', description:'Full-screen type and a circular reveal', sample:'raid' },
  { code:{ ...SPOTLIGHT, name:'Paper', values:{theme:'paper',nameCase:'asis',timer:false,animIn:'fade',animOut:'fade',nameIn:'fade',calm:true} },
    builtin:'spotlight', description:'Light background and quiet motion', sample:'follow' },
  { code:{...NEW_ALERT,name:"Custom alert"}, description:'Simple, editable HTML, CSS and JS', sample:'follow' },
];
export const overlayStarters: Starter[] = [
  { code:feed, description:'A running list of recent activity', sample:'tip' },
  { code:{...CHAT,name:'Live chat'}, builtin:'chat', description:'A transparent chat feed with badges', sample:'chat' },
  { code:{...NEW_OVERLAY,name:'Latest follower',
    html:'<section><span>Latest follower</span><strong id="who">Nobody yet</strong></section>',
    css:placement + `
section { background:var(--panel); border-radius:.2em; padding:.55em .85em .72em; min-width:10em }
strong { font-size:1.6em; margin-top:.15em }
@media(prefers-reduced-motion:no-preference) {
  .pop { animation:enter .38s ease-out }
  @keyframes enter { from { opacity:0; transform:translateY(.25em) } }
}`,
    js:appearance + NEW_OVERLAY.js,
    fields:JSON.stringify(palette,null,2) }, description:'A name that updates with each follow', sample:'follow' },
];
