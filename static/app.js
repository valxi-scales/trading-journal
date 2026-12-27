"use strict";
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const numberFormat = (value, digits = 2) => value === null || value === undefined || value === "" ? "—" : new Intl.NumberFormat("de-AT", {maximumFractionDigits: digits}).format(Number(value));
const money = (value, currency = "USD") => value === null || value === undefined ? "—" : new Intl.NumberFormat("de-AT", {style:"currency",currency,maximumFractionDigits:2}).format(Number(value));
const labels = {overview:"ÜBERSICHT",journal:"MEIN JOURNAL",new:"TRADE EINTRAGEN",coach:"DEIN COACH",review:"LERNRÜCKBLICK",examples:"DEINE CHARTBEISPIELE",rules:"WISSEN & REGELN"};
const concepts = ["Liquidity Sweep","BOS","Confirmation","EQ","FVG","OB"];
let state = {trades:[],summary:{},rules:{},examples:[],connection:{}}, currentView = "overview", editing = null, pendingFiles = [], fills = [], activeTrade = null;
let chatJobs = [], coachModeInitialized = false;
const polls = new Map();
let toastTimer;

async function api(path, body) {
  let response;
  try {
    response = await fetch(path, body === undefined ? {cache:"no-store"} : {method:"POST",headers:{"Content-Type":"application/json","X-Local-Token":$('meta[name="local-token"]').content},body:JSON.stringify(body)});
  } catch {
    throw new Error("Das lokale Journal ist nicht erreichbar. Öffne „Journal starten.command“ erneut.");
  }
  const value = await response.json();
  if (!response.ok) {
    const error = new Error(value.error || "Die Aktion konnte nicht abgeschlossen werden.");
    error.code = value.code;
    throw error;
  }
  return value;
}

function toast(message, error = false) {
  clearTimeout(toastTimer);
  const el = $("#toast"); el.textContent = message; el.hidden = false;
  el.classList.toggle("error-toast",error);
  toastTimer = setTimeout(()=>el.hidden=true,error?11000:5000);
}

function localDate(iso, zone = "Europe/Vienna") {
  if (!iso) return "";
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(iso)) return iso;
  const parts = new Intl.DateTimeFormat("sv-SE", {timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date(iso));
  const get = type => parts.find(x=>x.type===type)?.value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}`;
}

function displayDate(iso, zone = "Europe/Vienna") {
  if (!iso) return "Zeit noch offen";
  return new Intl.DateTimeFormat("de-AT",{timeZone:zone,day:"2-digit",month:"2-digit",year:"2-digit",hour:"2-digit",minute:"2-digit"}).format(new Date(iso));
}

function switchView(name) {
  if (!labels[name]) name="overview";
  currentView = name;
  if(name==="overview"&&$("#archive-filter").checked){$("#archive-filter").checked=false;loadState().catch(e=>toast(e.message,true));}
  $$(".view").forEach(el=>el.hidden=el.id!==`view-${name}`);
  $$(".nav").forEach(el=>el.classList.toggle("active",el.dataset.view===name));
  $("#page-label").textContent=labels[name];
  if(name==="journal") renderJournal();
  if(name==="coach") loadChat().catch(e=>toast(e.message,true));
  if(name==="review") loadReviews().catch(e=>toast(e.message,true));
  history.replaceState(null,"",`#${name}`);
  window.scrollTo({top:0});
}

async function loadState() {
  const archived = $("#archive-filter").checked;
  state = await api(`/api/state${archived?"?archived=1":""}`);
  renderDashboard(); renderJournal(); renderConnection(); renderRules(); renderExamples(); renderCoachContext();
}

function renderConnection() {
  const c=state.connection, banner=$("#connection-banner");
  banner.hidden=c.state==="ready";
  if(!banner.hidden){
    const message=c.state==="quota"?"OpenAI-KI wartet auf API-Guthaben. Basisprüfung und lokaler Assistent sind verfügbar.":"OpenAI-KI noch nicht bestätigt. Basisprüfung und lokaler Assistent sind verfügbar.";
    banner.innerHTML=`<span>${escapeHTML(message)}</span><button class="text-button" data-action="rules">Zugang prüfen ↗</button>`;
  }
  const checked=c.checked_at?`\nLetzter Test: ${displayDate(c.checked_at)} (Wien).`:"";
  $("#connection-detail").textContent=(c.message||"Die KI-Verbindung wurde noch nicht geprüft.")+checked;
  $('#coach-status').textContent=c.state==='ready'?'OPENAI-KI BEREIT':'BASIS-ASSISTENT BEREIT';
}

