"use strict";

/* ============================= BB BATCH ============================= */

// A second view of the exact same Blend Batches Blend Honey manages --
// sidebar-driven by Batch Code instead of honey-type sub-tabs, matching a
// real reference workbook's own layout: pick a batch on the left, see its
// member drums, the same weighted-average compliance numbers Blend
// Honey's batch cards already compute (see computeBlendBatchAggregate),
// and a jars/packaging table underneath for how that batch's honey
// actually got bottled and shipped. Not pallet-scoped, same reasoning as
// Blend Honey: a batch can span drums from many pallets.

let bbBatchState = { selectedId: null, search: "" };

function switchBBBatch(id){ bbBatchState.selectedId = id; renderWorkspace(); }
// Same focus-loss bug and same fix as onBlendHoneyBatchSearch in
// 04-blend-honey.js (that one's own comment has the full explanation) --
// this is the BB Batch tab's own "Search batch codes" box, sharing the
// exact same handler shape and the exact same full-page-re-render-on-
// every-keystroke root cause.
function onBBBatchSearch(v){
  bbBatchState.search = v;
  const el = document.getElementById("bb-batch-search");
  const cursorPos = el ? el.selectionStart : null;
  renderWorkspace();
  const newEl = document.getElementById("bb-batch-search");
  if(newEl){
    newEl.focus();
    if(cursorPos!=null) newEl.setSelectionRange(cursorPos, cursorPos);
  }
}

// SubTotal kg depends on the joined Product's kg_per_jar -- see
// schema.sql's comment on blend_batch_jars for why this can't be a SQL
// GENERATED column and is computed live here instead.
function computeJarsSubtotalKg(jarRow){
  const product = db.products.find(p=>p.id===jarRow.productId);
  const kgPerJar = product ? Number(product.kgPerJar||0) : 0;
  const totalJars = Number(jarRow.nzLabelledJars||0)+Number(jarRow.chinaLabelledJars||0)+Number(jarRow.unlabelledJars||0);
  return totalJars * kgPerJar;
}

// Standard jars-per-box for a product, purely from its size: 110g goes
// 84 to a box, 250g/500g go 12 to a box, and any kg-and-up size (3kg,
// 6kg, ...) is packed one-per-box. An unrecognised size (something other
// than these known packaging conventions) returns null rather than
// guessing, leaving Jars/Box exactly as it was.
function autoJarsPerBoxForKg(kgPerJar){
  const kg = Number(kgPerJar)||0;
  const near = (a,b)=>Math.abs(a-b)<0.001;
  if(near(kg,0.11)) return 84;
  if(near(kg,0.25) || near(kg,0.5)) return 12;
  if(kg>=1) return 1;
  return null;
}

// Products are named things like "Manuka MG100+ 250g" -- there's no
// separate structured MGO-grade field on the Product record, so the
// grade is read straight off the name via this pattern instead of adding
// a new column for something the name already spells out. Matches
// "MG100+", "MG 200+", "mg300+", etc.; returns null if the product name
// doesn't carry a recognisable grade at all (e.g. a plain "Rewarewa
// 500g" has none).
function extractMgoGradeFromProductName(name){
  const m = (name||"").match(/MG\s*0*([1-9]\d*)\s*\+/i);
  return m ? "MG"+m[1]+"+" : null;
}

// Applies a newly-selected product's defaults onto a jars row: Jars/Box
// from its size (autoJarsPerBoxForKg) and MGO from its name's grade
// (extractMgoGradeFromProductName), when either is recognisable. Used
// both for a brand new row and whenever an existing row's product is
// changed -- still just a starting point, both fields stay editable
// afterwards.
function applyProductDefaultsToJarRow(row, product){
  if(!product) return;
  const perBox = autoJarsPerBoxForKg(product.kgPerJar);
  if(perBox!=null) row.jarsInBox = perBox;
  const grade = extractMgoGradeFromProductName(product.name);
  if(grade!=null) row.mgo = grade;
}

// NZ/China/Unlabelled Jars are now fully derived from their matching Box
// count times Jars/Box -- not separately typed in -- so this recomputes
// all three from whatever the row's current jarsInBox/box values are.
// Called whenever any of those upstream fields change.
function recomputeJarsRowCounts(row){
  const perBox = Number(row.jarsInBox)||0;
  row.nzLabelledJars = Number(row.nzLabelledBox||0) * perBox;
  row.chinaLabelledJars = Number(row.chinaLabelledBox||0) * perBox;
  row.unlabelledJars = Number(row.unlabelledBox||0) * perBox;
}

function renderBBBatch(){
  const container = document.getElementById("workspace-content");
  if(!container) return;
  const q = bbBatchState.search.trim().toLowerCase();
  const batches = db.blendBatches.filter(b=>!q || b.batchCode.toLowerCase().includes(q))
    .sort((a,b)=>b.batchCode.localeCompare(a.batchCode));
  if(bbBatchState.selectedId && !db.blendBatches.some(b=>b.id===bbBatchState.selectedId)) bbBatchState.selectedId = null;
  const selected = bbBatchState.selectedId ? db.blendBatches.find(b=>b.id===bbBatchState.selectedId) : null;

  // Same scroll-position-reset bug and fix as renderBlendHoney's own
  // sidebar list -- see that function's comment for the full explanation.
  // Uses a unique id, not the shared ".bb-sidebar-list" class, since the
  // Blend Honey tab has its own identically-classed list -- querying by
  // the shared class would occasionally grab the OTHER tab's still-in-
  // the-DOM list when switching tabs.
  const oldList = document.getElementById("bb-batch-sidebar-list");
  const listScrollTop = oldList ? oldList.scrollTop : 0;

  container.innerHTML =
    '<div class="bb-layout">' +
      '<div class="bb-sidebar">' +
        '<div class="bb-sidebar-search"><input type="text" id="bb-batch-search" placeholder="Search batch codes\u2026" value="'+escapeAttr(bbBatchState.search)+'" oninput="onBBBatchSearch(this.value)"></div>' +
        '<div style="padding:0 12px 10px;"><button class="tb-btn" style="width:100%;" title="Bulk-import historical jars/packaging data from an Excel file (creates products and batches as needed)" onclick="triggerBlendBatchJarsImport()">'+ICONS.upload+'Import Jars (Excel)</button></div>' +
        '<div style="padding:0 12px 10px;"><button class="tb-btn" style="width:100%;" title="Export Products and Jars to an Excel file" onclick="exportBBBatchXlsx()">'+ICONS.download+'Export (Excel)</button></div>' +
        '<input type="file" id="jars-import-input" accept=".xlsx,.xls" style="display:none" onchange="handleBlendBatchJarsImportFile(event)">' +
        '<div class="bb-sidebar-head">Batch codes</div>' +
        '<div class="bb-sidebar-list" id="bb-batch-sidebar-list">' +
          (batches.length===0 ? '<div class="empty-body" style="padding:16px;">No batches yet \u2014 create one on the Blend Honey tab.</div>' :
            batches.map(b=>'<div class="bb-batch-row '+(selected&&selected.id===b.id?"active":"")+'" onclick="switchBBBatch(\''+b.id+'\')">'+
              '<span>'+escapeAttr(b.batchCode)+'</span><span class="hint">'+b.honeyType+'</span></div>').join('')) +
        '</div>' +
      '</div>' +
      '<div class="bb-main">' + (selected ? renderBBBatchDetail(selected) : '<div class="empty-body" style="padding:40px 20px;">Select a batch on the left.</div>') + '</div>' +
    '</div>';

  const newList = document.getElementById("bb-batch-sidebar-list");
  if(newList) newList.scrollTop = listScrollTop;
}

