"use strict";

/* ============================= EXPORT & REPORTS ============================= */

let exportState = null;

function openExportModal(){
  const onModule = state.activeTab!=="dashboard" && state.activeTab!=="blendHoney" && state.activeTab!=="harvestDeclaration" && state.activeTab!=="bbBatch" && !TANK_SCOPED_TABS.includes(state.activeTab);
  // state.selectedPalletId only means "the pallet currently being looked
  // at" on genuine pallet-scoped module tabs (Harvest/Extraction/Weights)
  // -- it's set once at app load and never cleared when browsing
  // Dashboard, Blend Honey, Harvest Declaration, BB Batch, or any
  // tank-scoped tab (Drums/Tutin/3in1/Pollen/Other Test), so on those
  // tabs it's just a leftover value from whatever pallet-scoped tab was
  // last visited. Pre-selecting it there silently restricted a
  // Drum/Tutin/3in1/Pollen/Other Test/Drum Combined export to that one
  // unrelated pallet -- which almost never contains the drums/tests being
  // looked for -- producing "No records match" even with real data
  // elsewhere. Same "onModule" condition already used for the scope
  // default above, so both default sensibly together.
  const prefillPallet = onModule && state.selectedPalletId;
  // Same reasoning as prefillPallet above, mirrored for the Tanks filter
  // drum-based scopes use instead of Pallets: only prefill when actually
  // coming from a tank-scoped tab with a real tank selected, so a stale
  // leftover state.selectedTankNumber from some earlier session doesn't
  // silently restrict a Harvest/Extraction/Weight export to one
  // unrelated tank.
  const prefillTank = TANK_SCOPED_TABS.includes(state.activeTab) && state.selectedTankNumber;
  exportState = {
    format:"xlsx",
    scope: onModule ? state.activeTab : "all",
    useOnScreen:false,
    palletMode: prefillPallet ? "select" : "all",
    selectedPalletIds: prefillPallet ? [state.selectedPalletId] : [],
    palletSearch:"",
    tankMode: prefillTank ? "select" : "all",
    selectedTankNumbers: prefillTank ? [state.selectedTankNumber] : [],
    tankSearch:"",
    apiaryMode:"all",
    selectedApiaryIds:[],
    apiarySearch:"",
    dateFrom:"",
    dateTo:"",
    drumsSummed:false,
    batchDataFilter:"all",
  };
  renderExportModal();
}
function closeExportModal(){ exportState = null; renderExportModal(); }

// Drum/Tutin/3in1/Pollen/OtherTest ("DRUM_BASED_SCOPES") aren't part of
// the Harvest -> Extraction -> Box weight chain the other scopes use --
// drums can exist without ever going through this app's own Harvest/
// Extraction flow (see EXTERNAL_DRUMS_PALLET_ID), so they're gathered
// independently in buildExportData, filtered by Pallet (drums carry
// their own palletId) and by each record's own date field (Date of Drum
// / Test Date) rather than a harvest date. They don't support the
// Apiaries filter -- drums only carry free-text apiaryNumber/siteName,
// not the apiarySiteId foreign key harvest records use -- so that
// section is hidden for these scopes rather than silently ignored.
const DRUM_BASED_SCOPES = new Set(["drum","tutin","threeInOne","pollen","otherTest","drumCombined","allDrum"]);

function scopeLabel(scope){
  return {harvest:"Harvest", extraction:"Extraction", weights:"Box weight", all:"All modules combined", traceability:"End-to-end traceability",
    drum:"Drum", tutin:"Tutin", threeInOne:"3in1", pollen:"Pollen", otherTest:"Other Test", drumCombined:"Drum Combined", allDrum:"All modules combined"}[scope] || scope;
}

/* ---- modal chrome ---- */

function renderExportModal(){
  let el = document.getElementById("export-modal-root");
  if(!exportState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "export-modal-root"; document.body.appendChild(el); }
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeExportModal()">' +
      '<div class="modal-card" style="max-width:640px" role="dialog" aria-modal="true">' +
        '<div class="modal-header">' +
          '<div><h3>Export &amp; reports</h3><div class="modal-sub">Build an Excel or PDF report from your production data</div></div>' +
          '<button class="modal-close" onclick="closeExportModal()">'+ICONS.close+'</button>' +
        '</div>' +
        '<div class="modal-body">'+exportModalBody()+'</div>' +
        '<div class="modal-footer"><div class="tb-spacer"></div><button class="tb-btn" onclick="closeExportModal()">Cancel</button><button class="tb-btn primary" onclick="generateExport()">'+ICONS.download+'Generate report</button></div>' +
      '</div>' +
    '</div>';
}

function exportModalBody(){
  const f = exportState;
  const locked = f.useOnScreen;
  let html = "";

  html += '<div class="export-section"><span class="export-section-label">Format</span>' +
    '<div class="segmented">' +
      '<button type="button" class="'+(f.format==="xlsx"?"active":"")+'" onclick="setExportFormat(\'xlsx\')">Excel (.xlsx)</button>' +
      '<button type="button" class="'+(f.format==="pdf"?"active":"")+'" onclick="setExportFormat(\'pdf\')">PDF (.pdf)</button>' +
    '</div></div>';

  // Same options, values, and behaviour as before -- split into two
  // clearly-labelled groups (matching the two families of data these
  // scopes actually draw from) purely for layout/readability. Harvest/
  // Extraction/Weight scopes stay pallet-and-harvest-date anchored;
  // Drum/Tutin/3in1/Pollen/Other Test/Drum Combined stay tank-and-own-
  // date anchored (DRUM_BASED_SCOPES) -- nothing about that changes here.
  const renderScopeOption = ([val,label,desc])=>
    '<label class="option-row '+(f.scope===val?"selected":"")+(locked && val!==f.scope?" disabled":"")+'">' +
      '<input type="radio" name="export-scope" value="'+val+'" '+(f.scope===val?"checked":"")+' '+(locked?"disabled":"")+' onchange="setExportScope(\''+val+'\')">' +
      '<span><span class="ot">'+label+'</span><br><span class="od">'+desc+'</span></span>' +
    '</label>';
  html += '<div class="export-section"><span class="export-section-label">Report scope</span><div class="option-list">' +
    '<div class="option-group-label">Harvest / Extraction / Weight</div>' +
    [
      ["harvest","Harvest only","Harvest lines: apiary, honey type, box counts."],
      ["extraction","Extraction only","Tank sessions and boxes extracted per line."],
      ["weights","Box weight only","Full / wet / net weight samples."],
      ["all","All modules combined","Harvest, Extraction and Box weight as separate sections, plus a pallet summary."],
      ["traceability","End-to-end traceability","Harvest \u2192 Extraction \u2192 Box weight \u2192 Drums (summed) \u2192 lab tests (weighted average) \u2192 Blend Batch, one row per harvest \u00d7 tank."],
    ].map(renderScopeOption).join("") +
    '<div class="option-group-label">Drum / Tutin / 3-in-1 / Pollen / Other Test</div>' +
    [
      ["drum","Drum only","Drum records: tank/drum numbers, weights, dates, and BB Batch assignment."],
      ["tutin","Tutin only","Tutin test results and MRL pass/fail, by drum."],
      ["threeInOne","3in1 only","DHA/MGO/HMF/NPA test results, by drum."],
      ["pollen","Pollen only","Pollen count results by floral type, by drum."],
      ["otherTest","Other Test only","Microbiology, C4 sugars, glyphosate, and MPI Manuka panel results, by drum."],
      ["allDrum","All modules combined","Drum, Tutin, 3in1, Pollen and Other Test as separate sections, same as Harvest/Extraction/Weight's own \u201cAll modules combined.\u201d"],
      ["drumCombined","Drum Combined","Drum, Tutin, 3in1, Pollen and Other Test merged into ONE sheet/section \u2014 one row per drum (or per tank with Drums (summed)), filtered by each record's own date, not a harvest date."],
    ].map(renderScopeOption).join("") +
  '</div></div>';

  html += '<div class="export-section">' +
    '<label class="option-row '+(f.useOnScreen?"selected":"")+'" style="align-items:center;">' +
      '<input type="checkbox" '+(f.useOnScreen?"checked":"")+' onchange="toggleUseOnScreen()">' +
      '<span><span class="ot">Use what\u2019s currently on screen</span><br><span class="od">Exports exactly the pallet and search results shown in the grid right now, instead of the filters below.</span></span>' +
    '</label>' +
    (f.useOnScreen ? '<div class="onscreen-note">'+escapeAttr(onScreenDescription())+'</div>' : '') +
  '</div>';

  // Drum-based scopes (Drum/Tutin/3in1/Pollen/Other Test/Drum Combined/
  // All modules combined) are scoped by Tank Number, not Pallet -- same
  // as their own tabs' left sidebar (see 12-render-tank-sidebar.js) --
  // so they get a Tanks section here instead of Pallets, using the same
  // "All X (count) / Select X" + checklist pattern for consistency.
  html += DRUM_BASED_SCOPES.has(f.scope)
    ? ('<div class="export-section"'+(locked?' style="opacity:.45;pointer-events:none;"':'')+'>' +
        '<span class="export-section-label">Tanks</span>' +
        '<div class="segmented" style="margin-bottom:8px;">' +
          '<button type="button" class="'+(f.tankMode==="all"?"active":"")+'" onclick="setTankMode(\'all\')">All tanks ('+distinctTankNumbers().length+')</button>' +
          '<button type="button" class="'+(f.tankMode==="select"?"active":"")+'" onclick="setTankMode(\'select\')">Select tanks</button>' +
        '</div>' +
        (f.tankMode==="select" ?
          '<div class="checklist-wrap">' +
            '<div class="checklist-search"><input type="text" placeholder="Search tanks\u2026" value="'+escapeAttr(f.tankSearch)+'" oninput="onTankChecklistSearch(this.value)"></div>' +
            '<div class="checklist-items" id="tank-checklist-items">'+tankChecklistItemsHtml()+'</div>' +
            '<div class="checklist-actions"><button type="button" onclick="selectAllVisibleTanks()">Select all shown</button><button type="button" onclick="clearTankSelection()">Clear</button><span class="tb-meta" style="align-self:center;">'+f.selectedTankNumbers.length+' selected</span></div>' +
          '</div>' : '') +
      '</div>')
    : ('<div class="export-section"'+(locked?' style="opacity:.45;pointer-events:none;"':'')+'>' +
        '<span class="export-section-label">Pallets</span>' +
        '<div class="segmented" style="margin-bottom:8px;">' +
          '<button type="button" class="'+(f.palletMode==="all"?"active":"")+'" onclick="setPalletMode(\'all\')">All pallets ('+db.pallets.length+')</button>' +
          '<button type="button" class="'+(f.palletMode==="select"?"active":"")+'" onclick="setPalletMode(\'select\')">Select pallets</button>' +
        '</div>' +
        (f.palletMode==="select" ?
          '<div class="checklist-wrap">' +
            '<div class="checklist-search"><input type="text" placeholder="Search pallets\u2026" value="'+escapeAttr(f.palletSearch)+'" oninput="onPalletChecklistSearch(this.value)"></div>' +
            '<div class="checklist-items" id="pallet-checklist-items">'+palletChecklistItemsHtml()+'</div>' +
            '<div class="checklist-actions"><button type="button" onclick="selectAllVisiblePallets()">Select all shown</button><button type="button" onclick="clearPalletSelection()">Clear</button><span class="tb-meta" style="align-self:center;">'+f.selectedPalletIds.length+' selected</span></div>' +
          '</div>' : '') +
      '</div>');

  if(!DRUM_BASED_SCOPES.has(f.scope)) html += '<div class="export-section"'+(locked?' style="opacity:.45;pointer-events:none;"':'')+'>' +
    '<span class="export-section-label">Apiaries</span>' +
    '<div class="segmented" style="margin-bottom:8px;">' +
      '<button type="button" class="'+(f.apiaryMode==="all"?"active":"")+'" onclick="setApiaryMode(\'all\')">All apiaries</button>' +
      '<button type="button" class="'+(f.apiaryMode==="select"?"active":"")+'" onclick="setApiaryMode(\'select\')">Select apiaries</button>' +
    '</div>' +
    (f.apiaryMode==="select" ?
      '<div class="checklist-wrap">' +
        '<div class="checklist-search"><input type="text" placeholder="Search apiaries\u2026" value="'+escapeAttr(f.apiarySearch)+'" oninput="onApiaryChecklistSearch(this.value)"></div>' +
        '<div class="checklist-items" id="apiary-checklist-items">'+apiaryChecklistItemsHtml()+'</div>' +
        '<div class="checklist-actions"><button type="button" onclick="selectAllVisibleApiaries()">Select all shown</button><button type="button" onclick="clearApiarySelection()">Clear</button><span class="tb-meta" style="align-self:center;">'+f.selectedApiaryIds.length+' selected</span></div>' +
      '</div>' : '') +
  '</div>';

  html += '<div class="export-section"'+(locked?' style="opacity:.45;pointer-events:none;"':'')+'>' +
    '<span class="export-section-label">Date range '+(f.scope==="extraction"?"(extraction date)":f.scope==="weights"?"(extraction date of session)":DRUM_BASED_SCOPES.has(f.scope)?"(each record\u2019s own date)":"(harvest date)")+'</span>' +
    '<div class="date-range">' +
      '<input type="date" value="'+f.dateFrom+'" onchange="onExportDateChange(\'dateFrom\',this.value)">' +
      '<span class="tb-meta">to</span>' +
      '<input type="date" value="'+f.dateTo+'" onchange="onExportDateChange(\'dateTo\',this.value)">' +
    '</div>' +
  '</div>';

  if(f.scope==="drum" || f.scope==="drumCombined" || f.scope==="allDrum"){
    html += '<div class="export-section">' +
      '<span class="export-section-label">Batch data</span>' +
      '<div class="segmented">' +
        '<button type="button" class="'+(f.batchDataFilter==="all"?"active":"")+'" onclick="setBatchDataFilter(\'all\')">All drums</button>' +
        '<button type="button" class="'+(f.batchDataFilter==="with"?"active":"")+'" onclick="setBatchDataFilter(\'with\')">With Batch Data</button>' +
        '<button type="button" class="'+(f.batchDataFilter==="without"?"active":"")+'" onclick="setBatchDataFilter(\'without\')">Without Batch Data</button>' +
      '</div>' +
    '</div>';
  }

  if(DRUM_BASED_SCOPES.has(f.scope)){
    html += '<div class="export-section">' +
      '<label class="option-row '+(f.drumsSummed?"selected":"")+'" style="align-items:center;">' +
        '<input type="checkbox" '+(f.drumsSummed?"checked":"")+' onchange="toggleDrumsSummed()">' +
        '<span><span class="ot">Drums (summed) \u2014 one row per tank</span><br><span class="od">e.g. Tank HB2604 with 2 drums becomes a single summed/weighted-average row, instead of one row per drum. Same method as End-to-end traceability\u2019s own "Drums (summed)" step.</span></span>' +
      '</label>' +
    '</div>';
  }

  return html;
}