function emptyHTML(title="Dein erster Trade ist der Anfang.", text="Halte fest, was du gesehen, gedacht und gemacht hast. Der Rest darf sich entwickeln.", action=true) {
  return `<div class="empty"><span class="empty-symbol">↗</span><h3>${escapeHTML(title)}</h3><p>${escapeHTML(text)}</p>${action?'<button class="text-button" data-action="new">Ersten Trade eintragen ＋</button>':""}</div>`;
}

function tableHTML(trades) {
  if(!trades.length) return emptyHTML();
  return `<div class="table-wrap"><table><thead><tr><th>MARKT / SYMBOL</th><th>RICHTUNG</th><th>STATUS</th><th>PLAN-CRV</th><th>NETTO</th></tr></thead><tbody>${trades.map(t=>`<tr tabindex="0" role="button" data-trade="${escapeHTML(t.id)}" aria-label="Trade ${escapeHTML(t.symbol)} öffnen"><td><div class="symbol-cell"><span class="market-icon">${t.market==="Gold"?"Au":t.market==="Silber"?"Ag":t.market==="S&P 500"?"SP":"·"}</span><div><strong>${escapeHTML(t.symbol)}</strong><small>${escapeHTML(displayDate(t.entry_at,t.timezone))}</small></div></div></td><td><span class="badge ${t.direction==="short"?"short":""}">${t.direction==="long"?"↗ Long":"↘ Short"}</span></td><td><span class="badge ${t.status}">${({open:"Offen",closed:"Geschlossen",planned:"Geplant"})[t.status]}</span></td><td>${t.metrics.planned_rr===null?"—":numberFormat(t.metrics.planned_rr)+":1"}</td><td class="${t.metrics.net_pnl>0?"positive":t.metrics.net_pnl<0?"negative":"muted"}">${money(t.metrics.net_pnl,t.currency)}</td></tr>`).join("")}</tbody></table></div>`;
}

function renderDashboard(){
  const s=state.summary, total=s.total||0;
  $("#nav-count").textContent=total;
  const sums=Object.entries(s.net_by_currency||{});
  const net=sums.length?sums.map(([c,n])=>money(n,c)).join(" / "):"—";
  const stats=[
    ["Erfasste Trades",String(total),`${s.open||0} offen · ${s.planned||0} geplant`],
    ["Geschlossene Trades",String(s.closed||0),`${s.net_known||0} mit bekanntem Netto-Ergebnis`],
    ["Netto-Ergebnis",net,sums.length?"Währungen werden getrennt ausgewiesen":"Noch keine vollständigen Ergebnisse"],
    ["Durchschnittliches R",s.average_r===null||s.average_r===undefined?"—":`${numberFormat(s.average_r)} R`,`${s.r_sample||0} Trades mit bekanntem ursprünglichem Risiko`]
  ];
  $("#stats").innerHTML=stats.map(([l,v,n])=>`<div class="stat"><div class="stat-label">${escapeHTML(l)}</div><div class="stat-value">${escapeHTML(v)}</div><div class="stat-note">${escapeHTML(n)}</div></div>`).join("");
  const recent=$("#archive-filter").checked?[]:state.trades.slice(0,5);
  $("#recent-trades").innerHTML=recent.length?tableHTML(recent):emptyHTML();
}

function renderJournal(){
  const q=$("#search").value.toLowerCase(), filter=$("#status-filter").value;
  const list=state.trades.filter(t=>(!filter||t.status===filter)&&(!q||`${t.symbol} ${t.reason} ${t.market}`.toLowerCase().includes(q)));
  $("#journal-list").innerHTML=list.length?tableHTML(list):state.trades.length?emptyHTML("Kein passender Trade.","Ändere den Suchbegriff oder den Statusfilter.",false):$("#archive-filter").checked?emptyHTML("Dein Archiv ist leer.","Archivierte Trades bleiben erhalten und können wiederhergestellt werden.",false):emptyHTML();
}

function renderRules(){
  const form=$("#rules-form");
  if(!form.contains(document.activeElement)){
    for(const [k,v] of Object.entries(state.rules)){if(form.elements[k]) form.elements[k].value=v??"";}
    if(!state.rules.timezone) form.elements.timezone.value="Europe/Vienna";
  }
}

