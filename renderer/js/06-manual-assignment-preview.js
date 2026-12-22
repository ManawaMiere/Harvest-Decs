"use strict";

/* ============================= MANUAL ASSIGNMENT PREVIEW ============================= */

// Manually assigning a drum via the Candidate drums table's dropdown used
// to commit immediately on change. Per explicit instruction, this now
// opens a preview first -- assignDrumToBatch itself (the actual
// database write) is completely unchanged and only runs once confirmed.
let manualAssignPreviewState = null; // {drumId, batchId} while open

function previewManualAssignment(drumId, batchId){
  if(!batchId) return; // "-- choose a batch --" selected: nothing to preview
  manualAssignPreviewState = {drumId, batchId};
  renderManualAssignPreviewModal();
}
function cancelManualAssignment(){
  manualAssignPreviewState = null;
  renderManualAssignPreviewModal();
  renderWorkspace(); // resets the dropdown back to its unselected state
}
function confirmManualAssignment(){
  const s = manualAssignPreviewState;
  if(!s) return;
  manualAssignPreviewState = null;
  renderManualAssignPreviewModal();
  assignDrumToBatch(s.drumId, s.batchId);
}

function renderManualAssignPreviewModal(){
  let el = document.getElementById("manual-assign-preview-root");
  if(!manualAssignPreviewState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "manual-assign-preview-root"; document.body.appendChild(el); }
  const s = manualAssignPreviewState;
  const drum = db.drums.find(d=>d.id===s.drumId);
  const batch = db.blendBatches.find(b=>b.id===s.batchId);
  if(!drum || !batch){ manualAssignPreviewState = null; el.remove(); return; }

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) cancelManualAssignment()">' +
      '<div class="modal-card" style="max-width:440px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Confirm assignment</h3><button class="modal-close" onclick="cancelManualAssignment()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<p style="font-size:13px;margin:0 0 4px;">Assign <strong>Drum '+escapeAttr(drum.drumNumber||drum.id)+'</strong> (Tank '+escapeAttr(drum.tankNumber||"\u2014")+', '+fmtNum(drum.netWeightKg)+' kg) to:</p>' +
          '<p style="font-size:14px;font-weight:600;margin:6px 0 0;">'+escapeAttr(batch.batchCode)+'</p>' +
        '</div>' +
        '<div class="modal-footer"><button class="tb-btn" onclick="cancelManualAssignment()">Cancel</button><button class="tb-btn primary" onclick="confirmManualAssignment()">Confirm assignment</button></div>' +
      '</div>' +
    '</div>';
}
function removeDrumFromBatch(drumId){
  const drum = db.drums.find(d=>d.id===drumId);
  if(!drum) return;
  drum.blendBatchId = null;
  recordChange();
  renderWorkspace();
  showToast("Drum removed from batch.");
}
function updateBatchTargetPct(batchId, val){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(!batch) return;
  batch.targetPollenPct = val===""?null:Number(val);
  recordChange();
  renderWorkspace();
}
// Manual override for a batch's made-date (used by MGO (Current)'s
// projection) -- lets Jim correct/fill in a date for a batch whose code
// doesn't follow the standard "BB"+YYMM+suffix shape, or set a more
// precise day than the code's own 15th-of-month assumption
// (batchMadeDateFromBatchCode, 09-bb-batch.js). An empty value clears
// the override and falls back to the code-derived date again.
function updateBatchMadeDate(batchId, val){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(!batch) return;
  batch.madeDate = val || null;
  recordChange();
  renderWorkspace();
}
function deleteBlendBatch(batchId){
  if(!confirm("Delete this batch? Its member drums will be unassigned, not deleted. Any jars/packaging rows for this batch will be deleted too.")) return;
  db.drums.filter(d=>d.blendBatchId===batchId).forEach(d=>{ d.blendBatchId = null; });
  db.blendBatchJars = db.blendBatchJars.filter(j=>j.blendBatchId!==batchId); // cascade, matches schema's ON DELETE CASCADE
  db.blendBatches = db.blendBatches.filter(b=>b.id!==batchId);
  recordChange();
  renderWorkspace();
  showToast("Batch deleted; its drums are now unassigned candidates again.");
}

