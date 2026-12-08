"use strict";

/* ============================= RENDER: TANK SIDEBAR (Drums/Tutin/3in1/Pollen/Other Test) ============================= */

// Same visual structure as the Pallet sidebar (reuses .sidebar/.sidebar-
// item/.sidebar-list CSS) but lists distinct Tank Numbers instead --
// Drums onward genuinely organizes around Tank Number, not Pallet, which
// is a Harvest/Extraction/Weight-specific physical grouping. "All tanks"
// is a pseudo-entry at the top for browsing everything unfiltered.

function distinctTankNumbers(){
  const set = new Set();
  db.drums.forEach(d=>{ if(d.tankNumber) set.add(d.tankNumber); });
  return [...set].sort();
}

function renderTankSidebarShell(){
  return '' +
  '<div class="sidebar">' +
    '<div class="sidebar-search">' +
      '<div class="search-box">' + ICONS.search +
        '<input type="text" placeholder="Search tank #\u2026" value="'+escapeAttr(state.tankSidebarSearch)+'" oninput="onTankSidebarSearch(this.value)">' +
      '</div>' +
    '</div>' +
    '<label class="tank-sidebar-filter"><input type="checkbox" '+(state.tankSidebarUnassignedOnly?"checked":"")+' onchange="onTankSidebarUnassignedToggle(this.checked)"> Not yet in a batch (e.g. BB2603T)</label>' +
    '<div class="sidebar-list" id="tank-sidebar-list"></div>' +
  '</div>';
}

function onTankSidebarUnassignedToggle(checked){
  state.tankSidebarUnassignedOnly = checked;
  renderTankSidebarList();
  renderWorkspace();
}

// A tank "has unassigned inventory" if at least one of its drums has no
// blendBatchId -- the more useful reading for browsing purposes (a tank
// that's only PARTLY spoken for is still worth looking at), vs requiring
// EVERY drum on it to be unassigned.
function tankHasUnassignedDrums(tankNumber){
  return db.drums.some(d=>d.tankNumber===tankNumber && !d.blendBatchId);
}


function filteredTankNumbers(){
  const q = state.tankSidebarSearch.trim().toLowerCase();
  let tanks = distinctTankNumbers();
  if(q) tanks = tanks.filter(t=>t.toLowerCase().includes(q));
  if(state.tankSidebarUnassignedOnly) tanks = tanks.filter(t=>tankHasUnassignedDrums(t));
  return tanks;
}

function renderTankSidebarList(){
  const list = document.getElementById("tank-sidebar-list");
  if(!list) return;
  const tanks = filteredTankNumbers();
  const unassignedOnly = state.tankSidebarUnassignedOnly;
  const allCount = unassignedOnly ? db.drums.filter(d=>!d.blendBatchId).length : db.drums.length;
  let html = '<button class="sidebar-item '+(state.selectedTankNumber===null?"selected":"")+'" onclick="selectTankNumber(null)">' +
    '<div class="si-top"><span class="si-id">All tanks</span></div>' +
    '<div class="si-sub">'+allCount+' '+(unassignedOnly?"unassigned ":"")+'drum'+(allCount===1?"":"s")+'</div>' +
  '</button>';
  if(tanks.length===0){
    html += '<div class="empty">' + ICONS.inbox +
      '<div class="empty-title">'+(unassignedOnly?"No unassigned tanks":"No tanks match")+'</div>' +
      '<div class="empty-body">'+(unassignedOnly?"Every tank has all its drums assigned to a blend batch.":"Try a different search term.")+'</div>' +
    '</div>';
  } else {
    html += tanks.map(t=>{
      const count = unassignedOnly
        ? db.drums.filter(d=>d.tankNumber===t && !d.blendBatchId).length
        : db.drums.filter(d=>d.tankNumber===t).length;
      return '<button class="sidebar-item '+(state.selectedTankNumber===t?"selected":"")+'" onclick="selectTankNumber(\''+escapeAttr(t).replace(/'/g,"\\'")+'\')">' +
        '<div class="si-top"><span class="si-id">'+escapeAttr(t)+'</span></div>' +
        '<div class="si-sub">'+count+' '+(unassignedOnly?"unassigned ":"")+'drum'+(count===1?"":"s")+'</div>' +
      '</button>';
    }).join("");
  }
  list.innerHTML = html;
}

function onTankSidebarSearch(v){ state.tankSidebarSearch = v; renderTankSidebarList(); }

function selectTankNumber(tankNumber){
  state.selectedTankNumber = tankNumber;
  expandedRowIds = new Set();
  renderTankSidebarList();
  renderWorkspace();
}