function renderExamples(){
  document.querySelectorAll('[data-view="examples"]').forEach(item=>item.hidden=!state.examples.length);
  if($("#example-grid").childElementCount) return;
  $("#example-grid").innerHTML=state.examples.map(e=>`<article class="example-card"><button data-image="/examples/${e.image}" aria-label="Bild ${e.image} vergrößern"><img loading="lazy" src="/examples/${e.image}" alt="Trading-Chart ${e.image}: ${escapeHTML(e.name)}"></button><div><strong>Bild ${e.image}</strong><span>${escapeHTML(e.name)}</span></div></article>`).join("");
}

const descriptions=[
  ["01","Liquidity Sweep","Welches vorherige Hoch oder Tief wurde überschritten? Die Reaktion und die anschließende Bestätigung werden getrennt geprüft."],
  ["02","Break of Structure","Ein Schlusskurs jenseits des festgelegten Swings. Lokale und größere Struktur brauchen ihren eigenen Kontext."],
  ["03","Confirmation","Ein konkret benanntes Ereignis, das bereits vor deinem Entry vorlag. Welche Bestätigung nötig ist, hängt von deiner Variante ab."],
  ["04","Equilibrium","Die 50-%-Mitte einer festgelegten Spanne. Premium und Discount beziehen sich immer auf genau diese Range."],
  ["05","Fair Value Gap","Drei Kerzen, geprüft an den Dochtgrenzen der ersten und dritten. Eine große Kerze allein ist noch kein FVG-Nachweis."],
  ["06","Order Block","Die mit dem Sweep verbundene Ursprungsbewegung vor dem Strukturbruch. Ganze Bewegung und engere Entry-Zone werden unterschieden."]
];
$("#knowledge-cards").innerHTML=descriptions.map(([n,title,text])=>`<article class="panel knowledge-card"><span>${n} / TJR-BAUSTEIN</span><h2>${escapeHTML(title)}</h2><p>${escapeHTML(text)}</p></article>`).join("");
$("#concept-picker").innerHTML=concepts.map(c=>`<label class="concept-option"><input type="checkbox" name="concept" value="${escapeHTML(c)}">${escapeHTML(c)}</label>`).join("");

function newTrade(trade=null){
  editing=trade; pendingFiles=[]; fills=copy(trade?.partial_exits||[]);
  const form=$("#trade-form"); form.reset();
  $("#form-title").textContent=trade?`${trade.symbol} bearbeiten`:"Neuer Trade";
  if(trade){
    for(const [k,v] of Object.entries(trade)){
      if(form.elements[k]&&!["entry_at","exit_at"].includes(k)) form.elements[k].value=v??"";
    }
    form.elements.entry_at.value=localDate(trade.entry_at,trade.timezone);
    form.elements.exit_at.value=localDate(trade.exit_at,trade.timezone);
  }else{
    form.elements.timezone.value=state.rules.timezone||"Europe/Vienna";
    form.elements.entry_at.value=localDate(new Date().toISOString(),form.elements.timezone.value);
    form.elements.timeframe.value=state.rules.entry_timeframe||"";
    form.elements.context_timeframe.value=state.rules.context_timeframe||"";
    form.elements.risk_cash.value=state.rules.risk_cash||"";
  }
  $$('#concept-picker input').forEach(c=>c.checked=(trade?.concepts||[]).includes(c.value));
  $("#save-status").textContent="Deine Daten werden lokal gespeichert.";
  $("#save-status").classList.remove("error-text");
  renderFills();renderUploads();updateExitPanel();
  $("#detail-dialog").close();switchView("new");
}
function copy(value){return JSON.parse(JSON.stringify(value));}
function updateExitPanel(){
  $("#exit-panel").hidden=$("#trade-form").elements.status.value==="planned"&&fills.length===0;
  $("#trade-form").elements.exit_price.disabled=fills.length>0;
}
function renderFills(){
  $("#partial-exits").innerHTML=fills.map((f,i)=>`<div class="partial-row"><label>Kurs<input data-fill="${i}" data-field="price" value="${escapeHTML(f.price||"")}" inputmode="decimal"></label><label>Teilgröße<input data-fill="${i}" data-field="quantity" value="${escapeHTML(f.quantity||"")}" inputmode="decimal"></label><label>Uhrzeit<input data-fill="${i}" data-field="at" type="datetime-local" step="1" value="${escapeHTML(localDate(f.at,$('#trade-form').elements.timezone.value))}"></label><button type="button" class="icon-button" data-remove-fill="${i}" aria-label="Teilausstieg entfernen">×</button></div>`).join("");
}
function renderUploads(){
  $("#upload-previews").innerHTML=(editing?.images||[]).map(i=>`<div class="upload-preview"><img src="/images/${escapeHTML(i.file)}" alt="Gespeicherter Screenshot"><span>${escapeHTML(i.name)} · gespeichert</span></div>`).join("")+pendingFiles.map((item,i)=>`<div class="upload-preview"><img src="${item.preview}" alt="Neuer Screenshot"><button type="button" data-remove-upload="${i}" aria-label="Bild entfernen">×</button><span>${escapeHTML(item.file.name)}</span></div>`).join("");
}
async function addFiles(files){
  for(const file of files){
    if(!["image/png","image/jpeg","image/webp"].includes(file.type)){toast("Bitte PNG-, JPEG- oder WebP-Bilder verwenden.",true);continue;}
    if(file.size>5*1024*1024){toast("Ein einzelnes Bild darf maximal 5 MB groß sein.",true);continue;}
    const known=(editing?.images||[]).length+pendingFiles.length;
    if(known>=4){toast("Pro Trade sind maximal vier Bilder möglich.",true);break;}
    if(pendingFiles.reduce((s,x)=>s+x.file.size,0)+file.size>10*1024*1024){toast("Neue Bilder dürfen zusammen maximal 10 MB groß sein.",true);break;}
    const preview=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(new Error("Das Bild konnte nicht gelesen werden."));r.readAsDataURL(file);});
    pendingFiles.push({file,preview});
  }
  renderUploads();
}

