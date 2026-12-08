"use strict";

/* ============================= RENDER: WORKSPACE ============================= */

// Item 7's explicit renames: Extraction "Use form" -> "New Extraction",
// Weights "Use form" -> "New Weight". Harvest's equivalent button wasn't
// explicitly named in the request; renamed to "New Harvest" here for
// consistency with its two siblings rather than left as the old generic
// "Use form" wording, which would otherwise look like an inconsistent
// leftover next to the other two renamed buttons.
function newEntryLabel(){
  return state.activeTab==="harvest" ? "New Harvest"
    : state.activeTab==="extraction" ? "New Extraction"
    : state.activeTab==="weights" ? "New Weight"
    : state.activeTab==="drums" ? "New Drum"
    : state.activeTab==="tutin" ? "New Tutin"
    : state.activeTab==="threeInOne" ? "New 3in1"
    : state.activeTab==="pollen" ? "New Pollen"
    : state.activeTab==="otherTest" ? "New Other Test"
    : "New entry";
}

function renderWorkspaceShell(){
  if(state.activeTab==="dashboard") return '<div class="grid-scroll"><div id="workspace-content"></div></div>';
  if(state.activeTab==="blendHoney") return '<div class="grid-scroll"><div id="workspace-content"></div></div>';
  if(state.activeTab==="harvestDeclaration") return '<div class="grid-scroll"><div id="workspace-content"></div></div>';
  if(state.activeTab==="bbBatch") return '<div class="grid-scroll"><div id="workspace-content"></div></div>';
  if(state.activeTab==="documents") return '<div class="grid-scroll"><div id="workspace-content"></div></div>';
  return '' +
    '<div class="toolbar">' +
      '<div class="search-box">' + ICONS.search +
        '<input type="text" placeholder="Search this grid\u2026" value="'+escapeAttr(state.gridSearch)+'" oninput="onGridSearch(this.value)">' +
      '</div>' +
      '<button class="tb-btn" onclick="triggerImport()">' + ICONS.upload + 'Import</button>' +
      (state.activeTab==="tutin" ? '<button class="tb-btn" title="Import Tutin results straight from a lab Certificate of Analysis PDF" onclick="triggerTutinPdfImport()">' + ICONS.upload + 'Import from PDF</button>' : '') +
      (state.activeTab==="pollen" ? '<button class="tb-btn" title="Import Pollen results straight from a lab Certificate of Analysis PDF" onclick="triggerPollenPdfImport()">' + ICONS.upload + 'Import from PDF</button>' : '') +
      (state.activeTab==="threeInOne" ? '<button class="tb-btn" title="Import 3in1 (DHA/MGO/NPA/HMF) results straight from a lab Certificate of Analysis or Forecast PDF" onclick="triggerThreeInOnePdfImport()">' + ICONS.upload + 'Import from PDF</button>' : '') +
      (state.activeTab==="drums" ? '<button class="tb-btn" title="Bulk-import historical drum data from an Excel file (Tank Number + Drum Number as the matching key)" onclick="triggerDrumsImport()">' + ICONS.upload + 'Import Drums (Excel)</button>' : '') +
      (state.activeTab==="tutin" ? '<button class="tb-btn" title="Bulk-import historical Tutin results from an Excel file, matched to existing drums" onclick="triggerTutinImport()">' + ICONS.upload + 'Import (Excel)</button>' : '') +
      (state.activeTab==="threeInOne" ? '<button class="tb-btn" title="Bulk-import historical 3in1 (DHA/MGO/HMF/NPA) results from an Excel file, matched to existing drums" onclick="triggerThreeInOneImport()">' + ICONS.upload + 'Import (Excel)</button>' : '') +
      (state.activeTab==="otherTest" ? '<button class="tb-btn" title="Bulk-import historical MPI Manuka Attributes results from an Excel file, matched to existing drums" onclick="triggerOtherTestImport()">' + ICONS.upload + 'Import (Excel)</button>' : '') +
      (state.activeTab==="pollen" ? '<button class="tb-btn" title="Bulk-import historical Pollen results from an Excel file, matched to existing drums" onclick="triggerPollenImport()">' + ICONS.upload + 'Import (Excel)</button>' : '') +
      (state.activeTab==="pollen" ? '<button class="tb-btn" title="Auto-classify Honey Type Candidates: Batch Rule, then MGO -> Manuka, then highest Rewarewa/Tawari/Kanuka/Rata pollen, then Puatane fallback. Never touches manually-set rows." onclick="runHoneyTypeClassification()">Classify Honey Types</button>' : '') +
      (state.activeTab==="threeInOne" ? '<button class="tb-btn" title="Auto-classify Honey Type Candidates: Batch Rule, then MGO -> Manuka, then highest Rewarewa/Tawari/Kanuka/Rata pollen, then Puatane fallback. Never touches manually-set rows." onclick="runHoneyTypeClassification()">Classify Honey Types</button>' : '') +
      (state.activeTab==="drums" ? '<button class="tb-btn" title="Export the currently-shown drums to an Excel file, in the same format Import expects" onclick="triggerDrumsExportChoice()">' + ICONS.download + 'Export (Excel)</button>' : '') +
      (state.activeTab==="tutin" ? '<button class="tb-btn" title="Export the currently-shown Tutin tests to an Excel file, in the same format Import expects" onclick="exportTutinXlsx()">' + ICONS.download + 'Export (Excel)</button>' : '') +
      (state.activeTab==="threeInOne" ? '<button class="tb-btn" title="Export the currently-shown 3in1 tests to an Excel file, in the same format Import expects" onclick="exportThreeInOneXlsx()">' + ICONS.download + 'Export (Excel)</button>' : '') +
      (state.activeTab==="otherTest" ? '<button class="tb-btn" title="Export the currently-shown Other Test results to an Excel file, in the same format Import expects" onclick="exportOtherTestXlsx()">' + ICONS.download + 'Export (Excel)</button>' : '') +
      (state.activeTab==="pollen" ? '<button class="tb-btn" title="Export the currently-shown Pollen tests to an Excel file, in the same format Import expects" onclick="exportPollenXlsx()">' + ICONS.download + 'Export (Excel)</button>' : '') +
      '<button class="tb-btn" onclick="openExportModal()">' + ICONS.download + 'Export</button>' +
      '<div class="tb-spacer"></div>' +
      '<span class="tb-meta" id="tb-meta"></span>' +
      '<button class="tb-btn primary" onclick="openForm(\''+state.activeTab+'\',null)">' + ICONS.form + newEntryLabel() + '</button>' +
    '</div>' +
    '<div id="detail-bar"></div>' +
    (state.activeTab==="tutin" ? '<input type="file" id="tutin-pdf-input" accept="application/pdf" style="display:none" onchange="handleTutinPdfFile(event)">' : '') +
    (state.activeTab==="pollen" ? '<input type="file" id="pollen-pdf-input" accept="application/pdf" style="display:none" onchange="handlePollenPdfFile(event)">' : '') +
    (state.activeTab==="threeInOne" ? '<input type="file" id="threeinone-pdf-input" accept="application/pdf" style="display:none" onchange="handleThreeInOnePdfFile(event)">' : '') +
    (state.activeTab==="drums" ? '<input type="file" id="drums-import-input" accept=".xlsx,.xls" style="display:none" onchange="handleDrumsImportFile(event)">' : '') +
    (state.activeTab==="tutin" ? '<input type="file" id="tutin-import-input" accept=".xlsx,.xls" style="display:none" onchange="handleTutinImportFile(event)">' : '') +
    (state.activeTab==="threeInOne" ? '<input type="file" id="threeinone-import-input" accept=".xlsx,.xls" style="display:none" onchange="handleThreeInOneImportFile(event)">' : '') +
    (state.activeTab==="otherTest" ? '<input type="file" id="othertest-import-input" accept=".xlsx,.xls" style="display:none" onchange="handleOtherTestImportFile(event)">' : '') +
    (state.activeTab==="pollen" ? '<input type="file" id="pollen-import-input" accept=".xlsx,.xls" style="display:none" onchange="handlePollenImportFile(event)">' : '') +
    '<div class="grid-scroll"><div id="grid-container"></div></div>';
}

