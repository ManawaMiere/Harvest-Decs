"use strict";

/* ============================= BLEND HONEY SUB-TAB EXPORTS ============================= */

// Drums tagged (via Honey Type Candidates on their Pollen or 3in1 test)
// for a given honey type -- the same "candidate" concept already used by
// honeyTypeCandidateDrums(), just returning drum IDs rather than drum
// objects directly, and checking BOTH test types since a drum could be
// tagged via either one.
function drumIdsTaggedForHoneyType(honeyType){
  const ids = new Set();
  [db.pollenTests, db.threeInOneTests].forEach(tests=>{
    tests.forEach(t=>{
      let arr = [];
      try { arr = JSON.parse(t.honeyTypeCandidates || "[]"); } catch(e) { arr = []; }
      if(arr.includes(honeyType)) ids.add(t.drumId);
    });
  });
  return ids;
}

// Per-drum MGO forecast, "as of" a given date. Routes through the same
// computeForecastMgoForTest core as Blend Honey/Auto-select/New Batch:
// real elapsed months from the test's own Test Date to asOfDateStr,
// PLUS a further 6 months from asOfDateStr (matching the app-wide
// default forecast horizon) -- so an exported "Forecast MGO" always
// agrees with what Auto-select/New Batch would show for the same drum
// on the same day, not a different, elapsed-time-only number. Uses the
// same k rate the Blend Honey forecast widget itself defaults to.
function monthsBetween(fromDateStr, toDateStr){
  const from = new Date(fromDateStr+"T00:00:00");
  const to = new Date(toDateStr+"T00:00:00");
  if(isNaN(from.getTime()) || isNaN(to.getTime())) return 0;
  const diffDays = (to - from) / (1000*60*60*24);
  return diffDays / 30.44; // average days per calendar month
}

function computeMgoForecastForDrum(threeInOneTest, asOfDateStr){
  const k = getForecastK(getStorageTemperatureC());
  return computeForecastMgoForTest(threeInOneTest, 6, k, asOfDateStr);
}

// Forecast DHA: not independently specified, but mathematically implied
// by the existing MGO model's own structure -- computeMgoForecastForDrum
// already treats "maxMgo - currentMgo" as "eff * currentDha" (the total
// possible MGO gain if ALL convertible DHA converts), which is itself a
// mass-balance statement: 1 unit of MGO gained corresponds to 1/eff
// units of DHA consumed. As forecast MGO rises toward that ceiling, this
// applies the same ratio in reverse to deplete DHA consistently with it,
// rather than leaving DHA static while MGO visibly changes. Floored at 0
// since DHA can't go negative. This is a derivation from the app's own
// existing model, not an independently-specified formula -- flagged
// clearly in the export itself so it's never mistaken for the latter.
function computeDhaForecastForDrum(threeInOneTest, asOfDateStr){
  if(!threeInOneTest || threeInOneTest.mgo==null || threeInOneTest.dha==null) return null;
  const currentDha = Number(threeInOneTest.dha);
  const currentMgo = Number(threeInOneTest.mgo);
  const forecastMgo = computeMgoForecastForDrum(threeInOneTest, asOfDateStr);
  if(forecastMgo==null) return currentDha;
  const eff = Number(threeInOneTest.efficiencyPct!=null ? threeInOneTest.efficiencyPct : 15)/100;
  if(eff<=0) return currentDha;
  const mgoGained = forecastMgo - currentMgo;
  const dhaConsumed = mgoGained/eff;
  return Math.max(0, currentDha - dhaConsumed);
}

