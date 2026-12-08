"use strict";

/* ============================= MANAGE LOOKUP LISTS (honey types / blends / tanks) ============================= */

let listManagerState = null; // {listKey, search, addingNew}

function openListManager(listKey){
  closeCombo();
  listManagerState = {listKey, search:"", addingNew:null};
  renderListManager();
}

function closeListManager(){
  listManagerState = null;
  renderListManager();
  refreshAllDataViews();
}

function renderListManager(){
  let el = document.getElementById("list-manager-root");
  if(!listManagerState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "list-manager-root"; document.body.appendChild(el); }
  const cfg = LOOKUP_LISTS[listManagerState.listKey];
  el.innerHTML =
    '<div class="modal-overlay" style="z-index:300" onclick="if(event.target===this) closeListManager()">' +
      '<div class="modal-card" style="max-width:560px" role="dialog" aria-modal="true">' +
        '<div class="modal-header">' +
          '<div><h3>Manage '+cfg.manageLabel+'</h3><div class="modal-sub">Add, rename, deactivate, or remove values</div></div>' +
          '<button class="modal-close" onclick="closeListManager()">'+ICONS.close+'</button>' +
        '</div>' +
        '<div class="modal-body" style="padding:0">' +
          '<div style="padding:14px 20px 0"><div class="search-box" style="max-width:280px">' + ICONS.search +
            '<input type="text" placeholder="Search\u2026" value="'+escapeAttr(listManagerState.search)+'" oninput="onListManagerSearch(this.value)">' +
          '</div></div>' +
          '<div style="padding:14px 20px 20px" id="list-manager-table">'+listManagerTableHtml()+'</div>' +
        '</div>' +
        '<div class="modal-footer"><button class="tb-btn primary" onclick="startAddListValue()">'+ICONS.plus+'Add '+cfg.singularLower+'</button><div class="tb-spacer"></div><button class="tb-btn" onclick="closeListManager()">Done</button></div>' +
      '</div>' +
    '</div>';
}

function onListManagerSearch(v){
  listManagerState.search = v;
  const el = document.getElementById("list-manager-table");
  if(el) el.innerHTML = listManagerTableHtml();
}

function listManagerTableHtml(){
  const cfg = LOOKUP_LISTS[listManagerState.listKey];
  const q = listManagerState.search.trim().toLowerCase();
  const items = cfg.getList().filter(i=>!q || i.name.toLowerCase().includes(q)).sort((a,b)=>a.name.localeCompare(b.name));

  let html = '<table class="grid"><thead><tr>' +
    '<th style="min-width:220px">'+cfg.singular+'</th>' +
    '<th style="min-width:80px">In use</th>' +
    '<th style="min-width:90px">Status</th>' +
    '<th style="width:44px"></th>' +
  '</tr></thead><tbody>';

  if(listManagerState.addingNew) html += listManagerNewRowHtml();

  if(items.length===0 && !listManagerState.addingNew){
    html += '<tr><td colspan="4"><div class="empty" style="padding:30px 10px;">' + ICONS.inbox +
      '<div class="empty-title">No '+cfg.manageLabel+' match</div><div class="empty-body">Try a different search, or add a new value.</div></div></td></tr>';
  } else {
    items.forEach(item=> html += listManagerRowHtml(item));
  }
  html += '</tbody></table>';
  return html;
}

function listManagerRowHtml(item){
  const cfg = LOOKUP_LISTS[listManagerState.listKey];
  const usage = cfg.usageCount(item.name);
  const inactive = item.active===false;
  return '<tr style="'+(inactive?"opacity:.55":"")+'">' +
    '<td><input type="text" value="'+escapeAttr(item.name)+'" onchange="listManagerRename('+jsStr(item.id)+',this.value)"></td>' +
    '<td class="readonly"><span class="cell-pad">'+usage+' record'+(usage===1?"":"s")+'</span></td>' +
    '<td><button type="button" class="status-toggle '+(inactive?"off":"on")+'" style="width:100%" onclick="toggleListValueActive('+jsStr(item.id)+')">'+(inactive?"Inactive":"Active")+'</button></td>' +
    '<td class="actions"><div class="row-actions">' +
      '<button class="icon-btn danger" title="'+(usage>0?"In use \u2014 deactivate instead of deleting":"Delete")+'" '+(usage>0?'disabled style="opacity:.35;cursor:not-allowed"':'')+' onclick="deleteListValue('+jsStr(item.id)+')">'+ICONS.trash+'</button>' +
    '</div></td>' +
  '</tr>';
}

