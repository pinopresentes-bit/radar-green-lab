"use strict";
const {test}=require("node:test"),a=require("node:assert/strict");
const {plan,collect,compact,windows,metric,selectHistory,resolve,agenda}=require("./corner-agenda-collector.cjs");
const now=Date.parse("2026-12-16T05:00Z"),at=m=>new Date(now+m*60000).toISOString();
const game=(id,m)=>({id:String(id),home:"A"+id,away:"B"+id,state:"pre",start:at(m)});
function seed(g,h=1,v=2){
 return {id:Number(g.id),starting_at_timestamp:Date.parse(g.start)/1000,state:{developer_name:"NS"},
 participants:[{id:h,name:g.home,meta:{location:"home"}},{id:v,name:g.away,meta:{location:"away"}}]};
}
const g=game(42,100),page=(data,has_more=false)=>({data,pagination:{has_more}});
const stats=(x,y)=>[x,y].map((value,i)=>({type_id:34,participant_id:i+1,data:{value}}));
function fixture(id=7){
 return {...seed(game(id,-1000-id)),state:{developer_name:"FT"},statistics:stats(2,1),
 periods:[{type_id:1,id:14,ended:12,ticking:false,statistics:stats(2,1)},{type_id:2,id:15,ended:13,ticking:false,statistics:stats(0,0)}],
 timeline:[2,10,7].map((minute,i)=>({id:i+1,fixture_id:id,period_id:14,participant_id:i===2?2:1,type_id:126,minute}))};
}
const query=async path=>path.startsWith("fixtures/date")?page([seed(g)]):page(Array.from({length:11},(_,i)=>fixture(i+1)));
test("72h, prazo e prioridade",()=>{
 a.deepEqual(plan([game(1,4321),game(2,4320),game(3,20),game(4,40),game(5,30),game(6,121)],now,{}).map(g=>g.id),["5","4","6","2"]);
 a.equal(plan([g],now,{42:{...g,status:"historical_coverage",samples:[],checkedAt:at(-10)}}).length,0);
 a.equal(plan([g],now,{42:{...g,status:"historical_coverage",samples:[],checkedAt:at(-21)}}).length,1);
 a.equal(agenda([{generated_at_utc:at(-181),games:[g]}],now).length,0);
});
test("shared fixtures, 5/10, minutes and sides",async()=>{
 const r=await collect({games:[g],now,query}),e=r.entries[42];
 a.equal(e.status,"historical_coverage");a.equal(e.samples[0].records.length,10);
 a.deepEqual(e.teams[0].map(w=>w.located),[5,10]);
 const [h,v]=e.samples.map(s=>s.records[0]);
 a.equal(h.key,v.key);a.deepEqual(h.minutes,[[2,10],[7]]);a.deepEqual(v.minutes,[[7],[2,10]]);
 a.deepEqual(v.ht,[1,2]);a.equal(v.venue,"away");a.equal(v.opponent,"A1");
 a.ok(!/participant_id|api_token|timeline"|opponentId|teamId|fixture_id/.test(JSON.stringify(r)));
 const m=e.teams[0][1].groups;
 a.equal(m.find(x=>x.scope==="own").lines[1].unknown,10);
 a.equal(m.find(x=>x.scope==="ceded").lines[1].no,10);
 a.equal(m[0].lines[1].yes,10);a.equal(m[0].lines[2].unknown,10);
});
test("incomplete data are not zeros",()=>{
 const f=fixture(),rows=selectHistory([{...f,timeline:[]}],1,now/1000);
 a.equal(compact(rows[0]).minutes,null);
 a.equal(metric(rows,"early","own",.5).n,0);a.equal(metric(rows,"ht","own",.5).n,1);
 a.equal(windows(rows,false)[0].located,0);
 a.deepEqual(selectHistory([f,f],1,now/1000),[null]);a.equal(resolve(g,[seed(g),seed(g)],true),null);
 a.equal(resolve(g,[seed({...g,away:g.away+" W"})],true),null);
});
test("HTTP failure keeps previous date and redacts details",async()=>{
 const previous=(await collect({games:[g],now,query})).entries;
 const r=await collect({games:[g],now:now+50*60000,previous,query:async()=>{throw Error("private failure")}});
 a.equal(r.entries[42].checkedAt,at(0));a.equal(r.entries[42].refreshError,"NETWORK_OR_SCHEMA");
 a.equal(JSON.stringify(r).includes("private failure"),false);
});
test("cache per date and team, 10 calls max, remainder deferred",async()=>{
 const games=Array.from({length:12},(_,i)=>game(i+1,200+i));let calls=0;
 const r=await collect({games,now,query:async p=>{
  calls++;return p.startsWith("fixtures/date")?page(games.map((x,i)=>seed(x,1,i+2))):page([]);
 }});
 a.equal(calls,10);a.equal(r.coverage.attempted,8);a.equal(r.coverage.deferred,4);
 a.equal(plan(games,now+60000,r.entries)[0].id,"9");
});
test("stop on rate limit, no apparent zeros from pagination",async()=>{
 const r=await collect({games:[g,game(2,105)],now,query:async()=>{throw Error("HTTP_429")}});
 a.equal(r.coverage.requests,1);a.equal(r.coverage.deferred,1);
 const x=await collect({games:[g],now,query:async()=>page([seed(g)],true)});
 a.equal(x.entries[42].status,"identity_unresolved");
});
