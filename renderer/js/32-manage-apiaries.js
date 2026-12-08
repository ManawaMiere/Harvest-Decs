"use strict";

/* ============================= MANAGE APIARIES ============================= */

function openApiaryManager(){
  closeCombo();
  managerState = {search:"", addingNew:null};
  renderManager();
}

function closeApiaryManager(){
  managerState = null;
  renderManager();
  refreshAllDataViews();
}

function refreshAllDataViews(){
  if(state.activeTab!=="dashboard") renderSidebarList();
  renderWorkspace();
  if(formState) renderModal();
}

function renderManager(){
  let el = document.getElementById("manager-root");
  if(!managerState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "manager-root"; document.body.appendChild(el); }
  el.innerHTML =
    '<div class="modal-overlay" style="z-index:300" onclick="if(event.target===this) closeApiaryManager()">' +
      '<div class="modal-card" style="max-width:760px" role="dialog" aria-modal="true">' +
        '<div class="modal-header">' +
          '<div><h3>Manage apiaries</h3><div class="modal-sub">Add, rename, deactivate, or remove apiary sites</div></div>' +
          '<button class="modal-close" onclick="closeApiaryManager()">'+ICONS.close+'</button>' +
        '</div>' +
        '<div class="modal-body" style="padding:0">' +
          '<div style="padding:14px 20px 0"><div class="search-box" style="max-width:280px">' + ICONS.search +
            '<input type="text" placeholder="Search apiaries\u2026" value="'+escapeAttr(managerState.search)+'" oninput="onManagerSearch(this.value)">' +
          '</div></div>' +
          '<div style="padding:14px 20px 20px" id="manager-table">'+managerTableHtml()+'</div>' +
        '</div>' +
        '<div class="modal-footer"><button class="tb-btn primary" onclick="startAddApiary()">'+ICONS.plus+'Add apiary</button><div class="tb-spacer"></div><button class="tb-btn" onclick="closeApiaryManager()">Done</button></div>' +
      '</div>' +
    '</div>';
}

function onManagerSearch(v){
  managerState.search = v;
  const el = document.getElementById("manager-table");
  if(el) el.innerHTML = managerTableHtml();
}

function managerSourceOptions(selectedId){
  return db.sources.map(s=>'<option value="'+s.id+'" '+(s.id===selectedId?"selected":"")+'>'+escapeAttr(s.name)+'</option>').join("") +
    '<option value="__new__">+ Add new source\u2026</option>';
}

function managerTableHtml(){
  const q = managerState.search.trim().toLowerCase();
  const sites = db.apiarySites.filter(a=>{
    if(!q) return true;
    const s = source(a.sourceId);
    return (a.siteName+" "+a.apiaryNumber+" "+(s?s.name:"")).toLowerCase().includes(q);
  }).sort((a,b)=>{
    const sa = source(a.sourceId), sb = source(b.sourceId);
    return (sa?sa.name:"").localeCompare(sb?sb.name:"") || a.siteName.localeCompare(b.siteName);
  });

  let html = '<table class="grid"><thead><tr>' +
    '<th style="min-width:150px">Source</th>' +
    '<th style="min-width:100px">Apiary number</th>' +
    '<th style="min-width:150px">Site name</th>' +
    '<th style="min-width:170px">Address <span style="font-weight:400;color:var(--text-3)">(for Harvest Declaration)</span></th>' +
    '<th style="min-width:80px">In use</th>' +
    '<th style="min-width:90px">Status</th>' +
    '<th style="width:44px"></th>' +
  '</tr></thead><tbody>';

  if(managerState.addingNew) html += managerNewRowHtml();

  if(sites.length===0 && !managerState.addingNew){
    html += '<tr><td colspan="6"><div class="empty" style="padding:30px 10px;">' + ICONS.inbox +
      '<div class="empty-title">No apiaries match</div><div class="empty-body">Try a different search, or add a new apiary.</div></div></td></tr>';
  } else {
    sites.forEach(a=> html += managerRowHtml(a));
  }
  html += '</tbody></table>';
  return html;
}

function managerRowHtml(a){
  const usage = apiaryUsageCount(a.id);
  const inactive = a.active===false;
  return '<tr style="'+(inactive?"opacity:.55":"")+'">' +
    '<td><select onchange="managerUpdate('+jsStr(a.id)+',\'sourceId\',this.value)">'+managerSourceOptions(a.sourceId)+'</select></td>' +
    '<td><input type="text" value="'+escapeAttr(a.apiaryNumber)+'" onchange="managerUpdate('+jsStr(a.id)+',\'apiaryNumber\',this.value)"></td>' +
    '<td><input type="text" value="'+escapeAttr(a.siteName)+'" onchange="managerUpdate('+jsStr(a.id)+',\'siteName\',this.value)"></td>' +
    '<td><input type="text" value="'+escapeAttr(a.address||"")+'" placeholder="e.g. 23 Goldfields Road, Manaia" onchange="managerUpdate('+jsStr(a.id)+',\'address\',this.value)"></td>' +
    '<td class="readonly"><span class="cell-pad">'+usage+' record'+(usage===1?"":"s")+'</span></td>' +
    '<td><button type="button" class="status-toggle '+(inactive?"off":"on")+'" style="width:100%" onclick="toggleApiaryActive('+jsStr(a.id)+')">'+(inactive?"Inactive":"Active")+'</button></td>' +
    '<td class="actions"><div class="row-actions">' +
      '<button class="icon-btn danger" title="'+(usage>0?"In use \u2014 deactivate instead of deleting":"Delete apiary")+'" '+(usage>0?'disabled style="opacity:.35;cursor:not-allowed"':'')+' onclick="deleteApiary('+jsStr(a.id)+')">'+ICONS.trash+'</button>' +
    '</div></td>' +
  '</tr>';
}

