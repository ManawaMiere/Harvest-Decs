"use strict";

/* ============================= HARVEST DECLARATION ============================= */

// Exports an MPI Harvest Declaration .docx, filled from real Harvest data,
// using an actual uploaded declaration as the fill-in template (see
// main/harvest-declaration.js and main/templates/harvest-declaration-
// template.docx) -- not a recreation of the layout, the literal official
// document, since this gets submitted to MPI for bee product export and
// getting the layout wrong has real regulatory consequences. Not
// pallet-scoped (like Blend Honey): a declaration period can span
// harvests across many pallets.

const HARVEST_DECL_SETTINGS_KEYS = [
  "beekeeperName","beekeeperAddress","beekeeperListingId","beekeeperIdCode",
  "operatorName","operatorAddress","operatorRmpId",
];

function harvestDeclSetting(key){
  return db.allMeta["harvestDecl."+key] || "";
}
function saveHarvestDeclSetting(key, value){
  db.allMeta["harvestDecl."+key] = value;
  const result = window.electronAPI.setMeta("harvestDecl."+key, value);
  if(!result.ok) showToast("Save failed — " + result.error);
}

// Declaration period + Declarations (a-e) auto-save -- added 2026-12-09,
// per Jim's explicit "I want something that stores all info every time I
// use it" request. Before this, the From/To dates and the five Yes/No
// declarations + explanations lived only in harvestDeclState, a plain
// in-memory object (see its own comment, 08-forecast-models.js) that
// reset back to hardcoded defaults on every reload/restart -- unlike the
// Beekeeper/Operator settings just above, which were already real saved
// data. This uses the exact same app_meta key/value mechanism, just
// written immediately on every change (not only "remembered after a
// successful export", how the Packing Spec modal behaves) -- Jim asked
// for every use to be stored, not only completed exports.
//
// Harvest records (s.rows) are deliberately NOT persisted -- they're a
// derived query result, re-run instantly from the stored From/To dates
// via the existing "Load harvest records" button, not something typed;
// persisting them would just be a stale cache of the real Harvest data.
const HARVEST_DECL_STATE_PERSISTED_KEYS = [
  "fromDate","toDate",
  "declA","declAExplanation","declB","declBExplanation","declC","declCExplanation","declD","declE",
  "harvestDeclarationNumber",
];
function harvestDeclStateMetaKey(key){ return "harvestDeclState."+key; }
function saveHarvestDeclStateField(key, value){
  if(!HARVEST_DECL_STATE_PERSISTED_KEYS.includes(key)) return;
  const metaKey = harvestDeclStateMetaKey(key);
  db.allMeta[metaKey] = value;
  const result = window.electronAPI.setMeta(metaKey, value);
  if(!result.ok) showToast("Save failed — " + result.error);
}
// Called once at app boot, after db.allMeta is actually populated from the
// real database (see index.html's own boot sequence) -- harvestDeclState's
// literal defaults (08-forecast-models.js) run before that load finishes,
// so this overwrites them with whatever was really saved last time, same
// "merge real saved values over hardcoded fallbacks" pattern the Packing
// Spec modal already uses (openPackingSpecExport, 09-bb-batch.js).
function loadHarvestDeclStateFromMeta(){
  HARVEST_DECL_STATE_PERSISTED_KEYS.forEach(key=>{
    const metaKey = harvestDeclStateMetaKey(key);
    const raw = db.allMeta[metaKey];
    if(raw!=null && raw!=="") harvestDeclState[key] = raw;
  });
}