// CSV export for linking to the separate inventory app (per the
// screenshot's Product/Packaging table) -- that system's own API/import
// format isn't known, so this produces a plain, generic CSV of the
// batch's aggregate numbers and member drums, which can be handed to
// that system however it actually accepts data, rather than guessing at
// an integration that might not match its real import format.
function csvEscape(v){
  const s = v==null ? "" : String(v);
  return /[",\n]/.test(s) ? '"'+s.replace(/"/g,'""')+'"' : s;
}
function downloadCsv(filename, csvString){
  const blob = new Blob([csvString], {type:"text/csv;charset=utf-8;"});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
function exportBlendBatchCsv(batchId){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(!batch) return;
  const agg = computeBlendBatchAggregate(batch);
  const fp = blendForecastParamsFor(batch.id);
  const batchForecastMgo = computeBlendForecast(batch, fp.months, fp.k);
  const batchForecastDha = computeBlendDhaForecast(batch, fp.months, fp.k);
  const batchForecastHmf = computeBlendHmfForecast(batch, fp.months);
  const lines = [];

  // Two distinct export layouts, chosen by what this honey type is
  // actually gated on (HONEY_TYPE_TARGET_METRIC), not just "Manuka vs
  // everything else": Puatane/Maunga/Nga Miere have no pollen metric
  // either (targetMetric is null for them, same reason Manuka's own
  // Pollen %/Target Pollen % are always blank), so they get the same
  // MGO-style layout as Manuka rather than the pollen-style one -- only
  // Rewarewa/Tawari/Kanuka/Rata (targetMetric === "pollen") get that.
  // Per explicit instruction: the MGO-style layout drops Target Pollen %/
  // Pollen % entirely (dead weight when there's no pollen metric to
  // report) and keeps MGO/DHA/HMF/Forecast MGO/the MPI attribute totals;
  // the pollen-style layout is the mirror image -- drops MGO/DHA/HMF/the
  // MPI attribute totals (Manuka-specific data with no bearing on a
  // pollen-driven batch) and keeps Pollen %/Target Pollen %, adding a
  // per-drum Pollen % column the same way the MGO-style layout has a
  // per-drum MGO/DHA/HMF/Forecast MGO column.
  const isPollenType = HONEY_TYPE_TARGET_METRIC[batch.honeyType] === "pollen";
  const pollenKey = HONEY_TYPE_POLLEN_KEY[batch.honeyType];

  const batchHeader = isPollenType
    ? ["Batch Code","Honey Type","Target Pollen %","Total KG","Pollen %","Pollen Pass/Fail","Tutin","Tutin Pass/Fail"]
    : ["Batch Code","Honey Type","Total KG","Pollen Pass/Fail","MGO (Test)","MGO (Current)","Forecast MGO","DHA (Test)","DHA (Current)","Forecast DHA","HMF (Test)","HMF (Current)","Forecast HMF","Tutin","Tutin Pass/Fail","3-PLA (weighted)","2-MAP (weighted)","2-MBA (weighted)","4-HPLA (weighted)"];
  const batchRow = isPollenType
    ? [batch.batchCode, batch.honeyType, batch.targetPollenPct==null?"":batch.targetPollenPct, fmtNum(agg.totalKg),
       agg.pollenKey?fmtNum(agg.pollenPct):"N/A", agg.pollenPass==null?"":(agg.pollenPass?"Pass":"Fail"),
       fmtNum(agg.tutin,3), agg.tutinPass==null?"":(agg.tutinPass?"Pass":"Fail")]
    : [batch.batchCode, batch.honeyType, fmtNum(agg.totalKg), agg.pollenPass==null?"":(agg.pollenPass?"Pass":"Fail"),
       fmtNum(agg.mgo), fmtNum(agg.mgoCurrent), fmtNum(batchForecastMgo),
       fmtNum(agg.dha), fmtNum(agg.dhaCurrent), fmtNum(batchForecastDha),
       fmtNum(agg.hmf), fmtNum(agg.hmfCurrent), fmtNum(batchForecastHmf),
       fmtNum(agg.tutin,3), agg.tutinPass==null?"":(agg.tutinPass?"Pass":"Fail"),
       fmtNum(agg.mpi3pla), fmtNum(agg.mpi2map,2), fmtNum(agg.mpi2mba,2), fmtNum(agg.mpi4hpla,2)];

  lines.push(batchHeader.map(csvEscape).join(","));
  lines.push(batchRow.map(csvEscape).join(","));
  lines.push("");

  if(isPollenType){
    lines.push(["Drum Number","Tank Number","Net Weight (kg)","Pollen %"].map(csvEscape).join(","));
    agg.drums.forEach(d=>{
      // Same source as the Candidate Drums table's own Pollen % column
      // (latestForDrum against Pollen tests, keyed by this honey type's
      // own pollen field) -- blank when this drum has no Pollen test on
      // file, same convention as everywhere else in the app rather than
      // a fabricated 0.
      const pt = latestForDrum(d.id, db.pollenTests);
      lines.push([
        d.drumNumber||d.id, d.tankNumber||"", d.netWeightKg||0,
        pt && pollenKey && pt[pollenKey]!=null ? fmtNum(pt[pollenKey]) : "",
      ].map(csvEscape).join(","));
    });
  } else {
    const fixedK = getForecastK(getStorageTemperatureC());
    const tempC = getStorageTemperatureC();
    const todayStr = new Date().toISOString().slice(0,10);
    lines.push(["Drum Number","Tank Number","Net Weight (kg)","MGO (Test)","MGO (Current)","Forecast MGO","DHA (Test)","DHA (Current)","Forecast DHA","HMF (Test)","HMF (Current)","Forecast HMF"].map(csvEscape).join(","));
    agg.drums.forEach(d=>{
      // Same source as the Candidate Drums table's own MGO column and the
      // batch-level metric boxes (latestForDrum against 3in1 tests) --
      // blank when this drum has no 3in1 test on file, same convention as
      // everywhere else in the app rather than a fabricated 0. MGO/DHA/HMF
      // (Current) project to the same agg.mgoAsOf date the batch-level
      // boxes use (batchMadeDate(batch), see computeBlendBatchAggregate);
      // (Forecast) uses the batch's own adjustable months/k. DHA mirrors
      // the mass-balance derivation used for the aggregate (depletes in
      // inverse proportion to MGO's rise); HMF uses its own
      // temperature+elapsed-time model, independent of MGO/DHA.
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
      lines.push([
        d.drumNumber||d.id, d.tankNumber||"", d.netWeightKg||0,
        t && t.mgo!=null ? fmtNum(t.mgo) : "", drumMgoCurrent!=null ? fmtNum(drumMgoCurrent) : "", drumForecastMgo!=null ? fmtNum(drumForecastMgo) : "",
        t && t.dha!=null ? fmtNum(t.dha) : "", drumDhaCurrent!=null ? fmtNum(drumDhaCurrent) : "", drumDhaForecast!=null ? fmtNum(drumDhaForecast) : "",
        t && t.hmf!=null ? fmtNum(t.hmf) : "", drumHmfCurrent!=null ? fmtNum(drumHmfCurrent) : "", drumHmfForecast!=null ? fmtNum(drumHmfForecast) : "",
      ].map(csvEscape).join(","));
    });
  }

  downloadCsv(batch.batchCode.replace(/[^A-Za-z0-9_-]/g,"_")+"_blend_export.csv", lines.join("\n"));
  showToast("Exported "+batch.batchCode+" as CSV.");
}

/* ---- Auto-select: let the app pick a combination of candidate drums ---- */

let blendAutoSelectState = null; // {honeyType, targetValue, targetWeightKg, tolerancePct, maxDrums, results, capped, poolSize, previewIdx, previewBatchCode} while open

function openBlendAutoSelect(honeyType){
  const metric = HONEY_TYPE_TARGET_METRIC[honeyType];
  blendAutoSelectState = {
    honeyType,
    targetValue: metric==="mgo" ? 100 : (metric==="pollen" ? 10 : 0),
    targetWeightKg: 0, tolerancePct: 10, maxDrums: 4,
    results: null, capped: false, poolSize: 0,
    previewIdx: null, previewBatchCode: "",
    // Selection method: only meaningful for Manuka (MGO is the only
    // metric with a real forecast model) -- defaults to "current",
    // preserving the exact existing behavior when left untouched.
    selectionMethod: "current", selectionForecastMonths: 6,
  };
  renderBlendAutoSelectModal();
}
function closeBlendAutoSelect(){ blendAutoSelectState = null; renderBlendAutoSelectModal(); }
function onBlendAutoSelectField(key, value){ blendAutoSelectState[key] = Number(value)||0; }
function onBlendAutoSelectMethod(value){ blendAutoSelectState.selectionMethod = value; renderBlendAutoSelectModal(); }

function runBlendAutoSelect(){
  const s = blendAutoSelectState;
  const metric = HONEY_TYPE_TARGET_METRIC[s.honeyType];
  if(metric && s.targetValue<=0){ showToast("Enter a target above 0."); return; }
  const useForecast = s.honeyType==="Manuka" && s.selectionMethod==="forecast";
  const forecastK = getForecastK(getStorageTemperatureC());
  const {results, capped, poolSize} = findBlendCombos(s.honeyType, s.targetValue, s.targetWeightKg, s.tolerancePct||10, Math.max(1,Math.min(6,s.maxDrums||4)), useForecast, s.selectionForecastMonths||6, forecastK);
  s.results = results; s.capped = capped; s.poolSize = poolSize;
  renderBlendAutoSelectModal();
}

// "Use this" no longer creates the batch immediately -- it opens a review
// step within the same modal (per explicit instruction: preview before
// locking anything in). Nothing is written to the database until
// confirmBlendBatchFromPreview runs.
function previewBlendCombo(idx){
  blendAutoSelectState.previewIdx = idx;
  blendAutoSelectState.previewBatchCode = "";
  blendAutoSelectState.previewForecastMonths = 6;
  blendAutoSelectState.previewForecastK = getForecastK(getStorageTemperatureC());
  renderBlendAutoSelectModal();
}
function cancelBlendPreview(){
  blendAutoSelectState.previewIdx = null;
  blendAutoSelectState.previewBatchCode = "";
  renderBlendAutoSelectModal();
}
function onBlendPreviewBatchCode(value){
  blendAutoSelectState.previewBatchCode = value;
}
function onBlendPreviewForecastMonths(value){
  blendAutoSelectState.previewForecastMonths = Number(value)||0;
  renderBlendAutoSelectModal();
}
function onBlendPreviewForecastK(value){
  blendAutoSelectState.previewForecastK = Number(value)||0;
  renderBlendAutoSelectModal();
}

// This is where the batch actually gets created and drums actually get
// assigned -- everything before this point (running the search, viewing
// results, opening a preview) is read-only.
function confirmBlendBatchFromPreview(){
  const s = blendAutoSelectState;
  const combo = s.results[s.previewIdx];
  if(!combo) return;
  const honeyType = s.honeyType;
  const trimmed = (s.previewBatchCode||"").trim();
  if(!trimmed){ showToast("Enter a batch code."); return; }
  if(db.blendBatches.some(b=>b.batchCode.toLowerCase()===trimmed.toLowerCase())){
    showToast('A batch called "'+trimmed+'" already exists.'); return;
  }
  const batchId = uuid();
  db.blendBatches.push({
    id: batchId, batchCode: trimmed, honeyType,
    targetPollenPct: HONEY_TYPE_TARGET_METRIC[honeyType]==="pollen" ? s.targetValue : (HONEY_TYPE_POLLEN_KEY[honeyType]?10:null),
    notes: "Created via Auto-select", madeDate: null,
  });
  combo.drums.forEach(d=>{
    db.drums.find(dd=>dd.id===d.id).blendBatchId = batchId;
    addHoneyTypeCandidateForDrum(d.id, honeyType);
  });
  blendAutoSelectState = null;
  renderBlendAutoSelectModal();
  recordChange();
  showToast("Created "+trimmed+" with "+combo.drums.length+" drum"+(combo.drums.length===1?"":"s")+".");
  renderWorkspace();
  renderApp();
}

function renderBlendAutoSelectModal(){
  let el = document.getElementById("blend-autoselect-root");
  if(!blendAutoSelectState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "blend-autoselect-root"; document.body.appendChild(el); }
  const s = blendAutoSelectState;
  const metric = HONEY_TYPE_TARGET_METRIC[s.honeyType];
  const metricLabel = metric==="mgo" ? "Target MGO (minimum, mg/kg)" : metric==="pollen" ? "Target "+s.honeyType+" pollen % (minimum)" : null;

  // Preview/review step: nothing has been written to the database yet --
  // this is purely a read-only look at what "Use this" would create,
  // with a real Confirm step before anything is locked in. Layout
  // deliberately matches the permanent batch card (metric boxes, then
  // drum table) rather than a plain summary line, reusing the exact same
  // aggregate/forecast math (computeBlendAggregateForDrums /
  // computeBlendForecastForDrums) a real batch card uses -- calculations
  // are identical, only the presentation and the lack of a real batch ID
  // differ.
  if(s.previewIdx!=null && s.results && s.results[s.previewIdx]){
    const combo = s.results[s.previewIdx];
    const honeyType = s.honeyType;
    const previewTargetPollenPct = HONEY_TYPE_TARGET_METRIC[honeyType]==="pollen" ? s.targetValue : (HONEY_TYPE_POLLEN_KEY[honeyType]?10:null);
    // Same "derive from whatever batch code's been typed so far, else
    // today" convention the New Batch form's own preview uses -- see
    // computeBlendAggregateForDrums's comment, 04-blend-honey.js.
    const draftMadeDate = batchMadeDateFromBatchCode(s.previewBatchCode);
    const agg = computeBlendAggregateForDrums(combo.drums, honeyType, previewTargetPollenPct, draftMadeDate || undefined);
    const forecastMgo = computeBlendForecastForDrums(combo.drums, s.previewForecastMonths, s.previewForecastK);
    const forecastDha = computeBlendDhaForecastForDrums(combo.drums, s.previewForecastMonths, s.previewForecastK);
    const forecastHmf = computeBlendHmfForecastForDrums(combo.drums, s.previewForecastMonths);

    el.innerHTML =
      '<div class="modal-overlay" onclick="if(event.target===this) closeBlendAutoSelect()">' +
        '<div class="modal-card" style="max-width:760px" role="dialog" aria-modal="true">' +
          '<div class="modal-header"><h3>Review batch \u2014 '+honeyType+'</h3><button class="modal-close" onclick="closeBlendAutoSelect()">'+ICONS.close+'</button></div>' +
          '<div class="modal-body">' +
            '<p style="font-size:12px;color:var(--text-2);margin:0 0 12px;">Nothing is assigned yet \u2014 review the figures below, then confirm to actually create the batch.'+
              (honeyType==="Manuka" && s.selectionMethod==="forecast" ? ' Selected using <strong>forecast</strong> MGO at '+s.selectionForecastMonths+' months (at '+getStorageTemperatureC()+'\u00b0C), not current MGO.' : '') +
            '</p>' +
            '<div class="blend-batch-card" style="border:none;padding:0;">' +
              '<div class="blend-batch-head">' +
                '<div><strong>'+(s.previewBatchCode?escapeAttr(s.previewBatchCode):"(new batch)")+'</strong> <span class="hint">'+agg.drums.length+' drum'+(agg.drums.length===1?"":"s")+' \u00b7 '+fmtNum(agg.totalKg)+' kg total</span></div>' +
                '<div class="field" style="margin:0;"><label style="font-size:10.5px;">Batch code</label><input type="text" value="'+escapeAttr(s.previewBatchCode)+'" placeholder="e.g. BB2604'+(honeyType[0])+'" oninput="onBlendPreviewBatchCode(this.value)" style="width:160px"></div>' +
              '</div>' +
              renderBlendMetricBoxesHtml(agg, honeyType, previewTargetPollenPct, forecastMgo, forecastDha, forecastHmf, s.previewForecastMonths, s.previewForecastK, "onBlendPreviewForecastMonths(this.value)", "onBlendPreviewForecastK(this.value)", draftMadeDate!=null) +
              '<table class="blend-table">'+blendDrumTableHeadHtml(honeyType, false)+'<tbody>' +
                combo.drums.map(d=>'<tr><td>'+(d.tankNumber||"\u2014")+'</td><td>'+(d.drumNumber||d.id)+'</td><td>'+fmtNum(d.netWeightKg)+'</td>'+blendDrumExtraColumnsRowHtml(d, honeyType, draftMadeDate || undefined, s.previewForecastMonths, s.previewForecastK)+'</tr>').join('') +
              '</tbody></table>' +
            '</div>' +
          '</div>' +
          '<div class="modal-footer"><button class="tb-btn" onclick="cancelBlendPreview()">Back</button><button class="tb-btn primary" onclick="confirmBlendBatchFromPreview()">Confirm &amp; create batch</button></div>' +
        '</div>' +
      '</div>';
    return;
  }

  let resultsHtml = "";
  if(s.results!==null){
    if(s.results.length===0){
      resultsHtml = '<div class="empty-body">No combination reaches that target within the Tutin limit. Try a lower target, a wider weight tolerance, or allow more drums ('+s.poolSize+' candidate drums available to search).</div>';
    } else {
      resultsHtml = '<div style="font-size:12px;color:var(--text-2);margin:10px 0 8px;">'+s.results.length+' option'+(s.results.length===1?"":"s")+' found, ranked by least '+(metric?"overage":"weight difference")+(s.capped?' \u2014 search was capped, results may not be exhaustive':'')+'.</div>';
      s.results.forEach((r,idx)=>{
        resultsHtml += '<div style="border:1px solid var(--border);border-radius:var(--radius);padding:10px 12px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;gap:12px;">' +
          '<div>' +
            '<div style="font-size:13px;font-weight:600;">'+(metric? (metric==="mgo"?fmtNum(r.metricValue,0)+" mg/kg MGO":fmtNum(r.metricValue)+"% pollen") + ' <span style="font-weight:400;color:var(--text-2)">(+'+fmtNum(r.overage,1)+' over target)</span>' : fmtNum(r.totalW)+' kg blend')+'</div>' +
            '<div style="font-size:11.5px;color:var(--text-2);margin-top:2px;">'+r.drums.map(d=>escapeAttr(d.drumNumber||d.id)).join(", ")+' \u2014 '+fmtNum(r.totalW)+' kg total \u00b7 Tutin '+fmtNum(r.tutin,3)+' mg/kg</div>' +
          '</div>' +
          '<button class="tb-btn primary" onclick="previewBlendCombo('+idx+')">Use this</button>' +
        '</div>';
      });
    }
  }

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeBlendAutoSelect()">' +
      '<div class="modal-card" style="max-width:640px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Auto-select drums \u2014 '+s.honeyType+'</h3><button class="modal-close" onclick="closeBlendAutoSelect()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<p style="font-size:12px;color:var(--text-2);margin:0 0 12px;">Searches this type\u2019s unassigned candidate drums for a combination that hits your target'+(metric?"":" weight")+'. Any combo whose Tutin can\u2019t be confirmed under 0.7 mg/kg is excluded automatically.</p>' +
          '<div class="form-grid">' +
            (metricLabel ? '<div class="field"><label>'+metricLabel+'</label><input type="number" step="1" value="'+s.targetValue+'" oninput="onBlendAutoSelectField(\'targetValue\',this.value)"></div>' : '<div class="blend-hint" style="grid-column:1/-1;">Puatane has no single MGO/pollen target \u2014 searching by weight and Tutin compliance only.</div>') +
            '<div class="field"><label>Max drums to combine</label><input type="number" min="1" max="6" step="1" value="'+s.maxDrums+'" oninput="onBlendAutoSelectField(\'maxDrums\',this.value)"></div>' +
            '<div class="field"><label>Target weight (kg, optional)</label><input type="number" step="10" value="'+(s.targetWeightKg||"")+'" placeholder="Leave blank for any weight" oninput="onBlendAutoSelectField(\'targetWeightKg\',this.value)"></div>' +
            '<div class="field"><label>Weight tolerance %</label><input type="number" min="1" max="50" step="1" value="'+s.tolerancePct+'" oninput="onBlendAutoSelectField(\'tolerancePct\',this.value)"></div>' +
          '</div>' +
          (s.honeyType==="Manuka" ? (
            '<div class="field" style="margin-top:10px;">' +
              '<label>Select drums using</label>' +
              '<div style="display:flex;gap:14px;margin-top:4px;">' +
                '<label style="font-size:12.5px;display:flex;align-items:center;gap:5px;cursor:pointer;"><input type="radio" name="blend-selection-method" value="current" '+(s.selectionMethod==="current"?"checked":"")+' onchange="onBlendAutoSelectMethod(this.value)"> MGO (Current) — as of today</label>' +
                '<label style="font-size:12.5px;display:flex;align-items:center;gap:5px;cursor:pointer;"><input type="radio" name="blend-selection-method" value="forecast" '+(s.selectionMethod==="forecast"?"checked":"")+' onchange="onBlendAutoSelectMethod(this.value)"> Forecast data</label>' +
              '</div>' +
              (s.selectionMethod==="forecast" ? (
                '<div style="margin-top:8px;display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-2);">' +
                  '<span>Forecast MGO at</span>' +
                  '<input type="number" min="0" max="36" step="1" value="'+s.selectionForecastMonths+'" style="width:52px;" oninput="onBlendAutoSelectField(\'selectionForecastMonths\',this.value)">' +
                  '<span>months (at '+getStorageTemperatureC()+'\u00b0C, k='+getForecastK(getStorageTemperatureC()).toFixed(3)+') \u2014 drums are matched against your target using their projected MGO, not today\u2019s.</span>' +
                '</div>'
              ) : '') +
            '</div>'
          ) : '') +
          '<div style="margin-top:12px;"><button class="tb-btn primary" onclick="runBlendAutoSelect()">Find blends</button></div>' +
          '<div style="margin-top:10px;">'+resultsHtml+'</div>' +
        '</div>' +
        '<div class="modal-footer"><button class="tb-btn" onclick="closeBlendAutoSelect()">Close</button></div>' +
      '</div>' +
    '</div>';
}


// Tank Batch auto-fill (see 06-features/tank-batch-link.md and
// schema.sql's comment above CREATE TABLE drums). Triggered when Tank
// Number is chosen on a Drum form. Walks every live Extraction event
// recorded against that tank, follows each one back to its Harvest
// record, Apiary Site, and Source, then combines the results into the
// drum's trace fields:
//   - Apiary Number / Site / Date of Harvest / Date of Extraction /
//     Varietal-BK / Blend Honey: if every contributing record agrees,
//     use that single value; if they differ, join the distinct values
//     with " / " so a mixed tank is visibly mixed rather than silently
//     picking one.
//   - Source 1 / Source 2: not a plain distinct-join. Ranked by total
//     boxes extracted per source -- the source with the most boxes
//     feeding this tank becomes Source 1, and every other source is
//     joined into Source 2. A site with no Source recorded (schema.sql's
//     "2 real apiary sites have a blank Source" case) is grouped under
//     "\u2014" rather than dropped, so it still counts toward the ranking.
//   - Box #: the sum of Boxes Extracted across every Extraction event on
//     this tank (not a distinct-join like the others -- a real number
//     someone on the shed floor needs, not a label).
// Fields stay plain, editable columns after this runs -- a manual
// correction sticks even if the underlying chain data changes later.
function applyTankBatchAutoFill(data, tankNumber){
  const TRACE_KEYS = ["apiaryNumber","siteName","dateOfHarvest","dateOfExtraction","varietalBK","blendHoneyType","source1","source2","boxNumber"];
  const events = db.extractionEvents.filter(e=>e.tankNumber===tankNumber);
  if(events.length===0){
    TRACE_KEYS.forEach(k=>{ data[k] = ""; });
    showToast("No Extraction records found yet for Tank "+tankNumber+" \u2014 trace fields left blank until one exists.");
    return;
  }
  const rows = events.map(e=>{
    const hr = harvestRecord(e.harvestRecordId);
    const site = hr ? db.apiarySites.find(a=>a.id===hr.apiarySiteId) : null;
    const source = (site && site.sourceId) ? db.sources.find(s=>s.id===site.sourceId) : null;
    return {
      apiaryNumber: site ? site.apiaryNumber : "",
      siteName: site ? site.siteName : "",
      harvestDate: hr ? hr.harvestDate : "",
      extractionDate: e.extractionDate || "",
      honeyType: hr ? hr.honeyType : "",
      blendHoneyType: hr ? (hr.blendHoneyType||"") : "",
      sourceName: source ? source.name : "\u2014",
      boxesExtracted: Number(e.boxesExtracted||0),
    };
  });
  const distinctJoin = (key)=>[...new Set(rows.map(r=>r[key]).filter(v=>v!=null && v!==""))].join(" / ");
  const distinctJoinDates = (key)=>[...new Set(rows.map(r=>r[key]).filter(v=>v!=null && v!==""))].map(fmtDate).join(" / ");
  data.apiaryNumber = distinctJoin("apiaryNumber");
  data.siteName = distinctJoin("siteName");
  data.dateOfHarvest = distinctJoinDates("harvestDate");
  data.dateOfExtraction = distinctJoinDates("extractionDate");
  data.varietalBK = distinctJoin("honeyType");
  data.blendHoneyType = distinctJoin("blendHoneyType");
  data.boxNumber = rows.reduce((sum,r)=>sum+r.boxesExtracted,0);

  const bySource = {};
  rows.forEach(r=>{ bySource[r.sourceName] = (bySource[r.sourceName]||0) + r.boxesExtracted; });
  const ranked = Object.entries(bySource).sort((a,b)=>b[1]-a[1]).map(([name])=>name);
  data.source1 = ranked[0] || "";
  data.source2 = ranked.slice(1).join(" / ");


  const harvestCount = new Set(rows.map((r,i)=>events[i].harvestRecordId)).size;
  showToast("Auto-filled from "+events.length+" extraction record"+(events.length===1?"":"s")+" across "+harvestCount+" harvest"+(harvestCount===1?"":"s")+" on Tank "+tankNumber+".");
}
function extractedSoFar(harvestRecordId, excludeExtractionId){
  return db.extractionEvents
    .filter(e=>e.harvestRecordId===harvestRecordId && e.id!==excludeExtractionId)
    .reduce((sum,e)=>sum+Number(e.boxesExtracted||0)+Number(e.boxesNotExtracted||0),0);
}

// Wet-weight guard: wetBoxWeightKg must not exceed fullBoxWeightKg (a box can't
// weigh more once honey's been drained out of it than it did full).
// Returns {ok:true} or {ok:false, message} -- never mutates anything itself.
function checkWetWeight(fullBoxWeightKg, wetBoxWeightKg){
  const full = Number(fullBoxWeightKg||0);
  const wet = Number(wetBoxWeightKg||0);
  if(wet > full){
    return {ok:false, message:"Can't save \u2014 wet weight ("+wet+"kg) can't be more than full weight ("+full+"kg)."};
  }
  return {ok:true};
}

// Box-count reconciliation guard: sum of boxesExtracted + boxesNotExtracted across
// every extraction session for a harvest line must not exceed that line's numberOfBoxes.
// Returns {ok:true} or {ok:false, message} — never mutates anything itself.
function checkBoxCount(harvestRecordId, boxesExtracted, boxesNotExtracted, excludeExtractionId){
  const hr = harvestRecord(harvestRecordId);
  if(!hr) return {ok:true};
  const already = extractedSoFar(harvestRecordId, excludeExtractionId);
  const total = already + Number(boxesExtracted||0) + Number(boxesNotExtracted||0);
  if(total > Number(hr.numberOfBoxes||0)){
    return {ok:false, message:"Can't save \u2014 this would put "+total+" boxes against a harvest line of "+hr.numberOfBoxes+" ("+already+" already logged across other sessions)."};
  }
  return {ok:true};
}

// Resolves editing one of an extraction row's boxesExtracted/boxesNotExtracted
// pair. Deliberately surgical, not a blind "always reallocate": if the edit
// already fits within the harvest line's remaining capacity, the OTHER field
// is left completely untouched -- this preserves entering two genuinely
// independent facts on a fresh row (e.g. 18 extracted + 2 separately damaged
// for one new session). The other field is only reduced, and only just
// enough to fit, when it's still holding a stale value that would otherwise
// block an edit that should legitimately succeed -- the most common case
// being an auto-linked placeholder (see auto-linked-records.md), where the
// entire harvest total sits untouched in Not Extracted and blocks any value
// at all from being entered into Extracted. If even reducing the other
// field to 0 still doesn't fit, this is a genuine over-extraction attempt
// and is correctly rejected with the guard's real message. See
// design-decisions-log.md #22.
function reallocateBoxSplit(row, key, newValue){
  const otherKey = key==="boxesExtracted" ? "boxesNotExtracted" : "boxesExtracted";
  const newThis = Number(newValue||0);
  const currentOther = Number(row[otherKey]||0);
  const naiveExtracted = key==="boxesExtracted" ? newThis : currentOther;
  const naiveNotExtracted = key==="boxesExtracted" ? currentOther : newThis;
  const naiveCheck = checkBoxCount(row.harvestRecordId, naiveExtracted, naiveNotExtracted, row.id);
  if(naiveCheck.ok) return {ok:true, [key]:newThis, [otherKey]:currentOther};

  const hr = harvestRecord(row.harvestRecordId);
  if(!hr) return {ok:false, message: naiveCheck.message};
  const already = extractedSoFar(row.harvestRecordId, row.id);
  const capacityForThisRow = Number(hr.numberOfBoxes||0) - already;
  const newOther = Math.max(0, capacityForThisRow - newThis);
  const adjExtracted = key==="boxesExtracted" ? newThis : newOther;
  const adjNotExtracted = key==="boxesExtracted" ? newOther : newThis;
  const finalCheck = checkBoxCount(row.harvestRecordId, adjExtracted, adjNotExtracted, row.id);
  if(!finalCheck.ok) return {ok:false, message: finalCheck.message};
  return {ok:true, [key]:newThis, [otherKey]:newOther};
}

function palletStats(palletId){
  const hrs = harvestRecordsForPallet(palletId);
  const totalBoxes = hrs.reduce((s,h)=>s+Number(h.numberOfBoxes||0),0);
  const ees = extractionEventsForPallet(palletId);
  const extracted = ees.reduce((s,e)=>s+Number(e.boxesExtracted||0),0);
  const notExtracted = ees.reduce((s,e)=>s+Number(e.boxesNotExtracted||0),0);
  let status;
  if(totalBoxes===0) status="none";
  else if(extracted===0 && notExtracted===0) status="awaiting";
  else if(extracted+notExtracted<totalBoxes) status="partial";
  else status="complete";
  const ws = boxWeightsForPallet(palletId);
  const netKg = ws.reduce((s,w)=>s+(Number(w.fullBoxWeightKg||0)-Number(w.wetBoxWeightKg||0)),0);
  return {totalBoxes, extracted, notExtracted, status, netKg, harvestCount:hrs.length, extractionCount:ees.length, weightCount:ws.length};
}

function statusLabel(s){
  return {none:"No harvest",awaiting:"Awaiting extraction",partial:"Partially extracted",complete:"Fully extracted"}[s] || s;
}

function fmt(n, d){ return (Number(n)||0).toFixed(d==null?0:d); }

function showToast(msg){
  state.toast = msg;
  renderToast();
  clearTimeout(showToast._t);
  showToast._t = setTimeout(()=>{ state.toast=null; renderToast(); }, 3200);
}

const ICONS = {
  search: '<svg class="icon" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
  sync: '<svg class="icon" viewBox="0 0 24 24"><path d="M21 12a9 9 0 11-3-6.7"/><path d="M21 4v5h-5"/></svg>',
  upload: '<svg class="icon" viewBox="0 0 24 24"><path d="M12 16V4"/><path d="M6 10l6-6 6 6"/><path d="M4 20h16"/></svg>',
  download: '<svg class="icon" viewBox="0 0 24 24"><path d="M12 4v12"/><path d="M6 12l6 6 6-6"/><path d="M4 20h16"/></svg>',
  plus: '<svg class="icon" viewBox="0 0 24 24"><path d="M12 4v16"/><path d="M4 12h16"/></svg>',
  trash: '<svg class="icon" viewBox="0 0 24 24"><path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/></svg>',
  inbox: '<svg class="icon-lg" viewBox="0 0 24 24"><path d="M4 12h4l2 3h4l2-3h4"/><path d="M5 4h14l2 8v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6z"/></svg>',
  filter: '<svg class="icon" viewBox="0 0 24 24"><path d="M4 5h16"/><path d="M7 12h10"/><path d="M10 19h4"/></svg>',
  pencil: '<svg class="icon" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 013 3L7 19l-4 1 1-4z"/></svg>',
  form: '<svg class="icon" viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 8h8"/><path d="M8 12h8"/><path d="M8 16h5"/></svg>',
  close: '<svg class="icon" viewBox="0 0 24 24"><path d="M18 6L6 18"/><path d="M6 6l12 12"/></svg>',
  chevronDown: '<svg class="icon" viewBox="0 0 24 24" style="width:13px;height:13px;flex-shrink:0"><path d="M6 9l6 6 6-6"/></svg>',
  chevronRight: '<svg class="icon" viewBox="0 0 24 24" style="width:14px;height:14px;flex-shrink:0"><path d="M9 6l6 6-6 6"/></svg>',
  split: '<svg class="icon" viewBox="0 0 24 24"><path d="M6 3v6c0 3 3 3 6 3s6 0 6-3V3"/><path d="M12 12v9"/><path d="M6 3h0"/><path d="M18 3h0"/></svg>',
  file: '<svg class="icon" viewBox="0 0 24 24"><path d="M6 2h9l5 5v15a1 1 0 01-1 1H6a1 1 0 01-1-1V3a1 1 0 011-1z"/><path d="M14 2v6h6"/></svg>',
  print: '<svg class="icon" viewBox="0 0 24 24"><path d="M6 9V3h12v6"/><rect x="4" y="9" width="16" height="8" rx="1"/><path d="M6 17v4h12v-4"/></svg>',
  gear: '<svg class="icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>',
  folder: '<svg class="icon" viewBox="0 0 24 24"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2V7z"/></svg>',
};
