"use strict";
// Coverage diagnostic for completed matches only. No provider payload in logs.
const validCount=v=>Number.isSafeInteger(v)&&v>=0;
const isCorner=s=>Number(s?.type_id)===34||/^(corners?|corner kicks)$/i.test(String(s?.type?.name??""));
function counts(rows,ids){
 if(!Array.isArray(rows))return null;
 const pairs=ids.map(id=>rows.filter(r=>isCorner(r)&&String(r.participant_id)===id));
 if(pairs.some(p=>p.length!==1||!validCount(p[0].data?.value)))return null;
 return pairs.map(p=>p[0].data.value);
}
function inspect(f){
 const no={ft:false,ht:false,second:false,reconciled:false};
 if(!["FT","FINISHED"].includes(f?.state?.developer_name))return no;
 const home=f.participants?.filter(t=>t.meta?.location==="home")??[];
 const away=f.participants?.filter(t=>t.meta?.location==="away")??[];
 if(home.length!==1||away.length!==1||home[0].id==null||away[0].id==null||String(home[0].id)===String(away[0].id))return no;
 const ids=[String(home[0].id),String(away[0].id)];
 const periods=Array.isArray(f.periods)?f.periods:[];
 const first=periods.filter(p=>p.type_id===1&&p.ended!=null&&p.ticking===false),second=periods.filter(p=>p.type_id===2&&p.ended!=null&&p.ticking===false);
 const ft=counts(f.statistics,ids);
 const ht=first.length===1?counts(first[0].statistics,ids):null;
 const st=second.length===1?counts(second[0].statistics,ids):null;
 const consistent=ft&&ht&&ht.every((n,i)=>n<=ft[i]);
 const reconciled=Boolean(consistent&&st&&periods.length===2&&ht.every((n,i)=>n+st[i]===ft[i]));
 return {ft:Boolean(ft),ht:Boolean(consistent),second:reconciled,reconciled};
}
function test(){
 const a=require("node:assert/strict");
 const stats=(h,b)=>[{type_id:34,participant_id:1,data:{value:h}},{type_id:34,participant_id:2,data:{value:b}}];
 const f={state:{developer_name:"FT"},participants:[{id:1,meta:{location:"home"}},{id:2,meta:{location:"away"}}],statistics:stats(5,4),periods:[{type_id:1,ended:1,ticking:false,statistics:stats(0,2)},{type_id:2,ended:2,ticking:false,statistics:stats(5,2)}]};
 a.deepEqual(inspect(f),{ft:true,ht:true,second:true,reconciled:true});
 a.equal(inspect({...f,periods:[]}).ht,false);
 a.equal(inspect({...f,state:{developer_name:"INPLAY_1ST_HALF"}}).ft,false);
 a.equal(inspect({...f,statistics:stats(null,4)}).ft,false);
 a.equal(inspect({...f,statistics:stats(0,0)}).ht,false);
 a.equal(inspect({...f,statistics:[...stats(5,4),stats(5,4)[0]]}).ft,false);
 a.equal(inspect({...f,periods:[f.periods[0],{...f.periods[1],statistics:stats(4,2)}]}).reconciled,false);
 a.equal(inspect({...f,periods:[...f.periods,{type_id:3}]}).reconciled,false);
 a.equal(inspect({...f,periods:[f.periods[0],{...f.periods[1],statistics:stats(4,2)}]}).second,false);
 a.equal(inspect({...f,periods:[...f.periods,{type_id:3}]}).second,false);
 console.log("10 synthetic period checks passed");
}
async function live(){
 const token=process.env.SPORT_KEY;if(!token){console.log("SECRET_NOT_RESOLVED");process.exitCode=1;return;}
 const url=new URL("https://api.sportmonks.com/v3/football/fixtures/date/2026-12-11");
 url.searchParams.set("api_token",token);url.searchParams.set("include","participants;state;statistics;periods.statistics");url.searchParams.set("filters","participantSearch:Hamburg");
 try{
  const r=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(12000)});
  if(!r.ok){console.log("HTTP_STATUS",r.status);process.exitCode=1;return;}
  const body=await r.json();const norm=s=>String(s??"").toLowerCase().replace(/[^a-z0-9]/g,"");
  const fixtures=(Array.isArray(body.data)?body.data:[]).filter(f=>f.participants?.some(t=>t.meta?.location==="home"&&["hamburg","hamburgsv","hamburgersv"].includes(norm(t.name)))&&f.participants?.some(t=>t.meta?.location==="away"&&["schalke","schalke04","fcschalke04"].includes(norm(t.name))));
  if(fixtures.length!==1){console.log("MATCH_NOT_UNIQUE");process.exitCode=1;return;}
  console.log("SPORTMONKS_PERIOD_COVERAGE",JSON.stringify(inspect(fixtures[0])));
 }catch{console.log("NETWORK_OR_JSON_ERROR");process.exitCode=1;}
}
if(require.main===module){if(process.argv[2]==="--self-test")test();else live();}
module.exports={counts,inspect,test};