$("#trade-form").addEventListener("submit",async e=>{
  e.preventDefault();const form=e.currentTarget, button=$("#save-button");
  const raw=Object.fromEntries(new FormData(form).entries());raw.concepts=$$('#concept-picker input:checked').map(x=>x.value);delete raw.concept;
  raw.partial_exits=fills;
  const uploads=pendingFiles.map(x=>({name:x.file.name,data:x.preview.split(",")[1]}));
  button.disabled=true;$("#save-status").textContent="Trade wird gespeichert …";
  try{
    const path=editing?`/api/trades/${editing.id}/save`:"/api/trades";
    const result=await api(path,{trade:raw,uploads,version:editing?.version});
    editing=null;pendingFiles=[];fills=[];await loadState();switchView("journal");await showTrade(result.trade.id);toast("Trade gespeichert. Fehlende Angaben kannst du später ergänzen.");
  }catch(err){$("#save-status").textContent=err.message;$("#save-status").classList.add("error-text");toast(err.message,true);}
  finally{button.disabled=false;}
});

async function showTrade(id){
  const result=await api(`/api/trades/${id}`),t=result.trade,m=t.metrics;activeTrade=t;
  const latest=result.analyses[0];
  const dt=[['Entry',numberFormat(t.entry,4)],['Stop · ursprünglich',numberFormat(t.stop,4)],['Ziel · geplant',numberFormat(t.target,4)],['Plan-CRV',m.planned_rr===null?'—':numberFormat(m.planned_rr)+':1'],['Netto-Ergebnis',money(m.net_pnl,t.currency)],['Brutto-Ergebnis',money(m.gross_pnl,t.currency)],['Ursprüngliches Risiko',money(m.original_risk,t.currency)],['Realisiertes R',m.realized_r===null?'—':numberFormat(m.realized_r)+' R']];
  $("#detail-content").innerHTML=`<div class="detail-title"><h1>${escapeHTML(t.symbol)}</h1><div class="actions"><span class="badge ${t.direction==='short'?'short':''}">${t.direction==='long'?'Long':'Short'}</span><span class="badge ${t.status}">${({open:'Offen',closed:'Geschlossen',planned:'Geplant'})[t.status]}</span>${t.archived?'<span class="badge unknown">Archiviert</span>':''}</div></div><div class="detail-meta">${escapeHTML(t.market)} · ${escapeHTML(t.timeframe||'Zeiteinheit offen')} · ${escapeHTML(displayDate(t.entry_at,t.timezone))} · ${escapeHTML(t.timezone)}</div><div class="detail-grid">${dt.map(([k,v])=>`<div class="detail-metric"><span>${escapeHTML(k)}</span><strong>${escapeHTML(v)}</strong></div>`).join('')}</div>${m.missing.length?`<div class="missing-line">Noch offen: ${escapeHTML(m.missing.join(' · '))}</div>`:''}<div class="detail-section"><h3>Deine Einstiegsbegründung</h3><div class="detail-reason">${escapeHTML(t.reason||'Noch keine Begründung hinterlegt.')}</div><div class="actions">${t.concepts.map(c=>`<span class="badge unknown">${escapeHTML(c)}</span>`).join('')}</div>${t.emotion?`<p class="small muted spaced">Dein Gefühl: ${escapeHTML(t.emotion)}</p>`:''}${t.confirmation_rule?`<p class="small muted">Entry-Regel: ${escapeHTML(t.confirmation_rule)}</p>`:''}</div>${t.exit_reason?`<div class="detail-section"><h3>Ausstiegsgrund</h3><p class="small muted">${escapeHTML(t.exit_reason)}</p></div>`:''}${t.partial_exits?.length?`<div class="detail-section"><h3>Dokumentierte Teilausstiege</h3><ul class="bullet-list">${t.partial_exits.map(f=>`<li>${escapeHTML(numberFormat(f.quantity,4))} Einheiten zu ${escapeHTML(numberFormat(f.price,4))} · ${escapeHTML(displayDate(f.at,t.timezone))}</li>`).join('')}</ul></div>`:''}${t.notes?`<div class="detail-section"><h3>Weitere Notizen</h3><p class="detail-reason">${escapeHTML(t.notes)}</p></div>`:''}<div class="detail-images">${t.images.map(i=>`<button data-image="/images/${escapeHTML(i.file)}" aria-label="Screenshot vergrößern"><img src="/images/${escapeHTML(i.file)}" alt="${escapeHTML(i.name)}"></button>`).join('')}</div><div class="actions"><button class="primary" data-check="${t.id}">Basisprüfung starten</button><button class="secondary" data-analyze="${t.id}">KI-Chartauswertung ↗</button><button class="secondary" data-ask="${t.id}">Frage zum Trade ↗</button><button class="secondary" data-edit="${t.id}">Bearbeiten / Ausstieg ergänzen</button><button class="text-button" data-archive="${t.id}">${t.archived?'Wiederherstellen':'Archivieren'}</button></div><p class="small muted spaced">Bei der KI-Auswertung werden diese Trade-Daten und Bilder an OpenAI übermittelt. API-Kosten können anfallen.</p><div id="local-check-output" class="local-check-output"></div><div id="trade-analysis"></div>`;
  const dialog=$("#detail-dialog");if(!dialog.open)dialog.showModal();
  if(latest){renderJob(latest,$('#trade-analysis'),t.version);if(latest.status==='running')observeJob(latest.id,'trade');}
}