function managerNewRowHtml(){
  const n = managerState.addingNew;
  return '<tr class="new-row">' +
    '<td><select onchange="managerNewField(\'sourceId\',this.value)">'+managerSourceOptions(n.sourceId)+'</select></td>' +
    '<td><input type="text" placeholder="e.g. MAF12" value="'+escapeAttr(n.apiaryNumber)+'" onchange="managerNewField(\'apiaryNumber\',this.value)"></td>' +
    '<td><input type="text" placeholder="e.g. Ridge Block" value="'+escapeAttr(n.siteName)+'" onchange="managerNewField(\'siteName\',this.value)"></td>' +
    '<td><input type="text" placeholder="e.g. 23 Goldfields Road, Manaia" value="'+escapeAttr(n.address||"")+'" onchange="managerNewField(\'address\',this.value)"></td>' +
    '<td class="readonly"><span class="cell-pad">\u2014</span></td>' +
    '<td class="readonly"><span class="cell-pad">Active</span></td>' +
    '<td class="actions"><div class="row-actions">' +
      '<button class="icon-btn" title="Save" onclick="commitAddApiary()"><svg class="icon" viewBox="0 0 24 24" style="stroke:var(--green)"><path d="M20 6L9 17l-5-5"/></svg></button>' +
      '<button class="icon-btn danger" title="Cancel" onclick="cancelAddApiary()">'+ICONS.close+'</button>' +
    '</div></td>' +
  '</tr>';
}

function startAddApiary(){
  managerState.addingNew = {sourceId: db.sources.length?db.sources[0].id:null, apiaryNumber:"", siteName:"", address:""};
  const el = document.getElementById("manager-table");
  if(el) el.innerHTML = managerTableHtml();
}

function cancelAddApiary(){
  managerState.addingNew = null;
  const el = document.getElementById("manager-table");
  if(el) el.innerHTML = managerTableHtml();
}

async function managerNewField(key, value){
  if(key==="sourceId" && value==="__new__"){
    const name = await showTextPrompt("New source name:");
    if(name && name.trim()){
      const newSource = {id: uuid(), name:name.trim()};
      db.sources.push(newSource);
      managerState.addingNew.sourceId = newSource.id;
    }
  } else if(key==="sourceId"){
    managerState.addingNew.sourceId = value;
  } else {
    managerState.addingNew[key] = value;
  }
  const el = document.getElementById("manager-table");
  if(el) el.innerHTML = managerTableHtml();
}

function commitAddApiary(){
  const n = managerState.addingNew;
  if(!n.apiaryNumber.trim() || !n.siteName.trim()){ showToast("Apiary number and site name are required."); return; }
  const newId = uuid();
  db.apiarySites.push({id:newId, sourceId:n.sourceId, apiaryNumber:n.apiaryNumber.trim(), siteName:n.siteName.trim(), address:(n.address||"").trim(), active:true});
  managerState.addingNew = null;
  const el = document.getElementById("manager-table");
  if(el) el.innerHTML = managerTableHtml();
  recordChange();
  refreshAllDataViews();
  showToast("Apiary added.");
}

async function managerUpdate(apiaryId, key, value){
  const a = db.apiarySites.find(x=>x.id===apiaryId);
  if(!a) return;
  if(key==="sourceId" && value==="__new__"){
    const name = await showTextPrompt("New source name:");
    if(name && name.trim()){
      const newSource = {id: uuid(), name:name.trim()};
      db.sources.push(newSource);
      a.sourceId = newSource.id;
    }
  } else if(key==="sourceId"){
    a.sourceId = value;
  } else {
    a[key] = value;
  }
  const el = document.getElementById("manager-table");
  if(el) el.innerHTML = managerTableHtml();
  recordChange();
  refreshAllDataViews();
}

function toggleApiaryActive(apiaryId){
  const a = db.apiarySites.find(x=>x.id===apiaryId);
  if(!a) return;
  a.active = a.active===false ? true : false;
  const el = document.getElementById("manager-table");
  if(el) el.innerHTML = managerTableHtml();
  recordChange();
  refreshAllDataViews();
  showToast(a.active ? "Apiary reactivated." : "Apiary deactivated.");
}

function deleteApiary(apiaryId){
  if(apiaryUsageCount(apiaryId)>0) return;
  if(!confirm("Delete this apiary? This cannot be undone.")) return;
  db.apiarySites = db.apiarySites.filter(a=>a.id!==apiaryId);
  const el = document.getElementById("manager-table");
  if(el) el.innerHTML = managerTableHtml();
  recordChange();
  refreshAllDataViews();
  showToast("Apiary deleted.");
}
