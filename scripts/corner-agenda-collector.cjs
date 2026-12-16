"use strict";
// Publishes only derived frequency counts when redistribution was explicitly authorized.
// No API key, raw events, fixture response, or provider team IDs are written.
const fs=require("node:fs");
const {matchRecord}=require("./sportmonks-history.cjs");
const GROUPS=[
 ["early","total",[.5,1.5,2.5,-1.5,-2.5]],
 ["ht","total",[2.5,3.5,4.5,5.5,-3.5,-4.5,-5.5]],
 ["ht","own",[.5,1.5,2.5,3.5]],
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
function resolve(g,fixtures,complete){
 if(!complete)return null;
 const matches=fixtures.filter(f=>{
  const s=sides(f);
  return Number.isSafeInteger(f?.id)&&s&&norm(s[0].name)===norm(g.home)&&norm(s[1].name)===norm(g.away)&&
   Number.isSafeInteger(f.starting_at_timestamp)&&Math.abs(f.starting_at_timestamp*1000-Date.parse(g.start))<=60000;
 });
 return matches.length===1?sides(matches[0]).map(t=>t.id):null;
}
function selectHistory(rows,id,cutoff){
 const map=new Map(),duplicates=new Set();
 for(const f of rows){
  if(!Number.isSafeInteger(f?.id)||!Array.isArray(f.participants)||!f.participants.some(t=>t.id===id)||!["FT","FINISHED"].includes(f.state?.developer_name)||!Number.isSafeInteger(f.starting_at_timestamp)||f.starting_at_timestamp>=cutoff)continue;
  if(map.has(f.id))duplicates.add(f.id);else map.set(f.id,f);
 }
 return [...map.values()].sort((a,b)=>b.starting_at_timestamp-a.starting_at_timestamp||b.id-a.id).slice(0,10).map(f=>duplicates.has(f.id)?null:matchRecord(f,id));
}
function metric(rs,period,scope,line){
 let yes=0,no=0,unknown=0,missing=0;
 for(const r of rs){
  let lo,hi;
  if(period==="early"){
   const b=r?.earlyBounds;if(b){lo=b.own.min+(scope==="total"?b.ceded.min:0);hi=b.own.max+(scope==="total"?b.ceded.max:0);}
  }else{
   const b=r?.[period];if(b)lo=hi=b.own+(scope==="total"?b.ceded:0);
  }
  if(!Number.isFinite(lo)||!Number.isFinite(hi)){missing++;continue;}
  const test=x=>line>0?x>line:x<Math.abs(line);
  if(test(lo)!==test(hi))unknown++;else if(test(lo))yes++;else no++;
 }
 return {yes,no,unknown,missing,n:yes+no+unknown};
}
function windows(records,complete){
 return [5,10].map(n=>{
  const rs=records.slice(0,n);
  return {requested:n,located:rs.length,paginationComplete:complete,groups:GROUPS.map(([period,scope,lines])=>({period,scope,lines:lines.map(line=>({line,...metric(rs,period,scope,line)}))}))};
 });
}
function agenda(sources,now){
 const all=new Map();
 for(const src of sources){
  const stamp=Date.parse(src.generated_at_utc);if(!Number.isFinite(stamp)||now-stamp>3*3600000||stamp>now+60000)continue;
  for(const g of src.games??[]){
   if(!g.id||!g.home||!g.away||!Number.isFinite(Date.parse(g.start)))continue;
   const old=all.get(String(g.id));if(!old||stamp>=old.stamp)all.set(String(g.id),{...g,id:String(g.id),stamp});
  }
 }
 return [...all.values()].filter(g=>g.state==="pre"&&Date.parse(g.start)>now+20*60000).sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
}
function eligible(g,now,pilot){
 const m=(Date.parse(g.start)-now)/60000;
 return pilot?(g.league==="eng.league_cup"||g.league==="eng.1")&&norm(g.home)==="liverpool"&&m<=4*24*60:m>=40&&m<=120;
}
function safeError(e){return /^(HTTP_\d{3}|REQUEST_CAP|SCHEMA_INVALID|SECRET_NOT_RESOLVED)$/.test(e?.message)?e.message:"NETWORK_OR_SCHEMA";}
async function collect({games,query,now,pilot=false,previous={}}){
 const retained=Object.fromEntries(Object.entries(previous).filter(([,v])=>Date.parse(v.start)>now-3*86400000));
 let attempted=0,matched=0,studied=0,failed=0;
 const candidates=games.filter(g=>eligible(g,now,pilot)).filter(g=>{
  const p=retained[g.id];if(!p||p.start!==g.start)return true;
  const age=now-Date.parse(p.checkedAt);return age>(p.status==="historical_coverage"?6*3600000:60*60000);
 }).slice(0,2);
 for(const g of candidates){
  attempted++;const base={id:g.id,home:g.home,away:g.away,start:g.start,checkedAt:new Date(now).toISOString(),source:"Sportmonks",independentVerified:false};
  try{
   const date=new Date(g.start).toISOString().slice(0,10);
   const seed=await query("fixtures/date/"+date,{include:"participants",filters:"participantSearch:"+g.home,per_page:50,page:1});
   const ids=resolve(g,seed.data,seed.pagination?.has_more===false);
   if(!ids){retained[g.id]={...base,status:"identity_unresolved",identityCheck:{returned:seed.data.length,paginationComplete:seed.pagination?.has_more===false,teamNameMatches:seed.data.filter(f=>{const s=sides(f);return s&&norm(s[0].name)===norm(g.home)&&norm(s[1].name)===norm(g.away)}).length}};continue;}
   matched++;
   const teamHistory=[];
   const cutoff=Math.floor(Math.min(now,Date.parse(g.start))/1000),end=new Date(cutoff*1000).toISOString().slice(0,10),start=new Date((cutoff-89*86400)*1000).toISOString().slice(0,10);
   for(const id of ids){
    let rows=[],complete=false;
    for(let page=1;page<=2;page++){
     const body=await query("fixtures/between/"+start+"/"+end+"/"+id,{include:"participants;state;statistics;periods.statistics;timeline",per_page:50,page,order:"desc"});
     rows.push(...body.data);
     if(body.pagination?.has_more===false){complete=true;break;}
     if(body.pagination?.has_more!==true)break;
    }
    // A truncated history is not certified as the latest 5/10.
    teamHistory.push(windows(complete?selectHistory(rows,id,cutoff):[],complete));
   }
   const located=teamHistory.every(w=>w[1].located>0);
   retained[g.id]={...base,status:located?"historical_coverage":"history_incomplete",teams:teamHistory};
   if(located)studied++;
  }catch(e){failed++;retained[g.id]={...base,status:"source_error",reason:safeError(e)};if(/^(HTTP_401|HTTP_403|HTTP_429|REQUEST_CAP)$/.test(safeError(e)))break;}
 }
 return {generatedAt:new Date(now).toISOString(),source:"Sportmonks",coverage:{attempted,matched,studied,failed,partial:true},entries:retained};
}
async function main(){
 if(process.env.CORNER_PUBLIC_DISPLAY_AUTHORIZED!=="true")throw Error("PUBLIC_DISPLAY_NOT_AUTHORIZED");
 const token=process.env.SPORT_KEY;if(!token)throw Error("SECRET_NOT_RESOLVED");
 const path="data/corner-auto-study.json",now=Date.now(),pilot=process.argv.includes("--pilot");
 const read=p=>JSON.parse(fs.readFileSync(p,"utf8"));
 const sources=["data/radar-snapshot.json","corner-lab-pro/agenda-extra.json"].flatMap(p=>{try{return [read(p)]}catch{return []}});
 let previous={};try{previous=read(path).entries??{}}catch{}
 let calls=0;
 async function query(path,params){
  if(calls>=10)throw Error("REQUEST_CAP");calls++;
  const u=new URL("https://api.sportmonks.com/v3/football/"+path);u.searchParams.set("api_token",token);
  for(const [k,v] of Object.entries(params))u.searchParams.set(k,String(v));
  const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error("HTTP_"+r.status);
  const body=await r.json();if(!Array.isArray(body.data))throw Error("SCHEMA_INVALID");return body;
 }
 const result=await collect({games:agenda(sources,now),query,now,pilot,previous});
 fs.writeFileSync(path,JSON.stringify(result,null,2)+"\n");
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
 console.log("17 collector assertions passed (synthetic)");
}
if(require.main===module)(process.argv.includes("--self-test")?test():main()).catch(e=>{console.error(e.message==="PUBLIC_DISPLAY_NOT_AUTHORIZED"?e.message:safeError(e));process.exitCode=1;});
module.exports={resolve,agenda,selectHistory,metric,windows,collect};
