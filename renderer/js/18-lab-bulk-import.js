"use strict";

/* ============================= TUTIN / 3IN1 / OTHER TEST / POLLEN BULK IMPORT ============================= */

// All four share the same shape: match each row to an already-imported
// drum via Tank Number + Drum Number (findDrumByTankAndNumber -- the
// fuzzy "only one drum on this tank" fallback is CORRECT here, unlike
// the Drums import's own strict dedup, since these lab-result rows often
// don't give a Drum Number at all), skip a row with no real data to
// import, skip a drum that already has this kind of test (dedup, so
// re-running an import is safe), then push directly to the array and
// recordChange() ONCE at the end -- not per row, see importDrumsRows'
// own comment on why (12.5s vs 0.1s for a 700-row file, measured).

function triggerTutinImport(){ document.getElementById("tutin-import-input").click(); }
function handleTutinImportFile(evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  const reader = new FileReader();
  reader.onload = function(e){
    try{
      const workbook = XLSX.read(new Uint8Array(e.target.result), {type:"array", cellDates:true});
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {defval:""});
      importTutinRows(rows);
    } catch(err){ showToast("Import failed \u2014 couldn't read that Excel file."); }
  };
  reader.onerror = function(){ showToast("Import failed \u2014 couldn't read that file."); };
  reader.readAsArrayBuffer(file);
}
function importTutinRows(rows){
  let imported=0, skippedNoDrum=0, skippedNoData=0, skippedExisting=0;
  const errors=[];
  rows.forEach((row,idx)=>{
    const rowNum = idx+2;
    try{
      const tankNumber = excelCellToText(row["Tank Number"]);
      if(!tankNumber) return;
      const drum = findDrumByTankAndNumber(tankNumber, excelCellToText(row["Drum Number"]));
      if(!drum){ skippedNoDrum++; return; }
      const tutinResult = excelCellToNumber(row["Tutin Result"]);
      if(tutinResult==null){ skippedNoData++; return; }
      if(db.tutinTests.some(t=>t.drumId===drum.id)){ skippedExisting++; return; }
      const mrlTutinLimit = excelCellToNumber(row["MRL-Tutin -limit"]);
      db.tutinTests.push({
        id: uuid(), palletId: drum.palletId, drumId: drum.id, tankNumber: drum.tankNumber,
        testDate: parseDdMmmYyToIso(excelCellToText(row["Date of Drum"])) || "",
        tutinResult, mrlTutinLimit: mrlTutinLimit!=null?mrlTutinLimit:0.7,
        notes: "", pdfAttachmentId: null,
      });
      imported++;
    } catch(err){ errors.push({row:rowNum, message: err.message}); }
  });
  recordChange();
  renderApp();
  openGenericImportResults("Tutin import complete", [
    {label:"Tutin test imported", count:imported},
    {label:"skipped, no matching drum found", count:skippedNoDrum},
    {label:"skipped, no Tutin Result in that row", count:skippedNoData},
    {label:"already had a Tutin test, skipped", count:skippedExisting},
  ], errors);
}

