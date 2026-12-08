"use strict";

/* ============================= IMPORT / EXPORT ============================= */

function triggerImport(){ document.getElementById("import-input").click(); }

function resolveOrCreateLookupValue(listKey, rawValue){
  const raw = (rawValue||"").trim();
  if(!raw) return "";
  const cfg = LOOKUP_LISTS[listKey];
  const existing = cfg.getList().find(i=>i.name.toLowerCase()===raw.toLowerCase());
  if(existing) return existing.name;
  const newId = uuid();
  cfg.getList().push({id:newId, name:raw, active:true});
  return raw;
}

// Maps both the friendly template headers ("Pallet ID", "Harvest Date", ...)
// and the legacy internal camelCase headers (older CSVs) to one canonical
// set of keys, so either format imports identically. Shared across all
// three sheet types -- header text doesn't collide between them.
const IMPORT_HEADER_MAP = {
  "harvestrow#":"harvestRowRef", "harvest row #":"harvestRowRef",
  "linkedharvestrow#":"harvestRowRef", "linked harvest row #":"harvestRowRef",
  "extractionrow#":"extractionRowRef", "extraction row #":"extractionRowRef",
  "linkedextractionrow#":"extractionRowRef", "linked extraction row #":"extractionRowRef",
  "palletid":"palletId", "pallet id":"palletId",
  "harvestdate":"harvestDate", "harvest date":"harvestDate",
  "source":"source",
  "apiarynumber":"apiaryNumber", "apiary number":"apiaryNumber",
  "sitename":"siteName", "site name":"siteName",
  "honeytype":"honeyType", "honey type":"honeyType",
  "blendhoneytype":"blendHoneyType", "blend honey type":"blendHoneyType",
  "boxtype":"boxType", "box type":"boxType",
  "numberofboxes":"numberOfBoxes", "number of boxes":"numberOfBoxes",
  "numberofhives":"numberOfHives", "number of hives":"numberOfHives",
  "quarantine":"quarantine",
  "notes":"notes",
  "tanknumber":"tankNumber", "tank number":"tankNumber", "tank #":"tankNumber",
  "extractiondate":"extractionDate", "extraction date":"extractionDate",
  "boxesextracted":"boxesExtracted", "boxes extracted":"boxesExtracted",
  "boxesnotextracted":"boxesNotExtracted", "boxes not extracted":"boxesNotExtracted",
  "reason/notes":"reasonNotes", "reason / notes":"reasonNotes", "reasonnotes":"reasonNotes",
  "fullboxweight(kg)":"fullBoxWeightKg", "full box weight (kg)":"fullBoxWeightKg",
  "wetboxweight(kg)":"wetBoxWeightKg", "wet box weight (kg)":"wetBoxWeightKg",
};

function normalizeImportRow(rawRow){
  const out = {};
  Object.keys(rawRow).forEach(rawKey=>{
    const clean = rawKey.replace(/\*/g,"").trim().toLowerCase();
    const mapped = IMPORT_HEADER_MAP[clean];
    if(mapped) out[mapped] = rawRow[rawKey];
  });
  return out;
}

function isBlankImportRow(row){
  return Object.keys(row).length===0 || Object.values(row).every(v=>v===""||v==null);
}

// xlsx date cells arrive as JS Date objects (XLSX.read with cellDates:true)
// or, rarely, an Excel serial-day number -- CSV/typed text always arrives as
// a plain string. Normalizes any of those to a YYYY-MM-DD string.
function normalizeImportDate(value){
  if(value instanceof Date) return value.toISOString().slice(0,10);
  if(typeof value === "number"){
    const epoch = new Date(Date.UTC(1899,11,30));
    return new Date(epoch.getTime() + value*86400000).toISOString().slice(0,10);
  }
  // Already ISO, or the app's own DD-MMM-YY display format (see fmtDate/
  // parseDdMmmYyToIso in 03-helpers.js) -- a person can re-import a file
  // this app itself exported, or hand-edit a date cell to match what
  // they see on screen, and both need to parse back to real ISO here,
  // not just get stored as literal text.
  if(typeof value === "string") return parseDdMmmYyToIso(value);
  return value || new Date().toISOString().slice(0,10);
}

