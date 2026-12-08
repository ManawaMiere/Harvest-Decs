"use strict";

/* ============================= DRUMS BULK IMPORT ============================= */

// Imports real historical drum data (e.g. the "Drum.xlsx" master
// spreadsheet) via Tank Number + Drum Number as the natural composite
// key. Foundational among the newer imports: Tutin/3in1/Pollen/Other
// Test/Blend Batch Jars all need a real drum to attach to, so this one
// has to run first for a fresh dataset.
//
// Historical drums have no Pallet concept at all (Pallet is this app's
// own physical-grouping abstraction, not something the old spreadsheet
// tracked per drum) -- imported drums land on an auto-created
// "HISTORICAL-IMPORT" pallet rather than forcing a guess, and can be
// reassigned afterward like any other drum.
//
// "BB Batch" links to Blend Honey via batch_code. honey_type is inferred
// from Varietal-BK by keyword match against the 6 known types; a batch
// code with no confident match is NOT auto-created (a made-up honey_type
// would misrepresent it) -- that drum still imports, just without a
// batch link, and is called out in the results.

// "BB Batch" links to Blend Honey via batch_code. honey_type is inferred
// from Varietal-BK by keyword match against the 6 known types; a batch
// code with no confident match is NOT auto-created (a made-up honey_type
// would misrepresent it) -- that drum still imports, just without a
// batch link, and is called out in the results.
//
// Uses EXTERNAL_DRUMS_PALLET_ID / ensureExternalDrumsPallet (see STATE
// section) as its landing pallet -- the same placeholder used for
// manually-added drums with no harvest history, since both cases mean
// the same thing: no real pallet-based chain exists for this drum.

// Strips spaces/hyphens/punctuation before comparing, since real product
// naming is genuinely inconsistent about this ("Puatane" in Drum.xlsx's
// Varietal-BK column vs "Pu-a-Tane" in PackAnalysis.xlsx's Product_ID --
// found via the real import: 164 of 436 real jars rows silently failed
// to link to a batch before this fix, almost all of them Pu-a-Tane
// products, because "pu-a-tane 3kg" does not contain the substring
// "puatane" while its hyphens are still in place).
function normalizeForHoneyTypeMatch(s){
  return String(s||"").toLowerCase().replace(/[^a-z0-9]/g,"");
}
function inferHoneyTypeFromVarietal(varietal){
  const v = normalizeForHoneyTypeMatch(varietal);
  if(!v) return null;
  for(const type of ALL_VALID_HONEY_TYPES){
    if(v.includes(normalizeForHoneyTypeMatch(type))) return type;
  }
  return null;
}

function excelCellToText(v){
  if(v==null) return "";
  if(v instanceof Date){
    if(isNaN(v.getTime())) return ""; // real spreadsheet data can contain corrupt date cells -- treat as blank, don't throw
    // Store the canonical ISO date, not a display-formatted string. This
    // used to route through formatDeclDate (a DD-MMM-YY formatter meant
    // only for Harvest Declaration PDF text output) and store THAT as
    // the actual field value -- meaning every bulk import that reads a
    // real Excel date cell through this shared helper (Drums' own Date
    // of Drum/Harvest/Extraction columns, plus Tutin/3in1/Pollen/Other
    // Test's shared "Date of Drum" column in 18-lab-bulk-import.js, all
    // of which call this same function) was silently storing a
    // formatted display string as the record's actual date, not a real
    // ISO date -- breaking native date-input editing (they require
    // strict ISO to populate at all), and corrupting anything doing real
    // date math against these fields (e.g. Forecast MGO's elapsed-time
    // calculation). Fixed per Jim's report, 2026-08-01 -- see also the
    // one-time data-repair migration in main/db-layer.js for
    // already-corrupted historical rows this bug already wrote.
    return v.toISOString().slice(0,10);
  }
  return String(v).trim();
}
function excelCellToNumber(v){
  if(v==null || v==="") return null;
  const n = Number(v);
  return isNaN(n) ? null : n;
}

function triggerDrumsImport(){ document.getElementById("drums-import-input").click(); }

