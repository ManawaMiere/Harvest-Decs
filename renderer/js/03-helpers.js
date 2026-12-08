"use strict";

/* ============================= HELPERS ============================= */

// Shared display format for every date shown as read-only text anywhere
// in the app (grids, popups, exports, reports, filters) -- "27-Apr-26".
// Takes the canonical ISO date the app actually stores (YYYY-MM-DD) and
// returns the display string; never the reverse. Deliberately NOT used
// on native <input type="date"> elements -- those need a real ISO value
// to function as an actual date picker at all (a browser can't parse
// "27-Apr-26" back into one), so form date INPUTS keep using raw ISO;
// only read-only display text uses this. Tolerant of already-broken
// input (returns it unchanged rather than throwing) since real historical
// data can still contain a stray non-ISO value even after the
// 2026-08-01 data repair (see repairDdMmmYyDates in main/db-layer.js) --
// a handful of hand-typed source dates were ambiguous enough that they
// were deliberately left for manual correction rather than guessed at.
const FMT_DATE_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function fmtDate(isoDate){
  if(!isoDate) return "";
  const m = String(isoDate).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(!m) return String(isoDate); // not a real ISO date -- show as-is rather than mangling or hiding it
  const [, yyyy, mm, dd] = m;
  const mi = Number(mm) - 1;
  if(mi < 0 || mi > 11) return String(isoDate);
  return dd + "-" + FMT_DATE_MONTHS[mi] + "-" + yyyy.slice(-2);
}
// Same, but returns the em-dash placeholder for a missing date instead of
// an empty string -- matches every other "no value" convention already
// used throughout the grid/detail rendering (cellContent, etc.).
function fmtDateOrDash(isoDate){
  return isoDate ? fmtDate(isoDate) : "\u2014";
}
// Reverse of fmtDate: if a string looks like this app's own DD-MMM-YY
// display format, parse it back to real ISO; otherwise return it
// unchanged. Used anywhere a date value might legitimately come back in
// through the app's own display format -- a re-imported file this app
// itself exported, or a hand-typed match to what's shown on screen --
// so that round-tripping display format back through an import doesn't
// silently store formatted text as the actual date (the same class of
// bug fixed in excelCellToText/repairDdMmmYyDates, main/db-layer.js).
const PARSE_DDMMMYY_MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
function parseDdMmmYyToIso(value){
  if(typeof value !== "string") return value;
  const m = value.trim().match(/^(\d{1,2})-([A-Za-z]{3})-(\d{2})$/);
  if(!m) return value;
  const mi = PARSE_DDMMMYY_MONTHS.indexOf(m[2].toLowerCase());
  if(mi === -1) return value;
  const yyyy = Number(m[3]) <= 69 ? "20"+m[3] : "19"+m[3];
  return yyyy + "-" + String(mi+1).padStart(2,"0") + "-" + m[1].padStart(2,"0");
}

function apiary(id){ return db.apiarySites.find(a=>a.id===id); }
function source(id){ return db.sources.find(s=>s.id===id); }
function apiaryLabel(apiarySiteId){
  const a = apiary(apiarySiteId); if(!a) return "\u2014";
  const s = source(a.sourceId);
  return a.siteName + " (" + a.apiaryNumber + ") \u00b7 " + (s?s.name:"\u2014") + (a.active===false?" \u2014 inactive":"");
}
function harvestRecord(id){ return db.harvestRecords.find(h=>h.id===id); }
function extractionEvent(id){ return db.extractionEvents.find(e=>e.id===id); }
function totalNetWeightForWeightRow(row){
  const net = Number(row.fullBoxWeightKg||0) - Number(row.wetBoxWeightKg||0);
  const ee = extractionEvent(row.extractionEventId);
  const boxesExtracted = ee ? Number(ee.boxesExtracted||0) : 0;
  return net * boxesExtracted;
}
function apiaryUsageCount(apiarySiteId){ return db.harvestRecords.filter(h=>h.apiarySiteId===apiarySiteId).length; }
function sameText(a,b){ return (a||"").trim().toLowerCase() === (b||"").trim().toLowerCase(); }

const LOOKUP_LISTS = {
  honeyTypes: {
    label:"Honey types", singular:"Honey type", singularLower:"honey type", allowEmpty:false, manageLabel:"honey types",
    getList:()=>db.honeyTypes,
    usageCount:(name)=> db.harvestRecords.filter(h=>sameText(h.honeyType, name)).length,
  },
  blends: {
    label:"Blends", singular:"Blend", singularLower:"blend", allowEmpty:true, manageLabel:"blends",
    getList:()=>db.blends,
    usageCount:(name)=> db.harvestRecords.filter(h=>h.blendHoneyType && sameText(h.blendHoneyType, name)).length,
  },
  tanks: {
    label:"Tank numbers", singular:"Tank #", singularLower:"tank #", allowEmpty:false, manageLabel:"tank numbers",
    getList:()=>db.tanks,
    usageCount:(name)=> db.extractionEvents.filter(e=>sameText(e.tankNumber, name)).length,
  },
  rmpIds: {
    label:"RMP IDs", singular:"RMP ID", singularLower:"RMP ID", allowEmpty:false, manageLabel:"RMP IDs",
    getList:()=>db.rmpIds,
    usageCount:(name)=> db.harvestRecords.filter(h=>sameText(h.rmpIdentifier, name)).length,
  },
};

