"use strict";
const {test}=require("node:test"),a=require("node:assert/strict");
const {plan,collect,compact,windows,corner10Status,metric,selectHistory,resolve,agenda}=require("./corner-agenda-collector.cjs");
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
test("batch of three, cache per date and team, remainder deferred",async()=>{
 const games=Array.from({length:12},(_,i)=>game(i+1,200+i));let calls=0;
 const r=await collect({games,now,query:async p=>{
  calls++;return p.startsWith("fixtures/date")?page(games.map((x,i)=>seed(x,1,i+2))):page([]);
 }});
 a.equal(calls,5);a.equal(r.coverage.attempted,3);a.equal(r.coverage.deferred,9);
 a.equal(plan(games,now+60000,r.entries)[0].id,"4");
});
test("stop on rate limit, no apparent zeros from pagination",async()=>{
 const r=await collect({games:[g,game(2,105)],now,query:async()=>{throw Error("HTTP_429")}});
 a.equal(r.coverage.requests,1);a.equal(r.coverage.deferred,1);
 const x=await collect({games:[g],now,query:async()=>page([seed(g)],true)});
 a.equal(x.entries[42].status,"identity_unresolved");
});
const {outcomes,observed,register,pending,audit}=require("./corner-audit.cjs");
const {nativeAgenda,mergeNative,discoverNative,reader,identify}=require("./corner-agenda-collector.cjs");
test("native calendar recovers games missing from ESPN; no raw IDs published",async()=>{
 const f=seed(g),feed=reader(async()=>page([f]));
 const n=await discoverNative(feed,now);
 a.equal(n.games.length,1);a.match(n.games[0].id,/^sm-[a-f0-9]{20}$/);a.equal(n.coverage.partial,false);
 const x=n.games[0];a.equal(identify(x,[f],false),f);
 a.equal(identify(x,[{...f,id:999}],true),null);a.equal(identify(x,[f,f],true),null);
 a.equal(nativeAgenda([f,f],now).length,0);
 a.equal(nativeAgenda([{...f,state:{developer_name:"POSTP"}}],now).length,0);
 a.equal(mergeNative([],n.games).games[0].id,x.id);
 a.equal(mergeNative([g],n.games).published.length,1);
 a.equal(mergeNative([g],n.games).games[0].id,x.id);
 a.equal(mergeNative([g],n.games,{[g.id]:{...g,status:"historical_coverage"}}).published.length,0);
 a.equal(mergeNative([g],n.games,{[x.id]:x}).games[0].id,x.id);
 const r=await collect({games:n.games,now,feed});a.equal(r.coverage.matched,1);
 a.ok(!JSON.stringify(n).includes("participant_id"));
});
test("partial discovery never becomes an authoritative empty calendar",async()=>{
 const f=seed(g),n=await discoverNative(reader(async()=>page([f],true)),now);
 a.equal(n.coverage.partial,true);a.equal(n.games.length,0); // duplicate native id rejected
 const denied=await discoverNative(reader(async()=>{throw Error("HTTP_403");}),now);
 a.equal(denied.coverage.partial,true);a.equal(denied.coverage.failed,1);
});
test("HT and FT are separate, 10th minute may change only one result",()=>{
 const f=fixture(),ht={...f,state:{developer_name:"HT"},periods:f.periods.slice(0,1)};
 const r=observed(ht);
 a.deepEqual(r.ht,[2,1]);a.equal(r.ft,null);a.deepEqual(r.total,[2,3]);
 a.deepEqual(r.lines,[true,true,null]);a.deepEqual(observed(f).lines,r.lines);
 a.deepEqual(observed({...f,timeline:[]}).lines,[null,null,null]);
 a.deepEqual(outcomes([[],[]]).lines,[false,false,false]);
 a.equal(observed({...ht,state:{developer_name:"INPLAY_1ST_HALF"}}),null);
 a.equal(observed({...ht,periods:[{...ht.periods[0],ticking:true}]}),null);
 a.equal(observed({...ht,timeline:[...f.timeline,{...f.timeline[0],minute:9}]}).minutes,null);
});
test("one record without a signal, durable HT, FT and pending",async()=>{
 const e={...g,status:"identity_unresolved",checkedAt:at(0)},ledger={};
 register(ledger,{42:e});register(ledger,{42:e});
 a.equal(Object.keys(ledger).length,1);a.equal(pending(ledger[42],now+145*60000),false);
 const run=(m,f)=>audit(ledger,{remaining:10,find:async()=>({fixture:f})},now+m*60000);
 await run(149,{...fixture(),state:{developer_name:"HT"}});
 a.equal(ledger[42].result.stage,"HT");
 await run(217,fixture());a.equal(ledger[42].result.stage,"FT");
 a.equal(ledger[42].interval.stage,"HT");
 a.equal(pending(ledger[42],now+900*60000),false);
 a.equal(pending({...e,start:at(-5000)},now),true);
});


test("Corner 10 status never uses HT/FT as early evidence",async()=>{
 const noEarly=async path=>path.startsWith("fixtures/date")?page([seed(g)]):page(Array.from({length:11},(_,i)=>({...fixture(i+1),timeline:[]})));
 const unclear=await collect({games:[g],now,query});
 a.equal(unclear.entries[42].corner10Status,"partial");
 a.equal(unclear.coverage.corner10Partial,1);
 const missing=await collect({games:[g],now,query:noEarly});
 a.equal(missing.entries[42].status,"historical_coverage");
 a.equal(missing.entries[42].corner10Status,"unavailable");
 a.equal(missing.coverage.corner10Unavailable,1);
 const exact=async path=>path.startsWith("fixtures/date")?page([seed(g)]):page(Array.from({length:11},(_,i)=>{const f=fixture(i+1);return {...f,timeline:f.timeline.map(e=>({...e,minute:e.minute===10?9:e.minute}))}}));
 const full=await collect({games:[g],now,query:exact});
 a.equal(full.entries[42].corner10Status,"complete");a.equal(full.coverage.corner10Complete,1);
 a.equal(corner10Status(full.entries[42].teams),"complete");
 const refresh=await collect({games:[g],now:now+50*60000,previous:full.entries,query:noEarly});
 a.equal(refresh.entries[42].checkedAt,at(0));
 a.equal(refresh.entries[42].refreshError,"corner10_refresh_incomplete");
});
test("ten-request cap remains enforced even with paginated histories",async()=>{
 const games=[1,2,3].map(i=>game(i,200+i));let calls=0;
 const r=await collect({games,now,query:async(p,params)=>{
  calls++;return p.startsWith("fixtures/date")?page(params.page===1?games.map((g,i)=>seed(g,2*i+1,2*i+2)):[],params.page===1):page([],params.page===1);
 }});
 a.equal(calls,10);a.equal(r.coverage.requests,10);
 a.ok(r.coverage.attempted<=3);a.ok(r.coverage.deferred>=1);
});
