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
