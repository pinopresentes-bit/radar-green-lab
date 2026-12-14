"use strict";
// Coverage only. No raw provider records or credentials in public logs.
const {inspect}=require("./sportmonks-periods.cjs");
const norm=s=>String(s??"").toLowerCase().replace(/[^a-z0-9]/g,"");
const homeNames=["liverpool","liverpoolfc"],awayNames=["leeds","leedsunited","leedsunitedfc"];
function target(rows){
 const matches=rows.filter(f=>f.participants?.some(t=>t.meta?.location==="home"&&homeNames.includes(norm(t.name)))&&f.participants?.some(t=>t.meta?.location==="away"&&awayNames.includes(norm(t.name))));
 if(matches.length!==1)return null;
 const f=matches[0],h=f.participants.filter(t=>t.meta?.location==="home"),a=f.participants.filter(t=>t.meta?.location==="away");
 if(h.length!==1||a.length!==1||!Number.isSafeInteger(h[0].id)||!Number.isSafeInteger(a[0].id)||h[0].id===a[0].id)return null;
 return [h[0].id,a[0].id];
}
function sampleHistory(rows,id,cutoff){
 const unique=new Map(),bad=new Set();
 for(const f of rows){
  if(!Number.isSafeInteger(f?.id)||!f.participants?.some(t=>t.id===id)||!["FT","FINISHED"].includes(f.state?.developer_name))continue;
  const ts=f.starting_at_timestamp;
  if(!Number.isSafeInteger(ts)||ts>=cutoff)continue;
  if(unique.has(f.id)){bad.add(f.id);continue;}
  unique.set(f.id,f);
 }
 const sorted=[...unique.values()].sort((a,b)=>b.starting_at_timestamp-a.starting_at_timestamp||b.id-a.id);
 return {sorted,bad};
}
function history(rows,id,cutoff,complete){
 const {sorted,bad}=sampleHistory(rows,id,cutoff);
 return {paginationComplete:complete,duplicateIds:bad.size,windows:[5,10].map(n=>{
  const sample=sorted.slice(0,n),valid=sample.filter(f=>!bad.has(f.id)).map(inspect);
  return {requested:n,located:sample.length,ht:valid.filter(x=>x.ht).length,ft:valid.filter(x=>x.ft).length,second:valid.filter(x=>x.reconciled).length,reconciled:valid.filter(x=>x.reconciled).length};
 })};
}
// Pure calculations for private authorized use; no API data is printed or persisted.
function matchRecord(f,id){
 const status=inspect(f);
 const sides=["home","away"].map(side=>f.participants?.filter(t=>t.meta?.location===side)??[]);
 if(sides.some(a=>a.length!==1))return null;
 const i=sides.findIndex(a=>a[0].id===id);
 if(i<0)return null;
 const ids=sides.map(a=>String(a[0].id));
 const pair=rows=>{
  if(!Array.isArray(rows))return null;
  const values=ids.map(key=>rows.filter(s=>(Number(s.type_id)===34||/^(corners?|corner kicks)$/i.test(String(s.type?.name??"")))&&String(s.participant_id)===key));
  if(values.some(v=>v.length!==1||!Number.isSafeInteger(v[0].data?.value)||v[0].data.value<0))return null;
  return {own:values[i][0].data.value,ceded:values[1-i][0].data.value};
 };
 // Only expose half-specific records if both halves reconcile with full-time totals.
 const first=f.periods?.find(p=>p.type_id===1&&p.ended!=null&&p.ticking===false);
 const second=f.periods?.find(p=>p.type_id===2&&p.ended!=null&&p.ticking===false);
 return {id:f.id,timestamp:f.starting_at_timestamp,venue:i===0?"home":"away",
  ht:status.reconciled?pair(first?.statistics):null,ft:status.ft?pair(f.statistics):null,
  second:status.reconciled?pair(second?.statistics):null,
  early:null,source:"Sportmonks",independentVerified:false};
}
function metric(records,key,lines){
 const valid=records.map(r=>r?.[key]).filter(Boolean);
 const n=valid.length,mean=k=>n?valid.reduce((s,r)=>s+r[k],0)/n:null;
 const freq=(fn)=>({hits:n?valid.filter(fn).length:null,n});
 return {n,ownMean:mean("own"),cededMean:mean("ceded"),
  own:[1,2,3,4].map(t=>({atLeast:t,...freq(r=>r.own>=t)})),
  ceded:[1,2,3,4].map(t=>({atLeast:t,...freq(r=>r.ceded>=t)})),
  combined:lines.map(t=>({over:t,...freq(r=>r.own+r.ceded>t)})),
  under45:key==="ht"?freq(r=>r.own+r.ceded<4.5):null,
  under55:key==="ht"?freq(r=>r.own+r.ceded<5.5):null,
  wins:freq(r=>r.own>r.ceded),ties:freq(r=>r.own===r.ceded)};
}
function privateSummary(rows,id,cutoff,complete){
 const {sorted,bad}=sampleHistory(rows,id,cutoff);
 return {paginationComplete:complete,duplicateIds:bad.size,independentVerified:false,windows:[5,10].map(n=>{
  const records=sorted.slice(0,n).map(f=>bad.has(f.id)?null:matchRecord(f,id));
  const analyze=rs=>({located:rs.length,ht:metric(rs,"ht",[2.5,3.5,4.5,5.5]),second:metric(rs,"second",[2.5,3.5,4.5,5.5]),ft:metric(rs,"ft",[6.5,7.5,8.5,9.5,10.5])});
  return {requested:n,...analyze(records),home:analyze(records.filter(r=>r?.venue==="home")),away:analyze(records.filter(r=>r?.venue==="away")),early:null};
 })};
}
// Public reference: https://www.totalcorner.com/stats/liverpool-vs-leeds/204738265
// Deliberate older-match control set, not the latest-five sample.
const controls=[
 {day:"2026-11-22",home:["liverpool","liverpoolfc"],away:["manutd","manchesterunited","manchesterunitedfc"],ht:[6,3],ft:[15,5]},
 {day:"2026-10-31",home:["bournemouth","afcbournemouth"],away:["leeds","leedsunited","leedsunitedfc"],ht:[2,1],ft:[4,4]}
];
function compareControl(rows,ref){
 const matches=rows.filter(f=>{
  if(!Number.isSafeInteger(f.starting_at_timestamp)||!["FT","FINISHED"].includes(f.state?.developer_name))return false;
  if(new Date(f.starting_at_timestamp*1000).toISOString().slice(0,10)!==ref.day)return false;
  const h=f.participants?.filter(t=>t.meta?.location==="home")??[],a=f.participants?.filter(t=>t.meta?.location==="away")??[];
  return h.length===1&&a.length===1&&ref.home.includes(norm(h[0].name))&&ref.away.includes(norm(a[0].name));
 });
 if(matches.length!==1)return {identity:"unresolved",ht:"unavailable",ft:"unavailable",early:"unavailable"};
 const f=matches[0],h=f.participants.find(t=>t.meta?.location==="home"),record=matchRecord(f,h.id);
 const compare=(pair,expected)=>!pair?"unavailable":pair.own===expected[0]&&pair.ceded===expected[1]?"agree":"disagree";
 return {identity:"matched",ht:compare(record?.ht,ref.ht),ft:compare(record?.ft,ref.ft),early:"unavailable"};
}
async function live(){
 const token=process.env.SPORT_KEY;if(!token){console.log("SECRET_NOT_RESOLVED");return;}
 let calls=0;
 async function query(path,params){
  if(calls>=5)throw Error("REQUEST_CAP");calls++;
  const u=new URL("https://api.sportmonks.com/v3/football/"+path);
  u.searchParams.set("api_token",token);
  for(const [k,v] of Object.entries(params))u.searchParams.set(k,String(v));
  const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error("HTTP_"+r.status);
  const body=await r.json();
  if(!Array.isArray(body.data))throw Error("SCHEMA_INVALID");
  return body;
 }
 try{
  const seed=await query("fixtures/date/2026-12-12",{include:"participants",filters:"participantSearch:Liverpool",per_page:50});
  const ids=target(seed.data);
  if(!ids){console.log("TARGET_NOT_UNIQUE");return;}
  for(let i=0;i<ids.length;i++){
   const rows=[];let complete=false;
   for(let page=1;page<=2;page++){
    const body=await query("fixtures/between/2026-09-01/2026-12-11/"+ids[i],{include:"participants;state;statistics;periods.statistics",per_page:50,page});
    rows.push(...body.data);
    if(body.pagination?.has_more===false){complete=true;break;}
    if(body.pagination?.has_more!==true)break;
   }
   const cutoff=Date.parse("2026-12-12T00:00:00Z")/1000;
   console.log(i===0?"LIVERPOOL_COVERAGE":"LEEDS_COVERAGE",JSON.stringify(history(rows,ids[i],cutoff,complete)));
   const stats=privateSummary(rows,ids[i],cutoff,complete);
   // Only coverage counters may appear in public Actions logs.
   console.log(i===0?"LIVERPOOL_AGGREGATION":"LEEDS_AGGREGATION",JSON.stringify(stats.windows.map(w=>({requested:w.requested,ht:w.ht.n,second:w.second.n,ft:w.ft.n,earlyAvailable:false}))));
   console.log(i===0?"LIVERPOOL_CONTROL":"LEEDS_CONTROL",JSON.stringify(compareControl(rows,controls[i])));
  }
 }catch(e){console.log("HISTORY_CHECK_FAILED",/^(HTTP_\d{3}|REQUEST_CAP|SCHEMA_INVALID)$/.test(e.message)?e.message:"NETWORK_OR_JSON");process.exitCode=1;}
 finally{console.log("SPORTMONKS_REQUESTS",calls);}
}
function test(){
 const a=require("node:assert/strict");
 const f={id:1,starting_at_timestamp:100,state:{developer_name:"FT"},participants:[{id:1,name:"Liverpool",meta:{location:"home"}},{id:2,name:"Leeds United",meta:{location:"away"}}],statistics:[],periods:[]};
 a.deepEqual(target([f]),[1,2]);a.equal(target([f,f]),null);
 a.equal(history([f],1,101,true).windows[0].located,1);
 a.equal(history([f],1,100,true).windows[0].located,0);
 a.equal(history([f,f],1,101,true).duplicateIds,1);
 a.equal(history([f],1,101,false).paginationComplete,false);
 a.equal(history([f],1,101,true).windows[0].ht,0);
 a.equal(history([{...f,state:{developer_name:"INPLAY_1ST_HALF"}}],1,101,true).windows[0].located,0);
 const st=(h,b)=>[{type_id:34,participant_id:1,data:{value:h}},{type_id:34,participant_id:2,data:{value:b}}];
 const full={...f,statistics:st(6,5),periods:[{type_id:1,ended:1,ticking:false,statistics:st(3,2)},{type_id:2,ended:2,ticking:false,statistics:st(3,3)}]};
 const rec=matchRecord(full,1);
 a.deepEqual(rec.ht,{own:3,ceded:2});a.deepEqual(matchRecord(full,2).ht,{own:2,ceded:3});
 a.equal(rec.early,null);a.equal(matchRecord({...full,periods:[]},1).ht,null);
 const p=privateSummary([full,{...f,id:2,starting_at_timestamp:90}],1,101,true).windows[0];
 a.equal(p.located,2);a.equal(p.ht.n,1);a.deepEqual(p.ht.combined[2],{over:4.5,hits:1,n:1});
 a.deepEqual(p.ht.under45,{hits:0,n:1});a.deepEqual(p.away.ht.under45,{hits:null,n:0});
 a.deepEqual(p.ht.under55,{hits:1,n:1});a.deepEqual(p.ht.ties,{hits:0,n:1});a.equal(p.ft.ownMean,6);
 a.equal(p.away.ht.n,0);a.equal(p.away.ht.ownMean,null);a.equal(p.away.ht.own[0].hits,null);
 a.equal(privateSummary([full,full],1,101,true).windows[0].ht.n,0);
 const control={day:"1970-01-01",home:["liverpool"],away:["leedsunited"],ht:[3,2],ft:[6,5]};
 a.deepEqual(compareControl([full],control),{identity:"matched",ht:"agree",ft:"agree",early:"unavailable"});
 a.equal(compareControl([full],{...control,ht:[2,3]}).ht,"disagree");
 a.equal(compareControl([full],{...control,day:"1970-01-02"}).identity,"unresolved");
 a.equal(compareControl([full,full],control).identity,"unresolved");
 a.equal(compareControl([{...full,periods:[]}],control).ht,"unavailable");
 a.deepEqual(rec.second,{own:3,ceded:3});
 a.deepEqual(matchRecord(full,2).second,{own:3,ceded:3});
 a.equal(matchRecord({...full,periods:[]},1).second,null);
 a.equal(matchRecord({...full,statistics:st(7,5)},1).second,null);
 const zero={...full,statistics:st(3,2),periods:[full.periods[0],{...full.periods[1],statistics:st(0,0)}]};
 a.deepEqual(matchRecord(zero,1).second,{own:0,ceded:0});
 a.deepEqual(p.second.combined[3],{over:5.5,hits:1,n:1});
 a.equal(p.away.second.ownMean,null);
 a.equal(history([full],1,101,true).windows[0].second,1);
 a.equal(privateSummary([full,full],1,101,true).windows[0].second.n,0);
 a.equal(privateSummary([zero],1,101,true).windows[0].second.combined[0].hits,0);
 console.log("39 history checks passed");
}
if(require.main===module){if(process.argv[2]==="--self-test")test();else live();}
module.exports={target,history,matchRecord,metric,privateSummary,compareControl,test};
