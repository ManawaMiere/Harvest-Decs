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
  const eff = Number(threeInOneTest.efficiencyPct!=null ? threeInOneTest.efficiencyPct : effFromRatio(threeInOneTest.dha, threeInOneTest.mgo))/100;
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
    const forecastHmf = computeHmfForecastValue(tempC, Math.max(0,months), t&&t.hmf);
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

/* ---- Blend Batch Excel export (single batch, or every batch at once) ---- */
// Per explicit request: "export to excel for all batches or just one
// batch". This is a genuinely separate feature from the two exports
// above (which cover UNASSIGNED CANDIDATE drums for a honey type, not
// committed batches) and from exportBlendBatchCsv (06-manual-assignment-
// preview.js, CSV-only, one batch at a time). Reuses that function's own
// aggregate/forecast math line-for-line so the numbers in this Excel
// export always agree with the CSV export and with the batch card's own
// metric boxes/drum table for the exact same batch -- including the
// "beyond validated range" flag added earlier this session, carried here
// as a plain-text note column (Excel has no equivalent of the on-screen
// warning icon's tooltip).
function blendBatchForecastNote(d, t, mgoAsOf, fp){
  if(!t || !t.testDate) return "";
  const elapsedToAsOf = Math.max(0, monthsBetween(t.testDate, mgoAsOf));
  const elapsedToForecast = Math.max(0, monthsBetween(t.testDate, new Date().toISOString().slice(0,10))) + Number(fp.months||0);
  const beyondCurrent = isBeyondValidatedForecastRange(elapsedToAsOf);
  const beyondForecast = isBeyondValidatedForecastRange(elapsedToForecast);
  if(beyondCurrent && beyondForecast) return "Current & Forecast beyond validated range (>"+FORECAST_VALIDATED_MONTHS+"mo)";
  if(beyondCurrent) return "Current beyond validated range (>"+FORECAST_VALIDATED_MONTHS+"mo)";
  if(beyondForecast) return "Forecast beyond validated range (>"+FORECAST_VALIDATED_MONTHS+"mo)";
  return "";
}

