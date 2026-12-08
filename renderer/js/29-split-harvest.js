"use strict";

/* ============================= SPLIT HARVEST ============================= */

let splitFormState = null; // {harvestRecordId, maxSplittable, alreadyExtracted, boxesToMove}

// An untouched auto-created placeholder (see auto-linked-records.md) always
// has a blank Tank Number and blank Extraction Date -- a real extraction,
// whether entered manually or via import, always has both. Used to exclude
// placeholders from Split Harvest's own capacity calculation below, without
// touching the box-count guard itself (checkBoxCount/extractedSoFar), which
// must keep counting placeholders normally everywhere else.
function isUntouchedPlaceholderExtraction(e){
  return !e.tankNumber && !e.extractionDate;
}

function realExtractedSoFar(harvestRecordId){
  return db.extractionEvents
    .filter(e=>e.harvestRecordId===harvestRecordId && !isUntouchedPlaceholderExtraction(e))
    .reduce((sum,e)=>sum+Number(e.boxesExtracted||0)+Number(e.boxesNotExtracted||0),0);
}

function requestSplitHarvest(harvestRecordId){
  const hr = harvestRecord(harvestRecordId);
  if(!hr) return;
  const alreadyExtracted = realExtractedSoFar(harvestRecordId);
  // Two invariants, both enforced together: the original record must always
  // keep at least 1 box (Number of Boxes > 0 is enforced everywhere else in
  // the app), and it can never drop below what's already recorded in
  // REAL extraction for this harvest line. An untouched auto-created
  // placeholder doesn't count against this -- it gets resized to match
  // instead (see submitSplitHarvest below), since it doesn't represent a
  // real extraction commitment yet.
  const maxSplittable = hr.numberOfBoxes - Math.max(1, alreadyExtracted);
  if(maxSplittable < 1){
    showToast(alreadyExtracted > 0
      ? "Can't split this harvest line \u2014 "+alreadyExtracted+" of its "+hr.numberOfBoxes+" boxes are already recorded in extraction, leaving no room to split."
      : "Can't split this harvest line \u2014 it only has "+hr.numberOfBoxes+" box"+(hr.numberOfBoxes===1?"":"es")+".");
    return;
  }
  splitFormState = {harvestRecordId, maxSplittable, alreadyExtracted, boxesToMove:""};
  renderSplitModal();
}

function closeSplitModal(){
  splitFormState = null;
  renderSplitModal();
}

function onSplitInput(value){
  if(!splitFormState) return;
  splitFormState.boxesToMove = value;
}

function renderSplitModal(){
  let el = document.getElementById("split-modal-root");
  if(!splitFormState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "split-modal-root"; document.body.appendChild(el); }
  const hr = harvestRecord(splitFormState.harvestRecordId);
  if(!hr){ splitFormState = null; if(el) el.remove(); return; }
  const s = splitFormState;
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeSplitModal()">' +
      '<div class="modal-card" style="max-width:420px" role="dialog" aria-modal="true">' +
        '<div class="modal-header">' +
          '<div><h3>Split harvest line</h3><div class="modal-sub">Pallet '+hr.palletId+' \u00b7 '+hr.numberOfBoxes+' boxes total'+(s.alreadyExtracted>0 ? ' ('+s.alreadyExtracted+' already in extraction)' : '')+'</div></div>' +
          '<button class="modal-close" onclick="closeSplitModal()">'+ICONS.close+'</button>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div class="form-grid">' +
            '<div class="form-field full">' +
              '<label for="split-boxes">Boxes to move to the new split record (1\u2013'+s.maxSplittable+')</label>' +
              '<input type="number" id="split-boxes" min="1" max="'+s.maxSplittable+'" value="'+escapeAttr(s.boxesToMove)+'" oninput="onSplitInput(this.value)">' +
            '</div>' +
          '</div>' +
        '</div>' +
        '<div class="modal-footer"><div class="tb-spacer"></div><button class="tb-btn" onclick="closeSplitModal()">Cancel</button><button class="tb-btn primary" onclick="submitSplitHarvest()">Split</button></div>' +
      '</div>' +
    '</div>';
  const first = el.querySelector("#split-boxes");
  if(first) first.focus();
}