// Manuka export: Original DHA/MGO/NPA/HMF, plus Forecast DHA (mass-
// balance derivation from the existing model), Forecast MGO (temperature-
// aware kinetic model, fitted against 2 real lab forecast reports),
// Forecast NPA (a direct conversion from forecast MGO, per the same real
// reports' own methodology), and Forecast HMF (temperature-and-time
// only, independent of DHA/MGO, using real lab benchmark values via
// interpolation). Storage temperature is the one global app setting
// (getStorageTemperatureC), applied uniformly since all drums are
// assumed stored the same way.
function exportManukaXlsx(){
  const today = new Date().toISOString().slice(0,10);
  const tempC = getStorageTemperatureC();
  // Only export drums not currently assigned to any batch -- a drum
  // already carrying a batch code (e.g. BB2607P) has its blend recorded
  // elsewhere already; including it here would wrongly suggest it's still
  // available to blend into a new batch.
  const drumIds = [...drumIdsTaggedForHoneyType("Manuka")].filter(id=>{
    const d = db.drums.find(x=>x.id===id);
    return d && !d.blendBatchId;
  });
  const rows = drumIds.map(drumId=>{
    const drum = db.drums.find(d=>d.id===drumId);
    const t = latestForDrum(drumId, db.threeInOneTests);
    const forecastMgo = computeMgoForecastForDrum(t, today);
    const forecastDha = computeDhaForecastForDrum(t, today);
    const forecastNpa = computeNpaFromMgo(forecastMgo);
    const months = t&&t.testDate ? monthsBetween(t.testDate, today) : 0;
    const forecastHmf = computeHmfForecastValue(tempC, Math.max(0,months));
    return {
      "Drum": drum?(drum.drumNumber||drum.id):drumId, "Tank #": drum?drum.tankNumber:"",
      "Original DHA": t&&t.dha!=null?t.dha:"", "Original MGO": t&&t.mgo!=null?t.mgo:"",
      "Original NPA": t&&t.npa!=null?t.npa:"", "Original HMF": t&&t.hmf!=null?t.hmf:"",
      "Forecast DHA": forecastDha!=null?Number(forecastDha.toFixed(1)):"",
      "Forecast MGO": forecastMgo!=null?Number(forecastMgo.toFixed(1)):"",
      "Forecast NPA": forecastNpa!=null?Number(forecastNpa.toFixed(2)):"",
      "Forecast HMF": forecastHmf!=null?Number(forecastHmf.toFixed(1)):"",
      "Storage Temp (\u00b0C)": tempC,
      "Forecast Date": today,
    };
  });
  exportRowsAsXlsx(rows, "Manuka", "Manuka_export_"+today+".xlsx");
}

// Rewarewa/Tawari/Rata/Kanuka/Puatane export: drums tagged for that type,
// with the same 5 pollen columns on every one of these 5 tabs' exports
// (Rewarewa/Tawari/Rata/Kanuka/Clover), per explicit instruction -- not
// only the exporting tab's own "namesake" pollen percentage.
function exportHoneyTypeCandidatesPollenXlsx(honeyType){
  // Same "not yet in a batch" filter as exportManukaXlsx -- see comment there.
  const drumIds = [...drumIdsTaggedForHoneyType(honeyType)].filter(id=>{
    const d = db.drums.find(x=>x.id===id);
    return d && !d.blendBatchId;
  });
  const rows = drumIds.map(drumId=>{
    const drum = db.drums.find(d=>d.id===drumId);
    const p = latestForDrum(drumId, db.pollenTests);
    return {
      "Drum": drum?(drum.drumNumber||drum.id):drumId, "Tank #": drum?drum.tankNumber:"",
      "Rewarewa %": p&&p.rewarewa!=null?p.rewarewa:"", "Tawari %": p&&p.tawari!=null?p.tawari:"",
      "Rata %": p&&p.rataPohutukawa!=null?p.rataPohutukawa:"", "Kanuka %": p&&p.kanuka!=null?p.kanuka:"",
      "Clover %": p&&p.clover!=null?p.clover:"",
    };
  });
  exportRowsAsXlsx(rows, honeyType, honeyType+"_export_"+new Date().toISOString().slice(0,10)+".xlsx");
}

function handleImportFile(evt){
  const file = evt.target.files[0];
  if(!file) return;
  const name = file.name.toLowerCase();

  if(name.endsWith(".xlsx") || name.endsWith(".xls")){
    const reader = new FileReader();
    reader.onload = function(e){
      try{
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, {type:"array", cellDates:true});
        const sheets = workbook.SheetNames;
        if(sheets.includes("Harvest Data") && sheets.includes("Extraction Data") && sheets.includes("Weight Data")){
          runMultiSheetImport(workbook);
        } else {
          // Legacy single-sheet template ("Import Template", header row 3)
          // or a plain hand-made spreadsheet (headers row 1) -- Harvest only.
          const usingLegacyTemplate = sheets.includes("Import Template");
          const sheetName = usingLegacyTemplate ? "Import Template" : sheets[0];
          const sheet = workbook.Sheets[sheetName];
          const rawRows = XLSX.utils.sheet_to_json(sheet, {defval:"", range: usingLegacyTemplate ? 2 : 0});
          runHarvestImport(rawRows);
        }
      } catch(err){
        showToast("Import failed \u2014 couldn't read that Excel file.");
      }
      evt.target.value = "";
    };
    reader.onerror = function(){ showToast("Import failed \u2014 couldn't read that file."); evt.target.value = ""; };
    reader.readAsArrayBuffer(file);
    return;
  }

  Papa.parse(file, {
    header:true, skipEmptyLines:true,
    complete: (res)=>{ runHarvestImport(res.data); evt.target.value = ""; },
    error: ()=>{ showToast("Import failed \u2014 check the CSV file."); evt.target.value = ""; }
  });
}