function renderBBBatchDetail(batch){
  const agg = computeBlendBatchAggregate(batch);
  const jars = db.blendBatchJars.filter(j=>j.blendBatchId===batch.id);

  const drumsTableHtml = agg.drums.length===0 ? '<div class="empty-body">No drums assigned to this batch yet \u2014 use the Blend Honey tab to assign candidates.</div>' :
    '<table class="blend-table"><thead><tr><th>Tank #</th><th>Drum #</th><th>Net Wt (kg)</th><th>Source 1</th><th>Varietal-BK</th><th>Tutin Result</th><th>MRL</th><th>Tutin Pass</th><th>Latest MGO</th><th>Latest DHA</th><th>Latest HMF</th></tr></thead><tbody>' +
      agg.drums.map(d=>{
        const tutin = latestForDrum(d.id, db.tutinTests);
        const threeInOne = latestForDrum(d.id, db.threeInOneTests);
        return '<tr><td>'+(d.tankNumber||"\u2014")+'</td><td>'+(d.drumNumber||d.id)+'</td><td>'+fmtNum(d.netWeightKg)+'</td>'+
          '<td>'+escapeAttr(d.source1||"")+'</td><td>'+escapeAttr(d.varietalBK||"")+'</td>'+
          '<td>'+(tutin?fmtNum(tutin.tutinResult,3):"\u2014")+'</td><td>'+(tutin?fmtNum(tutin.mrlTutinLimit,2):"\u2014")+'</td>'+
          '<td>'+(tutin?tutin.tutinPassFail||"\u2014":"\u2014")+'</td>'+
          '<td>'+(threeInOne?fmtNum(threeInOne.mgo):"\u2014")+'</td><td>'+(threeInOne?fmtNum(threeInOne.dha):"\u2014")+'</td><td>'+(threeInOne?fmtNum(threeInOne.hmf):"\u2014")+'</td></tr>';
      }).join('') +
    '</tbody></table>';

  const pollenRow = agg.pollenKey ? (
    '<div class="blend-metric"><span class="k">'+batch.honeyType+' Pollen %</span><span class="v">'+fmtNum(agg.pollenPct)+'% <span class="target">(target \u2265 '+fmtNum(batch.targetPollenPct,0)+'%)</span></span>' +
    '<span class="badge '+(agg.pollenPass===true?"ok":agg.pollenPass===false?"warn":"")+'">'+(agg.pollenPass==null?"No data":agg.pollenPass?"Pass":"Fail")+'</span></div>'
  ) : '<div class="blend-metric"><span class="k">Pollen %</span><span class="v">N/A \u2014 blend recipe</span></div>';

  const jarsRowsHtml = jars.map(j=>{
    const subtotal = computeJarsSubtotalKg(j);
    const shippersTotal = Number(j.nzLabelledBox||0)+Number(j.chinaLabelledBox||0)+Number(j.unlabelledBox||0);
    const jarsTotalForRow = Number(j.nzLabelledJars||0)+Number(j.chinaLabelledJars||0)+Number(j.unlabelledJars||0);
    return '<tr>' +
      '<td><select onchange="onJarField(\''+j.id+'\',\'productId\',this.value)">'+productOptions(j.productId)+'</select></td>' +
      '<td><input type="number" step="1" value="'+(j.jarsInBox==null?"":j.jarsInBox)+'" onchange="onJarField(\''+j.id+'\',\'jarsInBox\',this.value)" style="width:60px"></td>' +
      '<td><input type="text" value="'+escapeAttr(j.mgo==null?"":j.mgo)+'" onchange="onJarField(\''+j.id+'\',\'mgo\',this.value)" style="width:70px"></td>' +
      '<td><input type="number" step="1" value="'+(j.nzLabelledBox==null?"":j.nzLabelledBox)+'" onchange="onJarField(\''+j.id+'\',\'nzLabelledBox\',this.value)" style="width:60px"></td>' +
      '<td class="readonly"><span class="cell-pad">'+(j.nzLabelledJars||0)+'</span></td>' +
      '<td><input type="number" step="1" value="'+(j.chinaLabelledBox==null?"":j.chinaLabelledBox)+'" onchange="onJarField(\''+j.id+'\',\'chinaLabelledBox\',this.value)" style="width:60px"></td>' +
      '<td class="readonly"><span class="cell-pad">'+(j.chinaLabelledJars||0)+'</span></td>' +
      '<td><input type="number" step="1" value="'+(j.unlabelledBox==null?"":j.unlabelledBox)+'" onchange="onJarField(\''+j.id+'\',\'unlabelledBox\',this.value)" style="width:60px"></td>' +
      '<td class="readonly"><span class="cell-pad">'+(j.unlabelledJars||0)+'</span></td>' +
      '<td class="readonly"><span class="cell-pad">'+shippersTotal+'</span></td>' +
      '<td class="readonly"><span class="cell-pad">'+jarsTotalForRow+'</span></td>' +
      '<td class="readonly"><span class="cell-pad">'+fmtNum(subtotal)+'</span></td>' +
      '<td><button class="icon-btn" title="Remove row" onclick="removeJarRow(\''+j.id+'\')">'+ICONS.close+'</button></td>' +
    '</tr>';
  }).join('');

  const jarsTotalKg = jars.reduce((s,j)=>s+computeJarsSubtotalKg(j),0);
  const jarsTotalCount = jars.reduce((s,j)=>s+Number(j.nzLabelledJars||0)+Number(j.chinaLabelledJars||0)+Number(j.unlabelledJars||0),0);
  const shippersTotalCount = jars.reduce((s,j)=>s+Number(j.nzLabelledBox||0)+Number(j.chinaLabelledBox||0)+Number(j.unlabelledBox||0),0);

  return '<div class="blend-content">' +
    '<div class="blend-section">' +
      '<div class="blend-section-head"><h3>'+escapeAttr(batch.batchCode)+' <button class="icon-btn" title="Rename batch" onclick="openRenameBatch(\''+batch.id+'\')">'+ICONS.pencil+'</button> <span class="hint" style="font-family:var(--sans);font-weight:400;">('+batch.honeyType+')</span></h3>' +
        '<label class="blend-target-edit">Best Before <input type="date" value="'+(batch.bestBeforeDate||"")+'" onchange="updateBatchBbd(\''+batch.id+'\',this.value)"></label>' +
      '</div>' +
      '<h4 style="font-size:12.5px;margin:0 0 6px;color:var(--text-2);">Drums in this batch</h4>' +
      drumsTableHtml +
      '<div class="blend-metrics" style="margin-top:14px;">' +
        '<div class="blend-metric"><span class="k">Total KG</span><span class="v">'+fmtNum(agg.totalKg)+' kg</span></div>' +
        pollenRow +
        '<div class="blend-metric"><span class="k">MGO</span><span class="v">'+fmtNum(agg.mgo)+' mg/kg</span></div>' +
        '<div class="blend-metric"><span class="k">DHA</span><span class="v">'+fmtNum(agg.dha)+' mg/kg</span></div>' +
        '<div class="blend-metric"><span class="k">HMF</span><span class="v">'+fmtNum(agg.hmf)+' mg/kg</span></div>' +
        '<div class="blend-metric"><span class="k">Tutin</span><span class="v">'+fmtNum(agg.tutin,3)+' mg/kg</span>'+
          '<span class="badge '+(agg.tutinPass===true?"ok":agg.tutinPass===false?"warn":"")+'">'+(agg.tutinPass==null?"No data":agg.tutinPass?"Pass":"Fail")+'</span></div>' +
        '<div class="blend-metric"><span class="k">3-PLA/2-MAP/2-MBA/4-HPLA (batch, weighted)</span><span class="v">'+fmtNum(agg.mpi3pla)+' / '+fmtNum(agg.mpi2map,2)+' / '+fmtNum(agg.mpi2mba,2)+' / '+fmtNum(agg.mpi4hpla,2)+' mg/kg</span></div>' +
      '</div>' +
    '</div>' +

    '<div class="blend-section">' +
      '<div class="blend-section-head"><h3>Jars / Products packaged from this batch</h3>' +
        '<div style="display:flex;gap:8px;"><button class="tb-btn" onclick="openProductManager()">Manage products</button><button class="tb-btn primary" onclick="addJarRow(\''+batch.id+'\')">+ Add jars row</button><button class="tb-btn primary" onclick="openPackingSpecExport(\''+batch.id+'\')">Export Packing Spec</button></div>' +
      '</div>' +
      (jars.length===0 ? '<div class="empty-body">No jars recorded for this batch yet.</div>' :
        '<table class="blend-table"><thead><tr><th>Product</th><th>Jars/box</th><th>MGO</th><th>NZ box</th><th>NZ jars</th><th>China box</th><th>China jars</th><th>Unlbl box</th><th>Unlbl jars</th><th>Shippers Total</th><th>Jars Total</th><th>SubTotal kg</th><th></th></tr></thead><tbody>'+jarsRowsHtml+'</tbody></table>'+
        '<div style="font-size:12px;color:var(--text-2);margin-top:6px;">SUM shippers: <strong>'+shippersTotalCount+'</strong> \u00b7 SUM jars: <strong>'+jarsTotalCount+'</strong> \u00b7 SUM kg: <strong>'+fmtNum(jarsTotalKg)+'</strong></div>') +
    '</div>' +
  '</div>';
}

function productOptions(selectedId){
  return '<option value="">\u2014 choose \u2014</option>' +
    db.products.filter(p=>p.active!==false).slice().sort((a,b)=>a.name.localeCompare(b.name)).map(p=>'<option value="'+p.id+'" '+(p.id===selectedId?"selected":"")+'>'+escapeAttr(p.name)+'</option>').join("");
}

function addJarRow(batchId){
  const defaultProduct = db.products.length?db.products[0]:null;
  const row = {
    id: uuid(), blendBatchId: batchId, productId: defaultProduct?defaultProduct.id:null,
    jarsInBox: 1, mgo: null, nzLabelledBox: 0, nzLabelledJars: 0, chinaLabelledBox: 0, chinaLabelledJars: 0,
    unlabelledBox: 0, unlabelledJars: 0, notes: "",
  };
  applyProductDefaultsToJarRow(row, defaultProduct);
  // Every quantity starts at 0, so a freshly-added row never packages any
  // kg yet -- nothing to validate against the batch's drum total here.
  db.blendBatchJars.push(row);
  recordChange();
  renderWorkspace();
}
function removeJarRow(id){
  db.blendBatchJars = db.blendBatchJars.filter(j=>j.id!==id);
  recordChange();
  renderWorkspace();
}
function onJarField(id, key, value){
  const row = db.blendBatchJars.find(j=>j.id===id);
  if(!row) return;
  const candidate = Object.assign({}, row);
  if(key==="productId"){
    candidate.productId = value || null;
    applyProductDefaultsToJarRow(candidate, candidate.productId ? db.products.find(p=>p.id===candidate.productId) : null);
  } else if(key==="mgo"){
    // Free text -- e.g. "MG100+" -- not a plain measured number, so no
    // Number() coercion here (see extractMgoGradeFromProductName).
    candidate.mgo = value===""?null:value;
  } else {
    candidate[key] = value===""?null:Number(value);
  }
  // NZ/China/Unlabelled Jars are derived (Box x Jars/Box), not typed in
  // directly -- recalculate them whenever anything that feeds that
  // formula changes.
  if(key==="jarsInBox" || key==="nzLabelledBox" || key==="chinaLabelledBox" || key==="unlabelledBox" || key==="productId"){
    recomputeJarsRowCounts(candidate);
  }

  // A batch can only ever package as much honey as its assigned drums
  // actually hold -- total packaged product kg (this row's proposed new
  // value plus every other row's current value) can't exceed the
  // batch's own Total KG. Checked BEFORE the change is applied, so an
  // over-budget edit is rejected outright rather than saved and only
  // flagged afterwards.
  const batch = db.blendBatches.find(b=>b.id===row.blendBatchId);
  if(batch){
    const otherRowsKg = db.blendBatchJars.filter(j=>j.blendBatchId===row.blendBatchId && j.id!==id)
      .reduce((s,j)=>s+computeJarsSubtotalKg(j), 0);
    const batchTotalKg = computeBlendBatchAggregate(batch).totalKg;
    const candidateTotalKg = otherRowsKg + computeJarsSubtotalKg(candidate);
    if(candidateTotalKg > batchTotalKg + 1e-6){
      showToast("Can't do that \u2014 packaged product would total "+fmtNum(candidateTotalKg)+" kg, more than this batch's "+fmtNum(batchTotalKg)+" kg of drums.");
      renderWorkspace(); // re-render to restore the field's actual (unchanged) value
      return;
    }
  }

  Object.assign(row, candidate);
  recordChange();
  renderWorkspace();
}

function updateBatchBbd(batchId, value){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(!batch) return;
  batch.bestBeforeDate = value || null;
  recordChange();
  renderWorkspace();
}

/* ---- Packing Specification export -- descriptive fields are typed fresh
   each time (not persisted); Batch code, Drums to Mix, BBD, and pack
   lines are auto-derived from already-persisted data. ---- */

let packingSpecState = null;

// Spec # format: PS + last-2-digits-of-year + zero-padded sequence, e.g.
// "PS2601", "PS2602", ... resetting to 01 each new year. The sequence
// itself has to live somewhere persistent since packing specs aren't
// stored as their own records anywhere in this app (per the comment
// above -- these fields are "typed fresh each time"), so it's kept in
// app_meta (the same generic key/value store the Harvest Declaration
// settings already use -- see getAllMeta's own comment) under
// "packingSpec.seq.<yy>". peekNextPackingSpecNumber() only *previews* the
// next number (for auto-filling the field when the form opens); the
// counter itself only actually advances in advancePackingSpecSequence(),
// called once an export genuinely succeeds -- a cancelled save dialog or
// a failed export doesn't burn a sequence number.
function currentPackingSpecYearSuffix(){
  return String(new Date().getFullYear()).slice(-2);
}
function packingSpecSeqMetaKey(){
  return "packingSpec.seq."+currentPackingSpecYearSuffix();
}
function peekNextPackingSpecNumber(){
  const last = Number(db.allMeta[packingSpecSeqMetaKey()]||0);
  return "PS"+currentPackingSpecYearSuffix()+String(last+1).padStart(2,"0");
}
function advancePackingSpecSequence(){
  const key = packingSpecSeqMetaKey();
  const next = Number(db.allMeta[key]||0)+1;
  db.allMeta[key] = String(next);
  const result = window.electronAPI.setMeta(key, String(next));
  if(!result.ok) showToast("Save failed — " + result.error);
}

