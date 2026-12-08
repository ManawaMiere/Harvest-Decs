"use strict";

/* ============================= BLEND BATCH JARS BULK IMPORT (PackAnalysis.xlsx) ============================= */

// Real "Jars size" is always in GRAMS (250, 500, 1000, 5000...) --
// confirmed against real data: kg column = SubTotal jars x Jars size /
// 1000 exactly, for every product checked (e.g. "Manuka MG100+ 250g",
// 2400 jars x 250g / 1000 = 600kg, matching the real kg column exactly).
function triggerBlendBatchJarsImport(){ document.getElementById("jars-import-input").click(); }
function handleBlendBatchJarsImportFile(evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  const reader = new FileReader();
  reader.onload = function(e){
    try{
      const workbook = XLSX.read(new Uint8Array(e.target.result), {type:"array", cellDates:true});
      const rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {defval:""});
      importBlendBatchJarsRows(rows);
    } catch(err){ showToast("Import failed \u2014 couldn't read that Excel file."); }
  };
  reader.onerror = function(){ showToast("Import failed \u2014 couldn't read that file."); };
  reader.readAsArrayBuffer(file);
}
function importBlendBatchJarsRows(rows){
  let imported=0, productsCreated=0, batchesCreated=0, skippedNoBatchLink=0, skippedExisting=0;
  const errors=[];

  // Pass 1: create every batch that has AT LEAST ONE row anywhere in the
  // file with a recognizable Product_ID -- done as its own pass so row
  // order within the file doesn't matter. Without this, a batch whose
  // FIRST row in the file happens to be an unrecognized product (e.g. a
  // "Maunga" or "Nga Miere" line ahead of that same batch's "Manuka"
  // line) would incorrectly skip that early row, since the batch didn't
  // exist yet at that point in a single top-to-bottom pass -- found via
  // the real file: re-running the same import a second time picked up 3
  // rows the first run had missed, for exactly this reason.
  rows.forEach(row=>{
    const productName = excelCellToText(row["Product_ID"]);
    const batchCode = excelCellToText(row["Batch"]);
    if(!productName || !batchCode) return;
    if(db.blendBatches.some(b=>b.batchCode.toLowerCase()===batchCode.toLowerCase())) return;
    const honeyType = honeyTypeFromBatchCode(batchCode) || inferHoneyTypeFromVarietal(productName);
    if(!honeyType) return; // this row alone can't create the batch; a later row for the same code might still succeed
    db.blendBatches.push({id: uuid(), batchCode, honeyType, targetPollenPct: HONEY_TYPE_POLLEN_KEY[honeyType]?10:null, bestBeforeDate: null, notes: "Created via Jars import"});
    batchesCreated++;
  });

  // Pass 2: every batch that's ever going to exist from this file now
  // does. Create products and jars lines; anything whose batch code
  // still doesn't exist (no row for it anywhere had a recognizable
  // product) is counted as skippedNoBatchLink.
  rows.forEach((row,idx)=>{
    const rowNum = idx+2;
    try{
      const productName = excelCellToText(row["Product_ID"]);
      const batchCode = excelCellToText(row["Batch"]);
      if(!productName || !batchCode) return; // blank/junk row

      const batch = db.blendBatches.find(b=>b.batchCode.toLowerCase()===batchCode.toLowerCase());
      if(!batch){ skippedNoBatchLink++; return; }

      let product = db.products.find(p=>p.name.toLowerCase()===productName.toLowerCase());
      const jarsSizeGrams = excelCellToNumber(row["Jars size"]);
      if(!product){
        product = {id: uuid(), name: productName, kgPerJar: jarsSizeGrams!=null ? jarsSizeGrams/1000 : 0, active: true};
        db.products.push(product);
        productsCreated++;
      } else if((product.kgPerJar==null || product.kgPerJar===0) && jarsSizeGrams!=null){
        product.kgPerJar = jarsSizeGrams/1000; // fill in a previously-unknown size from this row
      }

      if(db.blendBatchJars.some(j=>j.blendBatchId===batch.id && j.productId===product.id)){ skippedExisting++; return; }

      db.blendBatchJars.push({
        id: uuid(), blendBatchId: batch.id, productId: product.id,
        jarsInBox: excelCellToNumber(row["Jars in box"]), mgo: excelCellToNumber(row["MGO"]),
        nzLabelledBox: excelCellToNumber(row["NZ Labelled box"]), nzLabelledJars: excelCellToNumber(row["NZ Labelled jars"]),
        chinaLabelledBox: excelCellToNumber(row["China Labelled box"]), chinaLabelledJars: excelCellToNumber(row["China  Labelled jars"]),
        unlabelledBox: excelCellToNumber(row["Unlabelled box"]), unlabelledJars: excelCellToNumber(row["Unlabelled jars"]),
        notes: "",
      });
      imported++;
    } catch(err){ errors.push({row:rowNum, message: err.message}); }
  });
  recordChange();
  renderApp();
  openGenericImportResults("Jars import complete", [
    {label:"jars row imported", count:imported},
    {label:"product created", count:productsCreated},
    {label:"blend batch created", count:batchesCreated},
    {label:"already existed, skipped", count:skippedExisting},
    {label:"skipped, unrecognized honey type for a new batch", count:skippedNoBatchLink},
  ], errors);
}
