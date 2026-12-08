"use strict";

/* ============================= RENDER: SIDEBAR ============================= */

function renderSidebarShell(){
  return '' +
  '<div class="sidebar">' +
    '<div class="sidebar-search">' +
      '<div class="search-box">' + ICONS.search +
        '<input type="text" placeholder="Search pallet, apiary, source\u2026" value="'+escapeAttr(state.sidebarSearch)+'" oninput="onSidebarSearch(this.value)">' +
      '</div>' +
      '<div class="filter-chips">' +
        ["all","awaiting","partial","complete"].map(f=>
          '<button class="chip '+(state.sidebarStatusFilter===f?"active":"")+'" onclick="setStatusFilter(\''+f+'\')">'+(f==="all"?"All":statusLabel(f))+'</button>'
        ).join("") +
      '</div>' +
      '<button class="tb-btn primary" style="width:100%;justify-content:center;margin-top:10px;" onclick="openPalletForm()">'+ICONS.plus+'New pallet</button>' +
    '</div>' +
    '<div class="sidebar-list" id="sidebar-list"></div>' +
  '</div>';
}

function filteredPallets(){
  const q = state.sidebarSearch.trim().toLowerCase();
  return db.pallets.filter(p=>{
    const stats = palletStats(p.palletId);
    if(state.sidebarStatusFilter!=="all" && stats.status!==state.sidebarStatusFilter) return false;
    if(!q) return true;
    const hrs = harvestRecordsForPallet(p.palletId);
    const haystack = [p.palletId, p.notes, ...hrs.map(h=>apiaryLabel(h.apiarySiteId)), ...hrs.map(h=>h.honeyType)].join(" ").toLowerCase();
    return haystack.includes(q);
  });
}

function renderSidebarList(){
  const list = document.getElementById("sidebar-list");
  if(!list) return;
  const pallets = filteredPallets();
  if(pallets.length===0){
    list.innerHTML = '<div class="empty">' + ICONS.inbox +
      '<div class="empty-title">No pallets match</div>' +
      '<div class="empty-body">Try a different search term or clear the status filter.</div>' +
    '</div>';
    return;
  }
  list.innerHTML = pallets.map(p=>{
    const stats = palletStats(p.palletId);
    return '<button class="sidebar-item '+(state.selectedPalletId===p.palletId?"selected":"")+'" onclick="selectPallet(\''+p.palletId+'\')">' +
      '<div class="si-top"><span class="si-id">'+p.palletId+'</span>' +
        '<span class="badge '+stats.status+'"><span class="badge-dot"></span>'+statusLabel(stats.status)+'</span>' +
      '</div>' +
      '<div class="si-sub">'+stats.totalBoxes+' boxes \u00b7 '+stats.harvestCount+' harvest line'+(stats.harvestCount===1?"":"s")+'</div>' +
    '</button>';
  }).join("");
}

function onSidebarSearch(v){ state.sidebarSearch = v; renderSidebarList(); }
function setStatusFilter(f){ state.sidebarStatusFilter = f; renderSidebarList(); }

function selectPallet(palletId){
  state.selectedPalletId = palletId;
  expandedRowIds = new Set();
  renderSidebarList();
  renderWorkspace();
}
