"use strict";
// Diagnostic only; not wired into the public dashboard.
// API documentation: https://www.totalcorner.com/page/api
// Run locally with Node 18+: node scripts/totalcorner-check.cjs --self-test
// For an authorized live check, set TOTALCORNER_TOKEN in the environment
// and run node scripts/totalcorner-check.cjs MATCH_ID.
// Do not commit tokens or provider data. Check redistribution permission.
function count(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0 && n <= 100 ? n : null;
}
function minuteClass(value) {
  const s = String(value ?? "").trim();
  const exact = s.match(/^(\d{1,3}):(\d{2})$/);
  if (exact) {
    const seconds = Number(exact[2]);
    return seconds < 60 ? (Number(exact[1])*60+seconds < 600 ? "early":"later") : "unknown";
  }
  const plain = s.match(/^(\d{1,3})[’']?$/);
  if (plain) return Number(plain[1]) < 10 ? "early" : Number(plain[1]) > 10 ? "later" : "boundary";
  if (/^\d{1,3}\s*\+\s*\d{1,2}[’']?$/.test(s) && Number(s.split("+")[0])>=45) return "later";
  return "unknown";
}
function inspect(payload, expectedId) {
  const unavailable = reason => ({source:"TotalCorner", state:"unavailable", reason, chronology:null});
  if (String(payload?.success)!=="1") return unavailable("API rejected request or response invalid");
  const data=payload.data;
  const rows=Array.isArray(data)?data:data&&typeof data==="object"?[data]:[];
  const matches=rows.filter(m=>String(m?.id)===String(expectedId));
  if (matches.length!==1) return unavailable("Match identity not unique");
  const m=matches[0];
  if (!m.h_id || !m.a_id || String(m.h_id)===String(m.a_id)) return unavailable("Missing team identity");
  // A future game may carry placeholder zeros; never audit those.
  // This tool does not certify completion: status must be independently verified.
  const result={source:"TotalCorner",matchId:String(m.id),providerStatus:m.status??null,
    state:"partial",completionVerified:false,chronology:null,reason:null};
  const home=count(m.hc),away=count(m.ac),halfHome=count(m.hf_hc),halfAway=count(m.hf_ac);
  result.reportedCounts={home,away,halfHome,halfAway};
  if(home===null||away===null||!Array.isArray(m.events)||m.events.length===0){
    result.reason="No reconcilable nonempty event feed";return result;
  }
  const corners=m.events.filter(e=>e?.tp==="c");
  if(!corners.length || corners.some(e=>!["h","a"].includes(e.h)) ||
    corners.filter(e=>e.h==="h").length!==home || corners.filter(e=>e.h==="a").length!==away){
    result.reason="Corner chronology disagrees with reported team totals";return result;
  }
  if(corners.some(e=>minuteClass(e.t)==="unknown")){
    result.reason="Unrecognized corner clock";return result;
  }
  const range=side=>{
    const relevant=corners.filter(e=>!side||e.h===side);
    const min=relevant.filter(e=>minuteClass(e.t)==="early").length;
    return {min,max:min+relevant.filter(e=>minuteClass(e.t)==="boundary").length};
  };
  result.chronology={home:range("h"),away:range("a"),combined:range(null)};
  result.state="counts_reconciled_completion_unverified";
  result.reason="Team counts agree; independent match completion and event coverage still required";
  return result;
}
async function checkLive(id,token){
  if(!/^\d+$/.test(id)) throw Error("Invalid match ID");
  if(!token) throw Error("TOTALCORNER_TOKEN not configured");
  const url=new URL("https://api.totalcorner.com/v1/match/view/"+id);
  url.searchParams.set("token",token);
  url.searchParams.set("columns","events");
  let response,payload;
  try {
    response=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:"error"});
    if(!response.ok) throw Error("HTTP");
    payload=await response.json();
  } catch {throw Error("Provider request failed (network, HTTP or JSON)");}
  return inspect(payload,id);
}
function selfTest(){
  const assert=require("node:assert/strict");
  const row={id:"1",h_id:"h1",a_id:"a1",status:"test",hc:"2",ac:"1",hf_hc:"1",hf_ac:"1",
    events:[{tp:"c",h:"h",t:"4"},{tp:"c",h:"a",t:"10"},{tp:"c",h:"h",t:"51"}]};
  const wrap=m=>({success:1,data:[m]});
  const x=inspect(wrap(row),"1");
  assert.deepEqual(x.chronology,{home:{min:1,max:1},away:{min:0,max:1},combined:{min:1,max:2}});
  assert.equal(x.completionVerified,false);
  assert.equal(inspect(wrap({...row,events:null}),"1").chronology,null);
  assert.equal(inspect(wrap({...row,ac:"2"}),"1").chronology,null);
  assert.equal(inspect(wrap({...row,events:[...row.events.slice(0,2),{tp:"c",h:"?",t:"51"}]}),"1").chronology,null);
  assert.equal(inspect(wrap(row),"2").state,"unavailable");
  assert.equal(inspect({success:0},"1").state,"unavailable");
  assert.equal(inspect(wrap({...row,hc:"0",ac:"0",events:[]}),"1").chronology,null);
  assert.equal(minuteClass("09:59"),"early");
  assert.equal(minuteClass("10:00"),"later");
  assert.equal(minuteClass("09:60"),"unknown");
  assert.equal(count(""),null);
  console.log("12 diagnostic assertions passed (synthetic data)");
}
module.exports={inspect,minuteClass,checkLive,selfTest};
if(require.main===module){
  if(process.argv[2]==="--self-test") selfTest();
  else checkLive(process.argv[2]??"",process.env.TOTALCORNER_TOKEN)
    .then(result=>console.log(JSON.stringify(result,null,2)))
    .catch(error=>{console.error(error.message);process.exitCode=1;});
}
