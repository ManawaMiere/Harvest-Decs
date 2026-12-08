"use strict";

/* ============================= ROW ACTIONS ============================= */

// Auto-creates a linked Extraction + Weight record whenever a new Harvest
// record is created manually (popup form) or via Split Harvest --
// see 06-features/auto-linked-records.md. Deliberately NOT used by import
// (bulk CSV/Excel), which has its own explicit Extraction/Weight creation
// mechanism -- and deliberately bypasses authorizeNewRecord()/the admin
// password, since the user only explicitly chose to create a Harvest
// record, not an Extraction or Weight one.
// Left genuinely incomplete on purpose: Tank Number and Extraction Date
// blank, Full/Wet Box Weight at 0 -- there's no sensible value for any of
// these until extraction and weighing actually happen. boxesNotExtracted
// is set to the harvest line's full box count so the box-count guard's
// invariant (sum equals the harvest line's total) holds from the moment
// the placeholder exists.
function createPlaceholderExtractionAndWeight(harvestRecordId, numberOfBoxes){
  const extractionId = uuid();
  db.extractionEvents.push({
    id: extractionId, harvestRecordId, tankNumber: "", extractionDate: "",
    boxesExtracted: 0, boxesNotExtracted: Number(numberOfBoxes)||0, reasonNotes: ""
  });
  db.boxWeights.push({
    id: uuid(), extractionEventId: extractionId, fullBoxWeightKg: 0, wetBoxWeightKg: 0
  });
}

function deleteRow(moduleKey, id){
  if(!confirm("Delete this record? This cannot be undone.")) return;
  MODULES[moduleKey].remove(id);
  showToast("Record deleted.");
  renderWorkspace();
  renderSidebarList();
  renderApp();
}