function renderReport(report,heading="Deine Auswertung"){
  return `<article class="panel result-card"><div class="eyebrow">${escapeHTML(heading.toUpperCase())}</div><h2>${escapeHTML(report.summary)}</h2>${report.strengths.length?`<h3>Das war nachvollziehbar</h3><ul class="bullet-list">${report.strengths.map(s=>`<li>${escapeHTML(s)}</li>`).join('')}</ul>`:''}${report.checks.length?`<div class="check-list">${report.checks.map(c=>`<div class="check"><span class="badge ${c.status==='belegt'?'':c.status==='nicht erfüllt'?'error':'unknown'}">${escapeHTML(c.status)}</span><strong>${escapeHTML(c.concept)}</strong><p>${escapeHTML(c.evidence)}</p></div>`).join('')}</div>`:''}${report.improvements.map(i=>`<div class="improvement"><h3>${escapeHTML(i.title)}</h3><p>${escapeHTML(i.reason)}</p><p class="exercise">Nächste Übung: ${escapeHTML(i.exercise)}</p></div>`).join('')}${report.missing.length?`<div class="missing-line">Für eine genauere Bewertung: ${escapeHTML(report.missing.join(' · '))}</div>`:''}</article>`;
}

function renderJob(job,container,version=null){
  if(!container)return;
  if(job.status==='completed'){
    const stale=job.stale||(version!==null&&job.version!==version);
    container.innerHTML=`${stale?'<p class="warning-note spaced">Diese Auswertung bezieht sich auf eine frühere Version des Trades. Geänderte Angaben sind noch nicht berücksichtigt.</p>':''}<div class="spaced">${renderReport(job.report,job.trade_id?'Trade-Feedback':'Lernrückblick')}</div><p class="small muted">OpenAI-KI · Auswertung vom ${escapeHTML(displayDate(job.created_at))} · ${job.tool_log?.length||0} dokumentierte Werkzeugaufrufe</p>`;
  }else if(job.status==='running')container.innerHTML=`<div class="job-state"><span class="spinner"></span>${escapeHTML(job.progress||'Auswertung läuft …')}<p class="small spaced">Du kannst weiter im Journal arbeiten. Die Rückmeldung wird gespeichert.</p></div>`;
  else container.innerHTML=`<div class="job-state"><h3>Auswertung noch nicht verfügbar</h3><p>${escapeHTML(job.error||'Die Auswertung wurde unterbrochen.')}</p><button class="text-button" data-action="rules">KI-Verbindung prüfen ↗</button></div>`;
}