// Remembers this batch's last-typed Packing Spec fields (per-batch, not
// global/shared and not per-honey-type -- Jim's own call: he re-opens the
// export for the SAME batch multiple times while details get confirmed,
// so it's keyed by batch id specifically). Only the fields that are
// genuinely "typed fresh" live here -- specNumber (a real sequence, see
// above), summaryDescription and mgo (auto-derived from the batch's own
// real Jars/Products data) are deliberately excluded so they keep coming
// from the batch's actual current data, never a stale remembered value.
// Stored via the same generic app_meta key/value store as the Spec #
// sequence (one JSON blob per batch, key "packingSpec.lastFields.<id>")
// rather than a new SQLite column -- no schema migration needed, and it
// naturally goes away if the batch itself is ever deleted (nothing reads
// a dangling key for a batch id that no longer exists).
const PACKING_SPEC_REMEMBERED_KEYS = ["specDate","honeyTests","processing","jarsAndLids","labelsAndLabelling","awardLabel","palletAndDestination","timing","bbdYears"];
function packingSpecLastFieldsMetaKey(batchId){ return "packingSpec.lastFields."+batchId; }
function getPackingSpecLastFields(batchId){
  const raw = db.allMeta[packingSpecLastFieldsMetaKey(batchId)];
  if(!raw) return {};
  try { return JSON.parse(raw) || {}; } catch(e){ return {}; }
}
// Called only once an export genuinely succeeds (same "don't save on
// cancel/failure" rule as the Spec # sequence above) -- so closing the
// modal without exporting never overwrites what was remembered from a
// previous real export of this batch.
function savePackingSpecLastFields(batchId, state){
  const toSave = {};
  PACKING_SPEC_REMEMBERED_KEYS.forEach(k=>{ toSave[k] = state[k]; });
  const key = packingSpecLastFieldsMetaKey(batchId);
  const json = JSON.stringify(toSave);
  db.allMeta[key] = json;
  const result = window.electronAPI.setMeta(key, json);
  if(!result.ok) showToast("Save failed — " + result.error);
}

// Formats a product's kg-per-jar as a human size label, using grams for
// anything under 1kg (0.25 -> "250g", 0.5 -> "500g") and kg for 1 and up
// (3 -> "3kg", 6 -> "6kg") -- matching how these products are actually
// named/sold (e.g. "Kanuka 250g" / "Kanuka 500g" vs "Kanuka 3kg" in the
// Jars table) rather than always showing sub-1kg sizes as an awkward
// "0.25kg". Purely a display choice: kg_per_jar itself is unchanged, and
// jars/weight math elsewhere still works in kg exactly as before. Shared
// by Summary Description auto-fill and the Pack & Label export table, so
// both read consistently.
function formatProductSizeLabel(kgPerJar){
  const kg = Number(kgPerJar);
  if(!kg) return "";
  return kg < 1 ? Math.round(kg*1000)+"g" : kg+"kg";
}

// "Kanuka 250g 500g 3kg 6kg" -- the batch's own Honey Type, followed by
// every distinct product size actually recorded in this batch's
// Jars/Products table (db.blendBatchJars -> Product.kgPerJar), in the
// order first seen. Auto-filled when the form opens; still a plain
// editable text field afterwards, same as before.
function autoSummaryDescriptionForBatch(batchId){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(!batch) return "";
  const jars = db.blendBatchJars.filter(j=>j.blendBatchId===batchId);
  const sizes = [];
  jars.forEach(j=>{
    const product = db.products.find(p=>p.id===j.productId);
    const label = product ? formatProductSizeLabel(product.kgPerJar) : "";
    if(label && !sizes.includes(label)) sizes.push(label);
  });
  return [batch.honeyType].concat(sizes).join(" ");
}

// "100+" (or "100+, 200+" if a batch genuinely mixes MGO grades) -- reads
// straight off the batch's own Jars/Products rows' `mgo` field, which is
// already auto-filled from each product's name (see
// applyProductDefaultsToJarRow / extractMgoGradeFromProductName) rather
// than re-deriving it here and risking the two drifting apart. Strips
// the "MG" prefix for display since the exported field is itself already
// labelled "MGO" (matching BB2607M_Raw2.docx's "MGO: 100+" layout, where
// the row label supplies "MGO" and the value is just "100+"). Returns ""
// when no jars row has a recognisable grade, so nothing gets forced into
// the export that isn't really there.
function autoMgoDescriptionForBatch(batchId){
  const jars = db.blendBatchJars.filter(j=>j.blendBatchId===batchId);
  const grades = [];
  jars.forEach(j=>{
    if(!j.mgo) return;
    const grade = String(j.mgo).replace(/^\s*MG\s*/i, "").trim();
    if(grade && !grades.includes(grade)) grades.push(grade);
  });
  return grades.join(", ");
}

// BBD = Spec Date + a configurable number of years (default 4) -- this
// is now calculated for the export itself, separate from the batch's own
// manually-set "Best Before" date picker on the BB Batch tab (that field
// and its own updateBatchBbd() handler are untouched; this only affects
// what BBD gets written into the Packing Spec document). Returns null if
// specDateIso is blank/invalid rather than guessing.
function computeBbdFromSpecDate(specDateIso, years){
  if(!specDateIso) return null;
  const d = new Date(specDateIso+"T00:00:00");
  if(isNaN(d.getTime())) return null;
  d.setFullYear(d.getFullYear() + (Number(years)||0));
  return d.toISOString().slice(0,10);
}
// Renderer-side mirror of main/packing-spec.js's formatBbd (same "Mon
// YYYY" convention) purely so the modal can show a live "BBD: Jul 2030"
// preview before export -- the actual exported document still goes
// through the one authoritative formatBbd in the main process.
const PACKING_SPEC_BBD_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function formatBbdPreview(isoDate){
  if(!isoDate) return "";
  const d = new Date(isoDate+"T00:00:00");
  if(isNaN(d.getTime())) return isoDate;
  return PACKING_SPEC_BBD_MONTHS[d.getMonth()]+" "+d.getFullYear();
}

function openPackingSpecExport(batchId){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(!batch) return;
  // Hard-coded fallbacks, used for any field this batch has never had a
  // real export for yet (or on a value that pre-dates this remembering
  // feature). Anything this batch WAS exported with before overrides its
  // own fallback here, field by field -- so e.g. a batch that's only ever
  // had its Honey Tests field touched still gets the normal defaults for
  // everything else, not a half-blank form.
  const defaults = {
    specDate: new Date().toISOString().slice(0,10), honeyTests: "Yes", processing: "Raw",
    jarsAndLids: "We have some in stock", labelsAndLabelling: "We have some in stock", awardLabel: "",
    palletAndDestination: "", timing: "ASAP PLEASE", bbdYears: 4,
  };
  const remembered = getPackingSpecLastFields(batchId);
  const merged = Object.assign({}, defaults, remembered);
  packingSpecState = Object.assign({
    batchId, specNumber: peekNextPackingSpecNumber(),
    summaryDescription: autoSummaryDescriptionForBatch(batchId),
    mgo: autoMgoDescriptionForBatch(batchId),
  }, merged);
  renderPackingSpecModal();
}
function closePackingSpecExport(){ packingSpecState = null; renderPackingSpecModal(); }
function onPackingSpecField(key, val){ packingSpecState[key] = val; }
// Spec Date and BBD Years both drive the live BBD preview, so (unlike the
// plain free-text fields above) these re-render on change -- safe to do
// since both are date/number inputs whose "change" event only fires on
// blur/commit, not on every keystroke, so there's no cursor-jump risk.
function onPackingSpecSpecDateChange(val){ packingSpecState.specDate = val; renderPackingSpecModal(); }
function onPackingSpecBbdYearsChange(val){ packingSpecState.bbdYears = Number(val)||0; renderPackingSpecModal(); }

function drumsToMixText(batchId){
  const drums = db.drums.filter(d=>d.blendBatchId===batchId);
  const lines = ["Total #: "+drums.length+" drums"];
  drums.forEach(d=>{ lines.push((d.tankNumber||"")+"-"+(d.drumNumber||d.id)); });
  return lines.join("\n");
}

// Turns the batch's real "Jars / Products packaged from this batch" rows
// (db.blendBatchJars) into the same {varietal, size, unitsPerShipper,
// nzLabelledShippers, nzLabelledUnits, unlabelledShippers,
// unlabelledUnits} shape the Packing Spec's Pack & Label table expects.
// This is the sole source feeding that table -- there used to be a
// separate, manually-typed "Pack lines" table as well, but it was
// confirmed to have zero real rows across the live production database
// (177 real batches) and was removed on 2026-08-01; Jars/Products has
// been the actual data source in practice for a while.
//
// varietal comes from the batch's own Honey Type (every jars row in a
// batch shares it) and size from the linked Product's kg_per_jar.
//
// The template only has one "labelled" bucket (no separate China
// column), so a China quantity isn't silently folded into the NZ number
// or dropped -- it becomes its own line, labelled "<type> (China)" so the
// distinction is still visible in the exported table.
function jarsRowsToPackLines(batchId){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  const varietal = batch ? batch.honeyType : "";
  const jars = db.blendBatchJars.filter(j=>j.blendBatchId===batchId);
  const lines = [];
  jars.forEach(j=>{
    const product = db.products.find(p=>p.id===j.productId);
    const size = product ? formatProductSizeLabel(product.kgPerJar) : "";
    const nzBox = Number(j.nzLabelledBox||0), nzJars = Number(j.nzLabelledJars||0);
    const chinaBox = Number(j.chinaLabelledBox||0), chinaJars = Number(j.chinaLabelledJars||0);
    const unlBox = Number(j.unlabelledBox||0), unlJars = Number(j.unlabelledJars||0);
    if(nzBox || nzJars || unlBox || unlJars){
      lines.push({
        varietal, size, unitsPerShipper: j.jarsInBox,
        nzLabelledShippers: nzBox, nzLabelledUnits: nzJars,
        unlabelledShippers: unlBox, unlabelledUnits: unlJars,
      });
    }
    if(chinaBox || chinaJars){
      lines.push({
        varietal: varietal+" (China)", size, unitsPerShipper: j.jarsInBox,
        nzLabelledShippers: chinaBox, nzLabelledUnits: chinaJars,
        unlabelledShippers: 0, unlabelledUnits: 0,
      });
    }
  });
  return lines;
}

