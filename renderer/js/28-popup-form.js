"use strict";

/* ============================= POPUP FORM ============================= */

async function openForm(moduleKey, rowId){
  const mod = MODULES[moduleKey];
  const isPlaceholderId = typeof rowId==="string" && rowId.indexOf("placeholder:")===0;
  if(rowId==null || isPlaceholderId){
    if(!TANK_SCOPED_TABS.includes(moduleKey) && !state.selectedPalletId){ showToast("Select a pallet first, then add a record."); return; }
    const row = mod.newRow(state.selectedPalletId);
    if(isPlaceholderId){
      // Placeholder rows belong to one specific drum (that's the whole
      // point -- one row per untested drum), so override newRow()'s
      // "first drum on the tank" default with the drum this particular
      // placeholder was for.
      const drum = db.drums.find(d=>d.id===rowId.slice("placeholder:".length));
      if(drum){ row.drumId = drum.id; row.tankNumber = drum.tankNumber; row.palletId = drum.palletId; }
    }
    if(!(await authorizeNewRecord(moduleKey, row))) return;
    formState = {module:moduleKey, isNew:true, data:row};
  } else {
    const row = findRow(moduleKey, rowId);
    if(!row) return;
    formState = {module:moduleKey, isNew:false, data:Object.assign({}, row)};
  }
  formOpenCards = computeDefaultOpenCards(mod, formState.data, formState.isNew);
  renderModal();
}

// Which popup-form cards start open (design-decisions-log.md #26): a card
// opens by default if it contains a required field or a field that's
// `frozen:true` in the table (both signal "important enough to see
// immediately" without the user needing to know to look for it -- a
// required field could otherwise be missed entirely, sitting collapsed,
// until save fails). When editing an existing record, a card also opens if
// it already has real data in it, even if neither of the above applies --
// e.g. Notes stays open if there's already a note, so editing doesn't
// hide something the user already wrote.
function computeDefaultOpenCards(mod, data, isNew){
  const importantKeys = new Set([...(mod.formRequiredKeys||[]), ...mod.columns.filter(c=>c.frozen).map(c=>c.key)]);
  const open = new Set();
  mod.formCards.forEach((card, idx)=>{
    const hasImportantField = card.keys.some(k=>importantKeys.has(k));
    const hasExistingData = !isNew && card.keys.some(k=>{ const v = data[k]; return v!=null && v!==""; });
    if(hasImportantField || hasExistingData) open.add(idx);
  });
  return open;
}

function toggleFormCard(idx){
  if(formOpenCards.has(idx)) formOpenCards.delete(idx); else formOpenCards.add(idx);
  renderModal();
}

function closeForm(){
  formState = null;
  formOpenCards = new Set();
  renderModal();
}
