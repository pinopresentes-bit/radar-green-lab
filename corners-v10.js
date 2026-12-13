"use strict";
// Green Lab v10: análises históricas de escanteios em fontes públicas da ESPN.
// Este módulo complementa o app v9 sem alterar sua lógica de jogos e escalações.
(function(){
 const MAX_GAMES=10;
 const fmt=x=>x===null?"—":Number(x).toLocaleString("pt-BR",{minimumFractionDigits:1,maximumFractionDigits:1});
 const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
 const med=a=>{if(!a.length)return null;const v=[...a].sort((x,y)=>x-y);const k=Math.floor(v.length/2);return v.length%2?v[k]:(v[k-1]+v[k])/2};
 const freq=(rows,field,lines)=>lines.map(v=>"mais de "+fmt(v)+": "+rows.filter(r=>r[field]>v).length+"/"+rows.length+(field==="first"?" · menos de "+fmt(v)+": "+rows.filter(r=>r[field]<v).length+"/"+rows.length:"")).join(" · ");
 const summaryUrl=(g,id)=>"https://site.api.espn.com/apis/site/v2/sports/soccer/"+encodeURIComponent(g.code)+"/summary?event="+encodeURIComponent(id);
 const seasonUrl=(g,t)=>"https://site.api.espn.com/apis/site/v2/sports/soccer/"+encodeURIComponent(g.code)+"/teams/"+encodeURIComponent(t.id)+"/schedule?season="+new Date(g.start).getUTCFullYear();
 const historyCache=new Map();
 const fetched=new Map();
 function periodForCorner(p){
  const n=p?.period?.number??p?.period?.value??p?.period;
  if(n!==undefined&&n!==null&&n!==""){const v=String(n).trim().toLowerCase();if(["1","first","firsthalf","first-half","1st","period1"].includes(v))return 1;if(["2","second","secondhalf","second-half","2nd","period2"].includes(v))return 2;}
  // Sem período explícito, minuto 45+ não comprova segundo tempo.
  return null;
 }
 function validCornerIds(events){
 const ids=events.map(p=>p?.id??p?.playId);
 if(ids.some(v=>!(typeof v==="string"&&v.trim()!==""||typeof v==="number"&&Number.isFinite(v))))return false;
 return new Set(ids.map(v=>String(v).trim())).size===events.length;
}
 function cornerClockClass(raw){
  const c=String(raw??"").trim().replace(/[’′]/g,"'");
  const exact=c.match(/^(\d{1,3}):(\d{2})$/);
  if(exact){const m=Number(exact[1]),s=Number(exact[2]);return s<60?(m*60+s<600?1:0):null;}
  // Relógios sem segundos: somente minutos inequivocamente antes/depois do limite.
  // 10' é ambíguo (convenção de minuto do fornecedor).
  const minute=c.match(/^(\d{1,3})'$/);
  if(minute){const m=Number(minute[1]);return m<10?1:m>10?0:null;}
  const added=c.match(/^(\d{1,3})'\s*\+\s*(\d{1,2})'?$/);
  if(added&&Number(added[1])>=45)return 0;
  return null;
 }
 function tenCount(events,parts){
  let total=0;
  for(let i=0;i<events.length;i++){
   if(parts[i]!==1)continue;
   const state=cornerClockClass(events[i]?.clock?.displayValue);
   if(state===null)return null;
   total+=state;
  }
  return total;
 }
 function attributedCorners(summary,events,parts,teamId,totals){
  const pools=[summary?.boxscore?.teams,summary?.header?.competitions?.[0]?.competitors,summary?.competitions?.[0]?.competitors];
  const ownId=String(teamId);
  const pair=pools.filter(p=>Array.isArray(p)&&p.length===2).map(p=>p.map(t=>t?.team?.id??t?.id)).find(p=>p.every(x=>x!=null&&String(x).trim()!=="")&&new Set(p.map(String)).size===2&&p.map(String).includes(ownId));
  if(!pair)return null;
  const otherId=pair.map(String).find(x=>x!==ownId);
  const ids=events.map(p=>p?.team?.id??p?.teamId);
  if(ids.some(id=>id==null||![ownId,otherId].includes(String(id))))return null;
  if(ids.filter(id=>String(id)===ownId).length!==totals.own||ids.filter(id=>String(id)===otherId).length!==totals.opponent)return null;
  const ownEvents=events.filter((_,i)=>String(ids[i])===ownId),otherEvents=events.filter((_,i)=>String(ids[i])===otherId);
  const ownParts=parts.filter((_,i)=>String(ids[i])===ownId),otherParts=parts.filter((_,i)=>String(ids[i])===otherId);
  return {ownFirst:ownParts.filter(p=>p===1).length,cededFirst:otherParts.filter(p=>p===1).length,ownTen:tenCount(ownEvents,ownParts),cededTen:tenCount(otherEvents,otherParts)};
 }
 function splitCornerPeriods(summary,total,teamId,totals){
  // Total zero não comprova a existência de uma linha do tempo completa.
  // Sem eventos verificáveis, não transformar ausência de dados em zero.
  if(total===0)return null;
  const feeds=[summary?.plays,summary?.keyEvents,summary?.details?.plays,summary?.details?.keyEvents,summary?.commentary?.plays,summary?.commentary?.events,summary?.commentary?.items,summary?.commentary,summary?.details?.commentary,summary?.details?.commentary?.plays];
  let fallback=null;
  for(const feed of feeds){
   if(!Array.isArray(feed))continue;
   const events=feed.filter(p=>{
    const types=[p?.type?.slug,p?.type?.text,p?.type?.name,typeof p?.type==="string"?p.type:""];
    return types.some(v=>typeof v==="string"&&/^corner(?:[\s_-]?kick)?$/i.test(v.trim()));
   });
   // Caso haja evento ausente, repetido ou minuto duvidoso, não estimar a divisão.
   if(events.length!==total)continue;
   if(!validCornerIds(events))continue;
   const parts=events.map(periodForCorner);
   if(parts.some(p=>p!==1&&p!==2))continue;
   const candidate={first:parts.filter(x=>x===1).length,second:parts.filter(x=>x===2).length,ten:tenCount(events,parts),...(attributedCorners(summary,events,parts,teamId,totals)||{})};
   if(!fallback)fallback=candidate;
   if(candidate.first===fallback.first&&candidate.second===fallback.second&&candidate.ten===fallback.ten&&candidate.ownFirst!=null&&fallback.ownFirst==null)fallback=candidate;
   if(candidate.first===fallback.first&&candidate.second===fallback.second&&candidate.ten!==null&&candidate.ownTen!=null&&candidate.cededTen!=null)return candidate;
   if(candidate.first===fallback.first&&candidate.second===fallback.second&&fallback.ten===null&&candidate.ten!==null)fallback=candidate;
  }
  return fallback;
 }
 function matchVenue(raw,team){
  const sides=raw?.competitions?.[0]?.competitors||[];
  const me=sides.find(s=>String(s.team?.id)===String(team.id));
  const other=sides.find(s=>String(s.team?.id)!==String(team.id));
  return {venue:me?.homeAway==="home"?"casa":me?.homeAway==="away"?"fora":"não informado",opponentName:other?.team?.shortDisplayName||other?.team?.displayName||"Adversário"};
 }
 async function tenMatches(game,team){
  const key=game.code+":"+game.id+":"+team.id;
  if(!historyCache.has(key))historyCache.set(key,(async()=>{
   let original=[];
   try{original=(await api(seasonUrl(game,team))).events||[]}catch{}
   // Placar de liga como segunda consulta da mesma ESPN, não segunda fonte independente.
   if(matchHistory(original,game,team).length<MAX_GAMES){
    try{original=[...original,...await leagueSchedule(game)]}catch{}
   }
   const events=new Map(original.filter(x=>x?.id).map(x=>[String(x.id),x]));
   return matchHistory([...events.values()],game,team).slice(0,MAX_GAMES).map(x=>({...x,...matchVenue(events.get(x.id),team)}));
  })().catch(()=>[]).then(rows=>{if(rows.length<MAX_GAMES)historyCache.delete(key);return rows}));
  return historyCache.get(key);
 }
 async function cornerRecord(game,team,match){
  const key=(match.code||game.code)+":"+match.id+":"+team.id;
  if(!fetched.has(key))fetched.set(key,(async()=>{
   const payload=await getEventSummary(match.code||game.code,match.id);
   const total=payload?getCornerTotals(payload,team.id):null;
   if(!total)return null;
   const split=splitCornerPeriods(payload,total.total,team.id,total);
   return {...match,...total,first:split?.first??null,second:split?.second??null,ten:split?.ten??null,ownTen:split?.ownTen??null,cededTen:split?.cededTen??null,ownFirst:split?.ownFirst??null,cededFirst:split?.cededFirst??null};
  })().catch(()=>null).then(row=>{if(row===null)fetched.delete(key);return row}));
  return fetched.get(key);
 }
 async function inspectTeam(game,team){
  const matches=await tenMatches(game,team);
  const records=await mapWithLimit(matches,4,m=>cornerRecord(game,team,m));
  return {available:records.filter(Boolean),slots:records,checked:matches.length};
 }
 function study(name,rows,key,lines){
  const valid=rows.filter(x=>Number.isInteger(x[key]));
  if(!valid.length)return name+": sem dados verificáveis.";
  const vals=valid.map(x=>x[key]);
  return name+" ("+valid.length+" jogos): média "+fmt(avg(vals))+"; mediana "+fmt(med(vals))+"; "+freq(valid,key,lines);
 }
 function byTeam(name,rows){
  if(!rows.length)return name+": sem registros válidos.";
  return name+" ("+rows.length+" jogos): cobrados média "+fmt(avg(rows.map(x=>x.own)))+"; cedidos média "+fmt(avg(rows.map(x=>x.opponent)))+"; cobrou 4+ em "+rows.filter(x=>x.own>=4).length+"/"+rows.length+" e 5+ em "+rows.filter(x=>x.own>=5).length+"/"+rows.length;
 }
 function windowMetric(slots,n,field,thresholds){
  const rows=slots.slice(0,n),valid=rows.filter(x=>x&&Number.isInteger(x[field])&&x[field]>=0);
  return {requested:n,observed:rows.length,n:valid.length,mean:avg(valid.map(x=>x[field])),counts:thresholds.map(t=>valid.filter(x=>x[field]>=t).length)};
 }
 function htLeaders(slots,n){
  const rows=slots.slice(0,n).filter(x=>x&&Number.isInteger(x.ownFirst)&&Number.isInteger(x.cededFirst)&&x.ownFirst>=0&&x.cededFirst>=0);
  return {n:rows.length,wins:rows.filter(x=>x.ownFirst>x.cededFirst).length,ties:rows.filter(x=>x.ownFirst===x.cededFirst).length};
 }
 function metricText(name,m,lines){
  const coverage=m.n+"/"+m.requested+" com dados; "+m.observed+"/"+m.requested+" partidas localizadas";
  if(!m.n)return name+": "+coverage+" — sem dado confiável";
  return name+": "+coverage+"; média "+fmt(m.mean)+"; "+lines.map((t,i)=>t+"+: "+m.counts[i]+"/"+m.n).join(", ");
 }
 function individualWindows(name,result,early){
  const slots=result.slots||[],thresholds=early?[1,2,3]:[1,2,3,4];
  return [5,10].map(n=>{
   const own=windowMetric(slots,n,early?"ownTen":"ownFirst",thresholds),ceded=windowMetric(slots,n,early?"cededTen":"cededFirst",thresholds),total=windowMetric(slots,n,early?"ten":"first",early?[1,2,3]:[3,4,5,6]);
   const leadership=htLeaders(slots,n);
   return name+" — últimos "+n+": "+metricText("próprios",own,thresholds)+". "+metricText("cedidos",ceded,thresholds)+". "+metricText("combinados",total,early?[1,2,3]:[3,4,5,6])+
    (early?"":". Menos de 5,5 combinados: "+(total.n?total.n-total.counts[3]+"/"+total.n:"—")+"; superior ao adversário: "+(leadership.n?leadership.wins+"/"+leadership.n:"—")+"; empate: "+(leadership.n?leadership.ties+"/"+leadership.n:"—"))+".";
  }).join(" ");
 }
 function crossEarlyHistory(name,own,opponent){
  const thresholds=[1,2,3];
  return [5,10].map(n=>{
   const scored=windowMetric(own.slots||[],n,"ownTen",thresholds);
   const allowed=windowMetric(opponent.slots||[],n,"cededTen",thresholds);
   const state=scored.n===n&&allowed.n===n?"histórico completo, não validado":"amostra incompleta";
   return name+" — últimos "+n+" ("+state+"): "+metricText("próprios",scored,thresholds)+". "+metricText("cedidos pelo adversário",allowed,thresholds)+".";
  }).join(" ");
 }
 function historyRows(game,team,result){
  let markup='<div class="corner-row"><strong>'+esc(team.name)+'</strong> · '+result.available.length+'/'+result.checked+' partidas com escanteios publicados (até 10)</div>';
  if(!result.available.length)return markup+'<div class="corner-row">Esta competição não disponibilizou registros completos para a amostra.</div>';
  markup+=result.available.map(x=>'<div class="corner-row"><strong>'+esc(dateTime(x.date))+' · '+esc(x.venue)+' contra '+esc(x.opponentName)+'</strong><div>Cobrados: '+x.own+' · Cedidos: '+x.opponent+' · Total: '+x.total+' · 10 min (total): '+(Number.isInteger(x.ten)?x.ten:"—")+" · próprios 10 min: "+(x.ownTen??"—")+" · cedidos 10 min: "+(x.cededTen??"—")+" · próprios HT: "+(x.ownFirst??"—")+" · cedidos HT: "+(x.cededFirst??"—")+' · 1ºT: '+(x.first===null?"—":x.first)+' · 2ºT: '+(x.second===null?"—":x.second)+'</div><small>— significa divisão não comprovada</small> · <a target="_blank" rel="noopener noreferrer" href="'+esc(summaryUrl({...game,code:x.code||game.code},x.id))+'">Fonte ESPN</a></div>').join("");
  return markup;
 }
 function panel(){
  let h='<div class="panel" id="cornersPanel"><h3>🚩 Escanteios • histórico de até 10 jogos</h3><p>Para 1º e 2º tempos, só mostrar valores quando todos os eventos de canto e seus períodos forem verificáveis. Não dividir por dois o total da partida.</p>';
  const boxes=[
   ["ten","🚩 Escanteios nos primeiros 10 minutos"],
   ["first","⏱️ Escanteios no 1º tempo"],
   ["individual10","🚩 CORNER 10 — próprios e cedidos (5/10)"],
   ["individualHT","📊 CORNER HT — próprios e cedidos (5/10)"],
   ["second","⏱️ Escanteios no 2º tempo"],
   ["total","🚩 Escanteios em 90 minutos"],
   ["team","🏟️ Escanteios a favor e contra"],
   ["venue","🏠 Mandante em casa / visitante fora"],
   ["most","⚖️ Equipe que mais cobrou escanteios"]
  ];
  h+=boxes.map(x=>'<div class="market-check"><div class="market-top"><b>'+x[1]+'</b><span class="market-state" id="corner-'+x[0]+'-status">Buscando</span></div><p id="corner-'+x[0]+'-data">Consultando amostras e cobertura da fonte…</p></div>').join("");
  h+='<details class="market-check"><summary><b>📅 Ver os jogos e conferir a fonte</b></summary><div class="corner-rows" id="corner-history">Buscando resultados…</div></details>';
  h+='<p class="corner-source" id="corner-source">Fonte: ESPN não oficial. Os dados não são cruzados automaticamente com Sofascore ou FootyStats.</p>';
  h+='<p class="mini-disclaimer">Média e frequência histórica não equivalem a probabilidade nem validam aposta. “Sem dados” não significa zero. Informação sujeita a cobertura e atraso.</p></div>';
  return h;
 }
 async function update(game){
  const key=preKey(game),set=(id,status,message)=>{
   const badge=$("corner-"+id+"-status"),text=$("corner-"+id+"-data");
   if(badge){badge.textContent=status;badge.classList.toggle("corner-historical",["Histórico disponível","Recorte disponível","Eventos conferidos","Estudo histórico — NÃO VALIDADO"].includes(status));}
   if(text)text.textContent=message;
  };
  const [h,a]=await Promise.all([inspectTeam(game,game.home),inspectTeam(game,game.away)]);
  if(active!==key)return;
  const H=h.available,A=a.available;
  if($("corner-history"))$("corner-history").innerHTML=historyRows(game,game.home,h)+historyRows(game,game.away,a);
  if($("corner-source"))$("corner-source").textContent="Consultado em "+dateTime(new Date())+" (Brasília). Fonte: ESPN não oficial, links para as partidas acima. Nenhuma outra base foi checada automaticamente. TotalCorner: piloto técnico separado, sem integração de dados neste painel.";
  const coverage=game.home.name+" "+H.length+"/"+h.checked+"; "+game.away.name+" "+A.length+"/"+a.checked+". ";
  set("individual10","Estudo histórico — NÃO VALIDADO",individualWindows(game.home.name,h,true)+" "+individualWindows(game.away.name,a,true)+" Cruzamento descritivo (amostras separadas, sem probabilidade): "+crossEarlyHistory(game.home.name,h,a)+" "+crossEarlyHistory(game.away.name,a,h));
  set("individualHT","Estudo histórico — NÃO VALIDADO",individualWindows(game.home.name,h,false)+" "+individualWindows(game.away.name,a,false));
  if(!H.length||!A.length){
   ["ten","first","second","total","team","venue","most"].forEach(s=>set(s,"Dados ausentes — NÃO VALIDADO",coverage+"Pelo menos uma equipe ficou sem partidas com totais confirmados."));
   return;
  }
  const quality=H.length>=5&&A.length>=5?"Histórico disponível":"Amostra curta — NÃO VALIDADO";
  set("total",quality,coverage+study(game.home.name,H,"total",[6.5,7.5,8.5,9.5,10.5])+". "+study(game.away.name,A,"total",[6.5,7.5,8.5,9.5,10.5])+". São frequências de jogos separados, não da partida futura.");
  set("team",quality,byTeam(game.home.name,H)+". "+byTeam(game.away.name,A)+".");
  const homeAtHome=H.filter(x=>x.venue==="casa"),awayAway=A.filter(x=>x.venue==="fora");
  set("venue",homeAtHome.length>=3&&awayAway.length>=3?"Recorte disponível":!homeAtHome.length||!awayAway.length?"Dados ausentes — NÃO VALIDADO":"Amostra insuficiente — NÃO VALIDADO",byTeam(game.home.name+" em casa",homeAtHome)+". "+byTeam(game.away.name+" fora",awayAway)+".");
  set("most",quality,game.home.name+" liderou em cantos "+H.filter(x=>x.own>x.opponent).length+"/"+H.length+" jogos; "+game.away.name+" liderou "+A.filter(x=>x.own>x.opponent).length+"/"+A.length+". Empates não contam como liderança.");
  const ht=H.filter(r=>Number.isInteger(r.ten)),at=A.filter(r=>Number.isInteger(r.ten));
  const tenReady=ht.length>=5&&at.length>=5;
  set("ten",tenReady?"Estudo histórico — NÃO VALIDADO":!ht.length||!at.length?"Dados ausentes — NÃO VALIDADO":"Amostra insuficiente — NÃO VALIDADO",game.home.name+" "+ht.length+"/"+h.checked+"; "+game.away.name+" "+at.length+"/"+a.checked+" jogos com relógio verificável (mínimo de 5 por equipe). "+(tenReady?study(game.home.name+" — total combinado",ht,"ten",[0.5,1.5,2.5])+". "+study(game.away.name+" — total combinado",at,"ten",[0.5,1.5,2.5])+". Frequências, não previsões.":"Sem estimar minutos a partir dos totais."));
  for(const field of ["first","second"]){
   const home=H.filter(r=>Number.isInteger(r[field])),away=A.filter(r=>Number.isInteger(r[field]));
   const state=home.length>=5&&away.length>=5?"Eventos conferidos":!home.length||!away.length?"Dados ausentes — NÃO VALIDADO":"Amostra insuficiente — NÃO VALIDADO";
   const info="Eventos completos de "+(field==="first"?"1º":"2º")+" tempo: "+game.home.name+" "+home.length+"/"+H.length+" e "+game.away.name+" "+away.length+"/"+A.length+". ";
   set(field,state,info+(home.length>=5&&away.length>=5?study(game.home.name,home,field,[2.5,3.5,4.5,5.5])+". "+study(game.away.name,away,field,[2.5,3.5,4.5,5.5])+". ":"SEM DADO CONFIÁVEL — NÃO VALIDADO. ")+"Se a fonte mostrar somente o total de 90 minutos, a divisão por período fica indisponível.");
  }
 }
 // Funções anteriores eram chamadas ao abrir o detalhe. Sobrescrevê-las sem
 // mexer no restante do app mantém os demais módulos da versão 9 intactos.
 cornerMarketPanel=panel;
 updateCornerPanel=update;
})();