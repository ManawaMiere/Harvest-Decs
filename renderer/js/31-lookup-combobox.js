"use strict";

/* ============================= LOOKUP COMBOBOX (honey type / blend / tank #) ============================= */

function jsStr(s){
  return "'" + String(s).replace(/\\/g,"\\\\").replace(/'/g,"\\'").replace(/"/g,"&quot;") + "'";
}

function renderLookupCombo(comboId, listKey, currentValue, ctx){
  comboContext[comboId] = Object.assign({value: currentValue, kind:"lookup", listKey}, ctx);
  const cfg = LOOKUP_LISTS[listKey];
  const label = currentValue ? currentValue : (cfg.allowEmpty ? "None" : "Select "+cfg.singularLower+"\u2026");
  return '<div class="combo">' +
    '<button type="button" class="combo-trigger" data-combo-trigger="'+comboId+'" onclick="toggleCombo(\''+comboId+'\')">' +
      '<span class="combo-trigger-label">'+escapeAttr(label)+'</span>' + ICONS.chevronDown +
    '</button>' +
  '</div>';
}

function lookupComboPanelHtml(comboId, query){
  const ctx = comboContext[comboId];
  const cfg = LOOKUP_LISTS[ctx.listKey];
  return '<div class="combo-search-wrap"><input type="text" class="combo-search" placeholder="Search or type new '+escapeAttr(cfg.singularLower)+'\u2026" value="'+escapeAttr(query)+'" oninput="filterCombo(\''+comboId+'\',this.value)"></div>' +
    '<div class="combo-options" id="combo-options">'+lookupComboOptionsHtml(comboId, query)+'</div>' +
    '<div class="combo-footer"><button type="button" class="combo-manage-btn" onclick="openListManager(\''+ctx.listKey+'\')">'+ICONS.form+'Manage '+cfg.manageLabel+'</button></div>';
}

function lookupComboOptionsHtml(comboId, query){
  const ctx = comboContext[comboId] || {};
  const cfg = LOOKUP_LISTS[ctx.listKey];
  const q = query.trim().toLowerCase();
  const list = cfg.getList().filter(item=>{
    const hay = item.name.toLowerCase();
    if(q) return hay.includes(q);
    return item.active!==false || sameText(item.name, ctx.value);
  }).sort((a,b)=>a.name.localeCompare(b.name));

  let html = "";
  if(cfg.allowEmpty){
    html += '<button type="button" class="combo-option'+(!ctx.value?" selected":"")+'" onclick="selectLookupValue(\''+comboId+'\','+jsStr("")+')"><span style="color:var(--text-3);font-style:italic;">None</span></button>';
  }
  if(list.length===0 && !q){
    html += '<div class="combo-empty">No '+escapeAttr(cfg.manageLabel)+' yet.</div>';
  } else {
    html += list.map(item=>
      '<button type="button" class="combo-option'+(sameText(item.name, ctx.value)?" selected":"")+'" onclick="selectLookupValue(\''+comboId+'\','+jsStr(item.name)+')">' +
        '<span>'+escapeAttr(item.name)+'</span>' +
        (item.active===false ? '<span class="combo-inactive-tag">Inactive</span>' : '') +
      '</button>'
    ).join("");
  }

  const exists = q && cfg.getList().some(item=>item.name.toLowerCase()===q);
  if(q && !exists){
    html += '<button type="button" class="combo-option combo-option-new" onclick="createLookupValue(\''+comboId+'\')">' + ICONS.plus +
      '<span>Add &ldquo;'+escapeAttr(query.trim())+'&rdquo; as new '+escapeAttr(cfg.singularLower)+'</span>' +
    '</button>';
  }
  return html;
}

function commitLookupSelection(ctx, value){
  if(ctx.type==="form"){
    formState.data[ctx.fieldKey] = value;
    if(formState.module==="drums" && ctx.fieldKey==="tankNumber"){
      applyTankBatchAutoFill(formState.data, value);
    }
    renderModal();
  }
}

function selectLookupValue(comboId, value){
  const ctx = comboContext[comboId];
  closeCombo();
  if(!ctx) return;
  commitLookupSelection(ctx, value);
}

function createLookupValue(comboId){
  const ctx = comboContext[comboId];
  if(!ctx) return;
  const cfg = LOOKUP_LISTS[ctx.listKey];
  const panel = document.getElementById("combo-flyout");
  const input = panel ? panel.querySelector(".combo-search") : null;
  const raw = (input ? input.value : "").trim();
  if(!raw) return;
  const existing = cfg.getList().find(item=>item.name.toLowerCase()===raw.toLowerCase());
  let finalValue;
  if(existing){
    finalValue = existing.name;
  } else {
    const newId = uuid();
    cfg.getList().push({id:newId, name:raw, active:true});
    finalValue = raw;
  }
  closeCombo();
  commitLookupSelection(ctx, finalValue);
  showToast(existing ? 'Using existing "'+finalValue+'".' : '"'+finalValue+'" added to the list.');
}