// Single shared per-row importer used by both the CSV and XLSX paths, so
// there is exactly one place the Harvest-import mutation logic lives.
// Returns the created record (truthy) or null if the row has no Pallet ID.
function importHarvestRow(row){
  if(!row.palletId) return null;
  if(!db.pallets.some(p=>p.palletId===row.palletId)) db.pallets.push({palletId:row.palletId,notes:""});
  let src = db.sources.find(s=>s.name===row.source) || (row.source ? (db.sources.push({id:uuid(),name:row.source}), db.sources[db.sources.length-1]) : db.sources[0]);
  let ap = db.apiarySites.find(a=>a.apiaryNumber===row.apiaryNumber && a.sourceId===src.id) ||
    (row.apiaryNumber ? (db.apiarySites.push({id:uuid(),sourceId:src.id,apiaryNumber:row.apiaryNumber,siteName:row.siteName||row.apiaryNumber,active:true}), db.apiarySites[db.apiarySites.length-1]) : db.apiarySites[0]);
  const honeyType = resolveOrCreateLookupValue("honeyTypes", row.honeyType);
  const blendHoneyType = resolveOrCreateLookupValue("blends", row.blendHoneyType);
  const record = {
    id:uuid(), palletId:row.palletId, apiarySiteId:ap.id, harvestDate: normalizeImportDate(row.harvestDate),
    honeyType, blendHoneyType, boxType: row.boxType==="3/4" ? "3/4" : "FD",
    numberOfBoxes: Number(row.numberOfBoxes)||0, numberOfHives: Number(row.numberOfHives)||0,
    quarantine: (row.quarantine==="1" || row.quarantine==="Yes" || row.quarantine===true) ? 1 : 0,
    notes: row.notes||""
  };
  db.harvestRecords.push(record);
  return record;
}

// Given an already-resolved real harvestRecordId (the Harvest sheet's row
// already having been imported), applies the same box-count guard the live
// grid uses before creating the extraction record.
function importExtractionRow(row, harvestRecordId){
  const boxesExtracted = Number(row.boxesExtracted)||0;
  const boxesNotExtracted = Number(row.boxesNotExtracted)||0;
  if(boxesExtracted + boxesNotExtracted <= 0){
    return {ok:false, message:"Boxes Extracted and Boxes Not Extracted can't both be 0 or blank."};
  }
  const check = checkBoxCount(harvestRecordId, boxesExtracted, boxesNotExtracted, null);
  if(!check.ok) return {ok:false, message:check.message};
  const record = {
    id:uuid(), harvestRecordId, tankNumber: resolveOrCreateLookupValue("tanks", row.tankNumber),
    extractionDate: normalizeImportDate(row.extractionDate),
    boxesExtracted, boxesNotExtracted, reasonNotes: row.reasonNotes||""
  };
  db.extractionEvents.push(record);
  return {ok:true, record};
}

// Given an already-resolved real extractionEventId, applies the same
// wet-exceeds-full-weight guard the live grid uses, plus the 1:1
// extraction-to-weight rule, before creating the weight record.
function importWeightRow(row, extractionEventId){
  const check = checkWetWeight(row.fullBoxWeightKg, row.wetBoxWeightKg);
  if(!check.ok) return {ok:false, message:check.message};
  if(db.boxWeights.some(w=>w.extractionEventId===extractionEventId)){
    return {ok:false, message:"This Extraction Row # already has a weight sample recorded \u2014 only one weight sample is allowed per extraction session."};
  }
  const record = {
    id:uuid(), extractionEventId,
    fullBoxWeightKg: Number(row.fullBoxWeightKg)||0, wetBoxWeightKg: Number(row.wetBoxWeightKg)||0
  };
  db.boxWeights.push(record);
  return {ok:true, record};
}

function runHarvestImport(rawRows){
  const targetTab = state.activeTab==="dashboard" ? "harvest" : state.activeTab;
  let count = 0;
  if(targetTab==="harvest"){
    rawRows.forEach(rawRow=>{
      const row = normalizeImportRow(rawRow);
      if(isBlankImportRow(row)) return;
      if(importHarvestRow(row)) count++;
    });
  }
  showToast("Imported "+count+" record"+(count===1?"":"s")+" into Harvest.");
  if(count>0) recordChange(count);
  renderApp();
}

