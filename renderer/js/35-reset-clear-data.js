"use strict";

/* ============================= RESET / CLEAR ALL DATA ============================= */

// The single most destructive action in the app -- wipes every table back to
// a blank slate. Two-step guard: a plain confirm() naming exactly how much
// will be lost, then the same admin password used for pallet rename/cascade
// delete. There is no undo once the password step passes.
async function requestResetAllData(){
  const totalRecords = db.pallets.length + db.harvestRecords.length + db.extractionEvents.length + db.boxWeights.length;
  if(!confirm(
    "This will permanently wipe ALL data in this session \u2014 "+db.pallets.length+" pallets, "+
    db.harvestRecords.length+" harvest lines, "+db.extractionEvents.length+" extraction sessions, and "+
    db.boxWeights.length+" box weights ("+totalRecords+" records total), plus every apiary, honey type, "+
    "blend, tank, and RMP ID. This cannot be undone. Continue?"
  )) return;
  if(!(await confirmAdminPassword("Resetting all data to a blank slate"))) return;
  performResetAllData();
}

function performResetAllData(){
  db.sources = [];
  db.apiarySites = [];
  db.honeyTypes = [];
  db.blends = [];
  db.tanks = [];
  db.rmpIds = [];
  db.pallets = [];
  db.harvestRecords = [];
  db.extractionEvents = [];
  db.boxWeights = [];
  // The following 9 tables were added across this session's later work
  // and were missing from Reset entirely -- not just "left with stale
  // data" but actively BREAKING Reset for everything else too: a drum
  // left behind still pointed at a pallet Reset had just wiped, so
  // saveSnapshot's FK constraint failed and the ENTIRE transaction
  // silently rolled back, meaning nothing was actually persisted -- not
  // even the tables Reset did clear in memory. Confirmed via a real test:
  // saveSnapshot threw "FOREIGN KEY constraint failed" and the database
  // came back completely unchanged after "successful" reset + reload.
  db.drums = [];
  db.tutinTests = [];
  db.threeInOneTests = [];
  db.pollenTests = [];
  db.otherTests = [];
  db.blendBatches = [];
  db.products = [];
  db.blendBatchJars = [];
  db.tankDocumentAttachments = [];

  // Close/clear any UI state that might reference now-deleted data
  formState = null;
  expandedRowIds = new Set();
  managerState = null;
  listManagerState = null;
  palletFormState = null;
  changePasswordState = null;
  exportState = null;
  comboContext = {};
  openComboId = null;
  bbBatchState = { selectedId: null, search: "" };
  harvestDeclState.rows = null;
  packingSpecState = null;
  productManagerState = null;

  state.selectedPalletId = null;
  state.activeTab = "dashboard";
  state.sidebarSearch = "";
  state.sidebarStatusFilter = "all";
  state.gridSearch = "";
  state.selectedTankNumber = null;
  state.tankSidebarSearch = "";
  state.tankSidebarUnassignedOnly = false;
  state.blendHoneyShowAllUnassigned = false;
  state.blendHoneySelectedBatchId = null;
  state.blendHoneyBatchSearch = "";
  state.blendHoneyView = "types";
  state.drumLookupTankNumber = null;
  state.drumLookupSearch = "";

  // This wipe IS the new baseline -- the pill should read "no changes" against
  // the fresh blank slate, not carry over a stale count from data that no
  // longer exists.
  unsavedChangeCount = 0;
  if(IS_ELECTRON) persistSnapshot(); // the empty state must be saved too, or a reload would bring back the old data

  showToast("All data cleared. Starting from a blank slate.");
  renderApp();
}
