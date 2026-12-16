"use strict";
const {cornerTimeline,matchRecord}=require("./sportmonks-history.cjs");
const {counts}=require("./sportmonks-periods.cjs");
const {compact,sides,sameGame,safeError}=require("./corner-agenda-collector.cjs");
const MIN=60000;
function outcomes(minutes){
 if(!minutes)return {bounds:null,lines:[null,null,null]};
 const bounds=minutes.map(ms=>[ms.filter(m=>m<10).length,ms.length]);
 const lo=bounds[0][0]+bounds[1][0],hi=bounds[0][1]+bounds[1][1];
 return {bounds,total:[lo,hi],lines:[.5,1.5,2.5].map(l=>lo>l?true:hi<=l?false:null)};
}
// A checked first half may be available while the second half is still live.
// No full-time total or second half is synthesized in this case.
function observed(f){
 const teams=sides(f),state=f?.state?.developer_name;
 if(!teams)return null;
 if(["FT","FINISHED"].includes(state)){
  const record=compact(matchRecord(f,teams[0].id));
  if(!record)return null;
  const {ht,ft,minutes,reason}=record;
  return {stage:"FT",ht,ft,minutes,reason,...outcomes(minutes)};
 }
 if(!["HT","INPLAY_2ND_HALF"].includes(state)||!Array.isArray(f.periods))return null;
 const firsts=f.periods.filter(p=>p.type_id===1),seconds=f.periods.filter(p=>p.type_id===2);
 if(firsts.length!==1||seconds.length>1||firsts[0].ended==null||firsts[0].ticking!==false)return null;
 const ids=teams.map(t=>String(t.id)),ht=counts(firsts[0].statistics,ids);
 if(!ht)return null;
 const t=cornerTimeline(f,ids,firsts[0],seconds[0],ht,null,true);
 const minutes=t.chronology?[0,1].map(i=>t.chronology.filter(e=>e.side===i&&e.minute<=10).map(e=>e.minute)):null;
 return {stage:"HT",ht,ft:null,minutes,reason:t.reason,...outcomes(minutes)};
}
function register(ledger,entries){
 for(const e of Object.values(entries)){
  const {id,home,away,start,checkedAt}=e;
  if(!Number.isFinite(Date.parse(start))||Date.parse(checkedAt)>=Date.parse(start))continue;
  const old=ledger[id];
  if(old&&!sameGame(e,old)){
   if(old.result){old.scheduleConflict=true;continue;}
   ledger[id]={id,home,away,start,registeredAt:checkedAt,previousStart:old.start};
  }
  const item=ledger[id]??={id,home,away,start,registeredAt:checkedAt};
  item.historyStatus=e.status;
 }
}
function pending(x,now){
 const age=(now-Date.parse(x.start))/MIN,r=x.result;
 if(x.scheduleConflict||age<46||!Number.isFinite(age))return false;
 if(r?.stage==="FT"&&r.minutes&&r.ht&&r.ft)return false;
 if(r?.stage==="HT"&&age<100)return false;
 const wait=age<180?18:age<1440?180:age<4320?720:10080;
 return !x.triedAt||now-Date.parse(x.triedAt)>=wait*MIN;
}
async function audit(ledger,feed,now){
 const due=Object.values(ledger).filter(x=>pending(x,now));
 const priority=x=>now-Date.parse(x.start)<180*MIN?0:1;
 due.sort((a,b)=>priority(a)-priority(b)||(Date.parse(a.triedAt)||0)-(Date.parse(b.triedAt)||0)||Date.parse(b.start)-Date.parse(a.start));
 let attempted=0,ht=0,ft=0;
 const stamp=new Date(now).toISOString();
 for(const x of due){
  if(feed.remaining<6)break; // keep capacity for the pre-match queue
  try{
   const {fixture}=await feed.find(x,true);
   const r=observed(fixture);
   if(!r)x.reason=fixture?"result_pending":"identity_unresolved";
   else if(x.result?.stage==="FT"&&r.stage!=="FT")x.reason="review_pending";
   else{
    if(x.result?.stage==="HT"&&r.stage==="FT")x.interval=x.result;
    if(x.result&&JSON.stringify(x.result)!==JSON.stringify(r))x.revisedAt=stamp;
    x.result=r;x.observedAt=stamp;x.reason=r.reason;
    if(r.stage==="FT")ft++;else ht++;
   }
  }catch(e){x.reason=safeError(e);if(x.reason==="REQUEST_CAP")break;}
  x.triedAt=stamp;attempted++;
 }
 return {due:due.length,attempted,ht,ft};
}
module.exports={outcomes,observed,register,pending,audit};