function submitSplitHarvest(){
  const s = splitFormState;
  if(!s) return;
  const hr = harvestRecord(s.harvestRecordId);
  if(!hr){ closeSplitModal(); return; }
  const n = Number(s.boxesToMove);
  if(!Number.isFinite(n) || n<=0){ showToast("Enter a number of boxes greater than 0."); return; }
  if(n > s.maxSplittable){ showToast("Can't move more than "+s.maxSplittable+" box"+(s.maxSplittable===1?"":"es")+"."); return; }

  const newRecord = {
    id: uuid(), palletId: hr.palletId, apiarySiteId: hr.apiarySiteId, harvestDate: hr.harvestDate,
    honeyType: hr.honeyType, blendHoneyType: hr.blendHoneyType, boxType: hr.boxType,
    numberOfBoxes: n, numberOfHives: hr.numberOfHives, quarantine: hr.quarantine,
    rmpIdentifier: hr.rmpIdentifier, notes: hr.notes
  };
  hr.numberOfBoxes = hr.numberOfBoxes - n;
  db.harvestRecords.push(newRecord);
  createPlaceholderExtractionAndWeight(newRecord.id, newRecord.numberOfBoxes);
  // If the original still has its own untouched placeholder, resize it to
  // match the reduced total so the two stay consistent -- it doesn't
  // represent real extraction yet, so there's nothing "extracted" to lose.
  const originalPlaceholder = db.extractionEvents.find(e=>e.harvestRecordId===hr.id && isUntouchedPlaceholderExtraction(e));
  if(originalPlaceholder) originalPlaceholder.boxesNotExtracted = hr.numberOfBoxes;
  recordChange(2); // two records touched: the original (reduced) and the new split record
  closeSplitModal();
  closeForm(); // harmless no-op if the popup form wasn't open; closes it if it was, since the underlying record just changed
  showToast("Split into a new harvest line of "+n+" box"+(n===1?"":"es")+" \u2014 original now has "+hr.numberOfBoxes+".");
  renderApp();
  renderSidebarList();
}

function onGlobalKeydown(e){
  if(e.key!=="Escape") return;
  if(openComboId){ closeCombo(); return; }
  if(managerState){ closeApiaryManager(); return; }
  if(listManagerState){ closeListManager(); return; }
  if(palletFormState){ closePalletForm(); return; }
  if(exportState){ closeExportModal(); return; }
  if(splitFormState){ closeSplitModal(); return; }
  if(formState){ closeForm(); return; }
  if(importResultState){ closeImportResults(); return; }
}