async function submitPackingSpecExport(){
  const s = packingSpecState;
  const batch = db.blendBatches.find(b=>b.id===s.batchId);
  if(!batch) return;
  const packLines = jarsRowsToPackLines(s.batchId);
  const payload = {
    specNumber: s.specNumber, specDate: s.specDate, batchCode: batch.batchCode,
    summaryDescription: s.summaryDescription, drumsToMixText: drumsToMixText(s.batchId),
    honeyTests: s.honeyTests, processing: s.processing, jarsAndLids: s.jarsAndLids,
    labelsAndLabelling: s.labelsAndLabelling, awardLabel: s.awardLabel,
    bestBeforeDate: computeBbdFromSpecDate(s.specDate, s.bbdYears), mgo: s.mgo,
    palletAndDestination: s.palletAndDestination, timing: s.timing,
    packLines,
  };
  const result = await window.electronAPI.exportPackingSpec(payload);
  if(result.canceled) return;
  if(!result.ok){ showToast("Export failed \u2014 " + result.error); return; }
  advancePackingSpecSequence();
  savePackingSpecLastFields(s.batchId, s);
  showToast("Saved to " + result.filePath);
}

function renderPackingSpecModal(){
  let el = document.getElementById("packing-spec-modal-root");
  if(!packingSpecState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "packing-spec-modal-root"; document.body.appendChild(el); }
  const s = packingSpecState;
  const batch = db.blendBatches.find(b=>b.id===s.batchId);
  const field = (key,label,type)=>'<div class="form-field"><label>'+label+'</label><input type="'+(type||"text")+'" value="'+escapeAttr(s[key])+'" oninput="onPackingSpecField(\''+key+'\',this.value)"></div>';
  // Dropdown field that still works if the current value isn't one of the
  // preset options (e.g. something typed before this became a dropdown) --
  // it just adds the current value as its own selected option rather than
  // silently losing it, same safety the existing Processing dropdown
  // didn't have but should.
  const selectField = (key,label,options)=>{
    const opts = options.includes(s[key]) ? options : options.concat(s[key]?[s[key]]:[]);
    return '<div class="form-field"><label>'+label+'</label><select onchange="onPackingSpecField(\''+key+'\',this.value)">'+
      opts.map(o=>'<option value="'+escapeAttr(o)+'" '+(s[key]===o?"selected":"")+'>'+escapeAttr(o)+'</option>').join("")+
    '</select></div>';
  };

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closePackingSpecExport()">' +
      '<div class="modal-card" style="max-width:640px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Export Packing Spec \u2014 '+escapeAttr(batch?batch.batchCode:"")+'</h3><button class="modal-close" onclick="closePackingSpecExport()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<p style="font-size:12px;color:var(--text-2);margin:0 0 12px;">Spec #, Summary Description, MGO, Batch code, Drums to Mix, BBD, and Pack lines are pulled/auto-filled from the batch\u2019s own data. The other fields below remember what you last typed for this specific batch (pre-filled here, still editable) \u2014 they only save once you actually export.</p>' +
          '<div class="form-grid">' +
            field("specNumber","Spec #") +
            '<div class="form-field"><label>Date</label><input type="date" value="'+escapeAttr(s.specDate)+'" onchange="onPackingSpecSpecDateChange(this.value)"></div>' +
            field("summaryDescription","Summary Description") +
            selectField("honeyTests","Honey Tests",["Yes","No"]) +
            '<div class="form-field"><label>Processing</label><select onchange="onPackingSpecField(\'processing\',this.value)">'+
              ["Raw","Raw Soft Set"].map(o=>'<option value="'+o+'" '+(s.processing===o?"selected":"")+'>'+o+'</option>').join("")+
            '</select></div>' +
            selectField("jarsAndLids","Jars & Lids",["We have some in stock","Need to order","None in stock"]) +
            selectField("labelsAndLabelling","Labels & labelling",["We have some in stock","Need to order","None in stock"]) +
            // BBD = Spec Date + this many years (default 4) -- editable
            // here, auto-recalculated whenever either this or the Spec
            // Date above changes. This is what actually gets written into
            // the exported document's BBD field now, not the batch's own
            // "Best Before" date picker (that stays exactly as it was,
            // for its own separate purpose on the BB Batch tab).
            '<div class="form-field"><label>BBD (years from Spec Date)</label>' +
              '<input type="number" step="1" min="0" value="'+s.bbdYears+'" onchange="onPackingSpecBbdYearsChange(this.value)">' +
              '<div class="hint" style="margin-top:4px;">BBD: '+(formatBbdPreview(computeBbdFromSpecDate(s.specDate, s.bbdYears))||"\u2014")+'</div>' +
            '</div>' +
            field("awardLabel","Award label") +
            field("mgo","MGO") +
            field("palletAndDestination","Pallet & Destination") +
            field("timing","Timing") +
          '</div>' +
        '</div>' +
        '<div class="modal-footer"><button class="tb-btn" onclick="closePackingSpecExport()">Cancel</button><button class="tb-btn primary" onclick="submitPackingSpecExport()">Export as Word Document</button></div>' +
      '</div>' +
    '</div>';
}

/* ---- Product manager (managed dropdown, same pattern as Manage Apiaries) ---- */

let productManagerState = null; // {search, addingNew} while the Manage products modal is open

function openProductManager(){ productManagerState = {search:"", addingNew:null, unitOverrides:{}}; renderProductManagerModal(); }
function closeProductManager(){ productManagerState = null; renderProductManagerModal(); }
function onProductManagerSearch(v){ productManagerState.search = v; renderProductManagerModal(); }

function startAddProduct(){
  productManagerState.addingNew = {name:"", kgPerJar:0};
  renderProductManagerModal();
}
// Which unit ("kg" or "g") a product's size FIELD is currently displayed/
// typed in -- purely a UI convenience, not stored on the product itself
// (kg_per_jar remains the one stored value either way). Defaults to
// whichever unit the existing formatProductSizeLabel would show (sub-1kg
// sizes default to grams), so a 250g product's field starts already
// showing "250" + "g" rather than the awkward "0.25" + "kg" -- but the
// person can flip the unit at any time without changing the underlying
// size.
function productSizeUnitFor(key, kgPerJar){
  if(productManagerState.unitOverrides && key in productManagerState.unitOverrides) return productManagerState.unitOverrides[key];
  const kg = Number(kgPerJar)||0;
  return (kg>0 && kg<1) ? "g" : "kg";
}
function setProductSizeUnit(key, unit){
  productManagerState.unitOverrides[key] = unit;
  renderProductManagerModal();
}
function cancelAddProduct(){ productManagerState.addingNew = null; renderProductManagerModal(); }
function onProductNewField(key, value){
  productManagerState.addingNew[key] = key==="kgPerJar" ? Number(value)||0 : value;
}
// Typed value is interpreted according to whichever unit that field is
// currently showing (grams or kg), then converted to kg for storage --
// entering "250" with the unit set to "g" ends up as kg_per_jar 0.25,
// exactly like typing "0.25" with the unit set to "kg" already did.
function onProductNewSizeInput(rawValue, unit){
  const num = Number(rawValue)||0;
  onProductNewField("kgPerJar", unit==="g" ? num/1000 : num);
}
function commitAddProduct(){
  const n = productManagerState.addingNew;
  if(!n.name.trim()){ showToast("Enter a product name."); return; }
  db.products.push({id:uuid(), name:n.name.trim(), kgPerJar:Number(n.kgPerJar)||0, active:true});
  productManagerState.addingNew = null;
  recordChange();
  renderProductManagerModal();
  renderWorkspace();
  showToast("Product added.");
}
function productManagerUpdate(id, key, value){
  const p = db.products.find(x=>x.id===id);
  if(!p) return;
  p[key] = key==="kgPerJar" ? Number(value)||0 : value;
  recordChange();
  renderWorkspace();
}
function productManagerUpdateSize(id, rawValue, unit){
  const num = Number(rawValue)||0;
  productManagerUpdate(id, "kgPerJar", unit==="g" ? num/1000 : num);
}
function toggleProductActive(id){
  const p = db.products.find(x=>x.id===id);
  if(!p) return;
  p.active = !p.active;
  recordChange();
  renderProductManagerModal();
  renderWorkspace();
}

function renderProductManagerModal(){
  let el = document.getElementById("product-manager-root");
  if(!productManagerState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "product-manager-root"; document.body.appendChild(el); }
  const q = productManagerState.search.trim().toLowerCase();
  const products = db.products.filter(p=>!q || p.name.toLowerCase().includes(q)).slice().sort((a,b)=>a.name.localeCompare(b.name));

  const newRowUnit = productManagerState.addingNew ? productSizeUnitFor("new", productManagerState.addingNew.kgPerJar) : "kg";
  const newRowSizeDisplay = productManagerState.addingNew ? (newRowUnit==="g" ? Math.round(Number(productManagerState.addingNew.kgPerJar)*1000) : productManagerState.addingNew.kgPerJar) : 0;
  const newRowHtml = productManagerState.addingNew ?
    '<tr class="new-row"><td><input type="text" placeholder="e.g. Pu-a-Tane 3kg" value="'+escapeAttr(productManagerState.addingNew.name)+'" onchange="onProductNewField(\'name\',this.value)"></td>' +
    '<td><div style="display:flex;gap:4px;align-items:center;"><input type="number" step="'+(newRowUnit==="g"?"1":"0.1")+'" value="'+newRowSizeDisplay+'" onchange="onProductNewSizeInput(this.value,\''+newRowUnit+'\')" style="width:70px"><select onchange="setProductSizeUnit(\'new\',this.value)" style="padding:2px;"><option value="kg" '+(newRowUnit==="kg"?"selected":"")+'>kg</option><option value="g" '+(newRowUnit==="g"?"selected":"")+'>g</option></select></div></td>' +
    '<td class="readonly"><span class="cell-pad">Active</span></td>' +
    '<td class="actions"><div class="row-actions">' +
      '<button class="icon-btn" title="Save" onclick="commitAddProduct()"><svg class="icon" viewBox="0 0 24 24" style="stroke:var(--green)"><path d="M20 6L9 17l-5-5"/></svg></button>' +
      '<button class="icon-btn danger" title="Cancel" onclick="cancelAddProduct()">'+ICONS.close+'</button>' +
    '</div></td></tr>' : '';

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeProductManager()">' +
      '<div class="modal-card" style="max-width:560px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><div><h3>Manage products</h3><div class="hint" style="font-family:var(--sans);">Add, rename, or deactivate packaged product SKUs</div></div><button class="modal-close" onclick="closeProductManager()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<div style="display:flex;justify-content:space-between;gap:10px;margin-bottom:10px;">' +
            '<input type="text" placeholder="Search products\u2026" value="'+escapeAttr(productManagerState.search)+'" oninput="onProductManagerSearch(this.value)" style="flex:1;padding:7px 9px;border:1px solid var(--border-strong);border-radius:6px;">' +
            '<button class="tb-btn primary" onclick="startAddProduct()">+ Add product</button>' +
          '</div>' +
          '<table class="grid"><thead><tr><th>Name</th><th>Size</th><th>Status</th><th></th></tr></thead><tbody>' +
            newRowHtml +
            products.map(p=>{
              const unit = productSizeUnitFor(p.id, p.kgPerJar);
              const sizeDisplay = unit==="g" ? Math.round(Number(p.kgPerJar)*1000) : p.kgPerJar;
              return '<tr style="'+(p.active===false?"opacity:.55":"")+'">' +
              '<td><input type="text" value="'+escapeAttr(p.name)+'" onchange="productManagerUpdate(\''+p.id+'\',\'name\',this.value)"></td>' +
              '<td><div style="display:flex;gap:4px;align-items:center;"><input type="number" step="'+(unit==="g"?"1":"0.1")+'" value="'+sizeDisplay+'" onchange="productManagerUpdateSize(\''+p.id+'\',this.value,\''+unit+'\')" style="width:70px"><select onchange="setProductSizeUnit(\''+p.id+'\',this.value)" style="padding:2px;"><option value="kg" '+(unit==="kg"?"selected":"")+'>kg</option><option value="g" '+(unit==="g"?"selected":"")+'>g</option></select></div></td>' +
              '<td><button type="button" class="status-toggle '+(p.active===false?"off":"on")+'" onclick="toggleProductActive(\''+p.id+'\')">'+(p.active===false?"Inactive":"Active")+'</button></td>' +
              '<td></td>' +
            '</tr>';
            }).join('') +
          '</tbody></table>' +
        '</div>' +
        '<div class="modal-footer"><button class="tb-btn" onclick="closeProductManager()">Close</button></div>' +
      '</div>' +
    '</div>';
}