function onGridSearch(v){ state.gridSearch = v; renderWorkspace(); }

function renderWorkspace(){
  if(state.activeTab==="dashboard"){ renderDashboard(); return; }
  if(state.activeTab==="blendHoney"){ renderBlendHoney(); return; }
  if(state.activeTab==="harvestDeclaration"){ renderHarvestDeclaration(); return; }
  if(state.activeTab==="bbBatch"){ renderBBBatch(); return; }
  if(state.activeTab==="documents"){ renderDocuments(); return; }
  const mod = MODULES[state.activeTab];
  const detailBar = document.getElementById("detail-bar");
  const gridContainer = document.getElementById("grid-container");
  const tbMeta = document.getElementById("tb-meta");
  if(!detailBar || !gridContainer) return;

  const tankScoped = TANK_SCOPED_TABS.includes(state.activeTab);

  if(!tankScoped && !state.selectedPalletId){
    detailBar.innerHTML = "";
    gridContainer.innerHTML = '<div class="empty" style="padding:60px 20px;">' + ICONS.inbox +
      '<div class="empty-title">Select a pallet</div>' +
      '<div class="empty-body">Choose a pallet from the list on the left to view and edit its '+mod.label.toLowerCase()+' records.</div>' +
    '</div>';
    if(tbMeta) tbMeta.textContent = "";
    return;
  }

  if(tankScoped){
    const tankDrums = drumsForTank(state.selectedTankNumber);
    const totalNetKg = tankDrums.reduce((s,d)=>s+(Number(d.netWeightKg)||0),0);
    detailBar.innerHTML =
      '<div class="detail-stat"><span class="k">Tank</span><span class="v" style="font-family:var(--mono)">'+(state.selectedTankNumber||"All tanks")+'</span></div>' +
      '<div class="detail-stat"><span class="k">Drums</span><span class="v">'+tankDrums.length+'</span></div>' +
      '<div class="detail-stat"><span class="k">Net weight</span><span class="v">'+fmt(totalNetKg,1)+' kg</span></div>';
  } else {
    const stats = palletStats(state.selectedPalletId);
    detailBar.innerHTML =
      '<div class="detail-stat"><span class="k">Pallet</span><span class="v" style="font-family:var(--mono)">'+state.selectedPalletId+' <button class="icon-btn" style="padding:2px;vertical-align:middle" title="Edit pallet" onclick="openPalletEditForm(\''+state.selectedPalletId+'\')">'+ICONS.pencil+'</button></span></div>' +
      '<div class="detail-stat"><span class="k">Status</span><span class="v"><span class="badge '+stats.status+'"><span class="badge-dot"></span>'+statusLabel(stats.status)+'</span></span></div>' +
      '<div class="detail-stat"><span class="k">Boxes harvested</span><span class="v">'+stats.totalBoxes+'</span></div>' +
      '<div class="detail-stat"><span class="k">Boxes extracted</span><span class="v">'+stats.extracted+'</span></div>' +
      '<div class="detail-stat"><span class="k">Net honey</span><span class="v">'+fmt(stats.netKg,1)+' kg</span></div>';
  }

  let rows = mod.getRows(state.selectedPalletId);
  if(tankScoped && state.tankSidebarUnassignedOnly){
    rows = state.activeTab==="drums"
      ? rows.filter(d=>!d.blendBatchId)
      : rows.filter(t=>{ const d = db.drums.find(dd=>dd.id===t.drumId); return d && !d.blendBatchId; });
  }
  const q = state.gridSearch.trim().toLowerCase();
  if(q){
    rows = rows.filter(r=> JSON.stringify(r).toLowerCase().includes(q) );
  }

  if(tbMeta) tbMeta.textContent = rows.length + " record" + (rows.length===1?"":"s");

  if(rows.length===0){
    gridContainer.innerHTML = '<div class="empty" style="padding:50px 20px;">' + ICONS.inbox +
      '<div class="empty-title">Nothing here yet</div>' +
      '<div class="empty-body">'+mod.emptyBody+'</div>' +
      '<div class="empty-cta" style="display:flex;gap:8px;justify-content:center;">' +
        '<button class="tb-btn primary" onclick="openForm(\''+state.activeTab+'\',null)">' + ICONS.form + newEntryLabel() + '</button>' +
      '</div>' +
    '</div>';
    return;
  }

  gridContainer.innerHTML = renderGridTable(mod, rows);
}
