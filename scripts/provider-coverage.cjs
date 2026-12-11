"use strict";
// One-shot diagnostic. No raw responses, credentials or provider statistics in logs.
const isCount=v=>Number.isInteger(v)&&v>=0;
const cornerName=v=>/^(corner|corners|corner kicks|corner-kicks)$/i.test(String(v??"").trim());
function halfRows(rows){
 if(!Array.isArray(rows)||rows.length!==2)return false;
 return rows.every(r=>{const x=(Array.isArray(r.statistics)?r.statistics:[]).filter(s=>cornerName(s.type));return x.length===1&&isCount(x[0].value);});
}
function apiFootCoverage(rows){
 if(!Array.isArray(rows))return {full:false,half:false};
 // Do not infer period from array order. Only accept explicitly labelled sections.
 const groups={};
 for(const r of rows){
  const key=String(r.half??r.period??"").toLowerCase();
  if(key) (groups[key]??=[]).push(r);
 }
 const explicitHT=rows.map(r=>({team:r.team,statistics:r.statistics_1h}));
 return {full:halfRows(rows.filter(r=>!r.half&&!r.period))||["fulltime","full time","ft","all"].some(k=>halfRows(groups[k])),half:halfRows(explicitHT)||["first half","firsthalf","1h","1"].some(k=>halfRows(groups[k]))};
}
function sportCoverage(row){
 const ids=(row?.participants??[]).map(x=>String(x.id));
 const stats=(row?.statistics??[]).filter(x=>cornerName(x.type?.name)||cornerName(x.type?.developer_name)||cornerName(x.type?.code));
 const events=(row?.events??[]).filter(x=>cornerName(x.type?.name)||cornerName(x.type?.developer_name)||cornerName(x.type?.code));
 return {cornerStats:ids.length===2&&new Set(ids).size===2&&ids.every(id=>stats.some(s=>String(s.participant_id)===id&&isCount(s.data?.value))),
 cornerEventsPresent:events.length>0&&events.every(e=>ids.includes(String(e.participant_id))&&isCount(e.minute))};
}
async function get(url,headers={}){
 try{
  const r=await fetch(url,{headers,redirect:"error",signal:AbortSignal.timeout(12000)});
  if(!r.ok)return {error:"HTTP_"+r.status};
  return {data:await r.json()};
 }catch{return {error:"NETWORK_OR_JSON"};}
}
const day="2026-12-11";
const norm=s=>String(s??"").toLowerCase().replace(/[^a-z0-9]/g,"");
const home=s=>["hamburg","hamburgsv","hamburgersv"].includes(norm(s));
const away=s=>["schalke","schalke04","fcschalke04"].includes(norm(s));
function errorCategories(errors){
 const keys=Object.keys(errors??{}).filter(k=>["plan","token","requests","rateLimit","season","league","fixture","half","access","subscription","parameters"].includes(k));
 return keys.length?keys:["unclassified"];
}
async function football(){
 const token=process.env.FOOT_KEY;
 if(!token)return {status:"SECRET_NAME_NOT_RESOLVED"};
 const headers={"x-apisports-key":token};
 const a=await get("https://v3.football.api-sports.io/fixtures?league=78&season=2026&date="+day,headers);
 if(a.error)return {status:a.error};
 if(Object.keys(a.data?.errors??{}).length)return {status:"PROVIDER_REJECTED",categories:errorCategories(a.data?.errors)};
 const rows=(a.data?.response??[]).filter(x=>home(x.teams?.home?.name)&&away(x.teams?.away?.name)&&x.fixture?.status?.short==="FT");
 if(rows.length!==1||!Number.isSafeInteger(rows[0].fixture?.id))return {status:"FINISHED_FIXTURE_NOT_UNIQUELY_FOUND"};
 const b=await get("https://v3.football.api-sports.io/fixtures/statistics?half=true&fixture="+rows[0].fixture.id,headers);
 if(b.error)return {status:b.error};
 if(Object.keys(b.data?.errors??{}).length)return {status:"PROVIDER_REJECTED",categories:errorCategories(b.data?.errors)};
 return {status:"RESPONSE_OK",...apiFootCoverage(b.data?.response)};
}
async function sport(){
 const token=process.env.SPORT_KEY;
 if(!token)return {status:"SECRET_NAME_NOT_RESOLVED"};
 const u=new URL("https://api.sportmonks.com/v3/football/fixtures/date/"+day);
 u.searchParams.set("api_token",token);u.searchParams.set("include","participants;state;statistics.type;events.type");u.searchParams.set("filters","participantSearch:Hamburg");
 const a=await get(u);
 if(a.error)return {status:a.error};
 const rows=(Array.isArray(a.data?.data)?a.data.data:[]).filter(x=>x.participants?.some(t=>t.meta?.location==="home"&&home(t.name))&&x.participants?.some(t=>t.meta?.location==="away"&&away(t.name))&&["FT","FINISHED"].includes(x.state?.developer_name));
 if(rows.length!==1)return {status:"FINISHED_FIXTURE_NOT_UNIQUELY_FOUND",paginationIncomplete:a.data?.pagination?.has_more===true};
 return {status:"RESPONSE_OK",...sportCoverage(rows[0])};
}
function test(){
 const a=require("node:assert/strict");
 const team=[{statistics:[{type:"Corner Kicks",value:0}]},{statistics:[{type:"Corner Kicks",value:4}]}];
 a.deepEqual(apiFootCoverage(team),{full:true,half:false});
 a.equal(apiFootCoverage(team.map(x=>({...x,half:"1H"}))).half,true);
 a.equal(halfRows([{statistics:[{type:"Corner Kicks",value:null}]},team[1]]),false);
 a.equal(halfRows([]),false);
 a.deepEqual(sportCoverage({participants:[{id:1},{id:2}],statistics:[],events:[]}),{cornerStats:false,cornerEventsPresent:false});
 a.equal(sportCoverage({participants:[{id:1},{id:2}],events:[{type:{name:"Corner"},participant_id:1,minute:4}]}).cornerEventsPresent,true);
 a.equal(sportCoverage({participants:[{id:1},{id:2}],events:[{type:{name:"Corner"},participant_id:3,minute:4}]}).cornerEventsPresent,false);
 a.deepEqual(apiFootCoverage(team.map(x=>({...x,statistics_1h:x.statistics}))),{full:true,half:true});
 a.deepEqual(apiFootCoverage(team.map(x=>({...x,half:"1H"}))),{full:false,half:true});
 a.deepEqual(errorCategories({plan:"private details",secret:"never print"}),["plan"]);
 a.deepEqual(errorCategories({other:"private details"}),["unclassified"]);
 console.log("11 synthetic checks passed");
}
if(require.main===module){
 if(process.argv[2]==="--self-test")test();
 else Promise.all([football(),sport()]).then(([a,b])=>{console.log("API_FOOTBALL",JSON.stringify(a));console.log("SPORTMONKS",JSON.stringify(b));console.log("Coverage only; no independent reconciliation or betting signal.");}).catch(()=>{console.error("Diagnostic failed; no provider payload printed");process.exitCode=1;});
}
module.exports={halfRows,apiFootCoverage,sportCoverage,errorCategories,test};
