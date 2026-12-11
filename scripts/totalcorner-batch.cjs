"use strict";
// Bounded coverage pilot, not a production feed. Public Actions logs contain
// diagnostics only, never API tokens, raw events or provider-derived statistics.
const {inspect}=require("./totalcorner-check.cjs");
const fixtures=[
 // Public TotalCorner finished-match pages checked 2026-12-11; newest first.
 {id:"204119765",team:"2",side:"h",ht:[4,2],ft:[8,3]},
 {id:"204331195",team:"2",side:"a",ht:[5,2],ft:[7,3]},
 {id:"204331174",team:"2",side:"h",ht:[4,1],ft:[10,2]},
 {id:"203559296",team:"2",side:"a",ht:[2,4],ft:[5,9]},
 {id:"204015105",team:"2",side:"a",ht:[3,3],ft:[8,4]},
 {id:"204331202",team:"27",side:"h",ht:[3,0],ft:[3,2]},
 {id:"204331176",team:"27",side:"a",ht:[1,1],ft:[5,5]},
 {id:"203559283",team:"27",side:"h",ht:[7,1],ft:[9,3]},
 {id:"203186247",team:"27",side:"a",ht:[0,1],ft:[3,2]},
 {id:"202801989",team:"27",side:"h",ht:[1,2],ft:[6,4]}
];
function reconcile(payload,f){
 const r=inspect(payload,f.id);
 const data=Array.isArray(payload?.data)?payload.data:[payload?.data];
 const row=data.find(m=>String(m?.id)===f.id);
 if(!r.chronology || !row || String(row[f.side+"_id"])!==f.team)return null;
 const c=r.reportedCounts;
 if(c.home!==f.ft[0]||c.away!==f.ft[1]||c.halfHome!==f.ht[0]||c.halfAway!==f.ht[1])return null;
 const own=f.side==="h"?"home":"away",other=own==="home"?"away":"home";
 const i=own==="home"?0:1;
 return {id:f.id,own10:r.chronology[own],ceded10:r.chronology[other],total10:r.chronology.combined,ownHT:f.ht[i],cededHT:f.ht[1-i],independentVerified:false};
}
// Keep source reconciliation distinct from independent verification.
function diagnose(payload,f){
 const r=inspect(payload,f.id);
 const data=Array.isArray(payload?.data)?payload.data:[payload?.data];
 const matches=data.filter(m=>String(m?.id)===f.id);
 const missing=reason=>({early:null,ht:null,ft:null,reason});
 if(String(payload?.success)!=="1")return missing("API_RESPONSE_INVALID");
 if(matches.length!==1)return missing("MATCH_IDENTITY_INVALID");
 const m=matches[0];
 if(!m.h_id||!m.a_id||String(m.h_id)===String(m.a_id)||!["h","a"].includes(f.side)||String(m[f.side+"_id"])!==f.team)return missing("TEAM_IDENTITY_INVALID");
 const count=v=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=100?v:typeof v==="string"&&/^\d+$/.test(v)&&Number(v)<=100?Number(v):null;
 const ft=[count(m.hc),count(m.ac)],ht=[count(m.hf_hc),count(m.hf_ac)];
 const same=(a,b)=>a.every((v,i)=>v!==null&&v===b[i]);
 const ftOK=same(ft,f.ft);
 const htOK=same(ht,f.ht)&&ht.every((v,i)=>ft[i]===null||v<=ft[i]);
 const i=f.side==="h"?0:1,own=i===0?"home":"away",other=i===0?"away":"home";
 const early=ftOK&&r.chronology?{own:r.chronology[own],ceded:r.chronology[other],combined:r.chronology.combined}:null;
 const reason=!ftOK?"FT_MISMATCH_OR_MISSING":!r.chronology?"CHRONOLOGY_UNRECONCILED":!htOK?"HT_MISMATCH_OR_MISSING":"RECONCILED";
 return {early,ht:htOK?{own:ht[i],ceded:ht[1-i]}:null,ft:ftOK?{own:ft[i],ceded:ft[1-i]}:null,reason,independentVerified:false};
}
function marketCoverage(rows){
 const coverage={early:0,ht:0,ft:0,reasons:{}};
 for(const row of rows){
  for(const k of ["early","ht","ft"])if(row?.[k])coverage[k]++;
  const reason=row?.reason??"NOT_QUERIED";
  coverage.reasons[reason]=(coverage.reasons[reason]??0)+1;
 }
 return coverage;
}
function summarize(rows,requested){
 const valid=rows.filter(Boolean);
 const rangeFreq=(key,n)=>({certain:valid.filter(r=>r[key].min>=n).length,possible:valid.filter(r=>r[key].max>=n).length,n:valid.length});
 const mean=key=>valid.length?valid.reduce((s,r)=>s+r[key],0)/valid.length:null;
 return {requested,usable:valid.length,early:Object.fromEntries(["own10","ceded10","total10"].map(k=>[k,[1,2,3].map(n=>rangeFreq(k,n))])),
 ownHTMean:mean("ownHT"),cededHTMean:mean("cededHT"),
 ownHT:[1,2,3,4].map(n=>valid.filter(r=>r.ownHT>=n).length),wins:valid.filter(r=>r.ownHT>r.cededHT).length,ties:valid.filter(r=>r.ownHT===r.cededHT).length,
 combinedHT:[3,4,5,6].map(n=>valid.filter(r=>r.ownHT+r.cededHT>=n).length),under55:valid.filter(r=>r.ownHT+r.cededHT<=5).length,independentVerified:false};
}
async function runBatch(query,plan=fixtures,limit=10,pause=async()=>{}){
 if(!Number.isInteger(limit)||limit<1||limit>10||new Set(plan.map(x=>x.id)).size>limit)throw Error("Batch exceeds cap");
 const cache=new Map(),results=[],diagnostics=[];let calls=0,stopped=false,stopReason=null;
 for(const f of plan){
  if(!cache.has(f.id)&&!stopped){
   if(calls>0)await pause();
   calls++;
   try{const p=await query(f.id);if(String(p?.success)!=="1")throw Error(safeCode(p?.error?.code));cache.set(f.id,p);}
   catch(e){stopped=true;stopReason=safeCode(e?.message);}
  }
  results.push(cache.has(f.id)?reconcile(cache.get(f.id),f):null);
  diagnostics.push(cache.has(f.id)?diagnose(cache.get(f.id),f):null);
 }
 return {calls,stopped,stopReason,rows:results,diagnostics,marketCoverage:marketCoverage(diagnostics),summary:summarize(results,plan.length)};
}
function safeCode(code){return ["TOKEN_ERROR","PARAM_ERROR","NO_PERMISSION","TOO_MANY_REQUEST","INTERNAL_SERVER_ERROR","UNDER_MAINTENANCE","HTTP_429","HTTP_ERROR","NETWORK_OR_JSON"].includes(code)?code:"UNCLASSIFIED";}
async function request(id){
 if(!/^\d+$/.test(id)||!process.env.TOTALCORNER_TOKEN)throw Error("Missing credential or invalid ID");
 const u=new URL("https://api.totalcorner.com/v1/match/view/"+id);
 u.searchParams.set("token",process.env.TOTALCORNER_TOKEN);
 u.searchParams.set("columns","events");
 try{
  const r=await fetch(u,{signal:AbortSignal.timeout(15000),redirect:"error"});
  if(r.status===429)throw Error("HTTP_429");
  if(!r.ok)throw Error("HTTP_ERROR");
  return await r.json();
 }catch(e){throw Error(safeCode(e?.message));}
}
async function selfTest(){
 const a=require("node:assert/strict");
 const f={id:"1",team:"2",side:"h",ht:[1,1],ft:[2,1]};
 const p={success:1,data:[{id:"1",h_id:"2",a_id:"27",hc:"2",ac:"1",hf_hc:"1",hf_ac:"1",events:[{tp:"c",h:"h",t:"4"},{tp:"c",h:"a",t:"10"},{tp:"c",h:"h",t:"51"}]}]};
 const r=reconcile(p,f);
 a.equal(r.ownHT,1);a.deepEqual(r.total10,{min:1,max:2});a.equal(r.independentVerified,false);
 a.equal(reconcile(p,{...f,team:"9"}),null);a.equal(reconcile(p,{...f,ht:[0,1]}),null);
 const s=summarize([r,null],2);a.equal(s.usable,1);a.deepEqual(s.early.total10[1],{certain:0,possible:1,n:1});a.equal(s.ties,1);
 const q=await runBatch(async()=>p,[f,{...f,team:"27",side:"a"}],1);a.equal(q.calls,1);a.equal(q.summary.usable,2);
 const bad=await runBatch(async()=>{throw Error("test")},[f,{...f,id:"2"}],2);a.equal(bad.calls,1);a.equal(bad.stopped,true);a.equal(bad.summary.usable,0);
 await a.rejects(runBatch(async()=>p,[f,{...f,id:"2"}],1));let pauses=0;const capped=await runBatch(async id=>id==="1"?p:{success:0,error:{code:"TOO_MANY_REQUEST"}},[f,{...f,id:"2"},{...f,id:"3"}],3,async()=>{pauses++});a.equal(pauses,1);a.equal(capped.calls,2);a.equal(capped.stopReason,"TOO_MANY_REQUEST");a.equal(safeCode("private token or payload"),"UNCLASSIFIED");const d=diagnose(p,f);a.equal(d.reason,"RECONCILED");a.equal(d.ht.own,1);a.equal(d.early.combined.max,2);
 const missingEvents=diagnose({success:1,data:[{...p.data[0],events:[]}]},f);a.equal(missingEvents.early,null);a.equal(missingEvents.ht.own,1);a.equal(missingEvents.ft.own,2);
 const mismatch=diagnose(p,{...f,ht:[0,1]});a.equal(mismatch.ht,null);a.equal(mismatch.early.own.min,1);
 a.equal(diagnose(p,{...f,team:"9"}).ft,null);
 a.deepEqual(marketCoverage([d,missingEvents,mismatch,null]),{early:2,ht:2,ft:3,reasons:{RECONCILED:1,CHRONOLOGY_UNRECONCILED:1,HT_MISMATCH_OR_MISSING:1,NOT_QUERIED:1}});
 console.log("28 batch assertions passed (synthetic)");
}
if(require.main===module){
 (async()=>{
  if(process.argv[2]==="--self-test")return selfTest();
  if(!process.env.TOTALCORNER_TOKEN)throw Error("Secret absent");
  const plan=process.argv[2]==="--resume-pilot"?fixtures.slice(8):fixtures;
  const result=await runBatch(request,plan,plan.length,()=>new Promise(r=>setTimeout(r,2500)));
  console.log("Requests attempted:",result.calls);
  console.log("Reconciled matches:",result.summary.usable,"/",plan.length);
  for(const team of ["2","27"]){
   const rows=result.rows.filter((_,i)=>plan[i].team===team);
   console.log("Team "+team+" coverage:",rows.filter(Boolean).length,"/",rows.length);
  }
  console.log("Market coverage (counts only):",JSON.stringify(result.marketCoverage));
  console.log("Stopped on provider error:",result.stopped);
  console.log("Sanitized stop reason:",result.stopReason??"none");
  console.log("Independent verification: pending; no public dataset or signal generated.");
  if(result.stopped||result.summary.usable<plan.length)process.exitCode=1;
 })().catch(()=>{console.error("Batch failed; no credentials or provider payload printed.");process.exitCode=1;});
}
module.exports={fixtures,reconcile,diagnose,marketCoverage,summarize,runBatch,selfTest};
