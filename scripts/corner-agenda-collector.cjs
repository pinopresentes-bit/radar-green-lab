"use strict";
// Publishes derived frequencies and compact match summaries when redistribution was explicitly authorized.
// No API key, raw events, fixture response, or provider team IDs are written.
const fs=require("node:fs");
const {matchRecord}=require("./sportmonks-history.cjs");
const {createHash}=require("node:crypto");
const key=(kind,id)=>createHash("sha256").update(kind+":"+id).digest("hex").slice(0,20);
const GROUPS=[
 ["early","total",[.5,1.5,2.5,-1.5,-2.5]],
 ["early","own",[.5,1.5,2.5]],
 ["early","ceded",[.5,1.5,2.5]],
 ["ht","total",[2.5,3.5,4.5,5.5,-3.5,-4.5,-5.5]],
 ["ht","own",[.5,1.5,2.5,3.5]],
 ["second","total",[2.5,3.5,4.5,5.5]],
 ["ft","total",[6.5,7.5,8.5,9.5,10.5]]
];
const norm=s=>String(s??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
function sides(f){
 const p=f?.participants;
 if(!Array.isArray(p))return null;
 const h=p.filter(t=>t?.meta?.location==="home"),a=p.filter(t=>t?.meta?.location==="away");
 if(h.length!==1||a.length!==1||!Number.isSafeInteger(h[0].id)||!Number.isSafeInteger(a[0].id)||h[0].id===a[0].id)return null;
 return [h[0],a[0]];
}
// Exact aliases only. Do not strip W, U21, II or club suffixes globally.
const aliases=new Map([["afcbournemouth","bournemouth"],["fcmachidazelvia","machidazelvia"]]);
function sameTeam(a,b){
 const name=x=>aliases.get(norm(x))||norm(x);
 return Boolean(name(a))&&name(a)===name(b);
}
const nativeId=f=>"sm-"+key("fixture",f.id);
const isNative=id=>/^sm-[a-f0-9]{20}$/.test(String(id??""));
function sameFixture(a,b){
 return sameTeam(a.home,b.home)&&sameTeam(a.away,b.away)&&Math.abs(Date.parse(a.start)-Date.parse(b.start))<=60000;
}
function identify(g,fixtures,complete){
 // A provider-native stable ID can be resolved from a partial calendar;
 // an external name/time lookup still requires a complete result set.
 if(!complete&&!isNative(g.id))return null;
 const matches=fixtures.filter(f=>{
  const s=sides(f);
  return Number.isSafeInteger(f?.id)&&(!isNative(g.id)||nativeId(f)===g.id)&&s&&sameTeam(s[0].name,g.home)&&sameTeam(s[1].name,g.away)&&
   Number.isSafeInteger(f.starting_at_timestamp)&&Math.abs(f.starting_at_timestamp*1000-Date.parse(g.start))<=60000;
 });
 return matches.length===1?matches[0]:null;
}
function nativeAgenda(rows,now){
 const grouped=new Map();
 for(const f of rows){
  if(!Number.isSafeInteger(f?.id)||!Number.isSafeInteger(f.starting_at_timestamp))continue;
  const id=nativeId(f);const list=grouped.get(id)||[];list.push(f);grouped.set(id,list);
 }
 return [...grouped.entries()].flatMap(([id,list])=>{
  if(list.length!==1)return [];
  const f=list[0],p=sides(f),start=f.starting_at_timestamp*1000;
  if(!p||!p[0].name||!p[1].name||f.state?.developer_name!=="NS"||start<=now||start>now+72*HOUR)return [];
  return [{id,home:p[0].name,away:p[1].name,start:new Date(start).toISOString(),state:"pre",source:"Sportmonks"}];
 });
}
// Keep an existing native identity if the external calendar later recovers.
// Otherwise prefer an existing external match; do not create two entries.
function mergeNative(external,native,known={}){
 const games=[...external],published=[];
 for(const g of native){
  const hits=games.filter(x=>sameFixture(x,g));
  if(hits.length && !sameGame(g,known[g.id]) && hits.some(x=>sameGame(x,known[x.id])&&known[x.id].status==="historical_coverage"))continue;
  if(hits.length)for(const x of hits)games.splice(games.indexOf(x),1);
  games.push(g);published.push(g);
 }
 return {games:games.sort((a,b)=>Date.parse(a.start)-Date.parse(b.start)),published};
}
function resolve(g,fixtures,complete){
 return sides(identify(g,fixtures,complete))?.map(t=>t.id)??null;
}
function selectHistory(rows,id,cutoff){
 const map=new Map(),duplicates=new Set();
 for(const f of rows){
  if(!Number.isSafeInteger(f?.id)||!Array.isArray(f.participants)||!f.participants.some(t=>t.id===id)||!["FT","FINISHED"].includes(f.state?.developer_name)||!Number.isSafeInteger(f.starting_at_timestamp)||f.starting_at_timestamp>=cutoff)continue;
  if(map.has(f.id))duplicates.add(f.id);else map.set(f.id,f);
 }
 return [...map.values()].sort((a,b)=>b.starting_at_timestamp-a.starting_at_timestamp||b.id-a.id).slice(0,10).map(f=>{
  const pair=sides(f);
  if(duplicates.has(f.id)||!pair)return null; // keep the slot in the sample
  const r=matchRecord(f,id);
  return r?{...r,opponent:pair.find(t=>t.id!==id)?.name??null}:null;
 });
}
function metric(rs,period,scope,line){
 let yes=0,no=0,unknown=0,missing=0;
 for(const r of rs){
  let lo,hi;
  if(period==="early"){
   const b=r?.earlyBounds;
   if(b){
    const bounds=scope==="total"?[b.own,b.ceded]:[b[scope]];
    lo=bounds.reduce((sum,x)=>sum+x.min,0);
    hi=bounds.reduce((sum,x)=>sum+x.max,0);
   }
  }else{
   const b=r?.[period];if(b)lo=hi=scope==="total"?b.own+b.ceded:b[scope];
  }
  if(!Number.isFinite(lo)||!Number.isFinite(hi)){missing++;continue;}
  const test=x=>line>0?x>line:x<Math.abs(line);
  if(test(lo)!==test(hi))unknown++;else if(test(lo))yes++;else no++;
 }
 return {yes,no,unknown,missing,n:yes+no+unknown};
}
function windows(records,complete){
 return [5,10].map(n=>{
  const rs=complete?records.slice(0,n):[];
  return {requested:n,located:rs.length,paginationComplete:complete,groups:GROUPS.map(([period,scope,lines])=>({period,scope,lines:lines.map(line=>({line,...metric(rs,period,scope,line)}))}))};
 });
}
// Completion is specific to Corner 10, not to HT/FT availability.
// An unresolved minute-10 boundary may leave a line unknown.
function corner10Status(teams){
 const checks=[];
 for(let side=0;side<2;side++)for(const n of [5,10]){
  const w=teams?.[side]?.find(x=>x.requested===n);
  for(const scope of ["own","ceded","total"])for(const line of [.5,1.5]){
   const f=w?.groups?.find(g=>g.period==="early"&&g.scope===scope)?.lines?.find(x=>x.line===line);
   checks.push({available:!!(w?.paginationComplete&&f?.n>0),
    full:!!(w?.paginationComplete&&w.located===n&&f?.n===n&&f.unknown===0&&f.missing===0&&f.yes+f.no===n)});
  }
 }
 return checks.every(c=>c.full)?"complete":checks.some(c=>c.available)?"partial":"unavailable";
}
function agenda(sources,now){
 const all=new Map();
 for(const src of sources){
  const stamp=Date.parse(src.generated_at_utc);if(!Number.isFinite(stamp)||now-stamp>3*3600000||stamp>now+60000)continue;
  for(const g of src.games??[]){
   if(!g.id||!/^\d+$/.test(String(g.id))||!g.home||!g.away||!Number.isFinite(Date.parse(g.start)))continue;
   const old=all.get(String(g.id));if(!old||stamp>=old.stamp)all.set(String(g.id),{...g,id:String(g.id),stamp});
  }
 }
 return [...all.values()].filter(g=>g.state==="pre"&&Date.parse(g.start)>now+20*60000).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
}
// Only publish the fields needed to check the frequencies. A null chronology
// and a complete chronology with two empty lists have different meanings.
function compact(r){
 if(!r)return null;
 const pair=p=>p?[p.own,p.ceded]:null;
 return {key:key("fixture",r.id),date:r.date,venue:r.venue,opponent:r.opponent,
  ht:pair(r.ht),second:pair(r.second),ft:pair(r.ft),minutes:r.chronology?["own","ceded"].map(team=>
   r.chronology.filter(e=>e.half===1&&e.team===team&&e.minute<=10).map(e=>e.minute)):null,
  reason:r.earlyReason};
}
const MIN=60000, HOUR=60*MIN, DAY=24*HOUR, CAP=10;
const sameGame=(g,p)=>p&&g.home===p.home&&g.away===p.away&&Date.parse(g.start)===Date.parse(p.start);
function plan(games,now,previous){
 const queue=[];
 for(const g of games){
  const left=Date.parse(g.start)-now;
  const p=sameGame(g,previous[g.id])?previous[g.id]:null;
  // One-time migration of published pilot histories to the new audit format.
  const migrate=p?.status==="historical_coverage"&&!p.samples;
  if(g.state!=="pre"||!(left>20*MIN&&left<=(migrate?96:72)*HOUR))continue;
  const urgent=left<=120*MIN, final=left<=60*MIN;
  const age=now-Date.parse(p?.lastAttemptAt||p?.checkedAt);
  const good=p?.status==="historical_coverage"&&corner10Status(p.teams)==="complete"&&!p.refreshError;
  const ttl=urgent?(final?25:45)*MIN:good?18*HOUR:6*HOUR;
  const entered=urgent&&Date.parse(p?.lastAttemptAt||p?.checkedAt)<Date.parse(g.start)-(final?60:120)*MIN;
  if(!migrate&&!entered&&age>=0&&age<ttl)continue;
  queue.push({g,rank:urgent?0:migrate?1:!p?2:3,stamp:Date.parse(p?.lastAttemptAt||p?.checkedAt)||0});
 }
 return queue.sort((a,b)=>a.rank-b.rank||Number(isNative(b.g.id))-Number(isNative(a.g.id))||(a.rank===3?a.stamp-b.stamp:0)||Date.parse(a.g.start)-Date.parse(b.g.start)).map(x=>x.g);
}
function safeError(e){return /^(HTTP_\d{3}|REQUEST_CAP|SCHEMA_INVALID|SECRET_NOT_RESOLVED)$/.test(e?.message)?e.message:"NETWORK_OR_SCHEMA";}
function reader(query){
 let calls=0,halted=false;
 const cache=new Map();
 async function pages(path,params,max=2){
  const k=JSON.stringify([path,params]);
  if(cache.has(k))return cache.get(k);
  const rows=[];
  for(let page=1;page<=max;page++){
   if(calls>=CAP||halted)throw Error("REQUEST_CAP");
   calls++;
   let body;
   try{body=await query(path,{...params,per_page:50,page});}
   catch(e){if(/^HTTP_(401|403|429)$/.test(safeError(e)))halted=true;throw e;}
   if(!Array.isArray(body?.data))throw Error("SCHEMA_INVALID");
   rows.push(...body.data);
   if(body.pagination?.has_more===false){
    const result={rows,complete:true};cache.set(k,result);return result;
   }
   if(body.pagination?.has_more!==true)break;
  }
  // Incomplete pagination is not a reusable complete response.
  return {rows,complete:false};
 }
 async function find(g,detail=false){
  const date=new Date(g.start).toISOString().slice(0,10);
  const path="fixtures/date/"+date;
  const include=detail?"participants;state;statistics;periods.statistics;timeline":"participants;state";
  // One calendar per date, shared by the whole batch. Fall back to narrower
  // lookup on busy dates. Never identify a fixture from a truncated list.
  let data=await pages(path,{include});
  if(isNative(g.id)){
   const fixture=identify(g,data.rows,data.complete);
   if(fixture)return {fixture,returned:data.rows.length,complete:data.complete};
  }
  if(!data.complete)data=await pages(path,{include,filters:"participantSearch:"+g.home});
  return {fixture:identify(g,data.rows,data.complete),returned:data.rows.length,complete:data.complete};
 }
 return {pages,find,get calls(){return calls},get remaining(){return halted?0:CAP-calls}};
}
async function discoverNative(feed,now){
 const dates=[...new Set([now,now+120*MIN].map(t=>new Date(t).toISOString().slice(0,10)))];
 const rows=[],checks=[];
 for(const date of dates){
  try{
   const d=await feed.pages("fixtures/date/"+date,{include:"participants;state"});
   rows.push(...d.rows);checks.push({date,returned:d.rows.length,complete:d.complete});
  }catch(e){checks.push({date,error:safeError(e),complete:false});if(!feed.remaining)break;}
 }
 return {generated_at_utc:new Date(now).toISOString(),source:"Sportmonks (agenda autorizada)",coverage:{requests:dates.length,failed:checks.filter(x=>x.error).length,partial:checks.length!==dates.length||checks.some(x=>!x.complete),checks},games:nativeAgenda(rows,now)};
}
async function study(g,feed,now,coverage){
 const {fixture,returned,complete}=await feed.find(g);
 const ids=sides(fixture)?.map(t=>t.id);
 if(!ids)return {status:"identity_unresolved",identityCheck:{returned,paginationComplete:complete}};
 if(fixture.state?.developer_name&&fixture.state.developer_name!=="NS")return {status:"schedule_pending"};
 coverage.matched++;
 const teams=[],samples=[],cutoff=Math.floor(now/1000);
 const day=t=>new Date(t).toISOString().slice(0,10);
 for(const id of ids){
  const {rows,complete}=await feed.pages("fixtures/between/"+day(now-89*DAY)+"/"+day(now)+"/"+id,
   {include:"participants;state;statistics;periods.statistics;timeline",order:"desc"});
  const records=complete?selectHistory(rows,id,cutoff):[];
  teams.push(windows(records,complete));
  samples.push({team:key("team",id),records:records.map(compact)});
 }
 const useful=samples.every(s=>s.records.some(r=>r?.ht||r?.ft));
 if(useful)coverage.studied++;
 return {status:useful?"historical_coverage":"history_incomplete",corner10Status:corner10Status(teams),teams,samples};
}
async function collect({games,query,now,previous={},feed=reader(query)}){
 const retained=Object.fromEntries(Object.entries(previous).filter(([,v])=>Date.parse(v.start)>now-3*DAY));
 const queue=plan(games,now,retained);
 const coverage={attempted:0,matched:0,studied:0,failed:0,partial:true,due:queue.length,corner10Complete:0,corner10Partial:0,corner10Unavailable:0};
 for(const g of queue.slice(0,3)){
  if(!feed.remaining)break;
  const checkedAt=new Date(now).toISOString();
  const base={id:g.id,home:g.home,away:g.away,start:g.start,checkedAt,source:"Sportmonks",independentVerified:false};
  let result;
  try{result=await study(g,feed,now,coverage);}
  catch(e){
   const reason=safeError(e);
   if(reason==="REQUEST_CAP")break; // leave unattempted work due
   coverage.failed++;result={status:"source_error",reason};
  }
  coverage.attempted++;
  const old=retained[g.id];
  const c10=result.corner10Status??"unavailable";
  coverage[c10==="complete"?"corner10Complete":c10==="partial"?"corner10Partial":"corner10Unavailable"]++;
  const regress=corner10Status(old?.teams)==="complete"&&c10!=="complete";
  if(sameGame(g,old)&&old.status==="historical_coverage"&&(regress||["source_error","history_incomplete","identity_unresolved"].includes(result.status))){
   retained[g.id]={...old,lastAttemptAt:checkedAt,refreshError:regress?"corner10_refresh_incomplete":result.reason||result.status};
  }else retained[g.id]={...base,...result,corner10Status:c10};
 }
 coverage.deferred=queue.length-coverage.attempted;
 coverage.requests=feed.calls;
 return {generatedAt:new Date(now).toISOString(),source:"Sportmonks",coverage,entries:retained};
}
async function main(){
 if(process.env.CORNER_PUBLIC_DISPLAY_AUTHORIZED!=="true")throw Error("PUBLIC_DISPLAY_NOT_AUTHORIZED");
 const token=process.env.SPORT_KEY;if(!token)throw Error("SECRET_NOT_RESOLVED");
 const path="data/corner-auto-study.json",now=Date.now();
 const read=p=>JSON.parse(fs.readFileSync(p,"utf8"));
 const sources=["data/radar-snapshot.json","corner-lab-pro/agenda-extra.json"].flatMap(p=>{try{return [read(p)]}catch{return []}});
 const previous=fs.existsSync(path)?read(path).entries:{};
 if(!previous||typeof previous!=="object"||Array.isArray(previous))throw Error("SCHEMA_INVALID");
 let calls=0;
 async function query(path,params){
  if(calls>=10)throw Error("REQUEST_CAP");calls++;
  const u=new URL("https://api.sportmonks.com/v3/football/"+path);u.searchParams.set("api_token",token);
  for(const [k,v] of Object.entries(params))u.searchParams.set(k,String(v));
  const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error("HTTP_"+r.status);
  const body=await r.json();if(!Array.isArray(body.data))throw Error("SCHEMA_INVALID");return body;
 }
 const {register,audit}=require("./corner-audit.cjs");
 const ledgerPath="data/corner-audit.json";
 const ledger=fs.existsSync(ledgerPath)?read(ledgerPath).entries:{};
 if(!ledger||typeof ledger!=="object"||Array.isArray(ledger))throw Error("SCHEMA_INVALID");
 const feed=reader(query);
 register(ledger,previous);
 const external=agenda(sources,now);
 // ESPN snapshots may be late or omit entire competitions. Discover upcoming
 // fixtures directly with the contracted provider, without requiring ESPN IDs.
 const native=await discoverNative(feed,now);
 const {games,published}=mergeNative(external,native.games,{...ledger,...previous});
 const studyDue=plan(games,now,previous).length>0;
 // Give pending upcoming histories the request budget before retrospective audits.
 // If no study is due, use the budget for audits. The same hard cap applies.
 let audits=studyDue?null:await audit(ledger,feed,now);
 const result=await collect({games,feed,now,previous});
 if(studyDue){
  audits=await audit(ledger,feed,now);
  result.coverage.requests=feed.calls;
 }
 result.coverage.audits=audits;
 result.nativeAgenda={...native,games:published};
 register(ledger,result.entries);
 const archive={source:"Sportmonks",entries:ledger};
 fs.writeFileSync(ledgerPath,JSON.stringify(archive)+"\n");
 fs.writeFileSync(path,JSON.stringify(result)+"\n");
 console.log("CORNER_AUTO_COVERAGE",JSON.stringify(result.coverage),"requests",calls);
}
async function test(){
 const a=require("node:assert/strict"),now=Date.parse("2026-12-16T12:00Z");
 const g={id:"1",home:"Liverpool",away:"AFC Bournemouth",start:"2026-12-16T13:00Z",state:"pre",league:"eng.league_cup"};
 const participants=[{id:1,name:g.home,meta:{location:"home"}},{id:2,name:g.away,meta:{location:"away"}}];
 const f={id:22,participants,starting_at_timestamp:Date.parse(g.start)/1000};
 a.deepEqual(resolve(g,[f],true),[1,2]);a.equal(resolve(g,[f,f],true),null);a.equal(resolve(g,[f],false),null);a.equal(resolve({...g,start:"2026-12-16T14:00Z"},[f],true),null);
 a.equal(agenda([{generated_at_utc:new Date(now).toISOString(),games:[g]}],now).length,1);a.equal(agenda([{generated_at_utc:"2026-12-15T12:00Z",games:[g]}],now).length,0);
 const rec={earlyBounds:{own:{min:1,max:2},ceded:{min:0,max:0}},ht:{own:2,ceded:1},ft:{own:5,ceded:3}};
 a.deepEqual(metric([rec,null],"early","total",-1.5),{yes:0,no:0,unknown:1,missing:1,n:1});
 a.equal(metric([rec],"early","total",-2.5).yes,1);
 a.equal(metric([rec],"ht","total",2.5).yes,1);a.equal(metric([rec],"ht","own",2.5).no,1);a.equal(metric([rec],"ft","total",7.5).yes,1);
 a.equal(windows([],true)[0].groups[0].lines[0].n,0);
 let calls=0;const result=await collect({games:[g],now,query:async()=>{calls++;return {data:calls===1?[f]:[],pagination:{has_more:false}}}});
 a.equal(calls,3);a.equal(result.entries["1"].status,"history_incomplete");a.equal(result.coverage.matched,1);
 const bad=await collect({games:[g],now,query:async()=>({data:[],pagination:{has_more:false}})});a.equal(bad.entries["1"].status,"identity_unresolved");
 a.equal((await collect({games:[g],now,query:async()=>{throw Error("HTTP_429")}})).entries["1"].reason,"HTTP_429");
 const saved={...g,checkedAt:new Date(now-7200000).toISOString(),status:"historical_coverage",samples:[{},{}]};
 const refresh=await collect({games:[g],previous:{"1":saved},now,query:async()=>({data:[],pagination:{has_more:false}})});
 a.equal(refresh.entries["1"].refreshError,"identity_unresolved");
 a.equal(refresh.entries["1"].checkedAt,saved.checkedAt);
 a.equal(metric([rec],"second","total",2.5).missing,1);
 a.equal(metric([{second:{own:1,ceded:2}}],"second","total",2.5).yes,1);
 let retryCalls=0;
 const retry=reader(async()=>({data:[],pagination:{has_more:++retryCalls===1}}));
 a.equal((await retry.pages("test",{},1)).complete,false);
 a.equal((await retry.pages("test",{},1)).complete,true);
 a.equal(retryCalls,2);
 const batch=await collect({games:[1,2,3,4].map(i=>({...g,id:String(i)})),now,query:async()=>({data:[],pagination:{has_more:false}})});
 a.equal(batch.coverage.attempted,3);a.equal(batch.coverage.deferred,1);
 const ng={...g,id:"sm-12345678901234567890"};
 a.equal(mergeNative([g],[ng],{}).games[0].id,ng.id);
 a.equal(mergeNative([g],[ng],{"1":saved}).games[0].id,g.id);
 a.equal(plan([g,ng],now,{})[0].id,ng.id);
 console.log("Collector checks passed including refresh protection and second half");
}
module.exports={resolve,agenda,selectHistory,metric,windows,corner10Status,collect,compact,plan,reader,identify,sides,sameGame,safeError,nativeAgenda,mergeNative,discoverNative};
if(require.main===module)(process.argv.includes("--self-test")?test():main()).catch(e=>{console.error(e.message==="PUBLIC_DISPLAY_NOT_AUTHORIZED"?e.message:safeError(e));process.exitCode=1;});