function triggerThreeInOneImport(){ document.getElementById("threeinone-import-input").click(); }
function handleThreeInOneImportFile(evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  const reader = new FileReader();
  reader.onload = function(e){
    try{
      const workbook = XLSX.read(new Uint8Array(e.target.result), {type:"array", cellDates:true});
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {defval:""});
      importThreeInOneRows(rows);
    } catch(err){ showToast("Import failed \u2014 couldn't read that Excel file."); }
  };
  reader.onerror = function(){ showToast("Import failed \u2014 couldn't read that file."); };
  reader.readAsArrayBuffer(file);
}
function importThreeInOneRows(rows){
  let imported=0, skippedNoDrum=0, skippedNoData=0, skippedExisting=0;
  const errors=[];
  rows.forEach((row,idx)=>{
    const rowNum = idx+2;
    try{
      const tankNumber = excelCellToText(row["Tank Number"]);
      if(!tankNumber) return;
      const drum = findDrumByTankAndNumber(tankNumber, excelCellToText(row["Drum Number"]));
      if(!drum){ skippedNoDrum++; return; }
      const dha = excelCellToNumber(row["Latest DHA"]);
      const mgo = excelCellToNumber(row["Latest MGO"]);
      const hmf = excelCellToNumber(row["Latest HMF"]);
      const npa = excelCellToNumber(row["Latest NPA"]);
      if(dha==null && mgo==null && hmf==null && npa==null){ skippedNoData++; return; }
      if(db.threeInOneTests.some(t=>t.drumId===drum.id)){ skippedExisting++; return; }
      db.threeInOneTests.push({
        id: uuid(), palletId: drum.palletId, drumId: drum.id, tankNumber: drum.tankNumber,
        testDate: parseDdMmmYyToIso(excelCellToText(row["Date of Drum"])) || "",
        dha, mgo, hmf, npa, dhaMgoRatio: (dha!=null && mgo) ? Number((dha/mgo).toFixed(2)) : null,
        efficiencyPct: 15, honeyTypeCandidates: initialHoneyTypeCandidatesForDrum(drum), notes: "", pdfAttachmentId: null,
      });
      imported++;
    } catch(err){ errors.push({row:rowNum, message: err.message}); }
  });
  recordChange();
  renderApp();
  openGenericImportResults("3in1 import complete", [
    {label:"3in1 test imported", count:imported},
    {label:"skipped, no matching drum found", count:skippedNoDrum},
    {label:"skipped, no DHA/MGO/HMF/NPA in that row", count:skippedNoData},
    {label:"already had a 3in1 test, skipped", count:skippedExisting},
  ], errors);
}

function triggerOtherTestImport(){ document.getElementById("othertest-import-input").click(); }
function handleOtherTestImportFile(evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  const reader = new FileReader();
  reader.onload = function(e){
    try{
      const workbook = XLSX.read(new Uint8Array(e.target.result), {type:"array", cellDates:true});
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {defval:""});
      importOtherTestRows(rows);
    } catch(err){ showToast("Import failed \u2014 couldn't read that Excel file."); }
  };
  reader.onerror = function(){ showToast("Import failed \u2014 couldn't read that file."); };
  reader.readAsArrayBuffer(file);
}
function importOtherTestRows(rows){
  // Only MPI Manuka Attributes are present in the historical master
  // spreadsheet -- the other 4 Other Test types (Microbiology, C4
  // Sugars, Glyphosate, MPI Manuka Classification) have no columns here
  // at all, so this import is deliberately scoped to just this one type.
  let imported=0, skippedNoDrum=0, skippedNoData=0, skippedExisting=0;
  const errors=[];
  rows.forEach((row,idx)=>{
    const rowNum = idx+2;
    try{
      const tankNumber = excelCellToText(row["Tank Number"]);
      if(!tankNumber) return;
      const drum = findDrumByTankAndNumber(tankNumber, excelCellToText(row["Drum Number"]));
      if(!drum){ skippedNoDrum++; return; }
      const mpi4hpla = excelCellToNumber(row["4-HPLA"]);
      const mpi2mba = excelCellToNumber(row["2-MBA"]);
      const mpi2map = excelCellToNumber(row["2-MAP"]);
      const mpi3pla = excelCellToNumber(row["3-PLA"]);
      if(mpi4hpla==null && mpi2mba==null && mpi2map==null && mpi3pla==null){ skippedNoData++; return; }
      if(db.otherTests.some(t=>t.drumId===drum.id && t.testType==="MPI Manuka Attributes")){ skippedExisting++; return; }
      db.otherTests.push({
        id: uuid(), palletId: drum.palletId, drumId: drum.id, tankNumber: drum.tankNumber,
        testDate: parseDdMmmYyToIso(excelCellToText(row["Date of Drum"])) || "", testType: "MPI Manuka Attributes",
        aerobicPlateCount: null, c4WholeHoney: null, c4ProteinExtract: null, c4Difference: null, c4Percent: null,
        glyphosatePanel: null, glyphosate: null, glufosinate: null, ampa: null,
        mpi3pla, mpi2map, mpi2mba, mpi4hpla, mpiClassification: "", mpiDnaCq: null,
        notes: "", pdfAttachmentId: null,
      });
      imported++;
    } catch(err){ errors.push({row:rowNum, message: err.message}); }
  });
  recordChange();
  renderApp();
  openGenericImportResults("Other Test import complete", [
    {label:"MPI Manuka Attributes test imported", count:imported},
    {label:"skipped, no matching drum found", count:skippedNoDrum},
    {label:"skipped, no MPI data in that row", count:skippedNoData},
    {label:"already had an MPI Manuka Attributes test, skipped", count:skippedExisting},
  ], errors);
}