function renderFormField(col, data){
  const val = data[col.key];
  const id = "ff-"+col.key;
  let control;
  switch(col.type){
    case "text":
      control = '<input type="text" id="'+id+'" value="'+escapeAttr(val||"")+'" oninput="onFormInput(\''+col.key+'\',this.value)">';
      break;
    case "number":
      control = '<input type="number" step="'+(col.step||"1")+'" id="'+id+'" value="'+(val==null?0:val)+'" oninput="onFormInput(\''+col.key+'\',this.value,true)">';
      break;
    case "date":
      control = '<input type="date" id="'+id+'" value="'+(val||"")+'" onchange="onFormInput(\''+col.key+'\',this.value)">';
      break;
    case "select":
      control = '<select id="'+id+'" onchange="onFormInput(\''+col.key+'\',this.value)">' +
        col.options.map(o=>'<option value="'+o+'" '+(o===val?"selected":"")+'>'+o+'</option>').join("") + '</select>';
      break;
    case "bool":
      return '<div class="form-field checkbox"><input type="checkbox" id="'+id+'" '+(val?"checked":"")+' onchange="onFormInput(\'quarantine\',this.checked?1:0)"><label for="'+id+'">Quarantined on arrival</label></div>';
    case "apiarySelect":
      return '<div class="form-field"><label>'+col.label+'</label>'+renderApiaryCombo("form-apiary", val, {type:"form"})+'</div>';
    case "lookupCombo":
      return '<div class="form-field"><label>'+col.label+'</label>'+renderLookupCombo("form-"+col.key, col.listKey, val, {type:"form", fieldKey:col.key})+'</div>';
    case "harvestSelect": {
      const opts = harvestRecordsForPallet(state.selectedPalletId);
      control = '<select id="'+id+'" onchange="onFormInput(\''+col.key+'\',this.value)">' +
        opts.map(h=>'<option value="'+h.id+'" '+(h.id===val?"selected":"")+'>'+h.honeyType+" @ "+apiaryLabel(h.apiarySiteId)+" \u00b7 "+fmtDate(h.harvestDate)+'</option>').join("") + '</select>';
      break;
    }
    case "extractionSelect": {
      const opts = extractionEventsForPallet(state.selectedPalletId);
      control = '<select id="'+id+'" onchange="onFormInput(\''+col.key+'\',this.value)">' +
        opts.map(e=>'<option value="'+e.id+'" '+(e.id===val?"selected":"")+'>Tank '+e.tankNumber+" \u00b7 "+fmtDate(e.extractionDate)+" \u00b7 "+e.boxesExtracted+' boxes</option>').join("") + '</select>';
      break;
    }
    case "drumSelect": {
      // Tutin/3in1/Pollen/Other Test are tank-scoped (TANK_SCOPED_TABS),
      // not pallet-scoped -- state.selectedPalletId isn't meaningful on
      // these tabs, so the drum list has to come from the selected tank
      // instead. Using drumsForPallet here was the bug: it always looked
      // up drums by (usually unset) selectedPalletId, so the dropdown
      // showed "no drums" even when the current tank had several.
      const tankScopedForm = TANK_SCOPED_TABS.includes(formState.module);
      const opts = tankScopedForm ? drumsForTank(state.selectedTankNumber) : drumsForPallet(state.selectedPalletId);
      if(opts.length===0){
        control = '<input type="text" value="No drums recorded for this '+(tankScopedForm?"tank":"pallet")+' yet" disabled>';
        break;
      }
      control = '<select id="'+id+'" onchange="onFormInput(\''+col.key+'\',this.value)">' +
        opts.map(d=>'<option value="'+d.id+'" '+(d.id===val?"selected":"")+'>Tank '+(d.tankNumber||"\u2014")+" \u00b7 Drum "+(d.drumNumber||d.id)+'</option>').join("") + '</select>';
      break;
    }
    case "multiSelect": {
      // Value is always a JSON-stringified array in formState.data (and
      // in storage) -- see schema.sql's comment on honey_type_candidates.
      // Toggling a checkbox parses, mutates, and re-stringifies rather
      // than keeping a live JS array in form state, so this field's
      // storage shape never diverges from what's actually written to
      // SQLite.
      let selected = [];
      try { selected = JSON.parse(val || "[]"); } catch(e) { selected = []; }
      control = '<div class="multi-select-group">' +
        (col.options||[]).map(opt=>{
          const checked = selected.includes(opt);
          return '<label class="multi-select-opt"><input type="checkbox" '+(checked?"checked":"")+
            ' onchange="onMultiSelectToggle(\''+col.key+'\',\''+opt+'\',this.checked)"> '+escapeAttr(opt)+'</label>';
        }).join("") +
      '</div>';
      break;
    }
    case "readonlyText":
      control = '<input type="text" value="'+escapeAttr(val==null?"":String(val))+'" disabled>';
      break;
    case "pdfAttach": {
      // Lets a test record carry its own source PDF even when there's no
      // bulk "Import from PDF" flow for this module (3in1 has none yet --
      // Tutin and Pollen get their attachment from that flow instead).
      // Storage/View/Download/Print all reuse the exact same
      // db.labPdfAttachments table and preview modal Tutin/Pollen already
      // use, so nothing else about how PDFs are stored or viewed changes.
      const att = val ? db.labPdfAttachments.find(a=>a.id===val) : null;
      if(att){
        control = '<div class="pdf-attach-control">' +
          '<span class="pdf-attach-filename">'+escapeAttr(att.fileName)+'</span>' +
          '<button type="button" class="tb-btn" onclick="openTutinPdfPreview(\''+att.id+'\')">'+ICONS.file+'View</button>' +
          '<button type="button" class="tb-btn" onclick="downloadLabPdfAttachmentById(\''+att.id+'\')">'+ICONS.download+'Download</button>' +
          '<button type="button" class="tb-btn danger" onclick="removeFormPdfAttachment(\''+col.key+'\')">'+ICONS.trash+'Remove</button>' +
        '</div>';
      } else {
        control = '<div class="pdf-attach-control">' +
          '<input type="file" id="'+id+'-file" accept="application/pdf" style="display:none" onchange="handleFormPdfAttach(event,\''+col.key+'\')">' +
          '<button type="button" class="tb-btn" onclick="document.getElementById(\''+id+'-file\').click()">'+ICONS.upload+'Attach lab report PDF</button>' +
        '</div>';
      }
      break;
    }
    default:
      control = '<input type="text" value="'+(val==null?"":val)+'" disabled>';
  }
  const full = (col.key==="notes" || col.key==="reasonNotes" || col.key==="pdfAttachmentId") ? " full" : "";
  return '<div class="form-field'+full+'"><label for="'+id+'">'+col.label+'</label>'+control+'</div>';
}

