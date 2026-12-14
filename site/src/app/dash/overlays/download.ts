import { strToU8, zipSync } from 'fflate';
import { latestEvents, makeDesign, type Collection, type Part } from './catalog';
import { usage, type Source } from './marketClient';
import type { Field } from './model';

// Only export the selected marketplace pieces, never an installed widget,
// channel, source token, private media URL or local screenshot.
const hostCss = 'html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}#widget{width:100%;height:100%}\n';

// StreamElements dispatches its own event shapes. Keep the drawing code
// identical to the preview and adapt only the host interface.
const bridge = `
  const handlers = Object.create(null);
  const emit = (type,value) => (handlers[type] || []).slice().forEach(fn=>{
    try { fn(value); } catch (err) { console.error(err); }
  });
  const latest = [];
  const keys = {'follower-latest':'follow','subscriber-latest':'subscriber','raid-latest':'raid',
    'cheer-latest':'cheer','kicks-latest':'cheer','tip-latest':'tip',
    'sponsor-latest':'subscriber','superchat-latest':'tip','charityCampaignDonation-latest':'charity'};
  const labels = {follow:'New follower',subscriber:'New subscriber',raid:'Raid',cheer:'Cheer',tip:'Tip',
    communityGift:'Gifted subs',charity:'Charity'};
  const session = detail.session?.data || {};
  for (const [key,kind] of Object.entries(keys)) {
    const e = session[key];
    if (e?.name) latest.push({kind,actor:{displayName:e.name}});
  }
  const Moomu = {
    fields:{...defaults,...detail.fieldData},
    data:{latest,chat:[],recent:[],top:[]},
    site:'', paced:false, shown(){},
    on(type,fn) { (handlers[type] ||= []).push(fn); },
    done(id=active) { if (id!==null && id===active) { clearTimeout(timer); active=null; advance(); } }
  };
  let serial = 0, active = null, timer, linesInChat = [];
  const waiting = [];
  function advance() {
    if (active!==null || !waiting.length) return;
    const next = waiting.shift();
    active = next.id;
    if (custom) timer = setTimeout(()=>Moomu.done(next.id),handlers.alert?.length ? 60000 : next.view.durationMs);
    emit('alert',next);
  }
  window.addEventListener('onEventReceived', ({detail:{listener,event:e={}}})=>{
    if (listener==='event:skip') {
      const id = active;
      if (id!==null) { emit('stop',{id}); Moomu.done(id); }
      return;
    }
    if (['message','delete-message','delete-messages'].includes(listener)) {
      if (piece!=='chat' && !custom) return;
      if (listener==='message') {
        const d = e.data || {};
        const msg = {seq:++serial,kind:'chat',actor:{displayName:d.displayName || d.nick},message:d.text,
          msgId:d.msgId || d.tags?.id,userId:d.userId || d.tags?.['user-id']};
        linesInChat = [...linesInChat,msg].slice(-6);
        Moomu.data.chat = linesInChat;
        emit('event',msg);
        emit('chat',msg);
      } else {
        const key = listener==='delete-message' ? 'msgId' : 'userId';
        linesInChat = linesInChat.filter(m=>e[key]!=null && String(m[key])!==String(e[key]));
        Moomu.data.chat = linesInChat;
        emit('data',Moomu.data);
      }
      return;
    }
    if (piece==='chat' && !custom) return;
    if (!Object.hasOwn(keys,listener)) return;
    if (e.isCommunityGift && !e.bulkGifted) return;
    const kind = e.bulkGifted ? 'communityGift' : keys[listener];
    const name = (e.gifted || e.bulkGifted ? e.sender : '') || e.name || e.displayName || 'Anonymous';
    const currency = e.currency || detail.currency?.code || '';
    const amount = Number(e.amount) || 0;
    const action = {kind,seq:++serial,actor:{displayName:name},message:e.message || '',amount,currency};
    Moomu.data.latest = [action,...Moomu.data.latest.filter(item=>item.kind!==kind)];
    emit('event',action);
    emit(kind,action);
    if (piece!=='alert') return;
    const info = {raid:amount+' viewers',communityGift:amount+' subs',cheer:String(amount),
      tip:amount+' '+currency,charity:amount+' '+currency};
    const label = listener==='kicks-latest' ? 'Kicks' : listener==='superchat-latest' ? 'Super Chat'
      : listener==='sponsor-latest' ? 'New member' : labels[kind];
    const view = {name,label,message:e.message || '',detail:amount ? (info[kind] || '') : '',
      durationMs:custom ? 5000 : Math.max(2,Math.min(20,Number(Moomu.fields.seconds)||5))*1000};
    waiting.push({id:serial,event:action,view});
    if (waiting.length>100) waiting.shift();
    advance();
  });
`;