function setExportFormat(fmt){ exportState.format = fmt; renderExportModal(); }
function setExportScope(scope){
  const wasDrumBased = DRUM_BASED_SCOPES.has(exportState.scope);
  const nowDrumBased = DRUM_BASED_SCOPES.has(scope);
  exportState.scope = scope;
  // Same reasoning as openExportModal's own comment: Drum/Tutin/3in1/
  // Pollen/Other Test/Drum Combined/All modules combined aren't anchored
  // to a single pallet, so switching INTO one of these resets an
  // inherited pallet pre-selection back to "All pallets" -- otherwise a
  // pallet selected while on Harvest/Extraction/Weights (or left over
  // from opening the modal there) would silently keep restricting these
  // scopes too once you switch across to them in the same modal session.
  // Mirrored the other direction for Tanks -- switching AWAY from a
  // drum-based scope resets a leftover tank pre-selection back to "All
  // tanks", since Harvest/Extraction/Weights aren't tank-scoped either.
  if(nowDrumBased && !wasDrumBased) exportState.palletMode = "all";
  if(!nowDrumBased && wasDrumBased) exportState.tankMode = "all";
  renderExportModal();
}
function toggleUseOnScreen(){
  exportState.useOnScreen = !exportState.useOnScreen;
  if(exportState.useOnScreen){
    exportState.scope = (state.activeTab==="dashboard"||state.activeTab==="blendHoney"||state.activeTab==="harvestDeclaration"||state.activeTab==="bbBatch"||TANK_SCOPED_TABS.includes(state.activeTab)) ? "all" : state.activeTab;
  }
  renderExportModal();
}
function setPalletMode(mode){ exportState.palletMode = mode; renderExportModal(); }
function setTankMode(mode){ exportState.tankMode = mode; renderExportModal(); }
function setApiaryMode(mode){ exportState.apiaryMode = mode; renderExportModal(); }
function onExportDateChange(key, val){ exportState[key] = val; }
function toggleDrumsSummed(){ exportState.drumsSummed = !exportState.drumsSummed; renderExportModal(); }
function setBatchDataFilter(v){ exportState.batchDataFilter = v; renderExportModal(); }

function onScreenDescription(){
  if(state.activeTab==="dashboard") return "Dashboard is currently active \u2014 exporting all pallets, since there is no single grid selected.";
  if(state.activeTab==="blendHoney") return "Blend Honey is currently active \u2014 exporting all pallets, since Blend Batches aren't pallet-scoped. Use a batch's own Export CSV button for batch-specific data.";
  if(state.activeTab==="harvestDeclaration") return "Harvest Declaration is currently active \u2014 exporting all pallets. Use the Export as Word Document button on that tab for the actual declaration.";
  if(state.activeTab==="bbBatch") return "BB Batch is currently active \u2014 exporting all pallets, since Blend Batches aren't pallet-scoped.";
  if(TANK_SCOPED_TABS.includes(state.activeTab)){
    if(!state.selectedTankNumber) return "No tank is selected in this tab \u2014 select one first, or turn this off.";
    let desc = "Current view: tank "+state.selectedTankNumber;
    if(state.gridSearch) desc += ', grid search "'+state.gridSearch+'"';
    return desc;
  }
  const mod = MODULES[state.activeTab];
  if(!state.selectedPalletId) return "No pallet is selected in the "+mod.label+" module \u2014 select one first, or turn this off.";
  let desc = "Current view: "+mod.label+" module, pallet "+state.selectedPalletId;
  if(state.gridSearch) desc += ', grid search "'+state.gridSearch+'"';
  return desc;
}

/* ---- pallet / tank / apiary checklists ---- */

function palletChecklistItemsHtml(){
  const q = exportState.palletSearch.trim().toLowerCase();
  const items = db.pallets.filter(p=>!q || p.palletId.toLowerCase().includes(q));
  if(items.length===0) return '<div class="combo-empty">No pallets match.</div>';
  return items.map(p=>{
    const checked = exportState.selectedPalletIds.includes(p.palletId);
    return '<label class="checklist-item"><input type="checkbox" '+(checked?"checked":"")+' onchange="togglePalletSelection(\''+p.palletId+'\')"><span>'+p.palletId+'</span></label>';
  }).join("");
}
function onPalletChecklistSearch(v){ exportState.palletSearch = v; const el=document.getElementById("pallet-checklist-items"); if(el) el.innerHTML = palletChecklistItemsHtml(); }
function togglePalletSelection(id){
  const i = exportState.selectedPalletIds.indexOf(id);
  if(i>=0) exportState.selectedPalletIds.splice(i,1); else exportState.selectedPalletIds.push(id);
  const meta = document.querySelector("#pallet-checklist-items").closest(".checklist-wrap").querySelector(".tb-meta");
  if(meta) meta.textContent = exportState.selectedPalletIds.length+" selected";
}
function selectAllVisiblePallets(){
  const q = exportState.palletSearch.trim().toLowerCase();
  db.pallets.filter(p=>!q || p.palletId.toLowerCase().includes(q)).forEach(p=>{
    if(!exportState.selectedPalletIds.includes(p.palletId)) exportState.selectedPalletIds.push(p.palletId);
  });
  renderExportModal();
}
function clearPalletSelection(){ exportState.selectedPalletIds = []; renderExportModal(); }