// The 8 Blend Honey types -- shared by the Honey Type Candidates
// multi-select on Tutin/3in1/Pollen... actually 3in1 and Pollen only (see
// MODULES.threeInOne / MODULES.pollen below), the blend_batches.honey_type
// CHECK constraint in schema.sql, and the Blend Honey tab's own sub-tab
// navigation (see renderBlendHoney). One list, defined once, so the three
// places can't quietly drift out of sync with each other.
//
// Maunga and Nga Miere joined the original 6 as full sub-tabs 2026-08-05.
// They were deliberately EXCLUDED when first added (see schema.sql's
// blend_batches.honey_type comment for that earlier decision, kept as
// historical context -- it's now superseded by this explicit instruction
// to reverse it). Confirmed treatment: exactly like Puatane in every
// respect -- no dedicated pollen % column, no target metric, Auto-select
// runs weight-and-Tutin-only (see HONEY_TYPE_POLLEN_KEY /
// HONEY_TYPE_TARGET_METRIC in 04-blend-honey.js, both set to null for
// all three).
const HONEY_TYPES = ["Manuka","Tawari","Rewarewa","Puatane","Kanuka","Rata","Maunga","Nga Miere"];

// Now identical to HONEY_TYPES -- kept as a separate name (rather than
// deleting it and updating every call site) since "every valid honey
// type" and "every honey type with its own sub-tab" were two genuinely
// different concepts right up until this change made them the same set.
// If a future honey type is ever added WITHOUT its own sub-tab (reviving
// the pattern Maunga/Nga Miere used to follow), these two would need to
// diverge again -- this alias is what would need to change back into its
// own array at that point.
const ALL_VALID_HONEY_TYPES = HONEY_TYPES;

// Real batch codes follow a "BB" + date + suffix convention where the
// trailing letters denote honey type -- confirmed against real data (40
// real "P" batches, 45 "M", 25 "T", 23 "W", 13 "K", 10 "MR", 4 "MG", 3
// "R"). "PL" (Pua-a-Tane & Lime, 7 real batches) is folded into Puatane
// rather than tracked as its own type, per explicit instruction. This is
// treated as MORE authoritative than product-name/varietal text matching
// wherever both are available, since it's an explicit, fixed convention
// rather than an inferred guess from free text.
// A trailing single digit 1-5 on the suffix (e.g. "M2", "PL3") is a
// numbered variant of the same type, not a different one -- stripped
// before lookup so "BB2201M" and "BB2201M1"-"BB2201M5" all resolve the
// same way. "&"-combined codes (e.g. "BB2405P&PL", real historical
// pattern) are resolved by checking every side agrees on the same type;
// any mismatch or unrecognized side returns null rather than guessing.
const BATCH_CODE_SUFFIX_TO_HONEY_TYPE = {
  "P": "Puatane", "PL": "Puatane", "M": "Manuka", "MG": "Maunga",
  "T": "Tawari", "W": "Rewarewa", "MR": "Nga Miere", "K": "Kanuka", "R": "Rata",
};
function honeyTypeFromBatchCode(batchCode){
  const code = String(batchCode||"").trim();
  if(!code) return null;
  const parts = code.split("&").map(p=>p.trim());
  const firstMatch = parts[0].match(/^BB\d+([A-Za-z]+)[1-5]?$/);
  if(!firstMatch) return null;
  const types = [BATCH_CODE_SUFFIX_TO_HONEY_TYPE[firstMatch[1].toUpperCase()] || null];
  for(let i=1;i<parts.length;i++){
    const m = parts[i].match(/^([A-Za-z]+)[1-5]?$/);
    if(!m){ types.push(null); continue; }
    types.push(BATCH_CODE_SUFFIX_TO_HONEY_TYPE[m[1].toUpperCase()] || null);
  }
  if(types.some(t=>t===null)) return null;
  return types.every(t=>t===types[0]) ? types[0] : null;
}

// Parses a batch code's "BB" + 4-digit YYMM prefix into an actual date --
// per Jim's explicit confirmation, the first 2 digits are the year and
// the next 2 are the month (e.g. "2610" = October 2026); a trailing
// numbered variant (M2, PL3, etc.) is the same month, just made later --
// it never changes the derived date. Day is assumed the 15th of that
// month (batch codes don't encode a day at all, per explicit choice,
// 2026-12-07). Requires EXACTLY 4 digits right after "BB" (a real YYMM);
// any other shape (an irregular/historical code) returns null rather
// than guessing, same "don't guess an unrecognized shape" convention
// honeyTypeFromBatchCode itself uses just above. Deliberately a separate
// function from honeyTypeFromBatchCode -- that one parses the trailing
// letters, this one parses the leading digits -- so each stays
// single-purpose even though they read the same source string.
function batchMadeDateFromBatchCode(batchCode){
  const code = String(batchCode||"").trim().split("&")[0].trim();
  const m = code.match(/^BB(\d{2})(\d{2})[A-Za-z]+[1-5]?$/);
  if(!m) return null;
  const yy = Number(m[1]), mm = Number(m[2]);
  if(mm<1 || mm>12) return null;
  return (2000+yy)+"-"+String(mm).padStart(2,"0")+"-15";
}

// A batch's real-or-derived made-date: an explicit manual override
// (batch.madeDate, set via the batch card's "Made" field -- used to
// correct an irregular code, or add real day-level precision) always
// wins; otherwise it's derived from the batch code itself. Returns null
// when neither is available -- callers decide their own "date unknown"
// fallback (today, usually) rather than this function silently
// guessing one.
function batchMadeDate(batch){
  return batch.madeDate || batchMadeDateFromBatchCode(batch.batchCode) || null;
}