function formPreviewHtml(){
  const data = formState.data;
  if(formState.module==="extraction"){
    const hr = harvestRecord(data.harvestRecordId);
    if(!hr) return "Select a harvest line to see boxes remaining.";
    const used = extractedSoFar(hr.id, formState.isNew?null:data.id) + Number(data.boxesExtracted||0) + Number(data.boxesNotExtracted||0);
    return "Remaining after this session: <strong>"+(hr.numberOfBoxes-used)+" of "+hr.numberOfBoxes+"</strong> boxes.";
  }
  if(formState.module==="weights"){
    const net = Number(data.fullBoxWeightKg||0) - Number(data.wetBoxWeightKg||0);
    const total = totalNetWeightForWeightRow(data);
    return "Net honey weight: <strong>"+fmt(net,1)+" kg</strong> per box \u00b7 Total net weight: <strong>"+fmt(total,1)+" kg</strong>.";
  }
  if(formState.module==="tutin"){
    if(data.tutinResult==null || data.tutinResult==="") return "Enter a Tutin result to see Pass/Fail.";
    const result = Number(data.tutinResult||0);
    const limit = Number(data.mrlTutinLimit||0);
    // Same MRL=1000 marker as computedTutinPassFail (14-grid-rendering.js)
    // -- shown live here too, so the preview while filling out the form
    // matches what actually saves, instead of only showing "PassDec31"
    // after the fact.
    if(limit===1000) return "MRL-Tutin limit of 1000 marks this drum as not needing testing (harvested before 31 Dec) \u2192 <strong>PassDec31</strong>.";
    const pass = result <= limit;
    return "Tutin result <strong>"+fmt(result,2)+" mg/kg</strong> vs MRL limit <strong>"+fmt(limit,2)+" mg/kg</strong> \u2192 <strong>"+(pass?"Pass":"Fail")+"</strong>.";
  }
  return "";
}

// Toggles one option in a multiSelect field's JSON-array-as-string value.
// Doesn't call renderModal() -- unlike the drumId/testType hooks, nothing
// else in this same form depends on which Honey Type Candidates are
// checked, so a full re-render would just be wasted work here.
// Reads a chosen PDF file straight into a new db.labPdfAttachments row and
// links it via this field's key (currently just 3in1's pdfAttachmentId --
// see the "pdfAttach" formField/column type). No text parsing happens here
// on purpose: unlike Tutin/Pollen's "Import from PDF", this doesn't try to
// extract structured results from the file, it only stores the original
// PDF and links it to the record being edited, exactly as asked. The
// attachment isn't committed to SQLite until the record itself is saved
// (mod.save -> recordChange()), same as every other in-progress form edit.
async function handleFormPdfAttach(evt, fieldKey){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  try{
    const buf = await file.arrayBuffer();
    const pdfBase64 = arrayBufferToBase64(buf);
    const attachmentId = uuid();
    db.labPdfAttachments.push({id: attachmentId, fileName: file.name, pdfBase64, reportDate: formState.data.testDate || ""});
    formState.data[fieldKey] = attachmentId;
    renderModal();
  } catch(err){
    showToast("Couldn't attach that PDF \u2014 " + err.message);
  }
}
// Detaches the PDF from this record only -- it does not delete the
// underlying labPdfAttachments row, since (as with Tutin/3in1 sharing one
// report -- see 09-rules-and-gotchas.md) another record may still point at
// the same attachment. Same ON DELETE SET NULL philosophy as the rest of
// the app, just triggered manually here instead of by a drum delete.
function removeFormPdfAttachment(fieldKey){
  formState.data[fieldKey] = null;
  renderModal();
}