// Exact mirror of the pallet checklist functions above, for the Tanks
// filter drum-based scopes (Drum/Tutin/3in1/Pollen/Other Test/Drum
// Combined/All modules combined) use instead of Pallets -- see this
// file's other comments on why those scopes need Tank Number, not
// Pallet ID, as their selection unit. distinctTankNumbers() is the same
// function the Drums/Tutin/3in1/Pollen/Other Test tabs' own sidebar
// already uses, so this list matches what's browsable there exactly.
function tankChecklistItemsHtml(){
  const q = exportState.tankSearch.trim().toLowerCase();
  const items = distinctTankNumbers().filter(t=>!q || t.toLowerCase().includes(q));
  if(items.length===0) return '<div class="combo-empty">No tanks match.</div>';
  return items.map(t=>{
    const checked = exportState.selectedTankNumbers.includes(t);
    return '<label class="checklist-item"><input type="checkbox" '+(checked?"checked":"")+' onchange="toggleTankSelection(\''+escapeAttr(t).replace(/'/g,"\\'")+'\')"><span>'+escapeAttr(t)+'</span></label>';
  }).join("");
}
function onTankChecklistSearch(v){ exportState.tankSearch = v; const el=document.getElementById("tank-checklist-items"); if(el) el.innerHTML = tankChecklistItemsHtml(); }
function toggleTankSelection(t){
  const i = exportState.selectedTankNumbers.indexOf(t);
  if(i>=0) exportState.selectedTankNumbers.splice(i,1); else exportState.selectedTankNumbers.push(t);
  const meta = document.querySelector("#tank-checklist-items").closest(".checklist-wrap").querySelector(".tb-meta");
  if(meta) meta.textContent = exportState.selectedTankNumbers.length+" selected";
}
function selectAllVisibleTanks(){
  const q = exportState.tankSearch.trim().toLowerCase();
  distinctTankNumbers().filter(t=>!q || t.toLowerCase().includes(q)).forEach(t=>{
    if(!exportState.selectedTankNumbers.includes(t)) exportState.selectedTankNumbers.push(t);
  });
  renderExportModal();
}
function clearTankSelection(){ exportState.selectedTankNumbers = []; renderExportModal(); }

function apiaryChecklistItemsHtml(){
  const q = exportState.apiarySearch.trim().toLowerCase();
  const items = db.apiarySites.filter(a=>{
    if(!q) return true;
    const s = source(a.sourceId);
    return (a.siteName+" "+a.apiaryNumber+" "+(s?s.name:"")).toLowerCase().includes(q);
  });
  if(items.length===0) return '<div class="combo-empty">No apiaries match.</div>';
  const bySource = {};
  items.forEach(a=>{ const s = source(a.sourceId); const key = s?s.name:"Unassigned"; (bySource[key]=bySource[key]||[]).push(a); });
  return Object.keys(bySource).sort().map(srcName=>
    '<div class="checklist-group">'+escapeAttr(srcName)+'</div>' +
    bySource[srcName].map(a=>{
      const checked = exportState.selectedApiaryIds.includes(a.id);
      return '<label class="checklist-item"><input type="checkbox" '+(checked?"checked":"")+' onchange="toggleApiarySelection('+a.id+')"><span>'+a.siteName+" ("+a.apiaryNumber+')'+(a.active===false?" \u2014 inactive":"")+'</span></label>';
    }).join("")
  ).join("");
}
function onApiaryChecklistSearch(v){ exportState.apiarySearch = v; const el=document.getElementById("apiary-checklist-items"); if(el) el.innerHTML = apiaryChecklistItemsHtml(); }
function toggleApiarySelection(id){
  const i = exportState.selectedApiaryIds.indexOf(id);
  if(i>=0) exportState.selectedApiaryIds.splice(i,1); else exportState.selectedApiaryIds.push(id);
  const meta = document.querySelector("#apiary-checklist-items").closest(".checklist-wrap").querySelector(".tb-meta");
  if(meta) meta.textContent = exportState.selectedApiaryIds.length+" selected";
}
function selectAllVisibleApiaries(){
  const q = exportState.apiarySearch.trim().toLowerCase();
  db.apiarySites.filter(a=>{
    if(!q) return true;
    const s = source(a.sourceId);
    return (a.siteName+" "+a.apiaryNumber+" "+(s?s.name:"")).toLowerCase().includes(q);
  }).forEach(a=>{ if(!exportState.selectedApiaryIds.includes(a.id)) exportState.selectedApiaryIds.push(a.id); });
  renderExportModal();
}
function clearApiarySelection(){ exportState.selectedApiaryIds = []; renderExportModal(); }

/* ---- data resolution ---- */

function dateInRange(dateStr, f){
  if(!dateStr) return true;
  if(f.dateFrom && dateStr < f.dateFrom) return false;
  if(f.dateTo && dateStr > f.dateTo) return false;
  return true;
}
function resolveExportPallets(f){
  if(f.useOnScreen){
    if(state.activeTab==="dashboard" || state.activeTab==="blendHoney" || state.activeTab==="harvestDeclaration" || state.activeTab==="bbBatch" || TANK_SCOPED_TABS.includes(state.activeTab) || !state.selectedPalletId) return db.pallets.slice();
    return db.pallets.filter(p=>p.palletId===state.selectedPalletId);
  }
  if(f.palletMode==="select") return db.pallets.filter(p=>f.selectedPalletIds.includes(p.palletId));
  return db.pallets.slice();
}
function resolveExportApiaryFilter(f){
  if(f.useOnScreen) return null;
  if(f.apiaryMode==="select") return new Set(f.selectedApiaryIds);
  return null;
}
// Mirrors resolveExportPallets above, for the Tanks filter drum-based
// scopes use instead of Pallets -- same "useOnScreen picks up whatever's
// actually selected right now" behavior, using state.selectedTankNumber
// (the Drums/Tutin/3in1/Pollen/Other Test tabs' own selection) instead of
// state.selectedPalletId.
function resolveExportTankNumbers(f){
  if(f.useOnScreen){
    if(!TANK_SCOPED_TABS.includes(state.activeTab) || !state.selectedTankNumber) return distinctTankNumbers();
    return [state.selectedTankNumber];
  }
  if(f.tankMode==="select") return f.selectedTankNumbers.slice();
  return distinctTankNumbers();
}

function buildExportData(f){
  const pallets = resolveExportPallets(f);
  const palletIds = new Set(pallets.map(p=>p.palletId));
  const tankNumbers = new Set(resolveExportTankNumbers(f));
  const apiaryFilter = resolveExportApiaryFilter(f);
  const applyHarvestDate = (f.scope==="harvest" || f.scope==="all" || f.scope==="traceability");

  let baseHarvest = db.harvestRecords.filter(h=>{
    if(!palletIds.has(h.palletId)) return false;
    if(apiaryFilter && !apiaryFilter.has(h.apiarySiteId)) return false;
    if(applyHarvestDate && !dateInRange(h.harvestDate, f)) return false;
    return true;
  });
  const baseHarvestIds = new Set(baseHarvest.map(h=>h.id));

  let extractionRows = db.extractionEvents.filter(e=>baseHarvestIds.has(e.harvestRecordId));
  if(f.scope==="extraction") extractionRows = extractionRows.filter(e=>dateInRange(e.extractionDate, f));
  const extractionIds = new Set(extractionRows.map(e=>e.id));

  let weightRows = db.boxWeights.filter(w=>extractionIds.has(w.extractionEventId));
  if(f.scope==="weights"){
    weightRows = weightRows.filter(w=>{
      const ee = extractionEvent(w.extractionEventId);
      return ee && dateInRange(ee.extractionDate, f);
    });
  }

  let drumRows = [], tutinRows = [], threeInOneRows = [], pollenRows = [], otherTestRows = [];
  if(DRUM_BASED_SCOPES.has(f.scope)){
    // Tank Number, not Pallet ID -- see resolveExportTankNumbers' own
    // comment and the Tanks section in exportModalBody for why.
    drumRows = db.drums.filter(d=>tankNumbers.has(d.tankNumber));
    if(f.scope==="drum" || f.scope==="drumCombined" || f.scope==="allDrum") drumRows = drumRows.filter(d=>dateInRange(d.dateOfDrum, f));
    if(f.scope==="drum" || f.scope==="drumCombined" || f.scope==="allDrum"){
      if(f.batchDataFilter==="with") drumRows = drumRows.filter(d=>d.blendBatchId);
      else if(f.batchDataFilter==="without") drumRows = drumRows.filter(d=>!d.blendBatchId);
    }
    const drumIds = new Set(drumRows.map(d=>d.id));
    tutinRows = db.tutinTests.filter(t=>drumIds.has(t.drumId));
    threeInOneRows = db.threeInOneTests.filter(t=>drumIds.has(t.drumId));
    pollenRows = db.pollenTests.filter(t=>drumIds.has(t.drumId));
    otherTestRows = db.otherTests.filter(t=>drumIds.has(t.drumId));
    if(f.scope==="tutin" || f.scope==="drumCombined" || f.scope==="allDrum") tutinRows = tutinRows.filter(t=>dateInRange(t.testDate, f));
    if(f.scope==="threeInOne" || f.scope==="drumCombined" || f.scope==="allDrum") threeInOneRows = threeInOneRows.filter(t=>dateInRange(t.testDate, f));
    if(f.scope==="pollen" || f.scope==="drumCombined" || f.scope==="allDrum") pollenRows = pollenRows.filter(t=>dateInRange(t.testDate, f));
    if(f.scope==="otherTest" || f.scope==="drumCombined" || f.scope==="allDrum") otherTestRows = otherTestRows.filter(t=>dateInRange(t.testDate, f));
  }

  if(f.useOnScreen && state.activeTab!=="dashboard" && state.gridSearch.trim()){
    const q = state.gridSearch.trim().toLowerCase();
    if(f.scope==="harvest") baseHarvest = baseHarvest.filter(r=>JSON.stringify(r).toLowerCase().includes(q));
    if(f.scope==="extraction") extractionRows = extractionRows.filter(r=>JSON.stringify(r).toLowerCase().includes(q));
    if(f.scope==="weights") weightRows = weightRows.filter(r=>JSON.stringify(r).toLowerCase().includes(q));
  }

  return {baseHarvest, extractionRows, weightRows, drumRows, tutinRows, threeInOneRows, pollenRows, otherTestRows};
}

function describeFilters(f){
  const parts = ["Scope: "+scopeLabel(f.scope)];
  if(f.useOnScreen){
    parts.push("Source: current on-screen view ("+onScreenDescription()+")");
    return parts.join(" \u00b7 ");
  }
  if(DRUM_BASED_SCOPES.has(f.scope)){
    parts.push("Tanks: " + (f.tankMode==="all" ? "All ("+distinctTankNumbers().length+")" : (f.selectedTankNumbers.join(", ")||"none selected")));
  } else {
    parts.push("Pallets: " + (f.palletMode==="all" ? "All ("+db.pallets.length+")" : (f.selectedPalletIds.join(", ")||"none selected")));
    parts.push("Apiaries: " + (f.apiaryMode==="all" ? "All" : (f.selectedApiaryIds.map(id=>{const a=apiary(id); return a?a.siteName:id;}).join(", ")||"none selected")));
  }
  if(f.dateFrom || f.dateTo) parts.push("Date range: "+(f.dateFrom||"earliest")+" to "+(f.dateTo||"latest"));
  return parts.join(" \u00b7 ");
}

/* ---- row shaping (shared by xlsx + pdf) ---- */

function harvestRowsForExport(rows){
  return rows.map(h=>{
    const a = apiary(h.apiarySiteId); const s = a?source(a.sourceId):null;
    return {
      "Pallet": h.palletId, "Harvest date": fmtDate(h.harvestDate), "Source": s?s.name:"",
      "Apiary number": a?a.apiaryNumber:"", "Site name": a?a.siteName:"",
      "Honey type": h.honeyType, "Blend": h.blendHoneyType||"", "Box type": h.boxType,
      "Boxes harvested": h.numberOfBoxes, "Hives": h.numberOfHives||"",
      "Quarantine": h.quarantine?"Yes":"No", "RMP identifier": h.rmpIdentifier, "Notes": h.notes||"",
    };
  });
}
function extractionRowsForExport(rows){
  return rows.map(e=>{
    const h = harvestRecord(e.harvestRecordId);
    const a = h?apiary(h.apiarySiteId):null;
    return {
      "Pallet": h?h.palletId:"", "Harvest date": h?fmtDate(h.harvestDate):"",
      "Apiary": a? a.siteName+" ("+a.apiaryNumber+")" : "", "Honey type": h?h.honeyType:"",
      "Tank #": e.tankNumber, "Extraction date": fmtDate(e.extractionDate),
      "Boxes extracted": e.boxesExtracted, "Boxes not extracted": e.boxesNotExtracted,
      "Reason / notes": e.reasonNotes||"",
    };
  });
}
function weightRowsForExport(rows){
  return rows.map(w=>{
    const e = extractionEvent(w.extractionEventId);
    const h = e?harvestRecord(e.harvestRecordId):null;
    const a = h?apiary(h.apiarySiteId):null;
    const boxesExtracted = e ? Number(e.boxesExtracted||0) : 0;
    return {
      "Pallet": h?h.palletId:"", "Apiary": a? a.siteName+" ("+a.apiaryNumber+")" : "",
      "Tank #": e?e.tankNumber:"", "Extraction date": e?fmtDate(e.extractionDate):"",
      "Full weight (kg)": w.fullBoxWeightKg, "Wet weight (kg)": w.wetBoxWeightKg,
      "Net Kg PerBox": Number((w.fullBoxWeightKg-w.wetBoxWeightKg).toFixed(1)),
      "Total Net Weight (Kg)": Number(totalNetWeightForWeightRow(w).toFixed(1)),
    };
  });
}
// Same column layout as each tab's own "Export (Excel)" button
// (exportDrumsXlsx / exportTutinXlsx / etc.) -- these gather from
// buildExportData's pallet+date-filtered rows instead of the current
// tank selection, but the row shape itself is identical on purpose, so a
// report built here looks and re-imports exactly like the per-tab one.
function drumRowsForExport(rows){
  return rows.map(d=>{
    const batch = d.blendBatchId ? db.blendBatches.find(b=>b.id===d.blendBatchId) : null;
    return {
      "Tank Number": d.tankNumber, "Drum or Bucket": d.drumOrBucket, "Drum Number": d.drumNumber,
      "Box Number": d.boxNumber, "Date of Drum": fmtDate(d.dateOfDrum), "Date of Harvest": d.dateOfHarvest,
      "Date of Extraction": d.dateOfExtraction, "GrossWeight": d.grossWeightKg, "Net Weight": d.netWeightKg,
      "Drum Weight": d.drumWeightKg, "Colour": d.colour, "Grade": d.grade, "Apiary Number": d.apiaryNumber,
      "Site": d.siteName, "Varietal-BK": d.varietalBK, "Blend Honey": d.blendHoneyType,
      "Source 1": d.source1, "Source 2": d.source2, "Notes": d.notes,
      "BB Batch": batch ? batch.batchCode : "",
    };
  });
}
function tutinRowsForExport(rows){
  return rows.map(t=>{
    const d = db.drums.find(dd=>dd.id===t.drumId);
    return {
      "Tank Number": t.tankNumber, "Drum Number": d?d.drumNumber:"", "Date of Drum": fmtDate(t.testDate),
      "Tutin Result": t.tutinResult, "MRL-Tutin -limit": t.mrlTutinLimit, "Tutin Pass/Fail": t.tutinPassFail, "Notes": t.notes,
    };
  });
}
function threeInOneRowsForExport(rows){
  return rows.map(t=>{
    const d = db.drums.find(dd=>dd.id===t.drumId);
    return {
      "Tank Number": t.tankNumber, "Drum Number": d?d.drumNumber:"", "Date of Drum": fmtDate(t.testDate),
      "Latest DHA": t.dha, "Latest MGO": t.mgo, "Latest HMF": t.hmf, "Latest NPA": t.npa,
      "Efficiency %": t.efficiencyPct, "Honey Type Candidates": (JSON.parse(t.honeyTypeCandidates||"[]")).join(", "), "Notes": t.notes,
    };
  });
}
function pollenRowsForExport(rows){
  return rows.map(t=>{
    const d = db.drums.find(dd=>dd.id===t.drumId);
    return {
      "Tank Number": t.tankNumber, "Drum Number": d?d.drumNumber:"", "Date of Drum": fmtDate(t.testDate),
      "Clover": t.clover, "Rewarewa": t.rewarewa, "Tawari": t.tawari, "Willow": t.willow,
      "Manuka": t.manuka, "Kanuka": t.kanuka, "Rata/Pohutukawa": t.rataPohutukawa, "Tawhero/Kamahi": t.tawheroKamahi,
      "Quintinia": t.quintinia, "Hinau": t.hinau, "PennyRoyal": t.pennyRoyal, "Apaiacae": t.apaiacae,
      "Lotus": t.lotus, "Rubus": t.rubus, "Mahoe Melicytus": t.mahoeMelicytus, "Five Finger": t.fiveFinger,
      "Gorse": t.gorse, "Wattle": t.wattle, "Dandelion": t.dandelion, "Pigeonwood": t.pigeonwood,
      "Pittosporum": t.pittosporum, "Ranunculus": t.ranunculus, "Unidentified": t.unidentifiedPct, "Non-Nectar Bearing Pollen": t.nonNectarPct,
      "Honey Type Candidates": (JSON.parse(t.honeyTypeCandidates||"[]")).join(", "), "Notes": t.notes,
    };
  });
}
function otherTestRowsForExport(rows){
  return rows.map(t=>{
    const d = db.drums.find(dd=>dd.id===t.drumId);
    return {
      "Tank Number": t.tankNumber, "Drum Number": d?d.drumNumber:"", "Test Type": t.testType, "Date of Drum": fmtDate(t.testDate),
      "4-HPLA": t.mpi4hpla, "2-MBA": t.mpi2mba, "2-MAP": t.mpi2map, "3-PLA": t.mpi3pla,
      "MPI Classification": t.mpiClassification, "Aerobic Plate Count": t.aerobicPlateCount,
      "C4 Whole Honey": t.c4WholeHoney, "C4 Protein Extract": t.c4ProteinExtract, "C4 Difference": t.c4Difference, "C4 %": t.c4Percent,
      "Glyphosate Panel": t.glyphosatePanel, "Glyphosate": t.glyphosate, "Glufosinate": t.glufosinate, "AMPA": t.ampa,
      "Notes": t.notes,
    };
  });
}
// Groups test rows by Tank #, sorted naturally (so "HB2610" sorts after
// "HB2609", not lexicographically) -- the grouping step every "Drums
// (summed)" builder below starts from.
function groupTestsByTank(rows){
  const byTank = new Map();
  rows.forEach(t=>{
    const tank = t.tankNumber || "";
    if(!byTank.has(tank)) byTank.set(tank, []);
    byTank.get(tank).push(t);
  });
  return Array.from(byTank.entries()).sort((a,b)=>a[0].localeCompare(b[0], undefined, {numeric:true}));
}

// "Drums (summed)" for the Drum-only scope -- one row per Tank # instead
// of one per drum, e.g. Tank HB2604 with 2 drums becomes a single row
// with Drum Count 2 and Total Net Weight summed. Same concept as
// End-to-end traceability's own "Drums (summed)" step
// (traceabilityDrumFieldsForTank), just standalone here since this scope
// isn't anchored to a Harvest record.
function summedDrumRowsForExport(rows){
  const byTank = new Map();
  rows.forEach(d=>{
    const tank = d.tankNumber || "";
    if(!byTank.has(tank)) byTank.set(tank, []);
    byTank.get(tank).push(d);
  });
  return Array.from(byTank.entries()).sort((a,b)=>a[0].localeCompare(b[0], undefined, {numeric:true})).map(([tank, drums])=>{
    const totalNetKg = drums.reduce((s,d)=>s+Number(d.netWeightKg||0),0);
    const batchCodes = [...new Set(drums.map(d=>{
      if(!d.blendBatchId) return null;
      const b = db.blendBatches.find(bb=>bb.id===d.blendBatchId);
      return b ? b.batchCode : null;
    }).filter(Boolean))];
    return {
      "Tank Number": tank, "Drum Count": drums.length,
      "Drum Numbers": drums.map(d=>d.drumNumber).filter(Boolean).join(", "),
      "Total Net Weight (kg)": Number(totalNetKg.toFixed(1)),
      "BB Batches": batchCodes.join(", "),
    };
  });
}
// "Drums (summed)" for Tutin -- one row per tank, Tutin result weighted
// by each drum's net weight (weightedAvgForDrums, same method the
// traceability report already uses), with Pass/Fail against the
// standard 0.7 mg/kg legal limit.
function summedTutinRowsForExport(rows){
  return groupTestsByTank(rows).map(([tank, tests])=>{
    const testByDrum = new Map(tests.map(t=>[t.drumId, t]));
    const drums = [...testByDrum.keys()].map(id=>db.drums.find(d=>d.id===id)).filter(Boolean);
    const weighted = weightedAvgForDrums(drums, d=>{ const t=testByDrum.get(d.id); return (t&&t.tutinResult!=null)?Number(t.tutinResult):null; });
    return {
      "Tank Number": tank, "Drum Count": drums.length,
      "Weighted Tutin Result": weighted!=null?Number(weighted.toFixed(3)):"",
      "Compliance (vs 0.7 mg/kg legal limit)": weighted!=null ? (weighted<=0.7?"Pass":"Fail") : "",
    };
  });
}
// "Drums (summed)" for 3in1 -- one row per tank, DHA/MGO/HMF/NPA each
// weighted by net weight, matching traceabilityDrumFieldsForTank's own
// "Weighted MGO"/"Weighted DHA" fields exactly.
function summedThreeInOneRowsForExport(rows){
  return groupTestsByTank(rows).map(([tank, tests])=>{
    const testByDrum = new Map(tests.map(t=>[t.drumId, t]));
    const drums = [...testByDrum.keys()].map(id=>db.drums.find(d=>d.id===id)).filter(Boolean);
    const wavg = (key)=>weightedAvgForDrums(drums, d=>{ const t=testByDrum.get(d.id); return (t&&t[key]!=null)?Number(t[key]):null; });
    const dha = wavg("dha"), mgo = wavg("mgo"), hmf = wavg("hmf"), npa = wavg("npa");
    return {
      "Tank Number": tank, "Drum Count": drums.length,
      "Weighted DHA": dha!=null?Number(dha.toFixed(1)):"", "Weighted MGO": mgo!=null?Number(mgo.toFixed(1)):"",
      "Weighted HMF": hmf!=null?Number(hmf.toFixed(1)):"", "Weighted NPA": npa!=null?Number(npa.toFixed(1)):"",
    };
  });
}
// Per-tank weighted MGO/DHA/HMF (Current)/(Forecast), for "Drum Combined
// (summed)" -- mirrors summedThreeInOneRowsForExport's own grouping (by
// the report's already-filtered rows, not latestForDrum) so these stay in
// lockstep with the plain "Weighted DHA/MGO/HMF" columns it already
// produces, just carried through reportMgoCurrent/reportMgoForecast/etc.
// instead of the raw test value.
function summedThreeInOneForecastRowsForExport(rows){
  return groupTestsByTank(rows).map(([tank, tests])=>{
    const testByDrum = new Map(tests.map(t=>[t.drumId, t]));
    const drums = [...testByDrum.keys()].map(id=>db.drums.find(d=>d.id===id)).filter(Boolean);
    const wavg = (getValue)=>weightedAvgForDrums(drums, d=>getValue(testByDrum.get(d.id)));
    const mgoCurrent = wavg(t=>reportMgoCurrent(t));
    const mgoForecast = wavg(t=>reportMgoForecast(t));
    const dhaCurrent = wavg(t=>reportDhaFromProjectedMgo(t, reportMgoCurrent(t)));
    const dhaForecast = wavg(t=>reportDhaFromProjectedMgo(t, reportMgoForecast(t)));
    const hmfCurrent = wavg(t=>reportHmfCurrent(t));
    const hmfForecast = wavg(t=>reportHmfForecast(t));
    const anyBeyondRange = tests.some(t=>reportBeyondValidatedRangeNote(t)!=="");
    return {
      "Tank Number": tank,
      "Weighted MGO (Current)": mgoCurrent!=null?Number(mgoCurrent.toFixed(1)):"", "Weighted Forecast MGO": mgoForecast!=null?Number(mgoForecast.toFixed(1)):"",
      "Weighted DHA (Current)": dhaCurrent!=null?Number(dhaCurrent.toFixed(1)):"", "Weighted Forecast DHA": dhaForecast!=null?Number(dhaForecast.toFixed(1)):"",
      "Weighted HMF (Current)": hmfCurrent!=null?Number(hmfCurrent.toFixed(1)):"", "Weighted Forecast HMF": hmfForecast!=null?Number(hmfForecast.toFixed(1)):"",
      "Forecast Note": anyBeyondRange ? "At least one drum beyond validated range (>12mo)" : "",
    };
  });
}
// "Drums (summed)" for Pollen -- one row per tank, every floral-type
// column weighted by net weight the same way.
const POLLEN_TYPE_FIELDS = ["clover","rewarewa","tawari","willow","manuka","kanuka","rataPohutukawa","tawheroKamahi","quintinia","hinau","pennyRoyal","apaiacae","lotus","rubus","mahoeMelicytus","fiveFinger","gorse","wattle","dandelion","pigeonwood","pittosporum","ranunculus"];
function summedPollenRowsForExport(rows){
  return groupTestsByTank(rows).map(([tank, tests])=>{
    const testByDrum = new Map(tests.map(t=>[t.drumId, t]));
    const drums = [...testByDrum.keys()].map(id=>db.drums.find(d=>d.id===id)).filter(Boolean);
    const wavg = (key)=>weightedAvgForDrums(drums, d=>{ const t=testByDrum.get(d.id); return (t&&t[key]!=null)?Number(t[key]):null; });
    const out = {"Tank Number": tank, "Drum Count": drums.length};
    const labelFor = {clover:"Clover",rewarewa:"Rewarewa",tawari:"Tawari",willow:"Willow",manuka:"Manuka",kanuka:"Kanuka",rataPohutukawa:"Rata/Pohutukawa",tawheroKamahi:"Tawhero/Kamahi",quintinia:"Quintinia",hinau:"Hinau",pennyRoyal:"PennyRoyal",apaiacae:"Apaiacae",lotus:"Lotus",rubus:"Rubus",mahoeMelicytus:"Mahoe Melicytus",fiveFinger:"Five Finger",gorse:"Gorse",wattle:"Wattle",dandelion:"Dandelion",pigeonwood:"Pigeonwood",pittosporum:"Pittosporum",ranunculus:"Ranunculus"};
    POLLEN_TYPE_FIELDS.forEach(key=>{ const v = wavg(key); out[labelFor[key]] = v!=null?Number(v.toFixed(1)):""; });
    const unidentified = wavg("unidentifiedPct"), nonNectar = wavg("nonNectarPct");
    out["Unidentified"] = unidentified!=null?Number(unidentified.toFixed(1)):"";
    out["Non-Nectar Bearing Pollen"] = nonNectar!=null?Number(nonNectar.toFixed(1)):"";
    return out;
  });
}
// "Drums (summed)" for Other Test -- grouped by Tank # AND Test Type
// together (Microbiology/C4 Sugars/Glyphosate/MPI panels each measure
// different things, so summing across types would mix unrelated
// numbers); every numeric field for that type weighted by net weight.
const OTHER_TEST_NUMERIC_FIELDS = [["4-HPLA","mpi4hpla",1],["2-MBA","mpi2mba",1],["2-MAP","mpi2map",1],["3-PLA","mpi3pla",1],["Aerobic Plate Count","aerobicPlateCount",1],["C4 Whole Honey","c4WholeHoney",2],["C4 Protein Extract","c4ProteinExtract",2],["C4 Difference","c4Difference",2],["C4 %","c4Percent",2],["Glyphosate","glyphosate",3],["Glufosinate","glufosinate",3],["AMPA","ampa",3]];
function summedOtherTestRowsForExport(rows){
  const byKey = new Map();
  rows.forEach(t=>{
    const key = (t.tankNumber||"")+"\u0001"+(t.testType||"");
    if(!byKey.has(key)) byKey.set(key, {tank:t.tankNumber||"", testType:t.testType||"", tests:[]});
    byKey.get(key).tests.push(t);
  });
  return Array.from(byKey.values()).sort((a,b)=>a.tank.localeCompare(b.tank, undefined, {numeric:true})||a.testType.localeCompare(b.testType)).map(g=>{
    const testByDrum = new Map(g.tests.map(t=>[t.drumId, t]));
    const drums = [...testByDrum.keys()].map(id=>db.drums.find(d=>d.id===id)).filter(Boolean);
    const out = {"Tank Number": g.tank, "Test Type": g.testType, "Drum Count": drums.length};
    OTHER_TEST_NUMERIC_FIELDS.forEach(([label,key,decimals])=>{
      const v = weightedAvgForDrums(drums, d=>{ const t=testByDrum.get(d.id); return (t&&t[key]!=null)?Number(t[key]):null; });
      out[label] = v!=null?Number(v.toFixed(decimals)):"";
    });
    return out;
  });
}
const DRUM_SUMMED_COLUMNS = ["Tank Number","Drum Count","Drum Numbers","Total Net Weight (kg)","BB Batches"];
const TUTIN_SUMMED_COLUMNS = ["Tank Number","Drum Count","Weighted Tutin Result","Compliance (vs 0.7 mg/kg legal limit)"];
const THREE_IN_ONE_SUMMED_COLUMNS = ["Tank Number","Drum Count","Weighted DHA","Weighted MGO","Weighted HMF","Weighted NPA"];
const POLLEN_SUMMED_COLUMNS = ["Tank Number","Drum Count","Clover","Rewarewa","Tawari","Willow","Manuka","Kanuka","Rata/Pohutukawa","Tawhero/Kamahi","Quintinia","Hinau","PennyRoyal","Apaiacae","Lotus","Rubus","Mahoe Melicytus","Five Finger","Gorse","Wattle","Dandelion","Pigeonwood","Pittosporum","Ranunculus","Unidentified","Non-Nectar Bearing Pollen"];
const OTHER_TEST_SUMMED_COLUMNS = ["Tank Number","Test Type","Drum Count","4-HPLA","2-MBA","2-MAP","3-PLA","Aerobic Plate Count","C4 Whole Honey","C4 Protein Extract","C4 Difference","C4 %","Glyphosate","Glufosinate","AMPA"];

// "Drum Combined" -- Drum, Tutin, 3in1, Pollen and Other Test merged into
// ONE sheet/section (previously this scope put each on its own sheet;
// this replaces that with genuinely combined rows, per Jim's own
// correction). Not-summed: one row per DRUM, each lab-test group taking
// whichever of that drum's tests actually passed this export's own
// filters -- and the LATEST of those by date, same "latest wins"
// convention used everywhere else in the app (latestForDrum) -- rather
// than an arbitrary one if a date range happens to catch more than one.
function latestByDrumMap(rows){
  const map = new Map();
  rows.forEach(r=>{
    const existing = map.get(r.drumId);
    if(!existing || (r.testDate||"") > (existing.testDate||"")) map.set(r.drumId, r);
  });
  return map;
}
// MGO/DHA/HMF (Current)/(Forecast) for the Drum Combined report -- added
// 2026-12-09, per Jim flagging that the drumCombined export only showed
// the raw 3in1 (Test) figures, not the Current/Forecast projections the
// Blend Honey screens already show. This report has no per-batch made
// date or forecast-controls widget (it isn't anchored to one blend batch
// the way Blend Honey's own Current/Forecast boxes are), so "Current" is
// always "as of today" (computeForecastMgoForTest's own default when no
// asOfDateStr is given) and "Forecast" uses REPORT_FORECAST_MONTHS -- the
// same 6-month default blendForecastParamsFor seeds every new batch with
// -- both at the app's one shared temperature-derived k
// (getForecastK(getStorageTemperatureC())), same fixed-k convention
// "Current" uses everywhere else in the app. Also carries the same
// "beyond validated range" flag (FORECAST_VALIDATED_MONTHS,
// 08-forecast-models.js) added to the Blend Honey screens the same day.
const REPORT_FORECAST_MONTHS = 6;
function reportMgoCurrent(t){
  if(!t || t.mgo==null || t.dha==null) return null;
  return computeForecastMgoForTest(t, 0, getForecastK(getStorageTemperatureC()));
}
function reportMgoForecast(t){
  if(!t || t.mgo==null || t.dha==null) return null;
  return computeForecastMgoForTest(t, REPORT_FORECAST_MONTHS, getForecastK(getStorageTemperatureC()));
}
function reportDhaFromProjectedMgo(t, projectedMgo){
  if(!t || t.mgo==null || t.dha==null || projectedMgo==null) return null;
  const eff = t.efficiencyPct!=null ? Number(t.efficiencyPct)/100 : effFromRatio(t.dha, t.mgo)/100;
  return eff>0 ? Math.max(0, Number(t.dha) - (projectedMgo-Number(t.mgo))/eff) : Number(t.dha);
}
function reportElapsedMonthsToToday(t){
  return t && t.testDate ? Math.max(0, monthsBetween(t.testDate, new Date().toISOString().slice(0,10))) : 0;
}
function reportHmfCurrent(t){
  if(!t || t.hmf==null) return null;
  return computeHmfForecastValue(getStorageTemperatureC(), reportElapsedMonthsToToday(t), t.hmf);
}
function reportHmfForecast(t){
  if(!t || t.hmf==null) return null;
  return computeHmfForecastValue(getStorageTemperatureC(), reportElapsedMonthsToToday(t) + REPORT_FORECAST_MONTHS, t.hmf);
}
// True if EITHER Current or Forecast (for this one test) is extrapolated
// past the 12-month validated window -- a single combined note column
// rather than 6 separate boolean columns, since a spreadsheet row is
// already wide enough.
function reportBeyondValidatedRangeNote(t){
  if(!t || !t.testDate) return "";
  const elapsed = reportElapsedMonthsToToday(t);
  if(isBeyondValidatedForecastRange(elapsed + REPORT_FORECAST_MONTHS)) return "Beyond validated range (>12mo)";
  if(isBeyondValidatedForecastRange(elapsed)) return "Current beyond validated range (>12mo)";
  return "";
}
function pollenFieldsFor(p){
  return {
    "Clover": p?p.clover:"", "Rewarewa": p?p.rewarewa:"", "Tawari": p?p.tawari:"", "Willow": p?p.willow:"",
    "Manuka": p?p.manuka:"", "Kanuka": p?p.kanuka:"", "Rata/Pohutukawa": p?p.rataPohutukawa:"", "Tawhero/Kamahi": p?p.tawheroKamahi:"",
    "Quintinia": p?p.quintinia:"", "Hinau": p?p.hinau:"", "PennyRoyal": p?p.pennyRoyal:"", "Apaiacae": p?p.apaiacae:"",
    "Lotus": p?p.lotus:"", "Rubus": p?p.rubus:"", "Mahoe Melicytus": p?p.mahoeMelicytus:"", "Five Finger": p?p.fiveFinger:"",
    "Gorse": p?p.gorse:"", "Wattle": p?p.wattle:"", "Dandelion": p?p.dandelion:"", "Pigeonwood": p?p.pigeonwood:"",
    "Pittosporum": p?p.pittosporum:"", "Ranunculus": p?p.ranunculus:"", "Unidentified": p?p.unidentifiedPct:"", "Non-Nectar Bearing Pollen": p?p.nonNectarPct:"",
  };
}
function otherTestFieldsFor(t){
  return {
    "4-HPLA": t?t.mpi4hpla:"", "2-MBA": t?t.mpi2mba:"", "2-MAP": t?t.mpi2map:"", "3-PLA": t?t.mpi3pla:"",
    "MPI Classification": t?t.mpiClassification:"", "Aerobic Plate Count": t?t.aerobicPlateCount:"",
    "C4 Whole Honey": t?t.c4WholeHoney:"", "C4 Protein Extract": t?t.c4ProteinExtract:"", "C4 Difference": t?t.c4Difference:"", "C4 %": t?t.c4Percent:"",
    "Glyphosate Panel": t?t.glyphosatePanel:"", "Glyphosate": t?t.glyphosate:"", "Glufosinate": t?t.glufosinate:"", "AMPA": t?t.ampa:"",
  };
}
function combinedDrumRowsForExport(drumRows, tutinRows, threeInOneRows, pollenRows, otherTestRows){
  const tutinByDrum = latestByDrumMap(tutinRows);
  const threeInOneByDrum = latestByDrumMap(threeInOneRows);
  const pollenByDrum = latestByDrumMap(pollenRows);
  const otherByDrum = latestByDrumMap(otherTestRows);
  return drumRows.map(d=>{
    const batch = d.blendBatchId ? db.blendBatches.find(b=>b.id===d.blendBatchId) : null;
    const tutin = tutinByDrum.get(d.id), threeInOne = threeInOneByDrum.get(d.id), pollen = pollenByDrum.get(d.id), other = otherByDrum.get(d.id);
    const mgoCurrent = reportMgoCurrent(threeInOne), mgoForecast = reportMgoForecast(threeInOne);
    const dhaCurrent = reportDhaFromProjectedMgo(threeInOne, mgoCurrent), dhaForecast = reportDhaFromProjectedMgo(threeInOne, mgoForecast);
    const hmfCurrent = reportHmfCurrent(threeInOne), hmfForecast = reportHmfForecast(threeInOne);
    return Object.assign({
      "Tank Number": d.tankNumber, "Drum Number": d.drumNumber, "Net Weight (kg)": d.netWeightKg,
      "Date of Drum": fmtDate(d.dateOfDrum), "BB Batch": batch?batch.batchCode:"",
      "Tutin Test Date": tutin?fmtDate(tutin.testDate):"", "Tutin Result": tutin?tutin.tutinResult:"", "Tutin Pass/Fail": tutin?tutin.tutinPassFail:"",
      "3in1 Test Date": threeInOne?fmtDate(threeInOne.testDate):"",
      "DHA": threeInOne?threeInOne.dha:"", "DHA (Current)": dhaCurrent!=null?Number(dhaCurrent.toFixed(1)):"", "Forecast DHA": dhaForecast!=null?Number(dhaForecast.toFixed(1)):"",
      "MGO": threeInOne?threeInOne.mgo:"", "MGO (Current)": mgoCurrent!=null?Number(mgoCurrent.toFixed(1)):"", "Forecast MGO": mgoForecast!=null?Number(mgoForecast.toFixed(1)):"",
      "HMF": threeInOne?threeInOne.hmf:"", "HMF (Current)": hmfCurrent!=null?Number(hmfCurrent.toFixed(1)):"", "Forecast HMF": hmfForecast!=null?Number(hmfForecast.toFixed(1)):"",
      "NPA": threeInOne?threeInOne.npa:"",
      "Forecast Note": reportBeyondValidatedRangeNote(threeInOne),
      "Pollen Test Date": pollen?fmtDate(pollen.testDate):"",
    }, pollenFieldsFor(pollen), {
      "Other Test Type": other?other.testType:"", "Other Test Date": other?fmtDate(other.testDate):"",
    }, otherTestFieldsFor(other));
  });
}
// Summed variant: one row per TANK instead of per drum, reusing the same
// weighted-average builders each standalone scope's own "Drums (summed)"
// option already uses. Other Test is weighted across every type present
// on that tank (rather than kept as separate per-type rows, which
// "merged into one row" wouldn't allow) -- "Other Test Type(s)" lists
// which types actually contributed, so nothing is silently mixed without
// disclosure.
function combinedSummedDrumRowsForExport(drumRows, tutinRows, threeInOneRows, pollenRows, otherTestRows){
  const drumSummed = summedDrumRowsForExport(drumRows);
  const tutinByTank = new Map(summedTutinRowsForExport(tutinRows).map(r=>[r["Tank Number"], r]));
  const threeInOneByTank = new Map(summedThreeInOneRowsForExport(threeInOneRows).map(r=>[r["Tank Number"], r]));
  const threeInOneForecastByTank = new Map(summedThreeInOneForecastRowsForExport(threeInOneRows).map(r=>[r["Tank Number"], r]));
  const pollenByTank = new Map(summedPollenRowsForExport(pollenRows).map(r=>[r["Tank Number"], r]));

  const otherTestTypesByTank = new Map();
  otherTestRows.forEach(t=>{
    const tank = t.tankNumber||"";
    if(!otherTestTypesByTank.has(tank)) otherTestTypesByTank.set(tank, new Set());
    if(t.testType) otherTestTypesByTank.get(tank).add(t.testType);
  });
  const otherTestByTank = new Map();
  groupTestsByTank(otherTestRows).forEach(([tank, tests])=>{
    const testByDrum = new Map(tests.map(t=>[t.drumId, t]));
    const drums = [...testByDrum.keys()].map(id=>db.drums.find(d=>d.id===id)).filter(Boolean);
    const row = {};
    OTHER_TEST_NUMERIC_FIELDS.forEach(([label,key,decimals])=>{
      const v = weightedAvgForDrums(drums, d=>{ const t=testByDrum.get(d.id); return (t&&t[key]!=null)?Number(t[key]):null; });
      row[label] = v!=null?Number(v.toFixed(decimals)):"";
    });
    otherTestByTank.set(tank, row);
  });

  return drumSummed.map(dRow=>{
    const tank = dRow["Tank Number"];
    const tutin = tutinByTank.get(tank) || {};
    const threeInOne = threeInOneByTank.get(tank) || {};
    const threeInOneForecast = threeInOneForecastByTank.get(tank) || {};
    const pollen = pollenByTank.get(tank) || {};
    const other = otherTestByTank.get(tank) || {};
    const otherTypes = otherTestTypesByTank.has(tank) ? [...otherTestTypesByTank.get(tank)].join(", ") : "";
    return Object.assign({}, dRow, {
      "Weighted Tutin Result": tutin["Weighted Tutin Result"] != null ? tutin["Weighted Tutin Result"] : "",
      "Compliance (vs 0.7 mg/kg legal limit)": tutin["Compliance (vs 0.7 mg/kg legal limit)"] || "",
      "Weighted DHA": threeInOne["Weighted DHA"] != null ? threeInOne["Weighted DHA"] : "",
      "Weighted DHA (Current)": threeInOneForecast["Weighted DHA (Current)"] ?? "", "Weighted Forecast DHA": threeInOneForecast["Weighted Forecast DHA"] ?? "",
      "Weighted MGO": threeInOne["Weighted MGO"] != null ? threeInOne["Weighted MGO"] : "",
      "Weighted MGO (Current)": threeInOneForecast["Weighted MGO (Current)"] ?? "", "Weighted Forecast MGO": threeInOneForecast["Weighted Forecast MGO"] ?? "",
      "Weighted HMF": threeInOne["Weighted HMF"] != null ? threeInOne["Weighted HMF"] : "",
      "Weighted HMF (Current)": threeInOneForecast["Weighted HMF (Current)"] ?? "", "Weighted Forecast HMF": threeInOneForecast["Weighted Forecast HMF"] ?? "",
      "Weighted NPA": threeInOne["Weighted NPA"] != null ? threeInOne["Weighted NPA"] : "",
      "Forecast Note": threeInOneForecast["Forecast Note"] ?? "",
      "Clover": pollen["Clover"] ?? "", "Rewarewa": pollen["Rewarewa"] ?? "", "Tawari": pollen["Tawari"] ?? "", "Willow": pollen["Willow"] ?? "",
      "Manuka": pollen["Manuka"] ?? "", "Kanuka": pollen["Kanuka"] ?? "", "Rata/Pohutukawa": pollen["Rata/Pohutukawa"] ?? "", "Tawhero/Kamahi": pollen["Tawhero/Kamahi"] ?? "",
      "Quintinia": pollen["Quintinia"] ?? "", "Hinau": pollen["Hinau"] ?? "", "PennyRoyal": pollen["PennyRoyal"] ?? "", "Apaiacae": pollen["Apaiacae"] ?? "",
      "Lotus": pollen["Lotus"] ?? "", "Rubus": pollen["Rubus"] ?? "", "Mahoe Melicytus": pollen["Mahoe Melicytus"] ?? "", "Five Finger": pollen["Five Finger"] ?? "",
      "Gorse": pollen["Gorse"] ?? "", "Wattle": pollen["Wattle"] ?? "", "Dandelion": pollen["Dandelion"] ?? "", "Pigeonwood": pollen["Pigeonwood"] ?? "",
      "Pittosporum": pollen["Pittosporum"] ?? "", "Ranunculus": pollen["Ranunculus"] ?? "", "Unidentified": pollen["Unidentified"] ?? "", "Non-Nectar Bearing Pollen": pollen["Non-Nectar Bearing Pollen"] ?? "",
      "Other Test Type(s)": otherTypes,
    }, other);
  });
}
const DRUM_COMBINED_COLUMNS = [
  "Tank Number","Drum Number","Net Weight (kg)","Date of Drum","BB Batch",
  "Tutin Test Date","Tutin Result","Tutin Pass/Fail",
  "3in1 Test Date","DHA","DHA (Current)","Forecast DHA","MGO","MGO (Current)","Forecast MGO","HMF","HMF (Current)","Forecast HMF","NPA","Forecast Note",
  "Pollen Test Date","Clover","Rewarewa","Tawari","Willow","Manuka","Kanuka","Rata/Pohutukawa","Tawhero/Kamahi","Quintinia","Hinau","PennyRoyal","Apaiacae","Lotus","Rubus","Mahoe Melicytus","Five Finger","Gorse","Wattle","Dandelion","Pigeonwood","Pittosporum","Ranunculus","Unidentified","Non-Nectar Bearing Pollen",
  "Other Test Type","Other Test Date","4-HPLA","2-MBA","2-MAP","3-PLA","MPI Classification","Aerobic Plate Count","C4 Whole Honey","C4 Protein Extract","C4 Difference","C4 %","Glyphosate Panel","Glyphosate","Glufosinate","AMPA",
];
const DRUM_COMBINED_SUMMED_COLUMNS = [
  "Tank Number","Drum Count","Drum Numbers","Total Net Weight (kg)","BB Batches",
  "Weighted Tutin Result","Compliance (vs 0.7 mg/kg legal limit)",
  "Weighted DHA","Weighted DHA (Current)","Weighted Forecast DHA","Weighted MGO","Weighted MGO (Current)","Weighted Forecast MGO","Weighted HMF","Weighted HMF (Current)","Weighted Forecast HMF","Weighted NPA","Forecast Note",
  "Clover","Rewarewa","Tawari","Willow","Manuka","Kanuka","Rata/Pohutukawa","Tawhero/Kamahi","Quintinia","Hinau","PennyRoyal","Apaiacae","Lotus","Rubus","Mahoe Melicytus","Five Finger","Gorse","Wattle","Dandelion","Pigeonwood","Pittosporum","Ranunculus","Unidentified","Non-Nectar Bearing Pollen",
  "Other Test Type(s)","4-HPLA","2-MBA","2-MAP","3-PLA","Aerobic Plate Count","C4 Whole Honey","C4 Protein Extract","C4 Difference","C4 %","Glyphosate","Glufosinate","AMPA",
];

const DRUM_COLUMNS = ["Tank Number","Drum or Bucket","Drum Number","Box Number","Date of Drum","Date of Harvest","Date of Extraction","GrossWeight","Net Weight","Drum Weight","Colour","Grade","Apiary Number","Site","Varietal-BK","Blend Honey","Source 1","Source 2","Notes","BB Batch"];
const TUTIN_COLUMNS = ["Tank Number","Drum Number","Date of Drum","Tutin Result","MRL-Tutin -limit","Tutin Pass/Fail","Notes"];
const THREE_IN_ONE_COLUMNS = ["Tank Number","Drum Number","Date of Drum","Latest DHA","Latest MGO","Latest HMF","Latest NPA","Efficiency %","Honey Type Candidates","Notes"];
const POLLEN_COLUMNS = ["Tank Number","Drum Number","Date of Drum","Clover","Rewarewa","Tawari","Willow","Manuka","Kanuka","Rata/Pohutukawa","Tawhero/Kamahi","Quintinia","Hinau","PennyRoyal","Apaiacae","Lotus","Rubus","Mahoe Melicytus","Five Finger","Gorse","Wattle","Dandelion","Pigeonwood","Pittosporum","Ranunculus","Unidentified","Non-Nectar Bearing Pollen","Honey Type Candidates","Notes"];
const OTHER_TEST_COLUMNS = ["Tank Number","Drum Number","Test Type","Date of Drum","4-HPLA","2-MBA","2-MAP","3-PLA","MPI Classification","Aerobic Plate Count","C4 Whole Honey","C4 Protein Extract","C4 Difference","C4 %","Glyphosate Panel","Glyphosate","Glufosinate","AMPA","Notes"];

function palletSummaryRowsForExport(baseHarvest){
  const ids = Array.from(new Set(baseHarvest.map(h=>h.palletId)));
  return ids.map(id=>{
    const s = palletStats(id);
    return {"Pallet":id, "Status":statusLabel(s.status), "Boxes harvested":s.totalBoxes, "Boxes extracted":s.extracted, "Boxes not extracted":s.notExtracted, "Net Kg PerBox":Number(s.netKg.toFixed(1))};
  });
}
function traceabilityFlatRows(baseHarvest){
  const rows = [];
  let rowId = 1;
  baseHarvest.slice()
    .sort((a,b)=> a.palletId.localeCompare(b.palletId) || a.harvestDate.localeCompare(b.harvestDate))
    .forEach(h=>{
      const a = apiary(h.apiarySiteId); const s = a?source(a.sourceId):null;
      const ees = db.extractionEvents.filter(e=>e.harvestRecordId===h.id).sort((x,y)=>x.extractionDate.localeCompare(y.extractionDate));
      const base = {
        "Pallet ID": h.palletId, "Date of Harvest": fmtDate(h.harvestDate),
        "Apiary Number": a?a.apiaryNumber:"", "Site": a?a.siteName:"", "Source": s?s.name:"",
        "Type of Honey": h.honeyType, "Blend Honey": h.blendHoneyType||"", "Box Type": h.boxType,
        "Number of Boxes": h.numberOfBoxes, "Number of Hives": h.numberOfHives||"",
        "Quarantine": h.quarantine?"Yes":"No", "RMP Identifier": h.rmpIdentifier,
      };
      if(ees.length===0){
        rows.push(Object.assign({"Row ID":rowId++}, base, {
          "Tank #":"", "Extraction Date":"", "Boxes Extracted":"", "Boxes Not Extracted":"",
          "Reason / Notes": h.notes||"", "Full Box Weight (kg)":"", "Wet Box Weight (kg)":"",
        }, traceabilityDrumFieldsForTank(null)));
      } else {
        ees.forEach(e=>{
          const w = db.boxWeights.find(bw=>bw.extractionEventId===e.id);
          rows.push(Object.assign({"Row ID":rowId++}, base, {
            "Tank #": e.tankNumber, "Extraction Date": fmtDate(e.extractionDate),
            "Boxes Extracted": e.boxesExtracted, "Boxes Not Extracted": e.boxesNotExtracted,
            "Reason / Notes": [h.notes, e.reasonNotes].filter(Boolean).join(" | "),
            "Full Box Weight (kg)": w?w.fullBoxWeightKg:"", "Wet Box Weight (kg)": w?w.wetBoxWeightKg:"",
          }, traceabilityDrumFieldsForTank(e.tankNumber)));
        });
      }
    });
  return rows;
}

// Extends the trace from "Harvest -> Extraction -> Box Weight" (the
// original scope) on through Drums, lab tests, and Blend Batch -- the
// tank's drums summed (net weight) and lab-tested (weighted average by
// drum net weight, same already-tested method as Blend Batch's own
// aggregate), Blend Batch codes just listed rather than repeating full
// batch detail (BB Batch itself already covers that). null tankNumber
// (no extraction event yet) returns blank fields rather than crashing.
function traceabilityDrumFieldsForTank(tankNumber){
  if(!tankNumber){
    return {
      "Drum Count": "", "Drum Numbers": "", "Total Net Weight (kg)": "",
      "Weighted Tutin": "", "Weighted MGO": "", "Weighted DHA": "", "Weighted HMF": "", "Weighted NPA": "",
      "Blend Batches": "",
    };
  }
  const tankDrums = db.drums.filter(d=>d.tankNumber===tankNumber);
  const totalNetKg = tankDrums.reduce((s,d)=>s+Number(d.netWeightKg||0),0);
  const tutin = weightedAvgForDrums(tankDrums, d=>{ const t=latestForDrum(d.id, db.tutinTests); return (t&&t.tutinResult!=null)?Number(t.tutinResult):null; });
  const mgo = weightedAvgForDrums(tankDrums, d=>{ const t=latestForDrum(d.id, db.threeInOneTests); return (t&&t.mgo!=null)?Number(t.mgo):null; });
  const dha = weightedAvgForDrums(tankDrums, d=>{ const t=latestForDrum(d.id, db.threeInOneTests); return (t&&t.dha!=null)?Number(t.dha):null; });
  const hmf = weightedAvgForDrums(tankDrums, d=>{ const t=latestForDrum(d.id, db.threeInOneTests); return (t&&t.hmf!=null)?Number(t.hmf):null; });
  const npa = weightedAvgForDrums(tankDrums, d=>{ const t=latestForDrum(d.id, db.threeInOneTests); return (t&&t.npa!=null)?Number(t.npa):null; });
  const batchCodes = [...new Set(tankDrums.map(d=>{
    if(!d.blendBatchId) return null;
    const b = db.blendBatches.find(bb=>bb.id===d.blendBatchId);
    return b ? b.batchCode : null;
  }).filter(Boolean))];
  return {
    "Drum Count": tankDrums.length, "Drum Numbers": tankDrums.map(d=>d.drumNumber).filter(Boolean).join(", "),
    "Total Net Weight (kg)": tankDrums.length?Number(totalNetKg.toFixed(1)):"",
    "Weighted Tutin": tutin!=null?Number(tutin.toFixed(3)):"", "Weighted MGO": mgo!=null?Number(mgo.toFixed(1)):"",
    "Weighted DHA": dha!=null?Number(dha.toFixed(1)):"", "Weighted HMF": hmf!=null?Number(hmf.toFixed(1)):"",
    "Weighted NPA": npa!=null?Number(npa.toFixed(1)):"",
    "Blend Batches": batchCodes.join(", "),
  };
}


const TRACE_COLUMNS = ["Row ID","Pallet ID","Date of Harvest","Apiary Number","Site","Source","Type of Honey","Blend Honey","Box Type","Number of Boxes","Number of Hives","Quarantine","RMP Identifier","Tank #","Extraction Date","Boxes Extracted","Boxes Not Extracted","Reason / Notes","Full Box Weight (kg)","Wet Box Weight (kg)","Drum Count","Drum Numbers","Total Net Weight (kg)","Weighted Tutin","Weighted MGO","Weighted DHA","Weighted HMF","Weighted NPA","Blend Batches"];
const HARVEST_COLUMNS = ["Pallet","Harvest date","Source","Apiary number","Site name","Honey type","Blend","Box type","Boxes harvested","Hives","Quarantine","RMP identifier","Notes"];
const EXTRACTION_COLUMNS = ["Pallet","Harvest date","Apiary","Honey type","Tank #","Extraction date","Boxes extracted","Boxes not extracted","Reason / notes"];
const WEIGHT_COLUMNS = ["Pallet","Apiary","Tank #","Extraction date","Full weight (kg)","Wet weight (kg)","Net Kg PerBox","Total Net Weight (Kg)"];
const SUMMARY_COLUMNS = ["Pallet","Status","Boxes harvested","Boxes extracted","Boxes not extracted","Net Kg PerBox"];

/* ---- generate ---- */

function generateExport(){
  const f = exportState;
  if(!f.useOnScreen){
    if(DRUM_BASED_SCOPES.has(f.scope)){
      if(f.tankMode==="select" && f.selectedTankNumbers.length===0){ showToast("Select at least one tank, or choose All tanks."); return; }
    } else {
      if(f.palletMode==="select" && f.selectedPalletIds.length===0){ showToast("Select at least one pallet, or choose All pallets."); return; }
      if(f.apiaryMode==="select" && f.selectedApiaryIds.length===0){ showToast("Select at least one apiary, or choose All apiaries."); return; }
    }
  }
  const data = buildExportData(f);
  const hasAny = data.baseHarvest.length>0 || data.extractionRows.length>0 || data.weightRows.length>0 ||
    data.drumRows.length>0 || data.tutinRows.length>0 || data.threeInOneRows.length>0 || data.pollenRows.length>0 || data.otherTestRows.length>0;
  if(!hasAny){ showToast("No records match these filters."); return; }

  const filtersText = describeFilters(f);
  if(f.format==="xlsx") exportExcel(f, data, filtersText);
  else exportPdf(f, data, filtersText);

  showToast("Report generated \u2014 check your downloads.");
  closeExportModal();
}

/* ---- Excel ---- */

function addSheet(wb, name, rows){
  const ws = rows.length ? XLSX.utils.json_to_sheet(rows) : XLSX.utils.aoa_to_sheet([["No records match the selected filters."]]);
  if(rows.length) ws["!cols"] = Object.keys(rows[0]).map(k=>({wch: Math.max(12, Math.min(32, k.length+4))}));
  XLSX.utils.book_append_sheet(wb, ws, name.slice(0,31));
}
// Same as addSheet, but with an explicit column order -- needed for
// "Drum Combined" specifically, since its rows are built by merging
// several Object.assign calls together and JS object key order isn't a
// safe thing to rely on for a spreadsheet's column layout.
function addCombinedSheet(wb, rows, columns){
  const ws = rows.length ? XLSX.utils.json_to_sheet(rows, {header: columns}) : XLSX.utils.aoa_to_sheet([["No records match the selected filters."]]);
  if(rows.length) ws["!cols"] = columns.map(k=>({wch: Math.max(10, Math.min(28, k.length+4))}));
  XLSX.utils.book_append_sheet(wb, ws, "Drum Combined".slice(0,31));
}

function addTraceabilitySheet(wb, baseHarvest){
  const palletIds = Array.from(new Set(baseHarvest.map(h=>h.palletId))).sort();

  const pallSheetRows = palletIds.map(id=>({"Pallet ID": id}));
  const pallWs = pallSheetRows.length ? XLSX.utils.json_to_sheet(pallSheetRows) : XLSX.utils.aoa_to_sheet([["No records match the selected filters."]]);
  if(pallSheetRows.length) pallWs["!cols"] = [{wch:16}];
  XLSX.utils.book_append_sheet(wb, pallWs, "Pallets");

  const flatRows = traceabilityFlatRows(baseHarvest);
  const harvestWs = flatRows.length
    ? XLSX.utils.json_to_sheet(flatRows, {header: TRACE_COLUMNS})
    : XLSX.utils.aoa_to_sheet([["No records match the selected filters."]]);
  if(flatRows.length) harvestWs["!cols"] = TRACE_COLUMNS.map(h=>({wch: Math.max(10, Math.min(24, h.length+4))}));
  XLSX.utils.book_append_sheet(wb, harvestWs, "Harvest");
}

function exportExcel(f, data, filtersText){
  const wb = XLSX.utils.book_new();
  const stamp = new Date().toISOString().slice(0,10);

  if(f.scope==="harvest"){
    addSheet(wb, "Harvest", harvestRowsForExport(data.baseHarvest));
  } else if(f.scope==="extraction"){
    addSheet(wb, "Extraction", extractionRowsForExport(data.extractionRows));
  } else if(f.scope==="weights"){
    addSheet(wb, "Box weights", weightRowsForExport(data.weightRows));
  } else if(f.scope==="all"){
    addSheet(wb, "Harvest", harvestRowsForExport(data.baseHarvest));
    addSheet(wb, "Extraction", extractionRowsForExport(data.extractionRows));
    addSheet(wb, "Box weights", weightRowsForExport(data.weightRows));
    addSheet(wb, "Pallet summary", palletSummaryRowsForExport(data.baseHarvest));
  } else if(f.scope==="traceability"){
    addTraceabilitySheet(wb, data.baseHarvest);
  } else if(f.scope==="drum"){
    addSheet(wb, "Drums", f.drumsSummed ? summedDrumRowsForExport(data.drumRows) : drumRowsForExport(data.drumRows));
  } else if(f.scope==="tutin"){
    addSheet(wb, "Tutin", f.drumsSummed ? summedTutinRowsForExport(data.tutinRows) : tutinRowsForExport(data.tutinRows));
  } else if(f.scope==="threeInOne"){
    addSheet(wb, "3in1", f.drumsSummed ? summedThreeInOneRowsForExport(data.threeInOneRows) : threeInOneRowsForExport(data.threeInOneRows));
  } else if(f.scope==="pollen"){
    addSheet(wb, "Pollen", f.drumsSummed ? summedPollenRowsForExport(data.pollenRows) : pollenRowsForExport(data.pollenRows));
  } else if(f.scope==="otherTest"){
    addSheet(wb, "Other Test", f.drumsSummed ? summedOtherTestRowsForExport(data.otherTestRows) : otherTestRowsForExport(data.otherTestRows));
  } else if(f.scope==="drumCombined"){
    addCombinedSheet(wb,
      f.drumsSummed ? combinedSummedDrumRowsForExport(data.drumRows, data.tutinRows, data.threeInOneRows, data.pollenRows, data.otherTestRows) : combinedDrumRowsForExport(data.drumRows, data.tutinRows, data.threeInOneRows, data.pollenRows, data.otherTestRows),
      f.drumsSummed ? DRUM_COMBINED_SUMMED_COLUMNS : DRUM_COMBINED_COLUMNS
    );
  } else if(f.scope==="allDrum"){
    // Mirrors the "all" scope exactly (separate sheets, one per module)
    // for the drum-based group -- as opposed to "drumCombined" above,
    // which merges everything into one sheet/row per drum instead.
    addSheet(wb, "Drums", f.drumsSummed ? summedDrumRowsForExport(data.drumRows) : drumRowsForExport(data.drumRows));
    addSheet(wb, "Tutin", f.drumsSummed ? summedTutinRowsForExport(data.tutinRows) : tutinRowsForExport(data.tutinRows));
    addSheet(wb, "3in1", f.drumsSummed ? summedThreeInOneRowsForExport(data.threeInOneRows) : threeInOneRowsForExport(data.threeInOneRows));
    addSheet(wb, "Pollen", f.drumsSummed ? summedPollenRowsForExport(data.pollenRows) : pollenRowsForExport(data.pollenRows));
    addSheet(wb, "Other Test", f.drumsSummed ? summedOtherTestRowsForExport(data.otherTestRows) : otherTestRowsForExport(data.otherTestRows));
  }

  XLSX.writeFile(wb, "manawa-honey-"+f.scope+"-report-"+stamp+".xlsx");
}

/* ---- PDF ---- */

function addReportHeader(doc, title, filtersText){
  const rightX = doc.internal.pageSize.getWidth() - 14;
  doc.setFillColor(184,121,31);
  doc.circle(19,15,6,"F");
  doc.setTextColor(255,255,255);
  doc.setFont("helvetica","bold"); doc.setFontSize(11);
  doc.text("M", 19, 17.3, {align:"center"});

  doc.setTextColor(33,26,18);
  doc.setFont("helvetica","bold"); doc.setFontSize(13);
  doc.text("Manawa Honey", 30, 13.5);
  doc.setFont("helvetica","normal"); doc.setFontSize(8.5);
  doc.setTextColor(107,94,76);
  doc.text("Shed floor operations", 30, 18.5);

  doc.setDrawColor(228,221,208);
  doc.setLineWidth(0.3);
  doc.line(14, 24, rightX, 24);

  doc.setTextColor(33,26,18);
  doc.setFont("helvetica","bold"); doc.setFontSize(15);
  doc.text(title, 14, 33);

  doc.setFont("helvetica","normal"); doc.setFontSize(9);
  doc.setTextColor(107,94,76);
  const now = new Date();
  doc.text("Exported "+now.toLocaleDateString()+" "+now.toLocaleTimeString(), 14, 39);
  const filterLines = doc.splitTextToSize("Filters: "+filtersText, rightX-14);
  doc.text(filterLines, 14, 44);
  return 44 + filterLines.length*4 + 3;
}

function redrawRunningHeader(doc, title){
  const rightX = doc.internal.pageSize.getWidth() - 14;
  doc.setFont("helvetica","bold"); doc.setFontSize(9); doc.setTextColor(33,26,18);
  doc.text("Manawa Honey \u2014 "+title+" (continued)", 14, 12);
  doc.setDrawColor(228,221,208); doc.line(14,15,rightX,15);
}

function addPageNumbers(doc, title){
  const count = doc.internal.getNumberOfPages();
  for(let i=1;i<=count;i++){
    doc.setPage(i);
    const rightX = doc.internal.pageSize.getWidth() - 14;
    const bottomY = doc.internal.pageSize.getHeight() - 8;
    doc.setFont("helvetica","normal"); doc.setFontSize(8); doc.setTextColor(156,143,122);
    doc.text("Page "+i+" of "+count, rightX, bottomY, {align:"right"});
    doc.text("Manawa Honey \u00b7 "+title, 14, bottomY);
  }
}

function pdfRowsFor(columns, objRows){
  return objRows.map(r=>columns.map(c=>String(r[c]==null?"":r[c])));
}

function pdfSingleTable(doc, title, filtersText, columns, objRows){
  const startY = addReportHeader(doc, title, filtersText);
  if(objRows.length===0){
    doc.setFont("helvetica","normal"); doc.setFontSize(10); doc.setTextColor(107,94,76);
    doc.text("No records match the selected filters.", 14, startY+6);
    return;
  }
  doc.autoTable({
    startY,
    head:[columns],
    body: pdfRowsFor(columns, objRows),
    styles:{fontSize:7.5, cellPadding:2.5, textColor:[33,26,18], lineColor:[228,221,208], lineWidth:0.1},
    headStyles:{fillColor:[33,26,18], textColor:[244,238,226], fontStyle:"bold"},
    alternateRowStyles:{fillColor:[250,247,241]},
    margin:{top:20, left:14, right:14},
    didDrawPage:(d)=>{ if(d.pageNumber>1) redrawRunningHeader(doc, title); },
  });
}

function pdfSection(doc, heading, columns, objRows, y){
  if(y > 250){ doc.addPage(); y = 20; }
  doc.setFont("helvetica","bold"); doc.setFontSize(11); doc.setTextColor(33,26,18);
  doc.text(heading, 14, y+4);
  const tableStart = y+8;
  if(objRows.length===0){
    doc.setFont("helvetica","normal"); doc.setFontSize(9); doc.setTextColor(107,94,76);
    doc.text("No records.", 14, tableStart+4);
    return tableStart+10;
  }
  doc.autoTable({
    startY: tableStart,
    head:[columns],
    body: pdfRowsFor(columns, objRows),
    styles:{fontSize:7, cellPadding:2, textColor:[33,26,18], lineColor:[228,221,208], lineWidth:0.1},
    headStyles:{fillColor:[33,26,18], textColor:[244,238,226], fontStyle:"bold"},
    alternateRowStyles:{fillColor:[250,247,241]},
    margin:{left:14, right:14},
  });
  return doc.lastAutoTable.finalY + 10;
}

function pdfCombinedReport(doc, filtersText, data){
  let y = addReportHeader(doc, "Combined production report", filtersText);
  y = pdfSection(doc, "Harvest", HARVEST_COLUMNS, harvestRowsForExport(data.baseHarvest), y);
  y = pdfSection(doc, "Extraction", EXTRACTION_COLUMNS, extractionRowsForExport(data.extractionRows), y);
  y = pdfSection(doc, "Box weights", WEIGHT_COLUMNS, weightRowsForExport(data.weightRows), y);
  pdfSection(doc, "Pallet summary", SUMMARY_COLUMNS, palletSummaryRowsForExport(data.baseHarvest), y);
}

// Mirrors pdfCombinedReport exactly, for the drum-based group's own
// "All modules combined" (allDrum) scope -- separate sections, same as
// drumCombined's own PDF report merges everything into one table instead.
function pdfDrumAllCombinedReport(doc, filtersText, data, drumsSummed){
  let y = addReportHeader(doc, "Combined drum production report", filtersText);
  y = pdfSection(doc, "Drums", drumsSummed ? DRUM_SUMMED_COLUMNS : DRUM_COLUMNS, drumsSummed ? summedDrumRowsForExport(data.drumRows) : drumRowsForExport(data.drumRows), y);
  y = pdfSection(doc, "Tutin", drumsSummed ? TUTIN_SUMMED_COLUMNS : TUTIN_COLUMNS, drumsSummed ? summedTutinRowsForExport(data.tutinRows) : tutinRowsForExport(data.tutinRows), y);
  y = pdfSection(doc, "3in1", drumsSummed ? THREE_IN_ONE_SUMMED_COLUMNS : THREE_IN_ONE_COLUMNS, drumsSummed ? summedThreeInOneRowsForExport(data.threeInOneRows) : threeInOneRowsForExport(data.threeInOneRows), y);
  y = pdfSection(doc, "Pollen", drumsSummed ? POLLEN_SUMMED_COLUMNS : POLLEN_COLUMNS, drumsSummed ? summedPollenRowsForExport(data.pollenRows) : pollenRowsForExport(data.pollenRows), y);
  pdfSection(doc, "Other Test", drumsSummed ? OTHER_TEST_SUMMED_COLUMNS : OTHER_TEST_COLUMNS, drumsSummed ? summedOtherTestRowsForExport(data.otherTestRows) : otherTestRowsForExport(data.otherTestRows), y);
}

function pdfTraceabilityReport(doc, filtersText, baseHarvest){
  const startY = addReportHeader(doc, "End-to-end traceability report", filtersText);
  const rows = traceabilityFlatRows(baseHarvest);
  if(rows.length===0){
    doc.setFont("helvetica","normal"); doc.setFontSize(10); doc.setTextColor(107,94,76);
    doc.text("No records match the selected filters.", 14, startY+6);
    return;
  }
  doc.autoTable({
    startY,
    head:[TRACE_COLUMNS],
    body: pdfRowsFor(TRACE_COLUMNS, rows),
    styles:{fontSize:6.5, cellPadding:1.8, textColor:[33,26,18], lineColor:[228,221,208], lineWidth:0.1},
    headStyles:{fillColor:[33,26,18], textColor:[244,238,226], fontStyle:"bold", fontSize:6.5},
    alternateRowStyles:{fillColor:[250,247,241]},
    margin:{top:20, left:14, right:14},
    didDrawPage:(d)=>{ if(d.pageNumber>1) redrawRunningHeader(doc, "End-to-end traceability report"); },
  });
}

function exportPdf(f, data, filtersText){
  const { jsPDF } = window.jspdf;
  const wide = f.scope==="traceability" || f.scope==="pollen" || f.scope==="drumCombined" || f.scope==="allDrum";
  const doc = new jsPDF({unit:"mm", format: f.scope==="traceability" ? "a3" : "a4", orientation: wide ? "landscape" : "portrait"});
  const stamp = new Date().toISOString().slice(0,10);

  if(f.scope==="harvest"){
    pdfSingleTable(doc, "Harvest report", filtersText, HARVEST_COLUMNS, harvestRowsForExport(data.baseHarvest));
  } else if(f.scope==="extraction"){
    pdfSingleTable(doc, "Extraction report", filtersText, EXTRACTION_COLUMNS, extractionRowsForExport(data.extractionRows));
  } else if(f.scope==="weights"){
    pdfSingleTable(doc, "Box weight report", filtersText, WEIGHT_COLUMNS, weightRowsForExport(data.weightRows));
  } else if(f.scope==="all"){
    pdfCombinedReport(doc, filtersText, data);
  } else if(f.scope==="traceability"){
    pdfTraceabilityReport(doc, filtersText, data.baseHarvest);
  } else if(f.scope==="drum"){
    pdfSingleTable(doc, "Drum report", filtersText, f.drumsSummed ? DRUM_SUMMED_COLUMNS : DRUM_COLUMNS, f.drumsSummed ? summedDrumRowsForExport(data.drumRows) : drumRowsForExport(data.drumRows));
  } else if(f.scope==="tutin"){
    pdfSingleTable(doc, "Tutin report", filtersText, f.drumsSummed ? TUTIN_SUMMED_COLUMNS : TUTIN_COLUMNS, f.drumsSummed ? summedTutinRowsForExport(data.tutinRows) : tutinRowsForExport(data.tutinRows));
  } else if(f.scope==="threeInOne"){
    pdfSingleTable(doc, "3in1 report", filtersText, f.drumsSummed ? THREE_IN_ONE_SUMMED_COLUMNS : THREE_IN_ONE_COLUMNS, f.drumsSummed ? summedThreeInOneRowsForExport(data.threeInOneRows) : threeInOneRowsForExport(data.threeInOneRows));
  } else if(f.scope==="pollen"){
    pdfSingleTable(doc, "Pollen report", filtersText, f.drumsSummed ? POLLEN_SUMMED_COLUMNS : POLLEN_COLUMNS, f.drumsSummed ? summedPollenRowsForExport(data.pollenRows) : pollenRowsForExport(data.pollenRows));
  } else if(f.scope==="otherTest"){
    pdfSingleTable(doc, "Other Test report", filtersText, f.drumsSummed ? OTHER_TEST_SUMMED_COLUMNS : OTHER_TEST_COLUMNS, f.drumsSummed ? summedOtherTestRowsForExport(data.otherTestRows) : otherTestRowsForExport(data.otherTestRows));
  } else if(f.scope==="drumCombined"){
    pdfSingleTable(doc, "Drum Combined report", filtersText,
      f.drumsSummed ? DRUM_COMBINED_SUMMED_COLUMNS : DRUM_COMBINED_COLUMNS,
      f.drumsSummed ? combinedSummedDrumRowsForExport(data.drumRows, data.tutinRows, data.threeInOneRows, data.pollenRows, data.otherTestRows) : combinedDrumRowsForExport(data.drumRows, data.tutinRows, data.threeInOneRows, data.pollenRows, data.otherTestRows));
  } else if(f.scope==="allDrum"){
    pdfDrumAllCombinedReport(doc, filtersText, data, f.drumsSummed);
  }

  addPageNumbers(doc, scopeLabel(f.scope)+" report");
  doc.save("manawa-honey-"+f.scope+"-report-"+stamp+".pdf");
}