function observeJob(id,where){
  if(polls.has(id))return;
  const poll=async()=>{
    try{
      const job=await api(`/api/jobs/${id}`);
      const container=where==='trade'&&activeTrade?.id===job.trade_id?$('#trade-analysis'):where==='review'?$('#review-output'):null;
      renderJob(job,container,where==='trade'?activeTrade?.version:null);
      if(job.status!=='running'){polls.delete(id);await loadState();return;}
      const timer=setTimeout(poll,1700);polls.set(id,timer);
    }catch(err){polls.delete(id);toast(err.message,true);}
  };
  polls.set(id,true);poll();
}

async function startAnalysis(tradeId=null){
  const buttons=tradeId?$$(`[data-analyze="${tradeId}"]`):[$('#review-button')];buttons.forEach(b=>b.disabled=true);
  try{const response=await api('/api/analyze',{trade_id:tradeId});observeJob(response.job_id,tradeId?'trade':'review');}
  catch(err){toast(err.message,true);await loadState();if(tradeId&&$('#trade-analysis'))$('#trade-analysis').innerHTML=`<div class="job-state">${escapeHTML(err.message)} <button class="text-button" data-action="rules">Verbindung prüfen ↗</button></div>`;}
  finally{buttons.forEach(b=>b.disabled=false);}
}

async function loadReviews(){
  const reviews=await api('/api/reviews');
  if(!reviews.length){$('#review-output').innerHTML=emptyHTML('Dein Rückblick wächst mit deinem Journal.','Erfasse zuerst deine Trades. Der Coach kann daraus belegbare Beobachtungen und nächste Übungen ableiten.',false);return;}
  renderJob(reviews[0],$('#review-output'));if(reviews[0].status==='running')observeJob(reviews[0].id,'review');
}

async function showDocument(path,title){
  const value=await api(path);$('#document-title').textContent=title;$('#document-content').textContent=value.text;$('#document-dialog').showModal();
}