const MODULES = {
  harvest: {
    label:"Harvest", newLabel:"Add harvest line",
    // `frozen:true` columns always show in the main row; the rest collapse
    // into a click-to-expand detail row -- see design-decisions-log.md #24.
    // Picked Apiary/Honey Type/Boxes as the three most glanceable fields for
    // scanning a harvest list; easy to swap if a different set makes more
    // sense in practice. No new columns invented for this -- purely a
    // reorganization of the existing ones.
    columns:[
      {key:"harvestDate",label:"Harvest date",type:"date",width:120},
      {key:"apiarySiteId",label:"Apiary",type:"apiarySelect",width:220,frozen:true},
      {key:"honeyType",label:"Honey type",type:"lookupCombo",listKey:"honeyTypes",width:160,frozen:true},
      {key:"blendHoneyType",label:"Blend",type:"lookupCombo",listKey:"blends",width:150},
      {key:"boxType",label:"Box type",type:"select",options:["FD","3/4"],width:80},
      {key:"numberOfBoxes",label:"Boxes",type:"number",width:70,frozen:true},
      {key:"numberOfHives",label:"Hives",type:"number",width:70},
      {key:"quarantine",label:"Quarantine",type:"bool",width:100},
      {key:"rmpIdentifier",label:"RMP ID",type:"lookupCombo",listKey:"rmpIds",width:110},
      {key:"notes",label:"Notes",type:"text",width:220},
    ],
    getRows:(palletId)=>harvestRecordsForPallet(palletId),
    emptyBody:"No harvest lines recorded for this pallet yet. Add one to log where and when it was harvested.",
    // Popup-form card grouping (design-decisions-log.md #26) -- grouped by
    // *kind* of information, a deliberately different axis from the
    // table's frozen/collapsed split above (which groups by how important
    // a field is to glance at). formRequiredKeys drives which cards start
    // open by default: see formCardDefaultOpen().
    formRequiredKeys:["honeyType","numberOfBoxes"],
    formCards:[
      {title:"Harvest details", keys:["honeyType","blendHoneyType","boxType","numberOfBoxes","numberOfHives","quarantine"]},
      {title:"Location & source", keys:["apiarySiteId","harvestDate","rmpIdentifier"]},
      {title:"Notes", keys:["notes"]},
    ],
    newRow:(palletId)=>({id:null,palletId,apiarySiteId:db.apiarySites[0].id,harvestDate:new Date().toISOString().slice(0,10),honeyType:"",blendHoneyType:"",boxType:"FD",numberOfBoxes:0,numberOfHives:0,quarantine:0,rmpIdentifier:"MNZ01",notes:""}),
    save:(row)=>{
      if(row.id==null){ row.id = uuid(); db.harvestRecords.push(row); }
      else { Object.assign(harvestRecord(row.id), row); }
      recordChange();
    },
    remove:(id)=>{
      const eeIds = db.extractionEvents.filter(e=>e.harvestRecordId===id).map(e=>e.id);
      db.boxWeights = db.boxWeights.filter(w=>!eeIds.includes(w.extractionEventId));
      db.extractionEvents = db.extractionEvents.filter(e=>e.harvestRecordId!==id);
      db.harvestRecords = db.harvestRecords.filter(h=>h.id!==id);
      recordChange();
    },
  },
  extraction: {
    label:"Extraction", newLabel:"Add extraction session",
    columns:[
      {key:"harvestRecordId",label:"Harvest line",type:"harvestSelect",width:240,frozen:true},
      {key:"tankNumber",label:"Tank #",type:"lookupCombo",listKey:"tanks",width:120,frozen:true},
      {key:"extractionDate",label:"Extraction Date",type:"date",width:130},
      {key:"boxesExtracted",label:"Boxes Extracted",type:"number",width:110,frozen:true},
      {key:"boxesNotExtracted",label:"Not extracted",type:"number",width:110},
      {key:"remaining",label:"Remaining",type:"computedRemaining",width:90,frozen:true},
      {key:"reasonNotes",label:"Reason / notes",type:"text",width:220},
    ],
    getRows:(palletId)=>extractionEventsForPallet(palletId),
    emptyBody:"No extraction sessions recorded yet for this pallet. Add one once boxes go into a tank.",
    formRequiredKeys:["tankNumber"],
    formCards:[
      {title:"Session details", keys:["harvestRecordId","tankNumber","extractionDate"]},
      {title:"Box counts", keys:["boxesExtracted","boxesNotExtracted"]},
      {title:"Notes", keys:["reasonNotes"]},
    ],
    newRow:(palletId)=>{
      const hrs = harvestRecordsForPallet(palletId);
      return {id:null,harvestRecordId:hrs.length?hrs[0].id:null,tankNumber:"",extractionDate:new Date().toISOString().slice(0,10),boxesExtracted:0,boxesNotExtracted:0,reasonNotes:""};
    },
    save:(row)=>{
      const check = checkBoxCount(row.harvestRecordId, row.boxesExtracted, row.boxesNotExtracted, row.id==null?null:row.id);
      if(!check.ok){ showToast(check.message); return false; }
      if(row.id==null){ row.id = uuid(); db.extractionEvents.push(row); }
      else { Object.assign(extractionEvent(row.id), row); }
      recordChange();
      return true;
    },
    remove:(id)=>{
      db.boxWeights = db.boxWeights.filter(w=>w.extractionEventId!==id);
      db.extractionEvents = db.extractionEvents.filter(e=>e.id!==id);
      recordChange();
    },
  },
  weights: {
    label:"Weights", newLabel:"Add weight sample",
    columns:[
      {key:"extractionEventId",label:"Extraction session",type:"extractionSelect",width:260,frozen:true},
      {key:"fullBoxWeightKg",label:"Full weight (kg)",type:"number",step:"0.1",width:130,frozen:true},
      {key:"wetBoxWeightKg",label:"Wet weight (kg)",type:"number",step:"0.1",width:130,frozen:true},
      {key:"netWeightKg",label:"Net Kg PerBox",type:"computedNet",width:120,frozen:true},
      {key:"totalNetWeightKg",label:"Total Net Weight (Kg)",type:"computedTotalNet",width:170},
    ],
    getRows:(palletId)=>boxWeightsForPallet(palletId),
    emptyBody:"No weight samples recorded yet for this pallet's extraction sessions.",
    formRequiredKeys:["fullBoxWeightKg","wetBoxWeightKg"],
    formCards:[
      {title:"Weight details", keys:["extractionEventId","fullBoxWeightKg","wetBoxWeightKg"]},
    ],
    newRow:(palletId)=>{
      const ees = extractionEventsForPallet(palletId).filter(e=>!db.boxWeights.some(w=>w.extractionEventId===e.id));
      return {id:null,extractionEventId:ees.length?ees[0].id:null,fullBoxWeightKg:0,wetBoxWeightKg:0};
    },
    save:(row)=>{
      const check = checkWetWeight(row.fullBoxWeightKg, row.wetBoxWeightKg);
      if(!check.ok){ showToast(check.message); return false; }
      if(row.id==null){ row.id = uuid(); db.boxWeights.push(row); }
      else { Object.assign(db.boxWeights.find(w=>w.id===row.id), row); }
      recordChange();
      return true;
    },
    remove:(id)=>{ db.boxWeights = db.boxWeights.filter(w=>w.id!==id); recordChange(); },
  },
  drums: {
    label:"Drums", newLabel:"Add drum",
    // Tank # drives applyTankBatchAutoFill() (see helper above) via
    // commitLookupSelection -- picking or typing a Tank Number here
    // fills Apiary/Site/Dates/Varietal/Blend/Source from whatever
    // Extraction records already exist against that tank. Those trace
    // columns stay frozen:false / not in the glance row on purpose --
    // Drum ID, Tank #, and Net Weight are what someone scanning a long
    // drum list actually needs at a glance; the trace detail is one
    // click away, same collapse pattern as Harvest/Extraction use.
    columns:[
      {key:"tankNumber",label:"Tank #",type:"lookupCombo",listKey:"tanks",width:120,frozen:true},
      {key:"drumNumber",label:"Drum #",type:"text",width:100,frozen:true},
      {key:"drumOrBucket",label:"Type",type:"select",options:["Drum","Bucket"],width:90},
      {key:"dateOfDrum",label:"Date of Drum",type:"date",width:120},
      {key:"netWeightKg",label:"Net Wt (kg)",type:"number",step:"0.1",width:100,frozen:true},
      {key:"grossWeightKg",label:"Gross Wt (kg)",type:"number",step:"0.1",width:110},
      {key:"drumWeightKg",label:"Drum Wt (kg)",type:"number",step:"0.1",width:110},
      {key:"grade",label:"Grade",type:"text",width:110},
      {key:"colour",label:"Colour",type:"text",width:100},
      {key:"apiaryNumber",label:"Apiary Number",type:"text",width:130},
      {key:"siteName",label:"Site",type:"text",width:150},
      {key:"dateOfHarvest",label:"Date of Harvest",type:"text",width:150},
      {key:"dateOfExtraction",label:"Date of Extraction",type:"text",width:150},
      {key:"varietalBK",label:"Varietal-BK",type:"text",width:130},
      {key:"blendHoneyType",label:"Blend Honey",type:"text",width:130},
      {key:"source1",label:"Source 1",type:"text",width:150},
      {key:"source2",label:"Source 2",type:"text",width:150},
      {key:"boxNumber",label:"Box # (sum extracted)",type:"number",width:130},
      {key:"notes",label:"Notes",type:"text",width:200},
    ],
    getRows:()=>drumsForTank(state.selectedTankNumber),
    emptyBody:"No drums recorded for this pallet yet. Add one once honey has gone into a drum or bucket.",
    formRequiredKeys:["tankNumber"],
    formCards:[
      {title:"Drum details", keys:["tankNumber","drumOrBucket","drumNumber","dateOfDrum"]},
      {title:"Weights & grading", keys:["grossWeightKg","netWeightKg","drumWeightKg","colour","grade"]},
      {title:"Tank trace (auto-filled from Extraction)", keys:["apiaryNumber","siteName","dateOfHarvest","dateOfExtraction","varietalBK","blendHoneyType","source1","source2","boxNumber"]},
      {title:"Notes", keys:["notes"]},
    ],
    newRow:()=>({
      id:null, palletId: EXTERNAL_DRUMS_PALLET_ID, tankNumber: state.selectedTankNumber||"", drumOrBucket:"Drum", drumNumber:"", boxNumber:0,
      dateOfDrum:new Date().toISOString().slice(0,10), grossWeightKg:0, netWeightKg:0, drumWeightKg:0,
      colour:"", grade:"", notes:"",
      apiaryNumber:"", siteName:"", dateOfHarvest:"", dateOfExtraction:"",
      varietalBK:"", blendHoneyType:"", source1:"", source2:"",
    }),
    save:(row)=>{
      ensureExternalDrumsPallet();
      if(row.id==null){ row.id = uuid(); db.drums.push(row); }
      else { Object.assign(db.drums.find(d=>d.id===row.id), row); }
      recordChange();
      return true;
    },
    remove:(id)=>{
      db.tutinTests = db.tutinTests.filter(t=>t.drumId!==id); // cascade, matches schema's ON DELETE CASCADE
      db.threeInOneTests = db.threeInOneTests.filter(t=>t.drumId!==id); // same cascade for three_in_one_tests
      db.pollenTests = db.pollenTests.filter(t=>t.drumId!==id); // same cascade for pollen_tests
      db.otherTests = db.otherTests.filter(t=>t.drumId!==id); // same cascade for other_tests
      db.drums = db.drums.filter(d=>d.id!==id);
      recordChange();
    },
  },
  tutin: {
    label:"Tutin", newLabel:"Add Tutin test",
    // drumId drives the Tank # auto-fill (onFormInput's tutin/drumId
    // branch) the same way Tank Number drives Drums' own auto-fill --
    // pick a drum, its Tank # comes along for free. tutinPassFail is a
    // GENERATED SQL column (see schema.sql), so it never appears in
    // formCards -- there's nothing to type, it's computed the moment
    // Tutin Result and MRL limit are known. The live preview (see
    // formPreviewHtml) shows the same Pass/Fail before save, since the
    // generated column only exists once the row actually lands in SQLite.
    columns:[
      {key:"tankNumber",label:"Tank #",type:"readonlyText",width:110,frozen:true},
      {key:"drumId",label:"Drum",type:"drumSelect",width:220,frozen:true},
      {key:"testDate",label:"Date",type:"date",width:120,frozen:true},
      {key:"tutinResult",label:"Tutin Result (mg/kg)",type:"number",step:"0.01",width:160,frozen:true},
      {key:"mrlTutinLimit",label:"MRL-Tutin limit",type:"number",step:"0.01",width:130,frozen:true},
      {key:"tutinPassFail",label:"Pass/Fail",type:"computedTutinPassFail",width:100,frozen:true},
      {key:"notes",label:"Notes",type:"text",width:220},
    ],
    getRows:()=>withDrumPlaceholders(state.selectedTankNumber, tutinTestsForTank(state.selectedTankNumber)),
    emptyBody:"No drums recorded for this tank yet.",
    formRequiredKeys:["drumId","tutinResult"],
    formCards:[
      {title:"Tutin test", keys:["drumId","tankNumber","testDate","tutinResult","mrlTutinLimit"]},
      {title:"Notes", keys:["notes"]},
    ],
    newRow:(palletId)=>{
      const first = firstDrumForCurrentTankScope();
      return {
        id:null, palletId: first?first.palletId:EXTERNAL_DRUMS_PALLET_ID, drumId: first?first.id:null, tankNumber: first?first.tankNumber:(state.selectedTankNumber||""),
        testDate: new Date().toISOString().slice(0,10),
        tutinResult:0, mrlTutinLimit:0.7, notes:"", pdfAttachmentId:null,
      };
    },
    save:(row)=>{
      if(row.id==null){ row.id = uuid(); db.tutinTests.push(row); }
      else { Object.assign(db.tutinTests.find(t=>t.id===row.id), row); }
      recordChange();
      return true;
    },
    remove:(id)=>{ db.tutinTests = db.tutinTests.filter(t=>t.id!==id); recordChange(); },
  },
  threeInOne: {
    label:"3in1", newLabel:"Add 3in1 test",
    // Same drumId -> Tank # auto-fill wiring as Tutin (see onFormInput's
    // threeInOne/drumId branch). A row's forecastTableJson (the lab's own
    // storage-forecast grid, when its report included one -- see
    // schema.sql's comment on three_in_one_tests.forecast_table_json) is
    // imported and stored (24-three-in-one-pdf-import.js); the grid shows
    // a found/not-found summary column ("forecastTableStatus" cell type,
    // 14-grid-rendering.js) and a row-actions button opens the full
    // read-only table (openLabForecastPreview(), 25-tutin-pdf-preview.js)
    // -- added 2026-12-15. Read-only/reference display only, same as the
    // column itself: it doesn't feed this tab's own Current/Forecast
    // calculations either way.
    //
    // efficiencyPct: null means "auto" -- computed from this row's own
    // DHA:MGO ratio (effFromRatio(), 08-forecast-models.js) every time a
    // forecast is calculated. A real number here means the user has
    // deliberately overridden that, same "null = auto, set = manual
    // override" convention as honey_type_manual_override. Changed
    // 2026-12-15 -- newRow() used to default this to a flat 15.
    columns:[
      {key:"tankNumber",label:"Tank #",type:"readonlyText",width:110,frozen:true},
      {key:"drumId",label:"Drum",type:"drumSelect",width:220,frozen:true},
      {key:"testDate",label:"Date",type:"date",width:120,frozen:true},
      {key:"dha",label:"DHA (mg/kg)",type:"number",step:"0.1",width:120,frozen:true},
      {key:"mgo",label:"MGO (mg/kg)",type:"number",step:"0.1",width:120,frozen:true},
      {key:"dhaMgoRatio",label:"DHA:MG Ratio",type:"number",step:"0.1",width:120},
      {key:"npa",label:"NPA (%w/v phenol eq.)",type:"number",step:"0.1",width:160},
      {key:"hmf",label:"HMF (mg/kg)",type:"number",step:"0.1",width:120},
      {key:"efficiencyPct",label:"DHA\u2192MGO Efficiency % (blank = auto)",type:"number",step:"1",width:170},
      {key:"honeyTypeCandidates",label:"Honey Type Candidates",type:"multiSelect",options:ALL_VALID_HONEY_TYPES,width:260},
      {key:"pdfAttachmentId",label:"Lab Report PDF",type:"pdfAttach",width:220},
      {key:"forecastTableJson",label:"Lab Forecast Table",type:"forecastTableStatus",width:170},
      {key:"notes",label:"Notes",type:"text",width:220},
    ],
    getRows:()=>withDrumPlaceholders(state.selectedTankNumber, threeInOneTestsForTank(state.selectedTankNumber)),
    emptyBody:"No drums recorded for this tank yet.",
    formRequiredKeys:["drumId"],
    formCards:[
      {title:"3in1 test", keys:["drumId","tankNumber","testDate","dha","mgo","dhaMgoRatio","npa","hmf"]},
      {title:"MGO forecast", keys:["efficiencyPct"]},
      {title:"Blend Honey", keys:["honeyTypeCandidates"]},
      {title:"Lab Report PDF", keys:["pdfAttachmentId"]},
      {title:"Notes", keys:["notes"]},
    ],
    newRow:(palletId)=>{
      const first = firstDrumForCurrentTankScope();
      return {
        id:null, palletId: first?first.palletId:EXTERNAL_DRUMS_PALLET_ID, drumId: first?first.id:null, tankNumber: first?first.tankNumber:(state.selectedTankNumber||""),
        testDate: new Date().toISOString().slice(0,10),
        dha:0, mgo:0, dhaMgoRatio:0, npa:0, hmf:0, forecastTableJson:null, efficiencyPct:null, honeyTypeCandidates:"[]", notes:"", pdfAttachmentId:null,
      };
    },
    save:(row)=>{
      if(row.id==null){ row.id = uuid(); db.threeInOneTests.push(row); }
      else { Object.assign(db.threeInOneTests.find(t=>t.id===row.id), row); }
      recordChange();
      return true;
    },
    remove:(id)=>{ db.threeInOneTests = db.threeInOneTests.filter(t=>t.id!==id); recordChange(); },
  },
  pollen: {
    label:"Pollen", newLabel:"Add Pollen test",
    // Same drumSelect/Tank # auto-fill wiring as Tutin and 3in1. The ~26
    // named floral pollen type columns match the fixed vocabulary used by
    // every real Analytica/ALS pollen report seen so far (see
    // schema.sql's comment above CREATE TABLE pollen_tests) --
    // deliberately a flat, explicit list rather than something
    // data-driven, since the type set itself is stable and known.
    columns:[
      {key:"tankNumber",label:"Tank #",type:"readonlyText",width:110,frozen:true},
      {key:"drumId",label:"Drum",type:"drumSelect",width:220,frozen:true},
      {key:"testDate",label:"Date",type:"date",width:120,frozen:true},
      {key:"rewarewa",label:"Rewarewa %",type:"number",step:"0.1",width:110,frozen:true},
      {key:"tawari",label:"Tawari %",type:"number",step:"0.1",width:100,frozen:true},
      {key:"kanuka",label:"Kanuka % (historical)",type:"number",step:"0.1",width:160,frozen:true},
      {key:"clover",label:"Clover %",type:"number",step:"0.1",width:100,frozen:true},
      {key:"manukaKanuka",label:"Manuka/Kanuka %",type:"number",step:"0.1",width:130},
      {key:"trefoil",label:"Trefoil %",type:"number",step:"0.1",width:100},
      {key:"kamahi",label:"Kamahi %",type:"number",step:"0.1",width:100},
      {key:"rataPohutukawa",label:"Rata/Pohutukawa %",type:"number",step:"0.1",width:140},
      {key:"hinau",label:"Hinau %",type:"number",step:"0.1",width:100},
      {key:"rubus",label:"Rubus %",type:"number",step:"0.1",width:100},
      {key:"tawheowheo",label:"Tawheowheo %",type:"number",step:"0.1",width:120},
      {key:"willow",label:"Willow %",type:"number",step:"0.1",width:100},
      {key:"fiveFinger",label:"Five Finger %",type:"number",step:"0.1",width:120},
      {key:"heath",label:"Heath %",type:"number",step:"0.1",width:100},
      {key:"carrotFennel",label:"Carrot/Fennel %",type:"number",step:"0.1",width:130},
      {key:"dandelion",label:"Dandelion %",type:"number",step:"0.1",width:110},
      {key:"flax",label:"Flax %",type:"number",step:"0.1",width:90},
      {key:"wattle",label:"Wattle %",type:"number",step:"0.1",width:100},
      {key:"gorse",label:"Gorse %",type:"number",step:"0.1",width:100},
      {key:"karaka",label:"Karaka %",type:"number",step:"0.1",width:100},
      {key:"matagouri",label:"Matagouri %",type:"number",step:"0.1",width:110},
      {key:"southernBeech",label:"Southern Beech %",type:"number",step:"0.1",width:140},
      {key:"pigeonwood",label:"Pigeonwood %",type:"number",step:"0.1",width:120},
      {key:"cabbageCrops",label:"Cabbage/Crops %",type:"number",step:"0.1",width:130},
      {key:"daisyThistle",label:"Daisy/Thistle %",type:"number",step:"0.1",width:130},
      {key:"mintThymeLavender",label:"Mint/Thyme/Lavender %",type:"number",step:"0.1",width:170},
      {key:"vipersBugloss",label:"Vipers Bugloss %",type:"number",step:"0.1",width:140},
      {key:"manuka",label:"Manuka % (historical)",type:"number",step:"0.1",width:160},
      {key:"tawheroKamahi",label:"Tawhero/Kamahi %",type:"number",step:"0.1",width:150},
      {key:"quintinia",label:"Quintinia %",type:"number",step:"0.1",width:110},
      {key:"pennyRoyal",label:"PennyRoyal %",type:"number",step:"0.1",width:120},
      {key:"apaiacae",label:"Apaiacae %",type:"number",step:"0.1",width:110},
      {key:"lotus",label:"Lotus %",type:"number",step:"0.1",width:100},
      {key:"mahoeMelicytus",label:"Mahoe Melicytus %",type:"number",step:"0.1",width:150},
      {key:"pittosporum",label:"Pittosporum %",type:"number",step:"0.1",width:130},
      {key:"ranunculus",label:"Ranunculus %",type:"number",step:"0.1",width:120},
      {key:"unidentifiedPct",label:"Unidentified %",type:"number",step:"0.1",width:120},
      {key:"nonNectarPct",label:"Non-nectar %",type:"number",step:"0.1",width:120},
      {key:"totalPollenCounted",label:"Total Pollen Counted",type:"number",step:"1",width:150},
      {key:"pollenConcentration",label:"Pollen Concentration (/10g)",type:"number",step:"1",width:180},
      {key:"honeyTypeCandidates",label:"Honey Type Candidates",type:"multiSelect",options:ALL_VALID_HONEY_TYPES,width:260},
      {key:"notes",label:"Notes",type:"text",width:220},
    ],
    getRows:()=>withDrumPlaceholders(state.selectedTankNumber, pollenTestsForTank(state.selectedTankNumber)),
    emptyBody:"No drums recorded for this tank yet.",
    formRequiredKeys:["drumId"],
    formCards:[
      {title:"Pollen test", keys:["drumId","tankNumber","testDate"]},
      {title:"Top floral sources", keys:["rewarewa","manukaKanuka","clover","trefoil","kamahi","rataPohutukawa","hinau","rubus","tawheowheo","willow","fiveFinger","tawari","heath"]},
      {title:"Other floral sources", keys:["carrotFennel","dandelion","flax","wattle","gorse","karaka","matagouri","southernBeech","pigeonwood","cabbageCrops","daisyThistle","mintThymeLavender","vipersBugloss"]},
      {title:"Historical pollen types", keys:["manuka","kanuka","tawheroKamahi","quintinia","pennyRoyal","apaiacae","lotus","mahoeMelicytus","pittosporum","ranunculus"]},
      {title:"Summary", keys:["unidentifiedPct","nonNectarPct","totalPollenCounted","pollenConcentration"]},
      {title:"Blend Honey", keys:["honeyTypeCandidates"]},
      {title:"Notes", keys:["notes"]},
    ],
    newRow:(palletId)=>{
      const first = firstDrumForCurrentTankScope();
      const zeroFields = {};
      ["rubus","clover","kamahi","trefoil","rataPohutukawa","hinau","fiveFinger","heath","willow",
       "cabbageCrops","carrotFennel","daisyThistle","dandelion","flax","gorse","karaka","manukaKanuka",
       "matagouri","mintThymeLavender","pigeonwood","rewarewa","southernBeech","tawari","tawheowheo",
       "vipersBugloss","wattle","unidentifiedPct","nonNectarPct","totalPollenCounted","pollenConcentration",
       "manuka","kanuka","tawheroKamahi","quintinia","pennyRoyal","apaiacae","lotus","mahoeMelicytus","pittosporum","ranunculus"
      ].forEach(k=>{ zeroFields[k] = 0; });
      return {
        id:null, palletId: first?first.palletId:EXTERNAL_DRUMS_PALLET_ID, drumId: first?first.id:null, tankNumber: first?first.tankNumber:(state.selectedTankNumber||""),
        testDate: new Date().toISOString().slice(0,10),
        ...zeroFields, honeyTypeCandidates:"[]", notes:"", pdfAttachmentId:null,
      };
    },
    save:(row)=>{
      if(row.id==null){ row.id = uuid(); db.pollenTests.push(row); }
      else { Object.assign(db.pollenTests.find(t=>t.id===row.id), row); }
      recordChange();
      return true;
    },
    remove:(id)=>{ db.pollenTests = db.pollenTests.filter(t=>t.id!==id); recordChange(); },
  },
  otherTest: {
    label:"Other Test", newLabel:"Add Other Test",
    // Covers 5 otherwise-homeless test types (Microbiology, C4 Sugars,
    // Glyphosate, MPI Manuka Attributes, MPI Manuka Classification) in
    // one module via testType as a discriminator, rather than a
    // dedicated module per type -- see schema.sql's comment above CREATE
    // TABLE other_tests. The formCards below use showWhen (see
    // renderModalBody) keyed on data.testType so the form only shows
    // whichever domain's fields are actually relevant; onFormInput's
    // otherTest/testType branch re-renders the form the moment the type
    // changes, same mechanism as the drumId auto-fill hooks.
    columns:[
      {key:"tankNumber",label:"Tank #",type:"readonlyText",width:110,frozen:true},
      {key:"drumId",label:"Drum",type:"drumSelect",width:220,frozen:true},
      {key:"testDate",label:"Date",type:"date",width:120,frozen:true},
      {key:"testType",label:"Test Type",type:"select",options:["Microbiology","C4 Sugars","Glyphosate","MPI Manuka Attributes","MPI Manuka Classification"],width:180,frozen:true},
      {key:"aerobicPlateCount",label:"Aerobic Plate Count (cfu/g)",type:"number",step:"1",width:190},
      {key:"c4WholeHoney",label:"\u03b4\u00b9\u00b3C Whole Honey (\u2030)",type:"number",step:"0.01",width:170},
      {key:"c4ProteinExtract",label:"\u03b4\u00b9\u00b3C Protein Extract (\u2030)",type:"number",step:"0.01",width:180},
      {key:"c4Difference",label:"Difference (\u2030)",type:"number",step:"0.01",width:130},
      {key:"c4Percent",label:"%C4 Sugars",type:"number",step:"0.1",width:110},
      {key:"glyphosatePanel",label:"Panel",type:"select",options:["Standard","Trace"],width:110},
      {key:"glyphosate",label:"Glyphosate (mg/kg)",type:"number",step:"0.001",width:150},
      {key:"glufosinate",label:"Glufosinate (mg/kg)",type:"number",step:"0.001",width:150},
      {key:"ampa",label:"AMPA (mg/kg)",type:"number",step:"0.001",width:130},
      {key:"mpi3pla",label:"3-PLA (mg/kg)",type:"number",step:"0.1",width:130},
      {key:"mpi2map",label:"2'-MAP (mg/kg)",type:"number",step:"0.1",width:130},
      {key:"mpi2mba",label:"2-MBA (mg/kg)",type:"number",step:"0.1",width:130},
      {key:"mpi4hpla",label:"4-HPLA (mg/kg)",type:"number",step:"0.1",width:130},
      {key:"mpiClassification",label:"MPI Classification",type:"text",width:180},
      {key:"mpiDnaCq",label:"Manuka DNA (Cq)",type:"number",step:"0.01",width:150},
      {key:"notes",label:"Notes",type:"text",width:220},
    ],
    getRows:()=>otherTestsForTank(state.selectedTankNumber),
    emptyBody:"No Other Tests recorded for this tank yet. Add one once a drum has been lab-tested for Microbiology, C4 Sugars, Glyphosate, or an MPI Manuka panel.",
    formRequiredKeys:["drumId","testType"],
    formCards:[
      {title:"Test details", keys:["drumId","tankNumber","testDate","testType"]},
      {title:"Microbiology", keys:["aerobicPlateCount"], showWhen:(data)=>data.testType==="Microbiology"},
      {title:"C4 Sugars", keys:["c4WholeHoney","c4ProteinExtract","c4Difference","c4Percent"], showWhen:(data)=>data.testType==="C4 Sugars"},
      {title:"Glyphosate", keys:["glyphosatePanel","glyphosate","glufosinate","ampa"], showWhen:(data)=>data.testType==="Glyphosate"},
      {title:"MPI Manuka Attributes", keys:["mpi3pla","mpi2map","mpi2mba","mpi4hpla"], showWhen:(data)=>data.testType==="MPI Manuka Attributes"},
      {title:"MPI Manuka Classification", keys:["mpiClassification","mpiDnaCq"], showWhen:(data)=>data.testType==="MPI Manuka Classification"},
      {title:"Notes", keys:["notes"]},
    ],
    newRow:(palletId)=>{
      const first = firstDrumForCurrentTankScope();
      return {
        id:null, palletId: first?first.palletId:EXTERNAL_DRUMS_PALLET_ID, drumId: first?first.id:null, tankNumber: first?first.tankNumber:(state.selectedTankNumber||""),
        testDate: new Date().toISOString().slice(0,10), testType: "Microbiology",
        aerobicPlateCount:0, c4WholeHoney:0, c4ProteinExtract:0, c4Difference:0, c4Percent:0,
        glyphosatePanel:"Standard", glyphosate:0, glufosinate:0, ampa:0,
        mpi3pla:0, mpi2map:0, mpi2mba:0, mpi4hpla:0, mpiClassification:"", mpiDnaCq:0,
        notes:"", pdfAttachmentId:null,
      };
    },
    save:(row)=>{
      if(row.id==null){ row.id = uuid(); db.otherTests.push(row); }
      else { Object.assign(db.otherTests.find(t=>t.id===row.id), row); }
      recordChange();
      return true;
    },
    remove:(id)=>{ db.otherTests = db.otherTests.filter(t=>t.id!==id); recordChange(); },
  },
};

