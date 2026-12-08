"use strict";

/* ============================= EXPORT FOR THE NEWER TABS ============================= */

// The original "Export" button (openExportModal) only ever covered
// Harvest/Extraction/Weight -- everything built later in this project
// (Drums, Tutin, 3in1, Pollen, Other Test, BB Batch) had Import but no
// matching Export at all. These use the same column names as each tab's
// own Import function, so an exported file can be edited and re-imported
// cleanly -- genuinely round-trippable, not just a one-way dump.

function exportRowsAsXlsx(rows, sheetName, filename){
  if(rows.length===0){ showToast("Nothing to export."); return; }
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, filename);
}

function exportDrumsXlsx(batchFilter){
  let drums = drumsForTank(state.selectedTankNumber);
  if(batchFilter==="with") drums = drums.filter(d=>d.blendBatchId);
  else if(batchFilter==="without") drums = drums.filter(d=>!d.blendBatchId);
  // Same column mapping the Export & Reports "Drum only" scope uses
  // (drumRowsForExport) -- kept as one shared definition rather than
  // duplicating the column list here too.
  exportRowsAsXlsx(drumRowsForExport(drums), "Drums", "Drums_export_"+new Date().toISOString().slice(0,10)+".xlsx");
}

// Small popup shown by the Drums tab's own "Export (Excel)" button --
// lets a person choose whether to include batch-assigned drums before
// the file is generated, without renaming or otherwise changing that
// button. Defaults to "All drums" (the button's original one-click
// behaviour), so nothing changes for anyone who just clicks straight
// through.
let drumsExportChoiceState = null;
function triggerDrumsExportChoice(){
  drumsExportChoiceState = {batchFilter:"all"};
  renderDrumsExportChoiceModal();
}
function closeDrumsExportChoiceModal(){ drumsExportChoiceState = null; renderDrumsExportChoiceModal(); }
function setDrumsExportChoiceFilter(v){ drumsExportChoiceState.batchFilter = v; renderDrumsExportChoiceModal(); }
function confirmDrumsExportChoice(){
  const filter = drumsExportChoiceState.batchFilter;
  drumsExportChoiceState = null;
  renderDrumsExportChoiceModal();
  exportDrumsXlsx(filter);
}
function renderDrumsExportChoiceModal(){
  let el = document.getElementById("drums-export-choice-root");
  if(!drumsExportChoiceState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "drums-export-choice-root"; document.body.appendChild(el); }
  const s = drumsExportChoiceState;
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeDrumsExportChoiceModal()">' +
      '<div class="modal-card" style="max-width:440px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Export Drums (Excel)</h3><button class="modal-close" onclick="closeDrumsExportChoiceModal()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<div class="option-list">' +
            [
              ["all","All drums","Every drum currently shown, regardless of batch assignment."],
              ["with","With Batch Data","Only drums that already have a batch assigned, e.g. BB2507P."],
              ["without","Without Batch Data","Only drums not yet assigned to any batch."],
            ].map(([val,label,desc])=>
              '<label class="option-row '+(s.batchFilter===val?"selected":"")+'">' +
                '<input type="radio" name="drums-export-batch-filter" value="'+val+'" '+(s.batchFilter===val?"checked":"")+' onchange="setDrumsExportChoiceFilter(\''+val+'\')">' +
                '<span><span class="ot">'+label+'</span><br><span class="od">'+desc+'</span></span>' +
              '</label>'
            ).join("") +
          '</div>' +
        '</div>' +
        '<div class="modal-footer"><button class="tb-btn" onclick="closeDrumsExportChoiceModal()">Cancel</button><button class="tb-btn primary" onclick="confirmDrumsExportChoice()">'+ICONS.download+'Export (Excel)</button></div>' +
      '</div>' +
    '</div>';
}

function exportTutinXlsx(){
  exportRowsAsXlsx(tutinRowsForExport(tutinTestsForTank(state.selectedTankNumber)), "Tutin", "Tutin_export_"+new Date().toISOString().slice(0,10)+".xlsx");
}

function exportThreeInOneXlsx(){
  exportRowsAsXlsx(threeInOneRowsForExport(threeInOneTestsForTank(state.selectedTankNumber)), "3in1", "3in1_export_"+new Date().toISOString().slice(0,10)+".xlsx");
}

function exportOtherTestXlsx(){
  exportRowsAsXlsx(otherTestRowsForExport(otherTestsForTank(state.selectedTankNumber)), "Other Test", "OtherTest_export_"+new Date().toISOString().slice(0,10)+".xlsx");
}

function exportPollenXlsx(){
  exportRowsAsXlsx(pollenRowsForExport(pollenTestsForTank(state.selectedTankNumber)), "Pollen", "Pollen_export_"+new Date().toISOString().slice(0,10)+".xlsx");
}

function exportBBBatchXlsx(){
  const productRows = db.products.map(p=>({"Product Name": p.name, "kg per jar": p.kgPerJar, "Active": p.active?"Yes":"No"}));
  const jarsRows = db.blendBatchJars.map(j=>{
    const batch = db.blendBatches.find(b=>b.id===j.blendBatchId);
    const product = db.products.find(p=>p.id===j.productId);
    return {
      "Batch": batch?batch.batchCode:"", "Product_ID": product?product.name:"", "Jars in box": j.jarsInBox, "MGO": j.mgo,
      "NZ Labelled box": j.nzLabelledBox, "NZ Labelled jars": j.nzLabelledJars,
      "China Labelled box": j.chinaLabelledBox, "China  Labelled jars": j.chinaLabelledJars,
      "Unlabelled box": j.unlabelledBox, "Unlabelled jars": j.unlabelledJars,
    };
  });
  if(productRows.length===0 && jarsRows.length===0){ showToast("Nothing to export."); return; }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(productRows), "Products");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(jarsRows), "Jars");
  XLSX.writeFile(wb, "BBBatch_export_"+new Date().toISOString().slice(0,10)+".xlsx");
}
