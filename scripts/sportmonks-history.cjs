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
function history(rows,id,cutoff,complete){
 const unique=new Map(),bad=new Set();
 for(const f of rows){
  if(!Number.isSafeInteger(f?.id)||!f.participants?.some(t=>t.id===id)||!["FT","FINISHED"].includes(f.state?.developer_name))continue;
  const ts=f.starting_at_timestamp;
  if(!Number.isSafeInteger(ts)||ts>=cutoff)continue;
  if(unique.has(f.id)){bad.add(f.id);continue;}
  unique.set(f.id,f);
 }
 const sorted=[...unique.values()].sort((a,b)=>b.starting_at_timestamp-a.starting_at_timestamp);
 return {paginationComplete:complete,duplicateIds:bad.size,windows:[5,10].map(n=>{
  const sample=sorted.slice(0,n),valid=sample.filter(f=>!bad.has(f.id)).map(inspect);
  return {requested:n,located:sample.length,ht:valid.filter(x=>x.ht).length,ft:valid.filter(x=>x.ft).length,reconciled:valid.filter(x=>x.reconciled).length};
 })};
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
    const body=await query("fixtures/between/2026-10-01/2026-12-11/"+ids[i],{include:"participants;state;statistics;periods.statistics",per_page:50,page});
    rows.push(...body.data);
    if(body.pagination?.has_more===false){complete=true;break;}
    if(body.pagination?.has_more!==true)break;
   }
   console.log(i===0?"LIVERPOOL_COVERAGE":"LEEDS_COVERAGE",JSON.stringify(history(rows,ids[i],Date.parse("2026-12-12T00:00:00Z")/1000,complete)));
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
 console.log("8 history checks passed");
}
if(require.main===module){if(process.argv[2]==="--self-test")test();else live();}
module.exports={target,history,test};