let formState = null; // {module, isNew, data} while the popup form is open
let formOpenCards = new Set(); // indices into mod.formCards currently expanded -- see computeDefaultOpenCards()
let openComboId = null; // id of the currently open searchable dropdown, if any
let comboContext = {}; // comboId -> {type:'grid'|'form', rowId, isNew, value}
let managerState = null; // {search, addingNew} while the Manage apiaries modal is open
// Shed-floor guard against accidental destructive actions (pallet cascade
// delete, pallet rename, full data reset). This is a misclick guard, NOT
// real security -- anyone who views the page source can read this string.
// `let`, not `const`: in the Electron app, this is loaded from (and can be
// changed via) the local database at startup -- see
// design-decisions-log.md #27 -- so a password change doesn't need a new
// build. This hardcoded value is the default for a fresh install, and the
// only value ever used in the browser-artifact deployment (no persistence
// there to load a changed value from).
let ADMIN_PASSWORD = "manawa2026";

// Electron has never supported window.prompt() at all (alert()/confirm()
// work; prompt() is an official, permanent Electron "wontfix" -- see
// design-decisions-log.md #28) -- it silently does nothing, which is why
// every password-gated action (Reset, pallet rename/delete, creating a new
// Extraction/Weight record) appeared to do nothing after the first
// confirm() dialog in the real Electron app, despite working fine in the
// browser prototype and in every jsdom-based test (jsdom *does* support
// mocking prompt(), which is exactly why this never surfaced there). This
// custom modal replaces every prompt() call in the app with something that
// actually works identically in both deployments. Necessarily async, since
// a real modal can't block like the native dialog did -- every caller
// below is converted to match.
let textPromptState = null; // {message, resolve, isPassword} while this modal is open
function showTextPrompt(message, isPassword){
  return new Promise((resolve) => {
    textPromptState = {message, resolve, isPassword: !!isPassword};
    renderTextPromptModal();
  });
}
function renderTextPromptModal(){
  let el = document.getElementById("text-prompt-modal-root");
  if(!textPromptState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "text-prompt-modal-root"; document.body.appendChild(el); }
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) cancelTextPrompt()">' +
      '<div class="modal-card" style="max-width:380px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><div><h3>'+escapeAttr(textPromptState.message)+'</h3></div>' +
          '<button class="modal-close" onclick="cancelTextPrompt()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body"><div class="form-grid">' +
          '<div class="form-field full"><input type="'+(textPromptState.isPassword?"password":"text")+'" id="text-prompt-input" autocomplete="off" onkeydown="if(event.key===\'Enter\'){event.preventDefault();submitTextPrompt();}"></div>' +
        '</div></div>' +
        '<div class="modal-footer"><div class="tb-spacer"></div>' +
          '<button class="tb-btn" onclick="cancelTextPrompt()">Cancel</button>' +
          '<button class="tb-btn primary" onclick="submitTextPrompt()">OK</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  const input = el.querySelector("#text-prompt-input");
  if(input) input.focus();
}
function submitTextPrompt(){
  const val = document.getElementById("text-prompt-input").value;
  const resolve = textPromptState.resolve;
  textPromptState = null;
  renderTextPromptModal();
  resolve(val);
}
function cancelTextPrompt(){
  const resolve = textPromptState.resolve;
  textPromptState = null;
  renderTextPromptModal();
  resolve(null);
}