// An offline browser source has no HTTP headers. Apply a restrictive policy
// before any content in both documents, including the embedded srcdoc. The
// parent's frame-src also prevents a script navigating its frame off-site.
const offlineHead = `<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'">
<meta name="referrer" content="no-referrer">
<meta http-equiv="x-dns-prefetch-control" content="off">`;

// Only opaque base64 crosses the outer HTML parser. Decode, substitute
// {{fields}} and run the seller's code exclusively in the sandboxed frame.
function offlineScreen({html,css,js}:Source, fields:Record<string,unknown>) {
  const bytes = strToU8(JSON.stringify({html,css,js,fields}));
  const payload = btoa(Array.from(bytes,b=>String.fromCharCode(b)).join(''));
  return String.raw`<!doctype html>
${offlineHead}
<title>Offline stream screen</title>
<style>${hostCss}iframe{width:100%;height:100%;display:block;border:0}</style>
<iframe title="Stream screen" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe>
<template>
${offlineHead}
<style>${hostCss}</style>
<div id="widget"></div>
<!-- Paste your edited SETTINGS.json object in place of the empty braces. -->
<script type="application/json" id="settings">
{}
</script>
<script type="application/octet-stream" id="piece">${payload}</script>
<script>
(() => {
  const root = document.getElementById('widget');
  const bytes = Uint8Array.from(atob(document.getElementById('piece').textContent), c=>c.charCodeAt(0));
  const piece = JSON.parse(new TextDecoder().decode(bytes));
  let settings;
  try { settings = JSON.parse(document.getElementById('settings').textContent); }
  catch { root.textContent = 'Check the JSON in the screen settings.'; return; }
  const fields = {...piece.fields,...settings};
  const fill = text => text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g,(match,key)=>
    Object.hasOwn(fields,key) ? String(fields[key]) : match);
  const data = {latest:[],recent:[],top:[],chat:[]};
  window.Moomu = {fields,data,site:'',shown(){},done(){},
    on(type,fn) { if (type==='data') queueMicrotask(()=>fn(data)); }};
  const style = document.createElement('style');
  style.textContent = fill(piece.css);
  document.head.appendChild(style);
  root.innerHTML = fill(piece.html);
  const script = document.createElement('script');
  script.textContent = fill(piece.js);
  document.body.appendChild(script);
})();
</script>
</template>
<script>
document.querySelector('iframe').srcdoc = '<!doctype html>' + document.querySelector('template').innerHTML;
</script>`;
}

function instructions(set:Collection, pieces:Part[]) {
  const source = set.creator?.sources;
  const screen = pieces.some(p=>p.id==='screen');
  const widgets = pieces.filter(p=>p.id!=='screen');
  const custom = pieces.some(p=>source?.[p.id]);
  const adapted = widgets.some(p=>source?.[p.id]?.format==='moomu');
  return `${set.name} by ${set.creator?.seller ?? 'Moomu'}
${set.creator ? usage : 'Free download · No Moomu account required'}

${custom ? `This pack contains executable code from the designer. Review the source before using it. Never paste passwords, access tokens or private overlay URLs into widget settings.
${pieces.map(p=>p.name+' — '+(p.id==='screen'?'Offline HTML':source?.[p.id]?.format==='streamelements'?'Original StreamElements files':source?.[p.id]?'Adapted from Moomu':'Moomu preset')).join('\n')}

` : ''}${widgets.length ? `STREAMELEMENTS
1. In StreamElements, create or open a 1920 x 1080 overlay. Add a Custom Widget for each selected piece. Size the widget to fill the canvas.
2. Open the custom widget editor. Copy HTML.txt, CSS.txt, JS.txt and FIELDS.json into the matching tabs. Use the four files from the same folder. For an empty FIELDS.json, use {}. Save and reopen the widget settings.
3. Adjust any available settings. Test with the emulator or a chat message. Add the overlay URL as a browser source in your streaming app. Treat that URL as private.
4. Disable any old duplicate alerts before going live.

Events depend on what your connected platform sends to StreamElements. This pack does not connect to your Moomu account.
${adapted ? `Adapted pieces use a compatibility script for common chat, follow, subscription, gift, cheer, raid and tip events. Moomu media, speech and queue controls are unavailable. Alerts receive a five-second duration hint. Custom timing, platform-specific events and field placeholders can need adjustments. Test each piece before streaming.
` : ''}${!custom ? `These visual widgets include no audio files. The latest label stays hidden until a matching event is available. Chat displays plain text.
` : ''}https://docs.streamelements.com/overlays/custom-widget
` : ''}
${screen ? `OFFLINE STREAM SCREEN
Open the HTML file in the OBS folder to preview it. In OBS, add a Browser source, check Local file and select that HTML file. Set width 1920 and height 1080. The file works offline.
${source?.screen ? `The screen runs in a sandbox. Use embedded assets. External resources, live events and remote scripts are blocked. The original files in OBS/Source are for review.
To customize it, edit the values in OBS/SETTINGS.json. An empty object means there are no default settings. Copy the JSON into the HTML file in place of the empty braces under id="settings". Keep the JSON escapes and write any literal < as \\u003c. Save the HTML, then refresh the browser source. The JSON file alone does not change the screen.
` : `For a different headline, subtitle or timer, edit the settings near the top of the HTML in a text editor, save, then refresh the source. Countdown minutes start at load. Use 0 to hide the timer.
`}https://obsproject.com/kb/browser-source
` : ''}
More designs at https://moomu.live/marketplace
`;
}