function triggerPollenImport(){ document.getElementById("pollen-import-input").click(); }
function handlePollenImportFile(evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  const reader = new FileReader();
  reader.onload = function(e){
    try{
      const workbook = XLSX.read(new Uint8Array(e.target.result), {type:"array", cellDates:true});
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {defval:""});
      importPollenRows(rows);
    } catch(err){ showToast("Import failed \u2014 couldn't read that Excel file."); }
  };
  reader.onerror = function(){ showToast("Import failed \u2014 couldn't read that file."); };
  reader.readAsArrayBuffer(file);
}
// Maps the historical spreadsheet's own numeric pollen columns straight
// to pollen_tests -- see schema.sql's comment on the 11 columns added
// this session for why Manuka/Kanuka are tracked separately here (matches
// the real historical vocabulary rather than the modern lab-report-driven
// manuka_kanuka combined column).
function importPollenRows(rows){
  const POLLEN_COLUMN_MAP = {
    clover:"Clover", rewarewa:"Rewarewa", tawari:"Tawari", willow:"Willow",
    manuka:"Manuka", kanuka:"Kanuka", rataPohutukawa:"Rata/Pohutukawa",
    tawheroKamahi:"Tawhero/Kamahi", quintinia:"Quintinia", hinau:"Hinau",
    pennyRoyal:"PennyRoyal", apaiacae:"Apaiacae", lotus:"Lotus", rubus:"Rubus",
    mahoeMelicytus:"Mahoe Melicytus", fiveFinger:"Five Finger", gorse:"Gorse",
    wattle:"Wattle", dandelion:"Dandelion", pigeonwood:"Pigeonwood",
    pittosporum:"Pittosporum", ranunculus:"Ranunculus",
    unidentifiedPct:"Unidentified", nonNectarPct:"Non-Nectar Bearing Pollen",
  };
  let imported=0, skippedNoDrum=0, skippedNoData=0, skippedExisting=0;
  const errors=[];
  rows.forEach((row,idx)=>{
    const rowNum = idx+2;
    try{
      const tankNumber = excelCellToText(row["Tank Number"]);
      if(!tankNumber) return;
      const drum = findDrumByTankAndNumber(tankNumber, excelCellToText(row["Drum Number"]));
      if(!drum){ skippedNoDrum++; return; }
      const pollenValues = {};
      let anyData = false;
      Object.keys(POLLEN_COLUMN_MAP).forEach(jsKey=>{
        const v = excelCellToNumber(row[POLLEN_COLUMN_MAP[jsKey]]);
        pollenValues[jsKey] = v;
        if(v!=null) anyData = true;
      });
      if(!anyData){ skippedNoData++; return; }
      if(db.pollenTests.some(t=>t.drumId===drum.id)){ skippedExisting++; return; }
      db.pollenTests.push(Object.assign({
        id: uuid(), palletId: drum.palletId, drumId: drum.id, tankNumber: drum.tankNumber,
        testDate: parseDdMmmYyToIso(excelCellToText(row["Date of Drum"])) || "",
        kamahi:null, trefoil:null, heath:null, cabbageCrops:null, carrotFennel:null,
        daisyThistle:null, flax:null, karaka:null, manukaKanuka:null, matagouri:null,
        mintThymeLavender:null, southernBeech:null, tawheowheo:null, vipersBugloss:null,
        totalPollenCounted:null, pollenConcentration:null, honeyTypeCandidates:initialHoneyTypeCandidatesForDrum(drum),
        notes: "", pdfAttachmentId: null,
      }, pollenValues));
      imported++;
    } catch(err){ errors.push({row:rowNum, message: err.message}); }
  });
  recordChange();
  renderApp();
  openGenericImportResults("Pollen import complete", [
    {label:"Pollen test imported", count:imported},
    {label:"skipped, no matching drum found", count:skippedNoDrum},
    {label:"skipped, no pollen data in that row", count:skippedNoData},
    {label:"already had a Pollen test, skipped", count:skippedExisting},
  ], errors);
}
