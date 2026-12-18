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
  return {requested:n,located:sample.length,ht:valid.filter(x=>x.reconciled).length,ft:valid.filter(x=>x.ft).length,second:valid.filter(x=>x.reconciled).length,reconciled:valid.filter(x=>x.reconciled).length};
 })};
}
// Sportmonks V3 timeline type 126 is Corner (not the statistic type 34).
// Integer minute 10 is ambiguous without a documented seconds convention.
// Both teams must reconcile in the period being evaluated.
function cornerTimeline(f,ids,first,second,ht,st,firstOnly=false){
 const fail=reason=>({reason,counts:null});
 if(!ht||(!firstOnly&&!st))return fail("period_totals_unavailable");
 if(!Array.isArray(f.timeline))return fail("timeline_missing");
 if(!Number.isSafeInteger(f.id)||!Number.isSafeInteger(first?.id)||(!firstOnly&&!Number.isSafeInteger(second?.id))||first.id===second?.id)return fail("period_identity_missing");
 const seen=new Map(),totals=[[0,0],[0,0]],early=[0,0];
 let ambiguous=false;
 const chronology=[]; const boundary=[0,0];
 for(const e of f.timeline){
  if(!e||typeof e!=="object")return fail("invalid_timeline_record");
  if(Number(e.type_id)!==126)continue;
  const side=ids.indexOf(String(e.participant_id));
  const half=e.period_id===first.id?0:second&&e.period_id===second.id?1:-1;
  if(firstOnly&&half===1)continue;
  if(!Number.isSafeInteger(e.id)||(e.fixture_id!==undefined&&e.fixture_id!==f.id)||side<0||half<0||!Number.isSafeInteger(e.minute)||e.minute<0||
     (e.extra_minute!=null&&(!Number.isSafeInteger(e.extra_minute)||e.extra_minute<0))||
     (e.rescinded!=null&&e.rescinded!==false))return fail("invalid_corner_record");
  const extra=e.extra_minute??0;
  if(half===0&&(e.minute>45||(extra>0&&e.minute!==45)))return fail("invalid_corner_clock");
  const signature=JSON.stringify([side,half,e.minute,extra]);
  if(seen.has(e.id)){
   if(seen.get(e.id)!==signature)return fail("conflicting_event_id");
   continue;
  }
  seen.set(e.id,signature);totals[half][side]++;
  chronology.push({side,half,minute:e.minute,extra});
  if(half===0){
   if(e.minute===10){ambiguous=true;boundary[side]++;}
   else if(e.minute<10)early[side]++;
  }
 }
 if(totals[0].some((v,i)=>v!==ht[i])||(!firstOnly&&totals[1].some((v,i)=>v!==st[i])))return fail("timeline_total_mismatch");
 // Order only after the complete timeline reconciles. Minute-only ties across teams are ambiguous.
 chronology.sort((a,b)=>a.half-b.half||a.minute-b.minute||a.extra-b.extra);
 const firstEvent=chronology[0];
 const tied=firstEvent?chronology.filter(e=>e.half===firstEvent.half&&e.minute===firstEvent.minute&&e.extra===firstEvent.extra):[];
 const firstCorner=firstEvent?{status:tied.some(e=>e.side!==firstEvent.side)?"team_ambiguous":"reconciled",side:tied.some(e=>e.side!==firstEvent.side)?null:firstEvent.side,period:firstEvent.half+1,minute:firstEvent.minute,extra:firstEvent.extra,precision:"minute"}:{status:"no_corners",side:null,period:null,minute:null,extra:null,precision:null};
 const bounds=early.map((min,i)=>({min,max:min+boundary[i]}));
 if(ambiguous)return {reason:"minute_10_ambiguous",counts:null,bounds,chronology,firstCorner};
 return {reason:"reconciled",counts:early,bounds,chronology,firstCorner};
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
 // Retain a complete first half when second-half statistics are absent.
 const first=f.periods?.find(p=>p.type_id===1&&p.ended!=null&&p.ticking===false);
 const second=f.periods?.find(p=>p.type_id===2&&p.ended!=null&&p.ticking===false);
 const ht=status.reconciled?pair(first?.statistics):null,st=status.reconciled?pair(second?.statistics):null;
 const toSides=r=>r?(i===0?[r.own,r.ceded]:[r.ceded,r.own]):null;
 let timeline=cornerTimeline(f,ids,first,second,toSides(ht),toSides(st));
 let verifiedHT=ht;
 // Never override conflicting totals or infer a missing period from FT.
 if(!status.reconciled&&status.ht&&f.periods.length===2&&first&&second&&
    Number.isSafeInteger(second.id)&&Array.isArray(f.timeline)&&
    (second.statistics==null||(Array.isArray(second.statistics)&&!second.statistics.some(s=>
      Number(s?.type_id)===34||/^(corners?|corner kicks)$/i.test(String(s?.type?.name??"")))))){
  const candidate=pair(first.statistics);
  const secondIds=new Set(f.timeline.filter(e=>e?.period_id===second.id&&Number(e.type_id)===126).map(e=>e.id));
  const conflict=f.timeline.some(e=>e?.period_id===first.id&&Number(e.type_id)===126&&secondIds.has(e.id));
  if(!conflict){
   timeline=cornerTimeline(f,ids,first,second,toSides(candidate),null,true);
   if(timeline.bounds){
    verifiedHT=candidate;
    if(!timeline.chronology.length)timeline.firstCorner=null;
   }
  }
 }
 return {id:f.id,timestamp:f.starting_at_timestamp,venue:i===0?"home":"away",
  date:Number.isSafeInteger(f.starting_at_timestamp)?new Date(f.starting_at_timestamp*1000).toISOString():null,
  teamId:sides[i][0].id,opponentId:sides[1-i][0].id,
  ht:verifiedHT,ft:status.ft?pair(f.statistics):null,second:st,
  early:timeline.counts?{own:timeline.counts[i],ceded:timeline.counts[1-i]}:null,
  earlyBounds:timeline.bounds?{own:timeline.bounds[i],ceded:timeline.bounds[1-i]}:null,
  chronology:timeline.chronology?.map(e=>({team:e.side===i?"own":"ceded",half:e.half+1,minute:e.minute,extra:e.extra}))??null,
  earlyReason:timeline.reason,firstCorner:timeline.firstCorner?{...timeline.firstCorner,team:timeline.firstCorner.side===null?null:timeline.firstCorner.side===i?"own":"ceded"}:null,source:"Sportmonks",independentVerified:false};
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
function boundedEarly(records){
 const valid=records.map(r=>r?.earlyBounds).filter(Boolean),n=valid.length;
 const line=(get,t)=>{
  const guaranteed=valid.filter(r=>get(r).min>t).length;
  const possible=valid.filter(r=>get(r).max>t).length;
  return {over:t,n,minHits:n?guaranteed:null,maxHits:n?possible:null};
 };
 return {n,own:[0.5,1.5,2.5].map(t=>line(r=>r.own,t)),ceded:[0.5,1.5,2.5].map(t=>line(r=>r.ceded,t)),
 combined:[0.5,1.5,2.5].map(t=>line(r=>({min:r.own.min+r.ceded.min,max:r.own.max+r.ceded.max}),t))};
}
function privateSummary(rows,id,cutoff,complete){
 const {sorted,bad}=sampleHistory(rows,id,cutoff);
 return {paginationComplete:complete,duplicateIds:bad.size,independentVerified:false,windows:[5,10].map(n=>{
  const records=sorted.slice(0,n).map(f=>bad.has(f.id)?null:matchRecord(f,id));
  const analyze=rs=>({located:rs.length,ht:metric(rs,"ht",[2.5,3.5,4.5,5.5]),second:metric(rs,"second",[2.5,3.5,4.5,5.5]),early:metric(rs,"early",[0.5,1.5,2.5]),earlyBounds:boundedEarly(rs),ft:metric(rs,"ft",[6.5,7.5,8.5,9.5,10.5])});
  return {requested:n,...analyze(records),home:analyze(records.filter(r=>r?.venue==="home")),away:analyze(records.filter(r=>r?.venue==="away")),earlyReasons:records.reduce((acc,r)=>{const k=r?.earlyReason??"record_unavailable";acc[k]=(acc[k]??0)+1;return acc;},{})};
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
 const timelineProbe=true; // Historical corner coverage requires timeline events.
 const token=process.env.SPORT_KEY;if(!token){console.log("SECRET_NOT_RESOLVED");process.exitCode=1;return;}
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
  const configured=process.env.CORNER_TEAM_IDS;
  let ids;
  if(configured){ids=configured.split(",").map(Number);}
  else {
   const seed=await query("fixtures/date/2026-12-12",{include:"participants",filters:"participantSearch:Liverpool",per_page:50});
   ids=target(seed.data);
   if(!ids)throw Error("TARGET_NOT_UNIQUE");
  }
  if(ids.length!==2||new Set(ids).size!==2||ids.some(id=>!Number.isSafeInteger(id)||id<=0))throw Error("INVALID_TEAM_IDS");
  const end=process.env.CORNER_CUTOFF_DATE||(configured?new Date().toISOString().slice(0,10):"2026-12-12");
  const cutoff=Date.parse(end+"T00:00:00Z")/1000;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(end)||!Number.isFinite(cutoff)||new Date(cutoff*1000).toISOString().slice(0,10)!==end)throw Error("INVALID_CUTOFF");
  const start=new Date((cutoff-89*86400)*1000).toISOString().slice(0,10);
  for(let i=0;i<ids.length;i++){
   const rows=[];let complete=false;
   for(let page=1;page<=2;page++){
    const body=await query("fixtures/between/"+start+"/"+end+"/"+ids[i],{include:"participants;state;statistics;periods.statistics"+(timelineProbe?";timeline":""),per_page:50,page,order:"desc"});
    rows.push(...body.data);
    if(body.pagination?.has_more===false){complete=true;break;}
    if(body.pagination?.has_more!==true)break;
   }
   console.log("TEAM_"+(i+1)+"_COVERAGE",JSON.stringify(history(rows,ids[i],cutoff,complete)));
   const stats=privateSummary(rows,ids[i],cutoff,complete);
   // Only coverage counters may appear in public Actions logs.
   console.log("TEAM_"+(i+1)+"_AGGREGATION",JSON.stringify(stats.windows.map(w=>({requested:w.requested,ht:w.ht.n,second:w.second.n,ft:w.ft.n,earlyAvailable:w.early.n>0,early:w.early.n,boundedEarly:w.earlyBounds.n,earlyReasons:w.earlyReasons}))));
   if(!configured)console.log(i===0?"LIVERPOOL_CONTROL":"LEEDS_CONTROL",JSON.stringify(compareControl(rows,controls[i])));
   if(!complete) console.log("TEAM_"+(i+1)+"_PAGINATION_INCOMPLETE");
  }
 }catch(e){console.log("HISTORY_CHECK_FAILED",/^(HTTP_\d{3}|REQUEST_CAP|SCHEMA_INVALID|INVALID_TEAM_IDS|INVALID_CUTOFF|TARGET_NOT_UNIQUE)$/.test(e.message)?e.message:"NETWORK_OR_JSON");process.exitCode=1;}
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
 const ev=(id,side,period,minute)=>({id,fixture_id:1,participant_id:side,period_id:period,type_id:126,minute,extra_minute:null});
 const withTimeline={...full,periods:full.periods.map((p,i)=>({...p,id:100+i})),timeline:[
  ev(1,1,100,2),ev(2,1,100,9),ev(3,1,100,20),ev(4,2,100,11),ev(5,2,100,22),
  ev(6,1,101,46),ev(7,1,101,55),ev(8,1,101,61),ev(9,2,101,49),ev(10,2,101,60),ev(11,2,101,70)
 ]};
 a.deepEqual(matchRecord(withTimeline,1).early,{own:2,ceded:0});
 a.deepEqual(matchRecord(withTimeline,2).early,{own:0,ceded:2});
 a.equal(matchRecord(withTimeline,1).earlyReason,"reconciled");
 a.deepEqual(matchRecord({...withTimeline,timeline:[...withTimeline.timeline,withTimeline.timeline[0]]},1).early,{own:2,ceded:0});
 a.equal(matchRecord({...withTimeline,timeline:[...withTimeline.timeline,{...withTimeline.timeline[0],minute:3}]},1).earlyReason,"conflicting_event_id");
 a.equal(matchRecord({...withTimeline,timeline:withTimeline.timeline.slice(1)},1).earlyReason,"timeline_total_mismatch");
 a.equal(matchRecord({...withTimeline,timeline:[]},1).early,null);
 a.equal(matchRecord({...withTimeline,timeline:undefined},1).earlyReason,"timeline_missing");
 const alter=e=>({...withTimeline,timeline:[e,...withTimeline.timeline.slice(1)]});
 a.equal(matchRecord(alter({...withTimeline.timeline[0],minute:10}),1).earlyReason,"minute_10_ambiguous");
 a.equal(matchRecord(alter({...withTimeline.timeline[0],period_id:999}),1).earlyReason,"invalid_corner_record");
 a.equal(matchRecord(alter({...withTimeline.timeline[0],fixture_id:999}),1).early,null);
 a.equal(matchRecord(alter({...withTimeline.timeline[0],participant_id:999}),1).early,null);
 a.equal(matchRecord(alter({...withTimeline.timeline[0],minute:null}),1).early,null);
 a.equal(matchRecord(alter({...withTimeline.timeline[0],rescinded:true}),1).early,null);
 const late={...withTimeline,timeline:withTimeline.timeline.map(e=>({...e,minute:e.minute<10?12:e.minute}))};
 a.deepEqual(matchRecord(late,1).early,{own:0,ceded:0});
 const es=privateSummary([withTimeline],1,101,true).windows[0].early;
 a.deepEqual(es.combined.map(x=>x.hits),[1,1,0]);
 a.equal(privateSummary([full],1,101,true).windows[0].early.combined[0].hits,null);
 a.equal(privateSummary([late],1,101,true).windows[0].early.combined[0].hits,0);
 a.deepEqual(matchRecord(withTimeline,1).firstCorner,{status:"reconciled",side:0,period:1,minute:2,extra:0,precision:"minute",team:"own"});
 a.equal(matchRecord(withTimeline,2).firstCorner.team,"ceded");
 a.equal(matchRecord({...withTimeline,timeline:[...withTimeline.timeline].reverse()},1).firstCorner.minute,2);
 a.equal(matchRecord({...withTimeline,timeline:withTimeline.timeline.map(e=>e.id===4?{...e,minute:2}:e)},1).firstCorner.status,"team_ambiguous");
 a.equal(matchRecord({...withTimeline,timeline:withTimeline.timeline.slice(1)},1).firstCorner,null);
 a.equal(matchRecord(alter({...withTimeline.timeline[0],minute:10}),1).firstCorner.minute,9);
 const noCorners={...withTimeline,statistics:st(0,0),periods:withTimeline.periods.map(q=>({...q,statistics:st(0,0)})),timeline:[]};
 a.equal(matchRecord(noCorners,1).firstCorner.status,"no_corners");
 const ambiguousRecord=matchRecord(alter({...withTimeline.timeline[0],minute:10}),1);
 a.deepEqual(ambiguousRecord.earlyBounds,{own:{min:1,max:2},ceded:{min:0,max:0}});
 a.equal(ambiguousRecord.chronology.length,11);
 a.deepEqual(boundedEarly([ambiguousRecord,null]).combined[1],{over:1.5,n:1,minHits:0,maxHits:1});
 a.deepEqual(boundedEarly([null]).combined[0],{over:0.5,n:0,minHits:null,maxHits:null});
 a.equal(history([{...full,statistics:st(7,5)}],1,101,true).windows[0].ht,0);
 const partial={...withTimeline,periods:[withTimeline.periods[0],{...withTimeline.periods[1],statistics:[]}]};
 a.deepEqual(matchRecord(partial,1).early,{own:2,ceded:0});
 a.deepEqual(matchRecord(partial,2).ht,{own:2,ceded:3});
 a.equal(matchRecord(partial,1).second,null);
 a.equal(matchRecord({...partial,timeline:partial.timeline.slice(1)},1).ht,null);
 a.equal(matchRecord({...partial,timeline:[...partial.timeline,ev(1,1,101,55)]},1).early,null);
 a.equal(matchRecord({...partial,periods:[partial.periods[0],{...partial.periods[1],statistics:st(2,2)}]},1).early,null);
 a.deepEqual(matchRecord({...partial,timeline:partial.timeline.map(({fixture_id,...e})=>e)},1).early,{own:2,ceded:0});
 a.equal(matchRecord(alter({...withTimeline.timeline[0],fixture_id:null}),1).early,null);
 a.equal(matchRecord({...partial,timeline:[]},1).early,null);
 a.equal(matchRecord({...partial,timeline:[ev(1,1,100,10),...partial.timeline.slice(1)]},1).earlyReason,"minute_10_ambiguous");
 console.log("History checks passed, including 10 first-half and identity regressions");
}
if(require.main===module){if(process.argv[2]==="--self-test")test();else live();}
module.exports={cornerTimeline,target,history,matchRecord,metric,privateSummary,compareControl,test};