export function downloadPack(set:Collection, pieces:Part[], color:string, track:string) {
  const creator = set.creator;
  if (!pieces.length || pieces.some(p=>creator && !creator.parts.includes(p.id))) return;
  if (pieces.some(p=>!creator?.sources?.[p.id]) &&
      (!set.colors.includes(color) || !/^#[a-f0-9]{6}$/i.test(color) || !Object.hasOwn(latestEvents,track))) return;
  const name = set.name.replace(/[^\p{L}\p{N} _-]/gu,'').trim() || 'Design';
  const files:Record<string,Uint8Array> = {};
  const add = (name:string,text:string) => { files[name] = strToU8(text); };
  const raw = (folder:string, source:Source) => {
    add(folder+'HTML.txt',source.html);
    add(folder+'CSS.txt',source.css);
    add(folder+'JS.txt',source.js);
    add(folder+'FIELDS.json',source.fields);
  };
  add('README.txt', instructions(set,pieces));
  for (const part of pieces) {
    const folder='StreamElements/'+name+' '+part.name+'/';
    const source = creator?.sources?.[part.id];
    if (creator?.codedParts?.includes(part.id) && !source) return;
    if (source && source.format!=='moomu') {
      if (source.format!=='streamelements' || part.id==='screen') return;
      raw(folder,source);
      continue;
    }
    const code = makeDesign(set,part,color);
    const fields: Record<string,Field> = JSON.parse(code.fields.trim() || '{}');
    if (!source) {
      fields.accent.value = color;
      if (fields.track) fields.track.value = track;
      if (code.alerts) fields.seconds = {type:'slider',label:'Seconds per alert',min:2,max:20,step:1,value:5};
    }
    const values = Object.fromEntries(Object.entries(fields).filter(([,f])=>f && Object.hasOwn(f,'value')).map(([k,f])=>[k,f.value]));
    const defaults = JSON.stringify(values,null,2).replaceAll('<','\\u003c');
    if (part.id==='screen') {
      const filename = 'OBS/'+name+' screen.html';
      if (source) {
        raw('OBS/Source/',source);
        add('OBS/SETTINGS.json',defaults);
        add(filename,offlineScreen(source,values));
        continue;
      }
      add(filename,`<!doctype html>
<meta charset="utf-8"><title>${name} Stream screen</title>
<script>
// Edit these settings, save this file and refresh the browser source.
const settings = ${defaults};
</script>
<style>${hostCss+code.css}</style>
<div id="widget">${code.html}</div>
<script>
const Moomu = {fields:settings,on(){}};
${code.js}
</script>`);
      continue;
    }
    add(folder+'HTML.txt','<div id="widget">'+code.html+'</div>');
    add(folder+'CSS.txt',hostCss+code.css);
    add(folder+'FIELDS.json',source?.fields.trim() ? source.fields : JSON.stringify(fields,null,2));
    add(folder+'JS.txt',`window.addEventListener('onWidgetLoad', ({detail})=>{
  const piece = '${part.id}';
  const custom = ${!!source};
  const defaults = ${defaults};
${bridge}
  if (custom) window.Moomu = Moomu;
  (() => {
${code.js}
  })();
  if (custom) emit('data',Moomu.data);
}, {once:true});`);
  }
  const zip=zipSync(files,{level:6});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([new Uint8Array(zip)],{type:'application/zip'}));
  link.download='Moomu-'+name+(pieces.length===1?'-'+pieces[0].name.replaceAll(' ','-'):'')+'.zip';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
