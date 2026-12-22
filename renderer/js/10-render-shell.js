"use strict";

/* ============================= RENDER: SHELL ============================= */

function renderApp(){
  const el = document.getElementById("app");
  // Preserve scroll position: renderApp() rebuilds the whole #app subtree
  // from scratch, including .grid-scroll, which would otherwise reset to
  // the top on every save -- even though nothing about the user's
  // scroll position should have changed just because one row was saved.
  // Same reasoning extends to #tank-sidebar-list (Drums/Tutin/3in1/
  // Pollen/Other Test's left sidebar) and #sidebar-list (Harvest/
  // Extraction/Weights' pallet sidebar) -- saving/editing a record
  // re-renders this whole shell too, which was resetting a scrolled-down
  // sidebar back to the top on every edit, in both cases.
  const prevScrollEl = document.querySelector(".grid-scroll");
  const prevScrollTop = prevScrollEl ? prevScrollEl.scrollTop : null;
  const prevSidebarScrollEl = document.getElementById("tank-sidebar-list") || document.getElementById("sidebar-list");
  const prevSidebarScrollTop = prevSidebarScrollEl ? prevSidebarScrollEl.scrollTop : null;

  const noSidebarTabs = ["dashboard","blendHoney","harvestDeclaration","bbBatch"];
  el.innerHTML =
    renderHeader() +
    renderSaveFailBannerHtml() +
    renderTabs() +
    '<div class="body">' +
      (noSidebarTabs.includes(state.activeTab) ? "" :
        TANK_SCOPED_TABS.includes(state.activeTab) ? renderTankSidebarShell() : renderSidebarShell()) +
      '<div class="workspace" id="workspace-root">' + renderWorkspaceShell() + '</div>' +
    '</div>';
  if(!noSidebarTabs.includes(state.activeTab)){
    if(TANK_SCOPED_TABS.includes(state.activeTab)) renderTankSidebarList();
    else renderSidebarList();
  }
  renderWorkspace();

  if(prevScrollTop!=null){
    const newScrollEl = document.querySelector(".grid-scroll");
    if(newScrollEl) newScrollEl.scrollTop = prevScrollTop;
  }
  if(prevSidebarScrollTop!=null){
    const newSidebarScrollEl = document.getElementById("tank-sidebar-list") || document.getElementById("sidebar-list");
    if(newSidebarScrollEl) newSidebarScrollEl.scrollTop = prevSidebarScrollTop;
  }
}

// Updated by hand each time a build is packaged -- lets a real running
// install be checked against "is this actually the latest build" at a
// glance, since several rounds of "this bug is still there" turned out
// to be testing an app that hadn't been reinstalled since the last fix.
const APP_BUILD_DATE = "2026-08-01";

function renderHeader(){
  return '' +
  '<div class="hdr">' +
    '<div class="brand">' +
      '<div class="brand-mark"><span>M</span></div>' +
      '<div class="brand-text"><span class="name">Manawa Honey</span><span class="sub">Shed floor operations \u00b7 build '+APP_BUILD_DATE+'</span></div>' +
    '</div>' +
    '<div class="'+syncPillClass()+'" id="sync-pill" title="'+syncPillTitle()+'">'+syncPillHtml()+'</div>' +
    '<div class="hdr-spacer"></div>' +
    '<div class="hdr-btns">' +
      '<button class="hdr-btn" title="Accepts .csv, or .xlsx (including the Harvest/Extraction/Weight import template)" onclick="triggerImport()">' + ICONS.upload + 'Import</button>' +
      '<button class="hdr-btn" onclick="openExportModal()">' + ICONS.download + 'Export</button>' +
      '<button class="hdr-btn primary" onclick="openForm(\''+state.activeTab+'\',null)" ' + (state.activeTab==="dashboard"||state.activeTab==="blendHoney"||state.activeTab==="harvestDeclaration"||state.activeTab==="bbBatch"?"disabled":"") + '>' + ICONS.plus + 'New record</button>' +
      '<button class="hdr-btn" style="color:var(--red)" title="Wipe all data back to a blank slate" onclick="requestResetAllData()">' + ICONS.trash + 'Reset</button>' +
      (IS_ELECTRON ? '<button class="hdr-btn" title="Change the admin password used for pallet rename/delete, Reset, and creating new Extraction/Weight records" onclick="openChangePasswordForm()">' + ICONS.gear + '</button>' : '') +
      (IS_ELECTRON ? '<button class="hdr-btn" title="Show the folder containing the database file, for backups" onclick="window.electronAPI.showDbFolder()">' + ICONS.folder + '</button>' : '') +
      (IS_ELECTRON ? '<button class="hdr-btn" title="Back up the database to a file you choose" onclick="performBackup()">' + ICONS.download + '</button>' : '') +
      (IS_ELECTRON ? '<button class="hdr-btn" title="Restore the database from a backup file" onclick="performRestore()">' + ICONS.upload + '</button>' : '') +
    '</div>' +
    '<input type="file" id="import-input" accept=".csv,.xlsx,.xls" style="display:none" onchange="handleImportFile(event)">' +
  '</div>';
}

function renderTabs(){
  const tabs = [
    {id:"dashboard",label:"Dashboard"},
    {id:"harvest",label:"Harvest",count:db.harvestRecords.length},
    {id:"extraction",label:"Extraction",count:db.extractionEvents.length},
    {id:"weights",label:"Weights",count:db.boxWeights.length},
    {id:"drums",label:"Drums",count:db.drums.length},
    {id:"tutin",label:"Tutin",count:db.tutinTests.length},
    {id:"threeInOne",label:"3in1",count:db.threeInOneTests.length},
    {id:"pollen",label:"Pollen",count:db.pollenTests.length},
    {id:"otherTest",label:"Other Test",count:db.otherTests.length},
    {id:"documents",label:"Documents",count:db.tankDocumentAttachments.length},
    {id:"blendHoney",label:"Blend Honey",count:db.blendBatches.length},
    {id:"harvestDeclaration",label:"Harvest Declaration",count:0},
    {id:"bbBatch",label:"BB Batch",count:db.blendBatches.length},
  ];
  return '<div class="tabs">' + tabs.map(t=>
    '<button class="tab '+(state.activeTab===t.id?"active":"")+'" onclick="switchTab(\''+t.id+'\')">' +
      t.label + (t.count!=null? ' <span class="count">'+t.count+'</span>' : '') +
    '</button>'
  ).join("") + '</div>';
}

function switchTab(tabId){
  state.activeTab = tabId;
  expandedRowIds = new Set();
  renderApp();
}
