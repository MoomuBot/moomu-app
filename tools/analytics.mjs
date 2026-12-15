// Exercise the actual dashboard read against an isolated channel. Never use
// production credentials, stored events or wall-clock performance assertions.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';

const dir = resolve(process.env.MOOMU_BENCH_BUILD || 'workers/edge/build');
const baseline = !!process.env.MOOMU_BENCH_BUILD;
const n = 24000;
const wrapper = `
import { ChannelDo as Channel } from './index.js';
export {AccountDo, DirectoryDo, default} from './index.js';
export class ChannelDo extends Channel {
  constructor(state,env){
    super(state,env);
    this.sql = state.storage.sql;
  }
  async fetch(req) {
    const path=new URL(req.url).pathname;
    if(path==='/seed'){
      const end = Math.floor(Date.now()/86400000)*86400000;
      const start = end - 45*86400000;
      const detail = 'x'.repeat(720);
      for(let i=0; i<${n}; i+=500) {
        this.sql.exec(\`WITH RECURSIVE rows(j) AS (
          SELECT ?1 UNION ALL SELECT j+1 FROM rows WHERE j<?1+499
        ) INSERT INTO events(seq, event_id, kind, received_at, body)
        SELECT j+1, 'msg:'||j, 'chat', ?2 + j*162000,
        json_object('kind','chat','platform',CASE j%3 WHEN 0 THEN 'kick' WHEN 1 THEN 'twitch' ELSE 'youtube' END,
          'actor',json_object('id', CASE j%3 WHEN 0 THEN 'kick:' WHEN 1 THEN '' ELSE 'youtube:' END || (j%300),
            'displayName','User ' || (j%100)), 'message',case when j%10=0 then '!hello' else 'hello' end,'raw',?3)
          FROM rows\`,i,start,detail);
      }
      const insert=(key,kind,body)=>this.sql.exec("INSERT INTO events(event_id,kind,received_at,body) VALUES(?,?,?,?)",key,kind,end+1,JSON.stringify(body));
      insert('moomu:test:bad','chat',{kind:'chat',platform:'twitch',actor:{id:'9999',displayName:'Test'}});
      insert('sub','subscriber',{kind:'subscriber',platform:'kick'});
      insert('gift','communityGift',{kind:'communityGift',platform:'youtube',amount:4,actor:{id:'youtube:x',displayName:'A'}});
      insert('online','other',{rawType:'stream.online',platform:'twitch'});
      this.sql.exec("INSERT INTO history_events (id,at,kind,amount) VALUES ('old',?,'follow',1)",end-100);
      for(let i=0;i<150;i++) {
        const at = end-i*3300000;
        this.sql.exec("INSERT INTO stream_recaps (started_at,body) VALUES (?,?)",at,JSON.stringify({startedAt:at,endedAt:at+1000,follows:0,subs:0,gifted:0,bits:0,raids:0,raiders:0,tips:0,redemptions:0,chatLines:2,chatters:1}));
        this.sql.exec("INSERT INTO viewer_samples (at,viewers) VALUES (?,3)",at);
      }
      return new Response("ok");
    }
    return super.fetch(req);
  }
}
`;
const file = name=>resolve(dir,name);
const mf = new Miniflare(convertV4MiniflareOptions({host:'127.0.0.1',port:0,workers:[{
  name:'analytics-check', compatibilityDate:'2026-11-01',
  modules:[{type:'ESModule',path:file('fixture.js'),contents:wrapper},
    {type:'ESModule',path:file('index.js')}, {type:'CompiledWasm',path:file('index_bg.wasm')}],
  durableObjects:{CHANNEL:{className:'ChannelDo',useSQLite:true},ACCOUNT:{className:'AccountDo',useSQLite:true},DIRECTORY:{className:'DirectoryDo',useSQLite:true}},
  async outboundService(){throw Error('Unexpected outbound request')},
}]}));
try {
  const ns=await mf.getDurableObjectNamespace('CHANNEL','analytics-check');
  const key='twitch:900', stub=ns.get(ns.idFromName(key));
  const get=async path=>{
    const r=await stub.fetch('https://moomu.invalid/'+path,{headers:{'X-Moomu-Access':'owner','X-Moomu-Channel':key}});
    const text=await r.text();
    assert.equal(r.status,200,text.slice(0,500));
    return text;
  };
  // Initialize existing schema migrations before timing normal navigation.
  await get('streams');
  await get('seed');
  const times=[];
  for(const days of [30,7,0,30,30]){
    const start=performance.now();
    const path='stats?days='+days+'&tz=0&end=0';
    const text=await get(path+(baseline?'':'&view=overview'));
    const streams=baseline?await get('streams'):'';
    const s=JSON.parse(text);
    const ms=Math.round(performance.now()-start);
    if(days===30)times.push(ms);
    console.log(days+' days',ms+' ms',Buffer.byteLength(text+streams)+' bytes');
    assert.equal(s.totals.subs,1);
    assert.equal(s.totals.gifted,4);
    assert.equal(s.totals.follows,1);
    assert.equal(s.totals.chatters,300);
    assert.equal(s.totals.chat,s.series.reduce((a,d)=>a+d.chat,0));
    assert.equal(s.streams[0].endedAt,null);
    if(!days)assert.equal(s.totals.chat,n);
    if(!baseline){
      assert.equal(s.streams.length,8);
      assert(!('viewers' in s || 'heatmap' in s || 'commands' in s));
      assert.equal(s.topGifters[0].platform,'youtube');
      assert.equal(s.byPlatform.reduce((total,p)=>total+p.chat,0),s.totals.chat);
      if(days===7){
        const full=JSON.parse(await get(path));
        for(const field of ['series','previousSeries','totals','previous','newChatters','topChatters','topGifters','topRaiders'])
          assert.deepEqual(s[field],full[field],field);
        assert.equal(full.streams.length,151);
        assert(full.heatmap && full.viewers && full.commands);
      }
    }
  }
  console.log(n,'messages, median 30-day overview',times.sort((a,b)=>a-b)[1]+' ms');
} finally {await mf.dispose()}