function harvestRecordsForPallet(palletId){
  return db.harvestRecords.filter(h=>h.palletId===palletId);
}
function extractionEventsForPallet(palletId){
  const hrIds = harvestRecordsForPallet(palletId).map(h=>h.id);
  return db.extractionEvents.filter(e=>hrIds.includes(e.harvestRecordId));
}
function boxWeightsForPallet(palletId){
  const eeIds = extractionEventsForPallet(palletId).map(e=>e.id);
  return db.boxWeights.filter(w=>eeIds.includes(w.extractionEventId));
}
function drumsForPallet(palletId){
  return db.drums.filter(d=>d.palletId===palletId);
}
// Tank-scoped equivalents (Drums/Tutin/3in1/Pollen/Other Test navigate by
// Tank Number, not Pallet -- see TANK_SCOPED_TABS). null tankNumber means
// "All tanks", matching the sidebar's "All tanks" pseudo-entry.
function drumsForTank(tankNumber){
  return tankNumber==null ? db.drums.slice() : db.drums.filter(d=>d.tankNumber===tankNumber);
}
// Distinct Tank # values across every drum in the system, sorted naturally
// (so "HB2505" sorts before "HB2510", not lexicographically). Used by the
// Tutin/3in1/Pollen PDF-import review dropdowns, which pick a *tank*
// (applying the imported result to every drum on it) rather than a single
// drum -- see openTutinImportReview and friends.
function allDistinctTankNumbers(){
  const seen = new Set();
  const list = [];
  db.drums.forEach(d=>{
    if(d.tankNumber && !seen.has(d.tankNumber)){ seen.add(d.tankNumber); list.push(d.tankNumber); }
  });
  return list.sort((a,b)=>a.localeCompare(b, undefined, {numeric:true}));
}
function tutinTestsForTank(tankNumber){
  if(tankNumber==null) return db.tutinTests.slice();
  const drumIds = new Set(drumsForTank(tankNumber).map(d=>d.id));
  return db.tutinTests.filter(t=>drumIds.has(t.drumId));
}
function threeInOneTestsForTank(tankNumber){
  if(tankNumber==null) return db.threeInOneTests.slice();
  const drumIds = new Set(drumsForTank(tankNumber).map(d=>d.id));
  return db.threeInOneTests.filter(t=>drumIds.has(t.drumId));
}
function pollenTestsForTank(tankNumber){
  if(tankNumber==null) return db.pollenTests.slice();
  const drumIds = new Set(drumsForTank(tankNumber).map(d=>d.id));
  return db.pollenTests.filter(t=>drumIds.has(t.drumId));
}
function otherTestsForTank(tankNumber){
  if(tankNumber==null) return db.otherTests.slice();
  const drumIds = new Set(drumsForTank(tankNumber).map(d=>d.id));
  return db.otherTests.filter(t=>drumIds.has(t.drumId));
}
// Default drum for a new Tutin/3in1/Pollen/Other Test record: the first
// drum on the currently-selected tank, or the first drum overall if
// browsing "All tanks". Used by all four tank-scoped test tabs' newRow.
function firstDrumForCurrentTankScope(){
  const drums = drumsForTank(state.selectedTankNumber);
  return drums.length ? drums[0] : null;
}
// Grid-only helper for the tank-scoped test tabs (Tutin/3in1/Pollen): adds
// a placeholder row for every drum on the current tank scope that doesn't
// already have a real test row, so Tank #/Drum/Date show up immediately
// (e.g. D1-D5) ready to fill in by hand or via PDF/Excel import, instead
// of an empty grid you build up one "New test" click at a time.
//
// Placeholders use a synthetic id ("placeholder:<drumId>") and carry only
// drumId/tankNumber/palletId -- every other column is left undefined,
// which cellContent() already renders sensibly ("\u2014" or "0"). Opening
// one via openForm() behaves like "New" but pre-fills that specific drum;
// saving creates the real row the normal way, and the placeholder simply
// stops being generated on the next render since the drum is now tested.
//
// Deliberately only used by each module's getRows() (i.e. the grid) --
// exports and other reads call the *TestsForTank functions directly, so
// an exported file never contains a placeholder that was never actually
// tested.
function withDrumPlaceholders(tankNumber, realRows){
  const drums = drumsForTank(tankNumber);
  const testedDrumIds = new Set(realRows.map(r=>r.drumId));
  const placeholders = drums.filter(d=>!testedDrumIds.has(d.id)).map(d=>({
    id: "placeholder:"+d.id,
    isPlaceholder: true,
    drumId: d.id,
    palletId: d.palletId,
    tankNumber: d.tankNumber,
  }));
  return placeholders.concat(realRows);
}
function tutinTestsForDrum(drumId){
  return db.tutinTests.filter(t=>t.drumId===drumId);
}
function pollenTestsForDrum(drumId){
  return db.pollenTests.filter(t=>t.drumId===drumId);
}
function threeInOneTestsForDrum(drumId){
  return db.threeInOneTests.filter(t=>t.drumId===drumId);
}
