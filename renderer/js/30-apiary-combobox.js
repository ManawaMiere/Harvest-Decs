"use strict";

/* ============================= APIARY COMBOBOX ============================= */

function renderApiaryCombo(comboId, currentApiarySiteId, ctx){
  comboContext[comboId] = Object.assign({value: currentApiarySiteId, kind:"apiary"}, ctx);
  const label = currentApiarySiteId ? apiaryLabel(currentApiarySiteId) : "Select apiary\u2026";
  return '<div class="combo">' +
    '<button type="button" class="combo-trigger" data-combo-trigger="'+comboId+'" onclick="toggleCombo(\''+comboId+'\')">' +
      '<span class="combo-trigger-label">'+escapeAttr(label)+'</span>' + ICONS.chevronDown +
    '</button>' +
  '</div>';
}

function toggleCombo(comboId){
  if(openComboId===comboId){ closeCombo(); return; }
  openComboFor(comboId);
}

function openComboFor(comboId){
  closeCombo();
  const trigger = document.querySelector('[data-combo-trigger="'+comboId+'"]');
  if(!trigger) return;
  const ctx = comboContext[comboId];
  if(!ctx) return;
  openComboId = comboId;
  const rect = trigger.getBoundingClientRect();
  let el = document.getElementById("combo-flyout");
  if(!el){ el = document.createElement("div"); el.id = "combo-flyout"; el.className = "combo-panel-flyout"; document.body.appendChild(el); }
  const width = Math.max(rect.width, 280);
  const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
  const top = Math.min(rect.bottom + 4, window.innerHeight - 320);
  el.style.top = top+"px"; el.style.left = left+"px"; el.style.width = width+"px";
  el.innerHTML = ctx.kind==="lookup" ? lookupComboPanelHtml(comboId, "") : apiaryComboPanelHtml(comboId, "");
  const input = el.querySelector(".combo-search");
  if(input) input.focus();
  document.addEventListener("mousedown", onDocMouseDownForCombo);
}

function closeCombo(){
  const el = document.getElementById("combo-flyout");
  if(el) el.remove();
  openComboId = null;
  document.removeEventListener("mousedown", onDocMouseDownForCombo);
}

function onDocMouseDownForCombo(e){
  if(!openComboId) return;
  const el = document.getElementById("combo-flyout");
  const trigger = document.querySelector('[data-combo-trigger="'+openComboId+'"]');
  if((el && el.contains(e.target)) || (trigger && trigger.contains(e.target))) return;
  closeCombo();
}

function filterCombo(comboId, query){
  const ctx = comboContext[comboId];
  const el = document.getElementById("combo-options");
  if(!el || !ctx) return;
  el.innerHTML = ctx.kind==="lookup" ? lookupComboOptionsHtml(comboId, query) : apiaryComboOptionsHtml(comboId, query);
}

function apiaryComboPanelHtml(comboId, query){
  return '<div class="combo-search-wrap"><input type="text" class="combo-search" placeholder="Search apiaries\u2026" value="'+escapeAttr(query)+'" oninput="filterCombo(\''+comboId+'\',this.value)"></div>' +
    '<div class="combo-options" id="combo-options">'+apiaryComboOptionsHtml(comboId, query)+'</div>' +
    '<div class="combo-footer"><button type="button" class="combo-manage-btn" onclick="openApiaryManager()">'+ICONS.form+'Manage apiaries</button></div>';
}

function apiaryComboOptionsHtml(comboId, query){
  const ctx = comboContext[comboId] || {};
  const q = query.trim().toLowerCase();
  const sites = db.apiarySites.filter(a=>{
    const s = source(a.sourceId);
    const hay = (a.siteName+" "+a.apiaryNumber+" "+(s?s.name:"")).toLowerCase();
    if(q) return hay.includes(q);
    return a.active!==false || a.id===ctx.value;
  });
  if(sites.length===0){
    return '<div class="combo-empty">No apiaries match &ldquo;'+escapeAttr(query)+'&rdquo;.</div>';
  }
  const bySource = {};
  sites.forEach(a=>{
    const s = source(a.sourceId);
    const key = s ? s.name : "Unassigned";
    (bySource[key] = bySource[key] || []).push(a);
  });
  return Object.keys(bySource).sort().map(srcName=>
    '<div class="combo-group-label">'+escapeAttr(srcName)+'</div>' +
    bySource[srcName].map(a=>
      '<button type="button" class="combo-option'+(a.id===ctx.value?" selected":"")+'" onclick="selectApiary(\''+comboId+'\','+jsStr(a.id)+')">' +
        '<span>'+escapeAttr(a.siteName)+' ('+escapeAttr(a.apiaryNumber)+')</span>' +
        (a.active===false ? '<span class="combo-inactive-tag">Inactive</span>' : '') +
      '</button>'
    ).join("")
  ).join("");
}

function selectApiary(comboId, apiarySiteId){
  const ctx = comboContext[comboId];
  closeCombo();
  if(!ctx) return;
  if(ctx.type==="form"){
    formState.data.apiarySiteId = apiarySiteId;
    renderModal();
  }
}