// Builds the three row-sets (batch summary row, per-drum rows, per-jar
// rows) for one batch -- shared by both the single-batch and the
// all-batches export below so there's exactly one place that defines
// what a batch's Excel export contains.
function blendBatchExportData(batch){
  const agg = computeBlendBatchAggregate(batch);
  const fp = blendForecastParamsFor(batch.id);
  const batchForecastMgo = computeBlendForecast(batch, fp.months, fp.k);
  const batchForecastDha = computeBlendDhaForecast(batch, fp.months, fp.k);
  const batchForecastHmf = computeBlendHmfForecast(batch, fp.months);
  const isPollenType = HONEY_TYPE_TARGET_METRIC[batch.honeyType] === "pollen";
  const pollenKey = HONEY_TYPE_POLLEN_KEY[batch.honeyType];
  const fixedK = getForecastK(getStorageTemperatureC());
  const tempC = getStorageTemperatureC();
  const todayStr = new Date().toISOString().slice(0,10);

  const batchRow = isPollenType ? {
    "Batch Code": batch.batchCode, "Honey Type": batch.honeyType,
    "Target Pollen %": batch.targetPollenPct==null?"":batch.targetPollenPct,
    "Total KG": fmtNum(agg.totalKg),
    "Pollen %": agg.pollenKey?fmtNum(agg.pollenPct):"N/A",
    "Pollen Pass/Fail": agg.pollenPass==null?"":(agg.pollenPass?"Pass":"Fail"),
    "Tutin": fmtNum(agg.tutin,3), "Tutin Pass/Fail": agg.tutinPass==null?"":(agg.tutinPass?"Pass":"Fail"),
  } : {
    "Batch Code": batch.batchCode, "Honey Type": batch.honeyType, "Total KG": fmtNum(agg.totalKg),
    "Pollen Pass/Fail": agg.pollenPass==null?"":(agg.pollenPass?"Pass":"Fail"),
    "MGO (Test)": fmtNum(agg.mgo), "MGO (Current)": fmtNum(agg.mgoCurrent), "Forecast MGO": fmtNum(batchForecastMgo),
    "DHA (Test)": fmtNum(agg.dha), "DHA (Current)": fmtNum(agg.dhaCurrent), "Forecast DHA": fmtNum(batchForecastDha),
    "HMF (Test)": fmtNum(agg.hmf), "HMF (Current)": fmtNum(agg.hmfCurrent), "Forecast HMF": fmtNum(batchForecastHmf),
    "Tutin": fmtNum(agg.tutin,3), "Tutin Pass/Fail": agg.tutinPass==null?"":(agg.tutinPass?"Pass":"Fail"),
    "3-PLA (weighted)": fmtNum(agg.mpi3pla), "2-MAP (weighted)": fmtNum(agg.mpi2map,2), "2-MBA (weighted)": fmtNum(agg.mpi2mba,2), "4-HPLA (weighted)": fmtNum(agg.mpi4hpla,2),
  };

  const drumRows = agg.drums.map(d=>{
    if(isPollenType){
      const pt = latestForDrum(d.id, db.pollenTests);
      return {
        "Batch Code": batch.batchCode, "Drum Number": d.drumNumber||d.id, "Tank Number": d.tankNumber||"",
        "Net Weight (kg)": d.netWeightKg||0,
        "Pollen %": pt && pollenKey && pt[pollenKey]!=null ? fmtNum(pt[pollenKey]) : "",
      };
    }
    const t = latestForDrum(d.id, db.threeInOneTests);
    const eff = t && t.efficiencyPct!=null ? Number(t.efficiencyPct)/100 : (t ? effFromRatio(t.dha, t.mgo)/100 : 0.15);
    const drumMgoCurrent = t ? computeForecastMgoForTest(t, 0, fixedK, agg.mgoAsOf) : null;
    const drumForecastMgo = t ? computeForecastMgoForTest(t, fp.months, fp.k) : null;
    const drumDhaCurrent = (t && t.mgo!=null && t.dha!=null && drumMgoCurrent!=null)
      ? (eff>0 ? Math.max(0, Number(t.dha) - (drumMgoCurrent-Number(t.mgo))/eff) : Number(t.dha)) : null;
    const drumDhaForecast = (t && t.mgo!=null && t.dha!=null && drumForecastMgo!=null)
      ? (eff>0 ? Math.max(0, Number(t.dha) - (drumForecastMgo-Number(t.mgo))/eff) : Number(t.dha)) : null;
    const elapsedToAsOf = t && t.testDate ? Math.max(0, monthsBetween(t.testDate, agg.mgoAsOf)) : 0;
    const elapsedToForecast = t && t.testDate ? Math.max(0, monthsBetween(t.testDate, todayStr)) + Number(fp.months||0) : 0;
    const drumHmfCurrent = (t && t.hmf!=null) ? computeHmfForecastValue(tempC, elapsedToAsOf, t.hmf) : null;
    const drumHmfForecast = (t && t.hmf!=null) ? computeHmfForecastValue(tempC, elapsedToForecast, t.hmf) : null;
    return {
      "Batch Code": batch.batchCode, "Drum Number": d.drumNumber||d.id, "Tank Number": d.tankNumber||"",
      "Net Weight (kg)": d.netWeightKg||0,
      "MGO (Test)": t && t.mgo!=null ? fmtNum(t.mgo) : "", "MGO (Current)": drumMgoCurrent!=null ? fmtNum(drumMgoCurrent) : "", "Forecast MGO": drumForecastMgo!=null ? fmtNum(drumForecastMgo) : "",
      "DHA (Test)": t && t.dha!=null ? fmtNum(t.dha) : "", "DHA (Current)": drumDhaCurrent!=null ? fmtNum(drumDhaCurrent) : "", "Forecast DHA": drumDhaForecast!=null ? fmtNum(drumDhaForecast) : "",
      "HMF (Test)": t && t.hmf!=null ? fmtNum(t.hmf) : "", "HMF (Current)": drumHmfCurrent!=null ? fmtNum(drumHmfCurrent) : "", "Forecast HMF": drumHmfForecast!=null ? fmtNum(drumHmfForecast) : "",
      "Forecast Note": blendBatchForecastNote(d, t, agg.mgoAsOf, fp),
    };
  });

  const jarsRows = db.blendBatchJars.filter(j=>j.blendBatchId===batch.id).map(j=>{
    const product = db.products.find(p=>p.id===j.productId);
    return {
      "Batch Code": batch.batchCode, "Product": product?product.name:"", "Jars in box": j.jarsInBox, "MGO": j.mgo,
      "NZ Labelled box": j.nzLabelledBox, "NZ Labelled jars": j.nzLabelledJars,
      "China Labelled box": j.chinaLabelledBox, "China Labelled jars": j.chinaLabelledJars,
      "Unlabelled box": j.unlabelledBox, "Unlabelled jars": j.unlabelledJars,
    };
  });

  return {batchRow, drumRows, jarsRows};
}

function writeBlendBatchWorkbook(batchSheetRows, drumSheetRows, jarsSheetRows, filename){
  if(batchSheetRows.length===0){ showToast("Nothing to export."); return; }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(batchSheetRows), "Batch Summary");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(drumSheetRows), "Drums");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(jarsSheetRows), "Jars-Products"); // "/" is invalid in an Excel sheet name
  XLSX.writeFile(wb, filename);
}

function exportBlendBatchXlsx(batchId){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(!batch) return;
  const {batchRow, drumRows, jarsRows} = blendBatchExportData(batch);
  writeBlendBatchWorkbook([batchRow], drumRows, jarsRows, batch.batchCode.replace(/[^A-Za-z0-9_-]/g,"_")+"_blend_export.xlsx");
  showToast("Exported "+batch.batchCode+" as Excel.");
}

function exportAllBlendBatchesXlsx(){
  if(db.blendBatches.length===0){ showToast("No batches to export."); return; }
  const batchRows = [], drumRows = [], jarsRows = [];
  // Every batch across every honey type, not just the sub-tab currently
  // open -- "all batches" means the whole Blend Honey section, matching
  // the plain reading of the request rather than whichever tab happens
  // to be selected when the button is clicked.
  db.blendBatches.slice().sort((a,b)=>a.batchCode.localeCompare(b.batchCode)).forEach(batch=>{
    const d = blendBatchExportData(batch);
    batchRows.push(d.batchRow); drumRows.push(...d.drumRows); jarsRows.push(...d.jarsRows);
  });
  writeBlendBatchWorkbook(batchRows, drumRows, jarsRows, "All_Blend_Batches_export_"+new Date().toISOString().slice(0,10)+".xlsx");
  showToast("Exported all "+db.blendBatches.length+" batches as Excel.");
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