function listManagerNewRowHtml(){
  const n = listManagerState.addingNew;
  return '<tr class="new-row">' +
    '<td><input type="text" placeholder="New value" value="'+escapeAttr(n.name)+'" onchange="listManagerNewField(this.value)"></td>' +
    '<td class="readonly"><span class="cell-pad">\u2014</span></td>' +
    '<td class="readonly"><span class="cell-pad">Active</span></td>' +
    '<td class="actions"><div class="row-actions">' +
      '<button class="icon-btn" title="Save" onclick="commitAddListValue()"><svg class="icon" viewBox="0 0 24 24" style="stroke:var(--green)"><path d="M20 6L9 17l-5-5"/></svg></button>' +
      '<button class="icon-btn danger" title="Cancel" onclick="cancelAddListValue()">'+ICONS.close+'</button>' +
    '</div></td>' +
  '</tr>';
}

function startAddListValue(){
  listManagerState.addingNew = {name:""};
  const el = document.getElementById("list-manager-table");
  if(el) el.innerHTML = listManagerTableHtml();
}

function cancelAddListValue(){
  listManagerState.addingNew = null;
  const el = document.getElementById("list-manager-table");
  if(el) el.innerHTML = listManagerTableHtml();
}

function listManagerNewField(value){ listManagerState.addingNew.name = value; }

function commitAddListValue(){
  const cfg = LOOKUP_LISTS[listManagerState.listKey];
  const name = listManagerState.addingNew.name.trim();
  if(!name){ showToast("Enter a value."); return; }
  if(cfg.getList().some(i=>i.name.toLowerCase()===name.toLowerCase())){ showToast('"'+name+'" already exists.'); return; }
  const newId = uuid();
  cfg.getList().push({id:newId, name, active:true});
  listManagerState.addingNew = null;
  const el = document.getElementById("list-manager-table");
  if(el) el.innerHTML = listManagerTableHtml();
  recordChange();
  refreshAllDataViews();
  showToast("Added.");
}

function propagateListRename(listKey, oldName, newName){
  if(listKey==="honeyTypes"){
    db.harvestRecords.forEach(h=>{ if(sameText(h.honeyType, oldName)) h.honeyType = newName; });
  } else if(listKey==="blends"){
    db.harvestRecords.forEach(h=>{ if(h.blendHoneyType && sameText(h.blendHoneyType, oldName)) h.blendHoneyType = newName; });
  } else if(listKey==="tanks"){
    db.extractionEvents.forEach(e=>{ if(sameText(e.tankNumber, oldName)) e.tankNumber = newName; });
  }
}

function listManagerRename(id, value){
  const cfg = LOOKUP_LISTS[listManagerState.listKey];
  const item = cfg.getList().find(i=>i.id===id);
  if(!item) return;
  const name = value.trim();
  const el = document.getElementById("list-manager-table");
  if(!name){ showToast("Value cannot be empty."); if(el) el.innerHTML = listManagerTableHtml(); return; }
  const dup = cfg.getList().find(i=>i.id!==id && i.name.toLowerCase()===name.toLowerCase());
  if(dup){ showToast('"'+name+'" already exists.'); if(el) el.innerHTML = listManagerTableHtml(); return; }
  const oldName = item.name;
  item.name = name;
  propagateListRename(listManagerState.listKey, oldName, name);
  if(el) el.innerHTML = listManagerTableHtml();
  recordChange();
  refreshAllDataViews();
  showToast("Renamed.");
}

function toggleListValueActive(id){
  const cfg = LOOKUP_LISTS[listManagerState.listKey];
  const item = cfg.getList().find(i=>i.id===id);
  if(!item) return;
  item.active = item.active===false ? true : false;
  const el = document.getElementById("list-manager-table");
  if(el) el.innerHTML = listManagerTableHtml();
  recordChange();
  refreshAllDataViews();
  showToast(item.active ? "Reactivated." : "Deactivated.");
}

function deleteListValue(id){
  const cfg = LOOKUP_LISTS[listManagerState.listKey];
  const item = cfg.getList().find(i=>i.id===id);
  if(!item || cfg.usageCount(item.name)>0) return;
  if(!confirm('Delete "'+item.name+'"? This cannot be undone.')) return;
  const list = cfg.getList();
  const idx = list.findIndex(i=>i.id===id);
  if(idx>=0) list.splice(idx,1);
  const el = document.getElementById("list-manager-table");
  if(el) el.innerHTML = listManagerTableHtml();
  recordChange();
  refreshAllDataViews();
  showToast("Deleted.");
}