// Full Harvest + Extraction + Weight import, linked by the Row #/Linked
// Row # convention the template uses (matches the pattern the real source
// spreadsheet already used -- see 03-database/source-data-findings.md).
// Every row is validated with a specific, human-readable reason for any
// row that couldn't be imported -- nothing is silently skipped.
function runMultiSheetImport(workbook){
  const errors = []; // {sheet, row, message}
  let harvestCount = 0, extractionCount = 0, weightCount = 0;

  const readSheet = (name)=>{
    const sheet = workbook.Sheets[name];
    if(!sheet) return [];
    return XLSX.utils.sheet_to_json(sheet, {defval:"", range:2}); // headers on row 3
  };

  const harvestRefMap = {};      // file-local Harvest Row # -> real harvestRecordId
  const seenHarvestRefs = new Set();
  readSheet("Harvest Data").forEach((raw, idx)=>{
    const sheetRow = idx + 4;
    const row = normalizeImportRow(raw);
    if(isBlankImportRow(row)) return;
    const ref = String(row.harvestRowRef==null?"":row.harvestRowRef).trim();
    const fail = (msg)=>errors.push({sheet:"Harvest Data", row:sheetRow, message:msg});
    if(!ref) return fail("Missing Harvest Row #.");
    if(seenHarvestRefs.has(ref)) return fail("Duplicate Harvest Row # "+ref+" \u2014 each row needs a unique number.");
    if(!row.palletId) return fail("Missing Pallet ID.");
    if(!row.harvestDate) return fail("Missing Harvest Date.");
    if(!row.source) return fail("Missing Source.");
    if(!row.apiaryNumber) return fail("Missing Apiary Number.");
    if(!row.honeyType) return fail("Missing Honey Type.");
    if(row.boxType!=="FD" && row.boxType!=="3/4") return fail("Box Type must be FD or 3/4 (got '"+row.boxType+"').");
    const numBoxes = Number(row.numberOfBoxes);
    if(!Number.isFinite(numBoxes) || numBoxes<=0) return fail("Number of Boxes must be a whole number greater than 0 (got '"+row.numberOfBoxes+"').");
    seenHarvestRefs.add(ref);
    const record = importHarvestRow(row);
    harvestRefMap[ref] = record.id;
    harvestCount++;
  });

  const extractionRefMap = {}; // file-local Extraction Row # -> real extractionEventId
  const seenExtractionRefs = new Set();
  readSheet("Extraction Data").forEach((raw, idx)=>{
    const sheetRow = idx + 4;
    const row = normalizeImportRow(raw);
    if(isBlankImportRow(row)) return;
    const ref = String(row.extractionRowRef==null?"":row.extractionRowRef).trim();
    const harvestRef = String(row.harvestRowRef==null?"":row.harvestRowRef).trim();
    const fail = (msg)=>errors.push({sheet:"Extraction Data", row:sheetRow, message:msg});
    if(!ref) return fail("Missing Extraction Row #.");
    if(seenExtractionRefs.has(ref)) return fail("Duplicate Extraction Row # "+ref+" \u2014 each row needs a unique number.");
    if(!harvestRef) return fail("Missing Linked Harvest Row #.");
    if(!(harvestRef in harvestRefMap)) return fail("Linked Harvest Row # "+harvestRef+" doesn't match any Harvest Row # in the Harvest Data sheet.");
    if(!row.tankNumber) return fail("Missing Tank Number.");
    if(!row.extractionDate) return fail("Missing Extraction Date.");
    seenExtractionRefs.add(ref);
    const result = importExtractionRow(row, harvestRefMap[harvestRef]);
    if(!result.ok) return fail(result.message);
    extractionRefMap[ref] = result.record.id;
    extractionCount++;
  });

  readSheet("Weight Data").forEach((raw, idx)=>{
    const sheetRow = idx + 4;
    const row = normalizeImportRow(raw);
    if(isBlankImportRow(row)) return;
    const extractionRef = String(row.extractionRowRef==null?"":row.extractionRowRef).trim();
    const fail = (msg)=>errors.push({sheet:"Weight Data", row:sheetRow, message:msg});
    if(!extractionRef) return fail("Missing Linked Extraction Row #.");
    if(!(extractionRef in extractionRefMap)) return fail("Linked Extraction Row # "+extractionRef+" doesn't match any Extraction Row # in the Extraction Data sheet.");
    const full = Number(row.fullBoxWeightKg), wet = Number(row.wetBoxWeightKg);
    if(!Number.isFinite(full) || full<=0) return fail("Full Box Weight (kg) must be greater than 0 (got '"+row.fullBoxWeightKg+"').");
    if(!Number.isFinite(wet) || wet<=0) return fail("Wet Box Weight (kg) must be greater than 0 (got '"+row.wetBoxWeightKg+"').");
    const result = importWeightRow(row, extractionRefMap[extractionRef]);
    if(!result.ok) return fail(result.message);
    weightCount++;
  });

  const totalImported = harvestCount + extractionCount + weightCount;
  if(totalImported>0) recordChange(totalImported);
  renderApp();
  openImportResults({harvestCount, extractionCount, weightCount, errors});
}