function handleDrumsImportFile(evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  const reader = new FileReader();
  reader.onload = function(e){
    try{
      const data = new Uint8Array(e.target.result);
      const workbook = XLSX.read(data, {type:"array", cellDates:true});
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet, {defval:""});
      importDrumsRows(rows);
    } catch(err){
      showToast("Import failed \u2014 couldn't read that Excel file.");
    }
  };
  reader.onerror = function(){ showToast("Import failed \u2014 couldn't read that file."); };
  reader.readAsArrayBuffer(file);
}

function importDrumsRows(rows){
  ensureExternalDrumsPallet();
  let imported = 0, skippedExisting = 0, batchesCreated = 0, unmappedHoneyType = 0;
  const errors = [];

  rows.forEach((row, idx) => {
    const rowNum = idx + 2; // spreadsheet row, header is row 1
    try {
    const tankNumber = excelCellToText(row["Tank Number"]);
    if(!tankNumber){ return; } // blank/junk row, silently skip (not an error -- these are common spacer rows in real exports)
    const drumNumber = excelCellToText(row["Drum Number"]);

    if(drumExistsExact(tankNumber, drumNumber)){
      skippedExisting++;
      return;
    }

    let blendBatchId = null;
    const bbBatchCode = excelCellToText(row["BB Batch"]);
    if(bbBatchCode && !["sold","missing","mixed"].includes(bbBatchCode.toLowerCase())){
      let batch = db.blendBatches.find(b=>b.batchCode.toLowerCase()===bbBatchCode.toLowerCase());
      if(!batch){
        const honeyType = honeyTypeFromBatchCode(bbBatchCode) || inferHoneyTypeFromVarietal(row["Varietal-BK"]) || inferHoneyTypeFromVarietal(row["Blend Honey"]);
        if(honeyType){
          batch = {id: uuid(), batchCode: bbBatchCode, honeyType, targetPollenPct: HONEY_TYPE_POLLEN_KEY[honeyType]?10:null, bestBeforeDate: null, notes: "Created via Drums import"};
          db.blendBatches.push(batch);
          batchesCreated++;
        } else {
          unmappedHoneyType++;
        }
      }
      if(batch) blendBatchId = batch.id;
    }

    const notesParts = [row["Notes"], row["Notes 2"]].map(excelCellToText).filter(Boolean);

    const drumRow = {
      id: null, palletId: EXTERNAL_DRUMS_PALLET_ID,
      tankNumber, drumOrBucket: excelCellToText(row["Drum or Bucket"]) || "Drum", drumNumber,
      boxNumber: excelCellToText(row["Box Number"]),
      dateOfDrum: parseDdMmmYyToIso(excelCellToText(row["Date of Drum"])),
      dateOfHarvest: excelCellToText(row["Date of Harvest"]),
      dateOfExtraction: excelCellToText(row["Date of Extraction"]),
      grossWeightKg: excelCellToNumber(row["GrossWeight"]),
      netWeightKg: excelCellToNumber(row["Net Weight"]),
      drumWeightKg: excelCellToNumber(row["Drum Weight"]),
      colour: excelCellToText(row["Colour"]), grade: excelCellToText(row["Grade"]),
      apiaryNumber: excelCellToText(row["Apiary Number"]), siteName: excelCellToText(row["Site"]),
      varietalBK: excelCellToText(row["Varietal-BK"]), blendHoneyType: excelCellToText(row["Blend Honey"]),
      source1: excelCellToText(row["Source 1"]), source2: excelCellToText(row["Source 2"]),
      notes: notesParts.join(" | "), blendBatchId,
    };

    // Bypasses MODULES.drums.save() deliberately: save() calls
    // recordChange() (a full wipe-and-reinsert SQL write) on every
    // invocation, which is fine for one record from a form but turns a
    // 700-row bulk import into ~700 full-database rewrites (measured:
    // 12.5s for this exact real file). Push directly, recordChange()
    // fires once after the whole loop instead.
    drumRow.id = uuid();
    db.drums.push(drumRow);
    imported++;
    } catch(err){
      errors.push({row: rowNum, message: err.message});
    }
  });

  recordChange();
  renderApp();
  openGenericImportResults("Drums import complete", [
    {label:"drum imported", count:imported},
    {label:"blend batch created", count:batchesCreated},
    {label:"already existed, skipped", count:skippedExisting},
    {label:"drum imported without a batch link (unrecognized honey type)", count:unmappedHoneyType},
  ], errors);
}