document.addEventListener('click',async event=>{
  const target=event.target.closest('button,[data-trade]');if(!target)return;
  try{
    if(target.hasAttribute('data-close')){target.closest('dialog').close();return;}
    if(target.dataset.view){switchView(target.dataset.view);return;}
    if(target.dataset.action){
      if(target.dataset.action==='new')newTrade();
      else{$('#detail-dialog').close();switchView(target.dataset.action);}return;
    }
    if(target.dataset.prompt){$('#coach-question').value=target.dataset.prompt;$('#coach-question').focus();return;}
    if(target.dataset.check){await runBasisCheck(target.dataset.check);return;}
    if(target.dataset.ask){$('#detail-dialog').close();switchView('coach');$('#coach-trade').value=target.dataset.ask;$('#coach-question').focus();return;}
    if(target.dataset.retryChat){const job=chatJobs.find(j=>j.id===target.dataset.retryChat);if(job){$('#coach-question').value=job.question;$('#coach-mode').value='local';$('#coach-trade').value=job.trade_id||'';renderCoachMode();$('#coach-question').focus();}return;}
    if(target.dataset.trade){await showTrade(target.dataset.trade);return;}
    if(target.dataset.image){$('#large-image').src=target.dataset.image;$('#image-dialog').showModal();return;}
    if(target.dataset.edit){newTrade(activeTrade);return;}
    if(target.dataset.analyze){await startAnalysis(target.dataset.analyze);return;}
    if(target.dataset.archive){const t=activeTrade;await api(`/api/trades/${t.id}/archive`,{version:t.version,archived:!t.archived});$('#detail-dialog').close();await loadState();toast(t.archived?'Trade wiederhergestellt.':'Trade archiviert. Im Archiv kannst du ihn wiederherstellen.');return;}
    if(target.dataset.removeUpload!==undefined){pendingFiles.splice(Number(target.dataset.removeUpload),1);renderUploads();return;}
    if(target.dataset.removeFill!==undefined){fills.splice(Number(target.dataset.removeFill),1);renderFills();updateExitPanel();}
  }catch(err){toast(err.message,true);}
});
document.addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target.matches('[data-trade]'))showTrade(event.target.dataset.trade).catch(e=>toast(e.message,true));});
document.addEventListener('input',event=>{if(event.target.dataset.fill!==undefined){const index=Number(event.target.dataset.fill);fills[index][event.target.dataset.field]=event.target.value;}});
$('#trade-form').elements.status.addEventListener('change',updateExitPanel);
$('#image-input').addEventListener('change',e=>addFiles(e.target.files).catch(e=>toast(e.message,true)));
$('#search').addEventListener('input',renderJournal);$('#status-filter').addEventListener('change',renderJournal);
$('#archive-filter').addEventListener('change',()=>loadState().catch(e=>toast(e.message,true)));
$('#add-exit').addEventListener('click',()=>{fills.push({price:'',quantity:'',at:null});renderFills();updateExitPanel();});
$('#review-button').addEventListener('click',()=>startAnalysis());
$('#knowledge-button').addEventListener('click',()=>showDocument('/api/knowledge','GLOSSAR').catch(e=>toast(e.message,true)));
$('#example-report-button').addEventListener('click',()=>showDocument('/api/example-analysis','BILDAUSWERTUNG').catch(e=>toast(e.message,true)));
$('#rules-form').addEventListener('submit',async event=>{event.preventDefault();try{await api('/api/rules',Object.fromEntries(new FormData(event.currentTarget).entries()));await loadState();toast('Deine Regeln wurden gespeichert.');}catch(e){toast(e.message,true);}});
$('#connection-check').addEventListener('click',async()=>{
  const button=$('#connection-check');button.disabled=true;button.textContent='Verbindung wird geprüft …';
  try{const result=await api('/api/connection/check',{});await loadState();toast(result.message,result.state!=='ready');}catch(e){toast(e.message,true);}finally{button.disabled=false;button.textContent='Verbindung erneut testen';}
});
const dropzone=$('#dropzone');
for(const type of ['dragenter','dragover'])dropzone.addEventListener(type,e=>{e.preventDefault();dropzone.classList.add('dragging');});
for(const type of ['dragleave','drop'])dropzone.addEventListener(type,e=>{e.preventDefault();dropzone.classList.remove('dragging');if(type==='drop')addFiles(e.dataTransfer.files).catch(err=>toast(err.message,true));});
$('#today').textContent=new Intl.DateTimeFormat('de-AT',{timeZone:'Europe/Vienna',day:'numeric',month:'long',year:'numeric'}).format(new Date());
loadState().then(()=>switchView(location.hash.slice(1)||'overview')).catch(e=>toast(e.message,true));