function onMultiSelectToggle(key, option, checked){
  let arr = [];
  try { arr = JSON.parse(formState.data[key] || "[]"); } catch(e) { arr = []; }
  if(checked){ if(!arr.includes(option)) arr.push(option); }
  else { arr = arr.filter(o=>o!==option); }
  formState.data[key] = JSON.stringify(arr);
  // Marks this as a human decision, protecting it from the bulk
  // auto-classifier (see classifyDrumHoneyType/runHoneyTypeClassification)
  // on any future run -- scoped to honeyTypeCandidates specifically since
  // it's the only multiSelect field that classifier cares about.
  if(key==="honeyTypeCandidates"){
    formState.data.honeyTypeManualOverride = true;
    // Keep the drum's Pollen and 3in1 test tags in sync -- a drum has ONE
    // set of Honey Type Candidates conceptually, even though the data
    // model stores it once per test row. Without this, editing just one
    // test type leaves the other holding a stale/divergent tag (e.g. an
    // earlier auto-classified "Manuka" from the 3in1 test's own MGO
    // presence, while the Pollen test gets manually retagged
    // "Rewarewa"), which made the SAME drum appear under both tabs at
    // once -- confirmed as a real bug via direct testing, not previously
    // covered by testing only a single test row's tag.
    const drumId = formState.data.drumId;
    const otherTests = formState.module==="pollen" ? db.threeInOneTests : formState.module==="threeInOne" ? db.pollenTests : [];
    otherTests.filter(t=>t.drumId===drumId).forEach(t=>{
      t.honeyTypeCandidates = formState.data[key];
      t.honeyTypeManualOverride = true;
    });
  }
}

function onFormInput(key, rawValue, isNumeric){
  let value = rawValue;
  if(isNumeric) value = Number(value);
  if(formState.module==="extraction" && (key==="boxesExtracted" || key==="boxesNotExtracted")){
    // Mirror commitCellValue's grid-edit fix (design-decisions-log.md #22):
    // only reduce the other field, and only just enough, when the edit
    // wouldn't otherwise fit -- most commonly an auto-linked placeholder
    // whose entire harvest total sits untouched in Not Extracted. If the
    // edit already fits (e.g. entering two genuinely independent values on
    // a fresh row), the other field is left alone. A save-time-only
    // rejection (no live toast) is deliberate here, consistent with how
    // this form already validates other required fields at submit rather
    // than per keystroke -- see submitForm().
    const result = reallocateBoxSplit(formState.data, key, value);
    const otherKey = key==="boxesExtracted" ? "boxesNotExtracted" : "boxesExtracted";
    if(result.ok){
      formState.data[key] = result[key];
      formState.data[otherKey] = result[otherKey];
      const otherInput = document.getElementById("ff-"+otherKey);
      if(otherInput) otherInput.value = result[otherKey];
    } else {
      formState.data[key] = Number(value||0);
    }
  } else {
    formState.data[key] = value;
  }
  // Any module using the drumSelect field type (Tutin, 3in1 -- and
  // whatever's added later) gets the same Tank # auto-fill when its Drum
  // changes. Checking MODULES[...].columns for a drumSelect key rather
  // than hardcoding module names here means a future module reusing
  // drumSelect gets this wiring for free instead of silently missing it
  // (the findRow ternary bug earlier in this app's history was exactly
  // this shape of mistake).
  const usesDrumSelect = MODULES[formState.module] && MODULES[formState.module].columns.some(c=>c.key==="drumId" && c.type==="drumSelect");
  if(usesDrumSelect && key==="drumId"){
    const drum = db.drums.find(d=>d.id===value);
    formState.data.tankNumber = drum ? drum.tankNumber : "";
    renderModal();
    return;
  }
  if(formState.module==="otherTest" && key==="testType"){
    renderModal();
    return;
  }
  const preview = document.getElementById("form-preview");
  if(preview) preview.innerHTML = formPreviewHtml();
}

