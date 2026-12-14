import { strToU8, zipSync } from 'fflate';
import { makeDesign, type Collection, type Part } from './catalog';
import type { Field } from './model';

// Only accepts our own catalog entries. Never serialize a channel, its
// installed code, private media URLs, local screenshots or source tokens.
const hostCss = 'html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}#widget{width:100%;height:100%}\n';

// StreamElements dispatches its own event shapes. Keep the drawing code
// identical to the preview and adapt only the host interface.
const bridge = `
  const handlers = {};
  const emit = (type,value) => (handlers[type] || []).forEach(fn=>fn(value));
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
    fields:Object.assign(defaults,detail.fieldData || {}),
    data:{latest,chat:[]},
    on(type,fn) { (handlers[type] ||= []).push(fn); },
    done(id) { if (id===active) { active=null; advance(); } }
  };
  let serial = 0, active = null, linesInChat = [];
  const waiting = [];
  function advance() {
    if (active!==null || !waiting.length) return;
    const next = waiting.shift();
    active = next.id;
    emit('alert',next);
  }
  window.addEventListener('onEventReceived', ({detail:{listener,event:e={}}})=>{
    if (listener==='event:skip') {
      if (active!==null) { emit('stop',{id:active}); Moomu.done(active); }
      return;
    }
    if (piece==='chat') {
      if (listener==='message') {
        const d = e.data || {};
        const msg = {seq:++serial,kind:'chat',actor:{displayName:d.displayName || d.nick},message:d.text,
          msgId:d.msgId || d.tags?.id,userId:d.userId || d.tags?.['user-id']};
        linesInChat = [...linesInChat,msg].slice(-6);
        emit('chat',msg);
      } else if (listener==='delete-message' || listener==='delete-messages') {
        const key = listener==='delete-message' ? 'msgId' : 'userId';
        linesInChat = linesInChat.filter(m=>e[key]!=null && String(m[key])!==String(e[key]));
        emit('data',{chat:linesInChat});
      }
      return;
    }
    if (!Object.hasOwn(keys,listener)) return;
    if (e.isCommunityGift && !e.bulkGifted) return;
    const kind = e.bulkGifted ? 'communityGift' : keys[listener];
    const name = (e.gifted || e.bulkGifted ? e.sender : '') || e.name || e.displayName || 'Anonymous';
    const action = {kind,seq:++serial,actor:{displayName:name}};
    if (piece==='latest') { emit('event',action); return; }
    if (piece!=='alert') return;
    const currency = e.currency || detail.currency?.code || '';
    const amount = Number(e.amount) || 0;
    const info = {raid:amount+' viewers',communityGift:amount+' subs',cheer:String(amount),
      tip:amount+' '+currency,charity:amount+' '+currency};
    const label = listener==='kicks-latest' ? 'Kicks' : listener==='superchat-latest' ? 'Super Chat'
      : listener==='sponsor-latest' ? 'New member' : labels[kind];
    const view = {name,label,message:e.message || '',detail:amount ? (info[kind] || '') : '',
      durationMs:Math.max(2,Math.min(20,Number(Moomu.fields.seconds)||5))*1000};
    waiting.push({id:serial,event:action,view});
    if (waiting.length>100) waiting.shift();
    advance();
  });
`;

function instructions(name:string, screen:boolean, widgets:boolean) {
  return `${name} by Moomu
Free download · No Moomu account required

${widgets ? `STREAMELEMENTS
1. In StreamElements, create or open a 1920 x 1080 overlay. Add a Custom Widget for each selected piece. Size the widget to fill the canvas.
2. Open the custom widget editor. Copy the entire contents of HTML.txt, CSS.txt, JS.txt and FIELDS.json into the matching tabs. Use the four files from the same folder. Save and reopen the widget settings.
3. Choose the colors and placement. Test with the emulator or a chat message. Add the overlay URL as a browser source in your streaming app. Treat that URL as private.
4. Disable any old duplicate alerts before going live.

These are visual widgets. They do not include audio files or a connection to your Moomu account. Events depend on what your connected platform sends to StreamElements. The latest label stays hidden until a matching event is available. Chat displays plain text.
https://docs.streamelements.com/overlays/custom-widget
` : ''}
${screen ? `OFFLINE STREAM SCREEN
Open the HTML file in the OBS folder to preview it. In OBS, add a Browser source, check Local file and select that HTML file. Set width 1920 and height 1080. The file works offline.
For a different headline, subtitle or timer, edit the settings near the top of the HTML in a text editor, save, then refresh the source. Countdown minutes start at load. Use 0 to hide the timer.
https://obsproject.com/kb/browser-source
` : ''}
More designs at https://moomu.live/marketplace
`;
}

export function downloadPack(set:Collection, pieces:Part[], color:string, track:string) {
  if (!pieces.length) return;
  const files:Record<string,Uint8Array> = {};
  const add = (name:string,text:string) => { files[name] = strToU8(text); };
  const screen = pieces.some(p=>p.id==='screen');
  add('README.txt', instructions(set.name,screen,pieces.some(p=>p.id!=='screen')));
  for (const part of pieces) {
    const code = makeDesign(set,part,color);
    const fields: Record<string,Field> = JSON.parse(code.fields);
    fields.accent.value = color;
    if (fields.track) fields.track.value = track;
    if (code.alerts) fields.seconds = {type:'slider',label:'Seconds per alert',min:2,max:20,step:1,value:5};
    const defaults = JSON.stringify(Object.fromEntries(Object.entries(fields).map(([k,f])=>[k,f.value])),null,2);
    const html = '<div id="widget">'+code.html+'</div>';
    if (part.id==='screen') {
      add('OBS/'+set.name+' screen.html',`<!doctype html>
<meta charset="utf-8"><title>${code.name}</title>
<script>
// Edit these settings, save this file and refresh the browser source.
const settings = ${defaults};
</script>
<style>${hostCss+code.css}</style>
${html}
<script>
const Moomu = {fields:settings,on(){}};
${code.js}
</script>`);
      continue;
    }
    const folder='StreamElements/'+code.name+'/';
    add(folder+'HTML.txt',html);
    add(folder+'CSS.txt',hostCss+code.css);
    add(folder+'FIELDS.json',JSON.stringify(fields,null,2));
    add(folder+'JS.txt',`window.addEventListener('onWidgetLoad', ({detail})=>{
  const piece = '${part.id}';
  const defaults = ${defaults};
${bridge}
${code.js}
}, {once:true});`);
  }
  const zip=zipSync(files,{level:6});
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([new Uint8Array(zip)],{type:'application/zip'}));
  link.download='Moomu-'+set.name+(pieces.length===1?'-'+pieces[0].name.replaceAll(' ','-'):'')+'.zip';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}