function renderCoachContext(){
  const select=$('#coach-trade'), previous=select.value;
  select.innerHTML='<option value="">Allgemein · kein einzelner Trade</option>'+state.trades.map(t=>`<option value="${escapeHTML(t.id)}">${escapeHTML(t.symbol)} · ${escapeHTML(displayDate(t.entry_at,t.timezone))} · ${t.direction==='long'?'Long':'Short'}</option>`).join('');
  if(state.trades.some(t=>t.id===previous))select.value=previous;
  if(!coachModeInitialized){$('#coach-mode').value=state.connection.state==='ready'?'api':'local';coachModeInitialized=true;}
  renderCoachMode();
}
function renderCoachMode(){
  const isAPI=$('#coach-mode').value==='api';
  $('#coach-mode-note').textContent=isAPI?'OpenAI-KI: Frage, letzte Gesprächsbeiträge, Journal-Daten und Bilder des gewählten Trades werden übermittelt. API-Kosten können anfallen.':'Lokal: hinterlegte Erklärungen und berechnete Journal-Werte. Keine freie KI-Antwort und keine Bildprüfung. Kein API-Aufruf.';
  $('#coach-send').textContent=isAPI?'KI fragen ↗':'Lokal fragen ↗';
}
async function loadChat(){
  chatJobs=await api('/api/chat');renderChat();
  for(const job of chatJobs)if(job.status==='running')observeChat(job.id);
}
function renderChat(){
  const history=$('#chat-history');
  const atBottom=history.scrollHeight-history.scrollTop-history.clientHeight<100;
  history.innerHTML=chatJobs.length?chatJobs.map(job=>{
    const trade=state.trades.find(t=>t.id===job.trade_id);
    const context=job.trade_id?`Trade: ${trade?trade.symbol:'gespeicherter Trade'} · Version ${job.version}`:'Allgemeine Frage';
    const source=job.mode==='local'?'BASIS-ASSISTENT · LOKAL':'OPENAI-KI';
    let body;
    if(job.status==='completed')body=`<div class="message-body">${escapeHTML(job.answer)}</div>${trade&&trade.version!==job.version?'<p class="warning-note">Der Trade wurde seit dieser Antwort geändert.</p>':''}`;
    else if(job.status==='running')body=`<div class="job-state"><span class="spinner"></span>${escapeHTML(job.progress||'Die KI arbeitet …')}<p class="small spaced">Du kannst im Journal weiterarbeiten. Die Antwort bleibt gespeichert.</p></div>`;
    else body=`<div class="job-state"><strong>Keine KI-Antwort erhalten.</strong><p class="spaced">${escapeHTML(job.error||'Die Anfrage wurde unterbrochen.')}</p><button class="text-button" data-retry-chat="${escapeHTML(job.id)}">Frage im lokalen Modus vorbereiten ↗</button><br><button class="text-button" data-action="rules">KI-Verbindung prüfen ↗</button></div>`;
    return `<article class="chat-turn"><div class="user-message">${escapeHTML(job.question)}</div><div class="assistant-message"><div class="message-label"><span>${source}</span><span>${escapeHTML(displayDate(job.created_at))}</span></div>${body}<div class="message-context">${escapeHTML(context)}</div></div></article>`;
  }).join(''):`<div class="chat-welcome"><div class="empty-symbol">✧</div><div class="eyebrow">DEIN PROZESS. DEINE FRAGEN.</div><h2>Was möchtest du besser verstehen?</h2><p>Wähle einen Trade für konkrete Kennzahlen oder starte mit einem Strategie-Baustein. Im lokalen Modus helfen dir die hinterlegten Grundlagen sofort weiter.</p></div>`;
  if(atBottom)history.scrollTop=history.scrollHeight;
  const running=chatJobs.some(j=>j.status==='running');$('#coach-send').disabled=running;$('#coach-form').setAttribute('aria-busy',String(running));
}
function observeChat(id){
  if(polls.has(id))return;
  const poll=async()=>{
    try{
      const job=await api(`/api/jobs/${id}`);const index=chatJobs.findIndex(j=>j.id===id);if(index>=0)chatJobs[index]=job;else chatJobs.push(job);renderChat();
      if(job.status!=='running'){polls.delete(id);await loadState();return;}
      polls.set(id,setTimeout(poll,1700));
    }catch(err){polls.delete(id);$('#coach-send').disabled=false;toast(err.message,true);}
  };polls.set(id,true);poll();
}
async function runBasisCheck(id){
  const button=$(`[data-check="${id}"]`);if(button)button.disabled=true;
  try{const result=await api('/api/check',{trade_id:id});$('#local-check-output').innerHTML='<div class="basis-tag">LOKAL · KEINE BILDPRÜFUNG · KEINE API-KOSTEN</div>'+renderReport(result.report,'Basisprüfung');}
  catch(e){toast(e.message,true);}finally{if(button)button.disabled=false;}
}
$('#coach-mode').addEventListener('change',renderCoachMode);
$('#coach-form').addEventListener('submit',async event=>{
  event.preventDefault();const question=$('#coach-question').value.trim();if(!question)return;
  const error=$('#chat-error');error.hidden=true;$('#coach-send').disabled=true;
  try{
    const result=await api('/api/chat',{question,trade_id:$('#coach-trade').value||null,mode:$('#coach-mode').value});
    $('#coach-question').value='';const job=await api(`/api/jobs/${result.job_id}`);chatJobs.push(job);renderChat();if(job.status==='running')observeChat(job.id);
  }catch(e){error.textContent=e.message;error.hidden=false;$('#coach-send').disabled=false;}
});

window.addEventListener('hashchange',()=>switchView(location.hash.slice(1)||'overview'));