function renderModalBody(){
  const mod = MODULES[formState.module];
  const data = formState.data;
  // card.showWhen / col.showWhen let a module hide cards or individual
  // fields based on the form's own data -- used by Other Test's Test
  // Type picker so only the fields relevant to the chosen type show up,
  // rather than a form with every field from all 5 test types visible at
  // once. Optional on every other module (undefined showWhen = always
  // shown), so this doesn't change anything for the rest of the app.
  const cardsHtml = mod.formCards
    .map((card, idx)=>({card, idx}))
    .filter(({card}) => !card.showWhen || card.showWhen(data))
    .map(({card, idx})=>{
    const isOpen = formOpenCards.has(idx);
    const fieldsHtml = card.keys
      .map(k=>mod.columns.find(c=>c.key===k))
      .filter(Boolean)
      .filter(c => !c.showWhen || c.showWhen(data))
      .map(c=>renderFormField(c, data)).join("");
    return '<div class="card">' +
      '<div class="card-header" onclick="toggleFormCard('+idx+')">' +
        '<span class="title">'+escapeAttr(card.title)+'</span>' +
        '<span class="chevron'+(isOpen?"":" collapsed")+'">'+ICONS.chevronDown+'</span>' +
      '</div>' +
      '<div class="card-body'+(isOpen?"":" collapsed")+'"><div class="form-grid">'+fieldsHtml+'</div></div>' +
    '</div>';
  }).join("");

  let preview = "";
  if(formState.module==="extraction" || formState.module==="weights" || formState.module==="tutin"){
    preview = '<div class="form-preview" id="form-preview">'+formPreviewHtml()+'</div>';
  }
  let auditLine = "";
  if(data.createdBy){
    const when = data.createdAt ? new Date(data.createdAt).toLocaleString() : "";
    auditLine = '<div class="form-audit-note">Created by '+escapeAttr(data.createdBy)+(when?' on '+escapeAttr(when):'')+'</div>';
  }
  return cardsHtml + preview + auditLine;
}

function renderModal(){
  let el = document.getElementById("modal-root");
  if(!formState){
    if(el) el.remove();
    return;
  }
  if(!el){
    el = document.createElement("div");
    el.id = "modal-root";
    document.body.appendChild(el);
  }
  const mod = MODULES[formState.module];
  const title = formState.isNew ? mod.newLabel : ("Edit " + mod.newLabel.replace(/^Add /,""));
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeForm()">' +
      '<div class="modal-card" role="dialog" aria-modal="true">' +
        '<div class="modal-header">' +
          '<div><h3>'+title+'</h3><div class="modal-sub">Pallet '+state.selectedPalletId+' \u00b7 structured entry</div></div>' +
          '<button class="modal-close" onclick="closeForm()">'+ICONS.close+'</button>' +
        '</div>' +
        '<div class="modal-body">'+renderModalBody()+'</div>' +
        '<div class="modal-footer">' +
          (formState.module==="harvest" && !formState.isNew ? '<button class="tb-btn" onclick="requestSplitHarvest('+jsStr(formState.data.id)+')">'+ICONS.split+'Split harvest</button>' : '') +
          '<div class="tb-spacer"></div><button class="tb-btn" onclick="closeForm()">Cancel</button><button class="tb-btn primary" onclick="submitForm()">Save record</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  const firstInput = el.querySelector(".card-body:not(.collapsed) .form-field input, .card-body:not(.collapsed) .form-field select");
  if(firstInput) firstInput.focus();
}

function submitForm(){
  const mod = MODULES[formState.module];
  const data = formState.data;
  if(formState.module==="harvest" && (!data.honeyType || !data.numberOfBoxes)){
    showToast("Honey type and box count are required."); return;
  }
  if(formState.module==="extraction" && !data.tankNumber){
    showToast("Tank number is required."); return;
  }
  if(formState.module==="weights" && (!data.fullBoxWeightKg || !data.wetBoxWeightKg)){
    showToast("Full and wet weight are required."); return;
  }
  if(formState.module==="drums" && !data.tankNumber){
    showToast("Tank number is required."); return;
  }
  // Same drumSelect-membership check as onFormInput's auto-fill hook --
  // any module keyed on a Drum (Tutin, 3in1, ...) needs one chosen before
  // it can save, since drum_id is a NOT NULL FK at the schema level. This
  // used to be hardcoded to module==="tutin" only, which meant 3in1
  // silently shipped without this check -- a bad row with no drum could
  // be saved in memory and only fail at the SQL layer, where a NOT NULL
  // violation rolls back the *entire* snapshot transaction (every table),
  // not just the one bad row. Checking column config here instead means
  // adding a future drumSelect-based module can't reintroduce the same
  // gap by omission.
  const modUsesDrumSelect = MODULES[formState.module] && MODULES[formState.module].columns.some(c=>c.key==="drumId" && c.type==="drumSelect");
  if(modUsesDrumSelect && !data.drumId){
    showToast("Select a drum for this test."); return;
  }
  if(formState.module==="harvest") data.palletId = state.selectedPalletId;
  const result = mod.save(data);
  if(result === false) return; // save() already showed the reason via toast
  if(formState.module==="harvest" && formState.isNew) createPlaceholderExtractionAndWeight(data.id, data.numberOfBoxes);
  showToast("Saved via form.");
  closeForm();
  renderWorkspace();
  renderSidebarList();
  renderApp();
}