async function confirmAdminPassword(actionLabel){
  const entered = await showTextPrompt(actionLabel + " requires the admin password:", true);
  if(entered === null) return false; // cancelled
  if(entered !== ADMIN_PASSWORD){ showToast("Incorrect password \u2014 action cancelled."); return false; }
  return true;
}

// Extraction and Weight records require admin authorization to CREATE (not
// to view or edit existing ones -- see 06-features/creation-audit-log.md).
// Harvest is unaffected. Stamps createdBy/createdAt onto the row the moment
// authorization succeeds, so the audit trail reflects when creation was
// actually authorized, not whenever the user happens to click Save.
function moduleRequiresCreationPassword(moduleKey){
  return moduleKey==="extraction" || moduleKey==="weights";
}

async function authorizeNewRecord(moduleKey, row){
  if(!moduleRequiresCreationPassword(moduleKey)) return true;
  if(!(await confirmAdminPassword("Creating a new "+MODULES[moduleKey].label+" record"))) return false;
  row.createdBy = "Admin";
  row.createdAt = new Date().toISOString();
  return true;
}

let palletFormState = null; // {mode:'new'|'edit', originalPalletId, palletId, notes} while the pallet modal is open
let changePasswordState = null; // {current, next, confirm} while the change-password modal is open (Electron only -- design-decisions-log.md #27)
