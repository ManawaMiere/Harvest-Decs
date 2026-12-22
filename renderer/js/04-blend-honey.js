"use strict";

/* ============================= BLEND HONEY ============================= */

// Which Pollen column each honey type's compliance check reads from.
// Manuka and Kanuka deliberately share one column -- every real pollen
// report seen so far reports "Manuka/Kanuka type" as a single combined
// percentage (the two aren't distinguishable under a microscope), so a
// Kanuka batch's pollen check has to read the same number a Manuka
// batch's does. Puatane is null: it's a blend recipe/product line (see
// schema.sql's comment on blend_batches), not a monofloral claim with a
// single pollen-percentage threshold, so it skips this check entirely
// rather than showing a misleading N/A-as-zero.
const HONEY_TYPE_POLLEN_KEY = {
  Manuka: "manukaKanuka", Kanuka: "manukaKanuka", Tawari: "tawari",
  Rewarewa: "rewarewa", Rata: "rataPohutukawa", Puatane: null,
  // Maunga and Nga Miere given full sub-tabs 2026-08-05 (previously
  // deliberately excluded, see schema.sql's blend_batches.honey_type
  // comment for that earlier decision) -- per explicit instruction,
  // treated exactly like Puatane: no dedicated pollen % column, since
  // neither has a report-backed monofloral pollen threshold the way
  // Tawari/Rewarewa/Rata/Kanuka do.
  Maunga: null, "Nga Miere": null,
};

// Which metric the Auto-select solver (and the New Batch target field)
// actually optimises for, per honey type. Manuka's real qualifying
// measure is MGO/DHA (per MPI Manuka Classification, see the Other Test
// tab), not pollen % -- unlike Tawari/Rewarewa/Rata/Kanuka, which are
// monofloral pollen claims. Puatane has neither: it's a blend
// recipe/product line, not a single-number target, so the solver treats
// it as weight-and-Tutin-only (see findBlendCombos).
const HONEY_TYPE_TARGET_METRIC = {
  Manuka: "mgo", Kanuka: "pollen", Tawari: "pollen", Rewarewa: "pollen", Rata: "pollen", Puatane: null,
  // Same "behave exactly like Puatane" treatment as HONEY_TYPE_POLLEN_KEY
  // above -- null means the Auto-select solver treats them as
  // weight-and-Tutin-only, and the New Batch form's target % field is
  // hidden (see openNewBlendBatchForm's targetPollenPct default below).
  Maunga: null, "Nga Miere": null,
};

// DHA-to-MGO forecast: ported from the "Honey blending MGO calculation
// framework" branch's computeBlendProjected(). Each drum's theoretical
// ceiling MGO is its current MGO plus efficiencyPct of its current DHA
// (efficiencyPct is how much of that DHA is expected to ever convert);
// the projected value at a given number of months approaches that
// ceiling on an exponential curve governed by a shared rate constant k
// (1 - e^(-k*months)) -- the same "approach to ceiling" shape as the
// standalone calculator this replaces. A drum with no 3in1 test simply
// doesn't contribute, same convention as computeBlendBatchAggregate's
// other weighted averages.
//
// `months` here is REAL ELAPSED TIME from the test's own Test Date to
// today, PLUS `additionalMonths` (the UI's "Forecast MGO at ___ months"
// value, default 6) -- i.e. "additionalMonths from today", not
// "additionalMonths from whatever the test happened to read". A test
// with no Test Date is treated as zero elapsed time (same convention
// used elsewhere in the app for a missing date), not as an error --
// the additionalMonths portion still applies on top of the raw current
// MGO in that case. See Jim's requested change, 2026-08-01: this used
// to ignore Test Date entirely and just project additionalMonths
// forward from the raw current MGO reading.
function computeForecastMgoForTest(t, additionalMonths, k, asOfDateStr){
  if(!t || t.mgo==null || t.dha==null) return null;
  const currentMgo = Number(t.mgo);
  const today = asOfDateStr || new Date().toISOString().slice(0,10);
  const elapsedMonths = t.testDate ? Math.max(0, monthsBetween(t.testDate, today)) : 0;
  const totalMonths = elapsedMonths + Number(additionalMonths||0);
  const eff = Number(t.efficiencyPct!=null ? t.efficiencyPct : effFromRatio(t.dha, t.mgo))/100;
  const maxMgo = currentMgo + eff*Number(t.dha);
  return currentMgo + (maxMgo-currentMgo)*(1-Math.exp(-k*totalMonths));
}

// True if ANY contributing drum's elapsed time (its 3in1 Test Date to
// asOfDateStr, plus additionalMonths) exceeds FORECAST_VALIDATED_MONTHS --
// i.e. whether the figure this feeds into is extrapolated past the 12
// real months of lab checkpoints the model was fitted/checked against
// (see FORECAST_VALIDATED_MONTHS's own comment, 08-forecast-models.js).
// Only drums that actually contribute an MGO/DHA figure are considered,
// same "a drum missing the test just doesn't count" convention as every
// weighted-average helper above.
function blendForecastBeyondValidatedRange(drums, asOfDateStr, additionalMonths){
  return drums.some(d=>{
    const t = latestForDrum(d.id, db.threeInOneTests);
    if(!t || !t.testDate || t.mgo==null || t.dha==null) return false;
    const elapsed = Math.max(0, monthsBetween(t.testDate, asOfDateStr)) + Number(additionalMonths||0);
    return isBeyondValidatedForecastRange(elapsed);
  });
}

function computeBlendForecastForDrums(drums, months, k){
  let sumWeighted = 0, sumWeight = 0;
  drums.forEach(d=>{
    const t = latestForDrum(d.id, db.threeInOneTests);
    if(!t || t.mgo==null || t.dha==null) return;
    const projected = computeForecastMgoForTest(t, months, k);
    if(projected==null) return;
    const w = Number(d.netWeightKg||0);
    sumWeighted += w*projected; sumWeight += w;
  });
  return sumWeight>0 ? sumWeighted/sumWeight : null;
}

function computeBlendForecast(batch, months, k){
  const drums = db.drums.filter(d=>d.blendBatchId===batch.id);
  return computeBlendForecastForDrums(drums, months, k);
}

// Forecast DHA: same mass-balance derivation the Manuka candidate export
// already uses (computeDhaForecastForDrum, 21-blend-honey-exports.js) --
// not independently specified, but implied by the MGO model's own
// structure: "maxMgo - currentMgo" is "eff * currentDha" (the total
// possible MGO gain if ALL convertible DHA converts), so as forecast MGO
// rises toward its ceiling, DHA depletes by the same ratio in reverse.
// Floored at 0. Per explicit instruction, 2026-12-07: applies the exact
// same Test/Current/Forecast split as MGO now has.
function computeBlendDhaForecastForDrums(drums, months, k){
  let sumWeighted = 0, sumWeight = 0;
  drums.forEach(d=>{
    const t = latestForDrum(d.id, db.threeInOneTests);
    if(!t || t.mgo==null || t.dha==null) return;
    const forecastMgo = computeForecastMgoForTest(t, months, k);
    if(forecastMgo==null) return;
    const eff = Number(t.efficiencyPct!=null ? t.efficiencyPct : effFromRatio(t.dha, t.mgo))/100;
    const dhaVal = eff>0 ? Math.max(0, Number(t.dha) - (forecastMgo-Number(t.mgo))/eff) : Number(t.dha);
    const w = Number(d.netWeightKg||0);
    sumWeighted += w*dhaVal; sumWeight += w;
  });
  return sumWeight>0 ? sumWeighted/sumWeight : null;
}
function computeBlendDhaForecast(batch, months, k){
  const drums = db.drums.filter(d=>d.blendBatchId===batch.id);
  return computeBlendDhaForecastForDrums(drums, months, k);
}

// Forecast HMF: the app's own temperature-and-time-only model
// (computeHmfForecastValue, 08-forecast-models.js) -- confirmed
// completely independent of DHA/MGO, so unlike MGO/DHA this ignores k
// entirely and only needs elapsed months (test date -> today -> plus
// the shared Months setting, same "real elapsed plus a further horizon"
// convention computeForecastMgoForTest itself uses).
function computeBlendHmfForecastForDrums(drums, months){
  let sumWeighted = 0, sumWeight = 0;
  const tempC = getStorageTemperatureC();
  const today = new Date().toISOString().slice(0,10);
  drums.forEach(d=>{
    const t = latestForDrum(d.id, db.threeInOneTests);
    if(!t || t.hmf==null) return;
    const elapsedToToday = t.testDate ? Math.max(0, monthsBetween(t.testDate, today)) : 0;
    const val = computeHmfForecastValue(tempC, elapsedToToday + Number(months||0), t.hmf);
    const w = Number(d.netWeightKg||0);
    sumWeighted += w*val; sumWeight += w;
  });
  return sumWeight>0 ? sumWeighted/sumWeight : null;
}
function computeBlendHmfForecast(batch, months){
  const drums = db.drums.filter(d=>d.blendBatchId===batch.id);
  return computeBlendHmfForecastForDrums(drums, months);
}

// Generalised Auto-select solver, ported from the same reference branch's
// findDrumCombos(): brute-force subset search (capped at 400,000
// combinations scanned, same safety cap as the original) over a honey
// type's current unassigned candidate drums, looking for a combination
// whose weighted metric (MGO for Manuka, pollen % for the other 4
// pollen-tracked types) meets or exceeds a target, optionally within a
// weight tolerance. Tutin is a HARD constraint here, not just a
// displayed number (per the reference "mass-balance dilution" doc): a
// combo is rejected outright if its weighted Tutin can't be computed (a
// member drum has no Tutin test on file) or would exceed the legal 0.7
// mg/kg limit -- this errs conservative on a food-safety number rather
// than assuming an untested drum is fine. Puatane has no metric to
// target (see HONEY_TYPE_TARGET_METRIC), so it only searches by weight
// and the Tutin constraint. Results are ranked by least overage (waste)
// first, then closest to a target weight if one was given, then fewest
// drums (simplest blend), and capped to the top 8 -- identical ranking
// to the reference implementation.
const BLEND_COMBO_SCAN_CAP = 400000;

// "current" (useForecast===false) now means MGO (Current) -- each
// drum's test projected to asOfDateStr (today, since no batch/code
// exists yet at search time) using the fixed temperature-derived k, NOT
// the raw lab MGO -- per explicit instruction, 2026-12-07: Auto-select
// should target the same "as of now" figure the batch card itself will
// show once created, not the untouched lab reading. "forecast"
// (useForecast===true) is unchanged -- still the adjustable
// months-further-out scenario.
function weightedMetricForCombo(comboDrums, metric, pollenKey, useForecast, forecastMonths, forecastK, currentAsOfDateStr){
  let sumWeighted = 0, sumWeight = 0;
  comboDrums.forEach(d=>{
    let v = null;
    if(metric==="mgo"){
      if(useForecast){
        v = computeBlendForecastForDrums([d], forecastMonths, forecastK);
      } else {
        const t = latestForDrum(d.id, db.threeInOneTests);
        const asOf = currentAsOfDateStr || new Date().toISOString().slice(0,10);
        const fixedK = getForecastK(getStorageTemperatureC());
        v = t ? computeForecastMgoForTest(t, 0, fixedK, asOf) : null;
      }
    } else if(metric==="pollen"){
      const t = latestForDrum(d.id, db.pollenTests);
      v = (t && pollenKey && t[pollenKey]!=null) ? Number(t[pollenKey]) : null;
    }
    if(v==null) return;
    const w = Number(d.netWeightKg||0);
    sumWeighted += w*v; sumWeight += w;
  });
  return sumWeight>0 ? sumWeighted/sumWeight : null;
}

function weightedTutinForCombo(comboDrums){
  let sumWeighted = 0, sumWeight = 0, missing = false;
  comboDrums.forEach(d=>{
    const t = latestForDrum(d.id, db.tutinTests);
    if(!t || t.tutinResult==null){ missing = true; return; }
    const w = Number(d.netWeightKg||0);
    sumWeighted += w*Number(t.tutinResult); sumWeight += w;
  });
  if(missing || sumWeight<=0) return null; // conservative: unknown counts as "can't confirm compliance"
  return sumWeighted/sumWeight;
}

function findBlendCombos(honeyType, targetValue, targetWeightKg, tolerancePct, maxDrums, useForecast, forecastMonths, forecastK){
  const pool = honeyTypeCandidateDrums(honeyType);
  const metric = HONEY_TYPE_TARGET_METRIC[honeyType];
  const pollenKey = HONEY_TYPE_POLLEN_KEY[honeyType];
  let scanned = 0, capped = false;
  const results = [];

  // Oldest-first, per explicit preference -- undated drums sort last
  // (Infinity) rather than accidentally winning "oldest" by a NaN
  // comparison quirk. Sorting the POOL itself (not just the final
  // results) matters because the search is capped at
  // BLEND_COMBO_SCAN_CAP for very large pools -- combos() explores the
  // pool in array order, so an age-ascending pool order means an older-
  // drum combo is more likely to be found before any cap is hit, not
  // just ranked higher among whatever happened to be found.
  function drumDateMs(d){
    const t = d.dateOfDrum ? Date.parse(d.dateOfDrum) : NaN;
    return isNaN(t) ? Infinity : t;
  }
  pool.sort((a,b)=>drumDateMs(a)-drumDateMs(b));

  function consider(combo){
    const totalW = combo.reduce((s,d)=>s+Number(d.netWeightKg||0),0);
    if(totalW<=0) return;
    const tutin = weightedTutinForCombo(combo);
    if(tutin==null || tutin > 0.7) return; // hard constraint: reject unknown or non-compliant Tutin
    let metricValue = null;
    if(metric){
      metricValue = weightedMetricForCombo(combo, metric, pollenKey, useForecast, forecastMonths, forecastK);
      if(metricValue==null || metricValue < targetValue) return;
    }
    if(targetWeightKg>0){
      const tol = targetWeightKg*(tolerancePct/100);
      if(Math.abs(totalW-targetWeightKg) > tol) return;
    }
    results.push({
      drums: combo.slice(), totalW, metricValue, tutin,
      overage: metric ? (metricValue-targetValue) : 0,
      weightDelta: targetWeightKg>0 ? Math.abs(totalW-targetWeightKg) : 0,
    });
  }

  function combos(start, chosen){
    if(capped) return;
    if(chosen.length>0){ consider(chosen); scanned++; if(scanned>BLEND_COMBO_SCAN_CAP){ capped=true; return; } }
    if(chosen.length>=maxDrums) return;
    for(let i=start;i<pool.length;i++){
      chosen.push(pool[i]);
      combos(i+1, chosen);
      chosen.pop();
      if(capped) return;
    }
  }
  combos(0, []);

  results.sort((a,b)=>{
    // Existing eligibility/fit rules -- completely unchanged, still the
    // primary sort criteria.
    if(metric && Math.abs(a.overage-b.overage) > 0.001) return a.overage-b.overage;
    if(targetWeightKg>0 && Math.abs(a.weightDelta-b.weightDelta) > 0.001) return a.weightDelta-b.weightDelta;
    // NEW, as a preference rather than a rule: among equally-good fits,
    // prefer fewer repeated tanks (more distinct tanks used) -- only
    // falls back to repeating a tank when a combo genuinely needs to,
    // since a same-fit combo using more distinct tanks always sorts
    // ahead of one that doesn't.
    const aDupeTanks = a.drums.length - new Set(a.drums.map(d=>d.tankNumber)).size;
    const bDupeTanks = b.drums.length - new Set(b.drums.map(d=>d.tankNumber)).size;
    if(aDupeTanks !== bDupeTanks) return aDupeTanks - bDupeTanks;
    // NEW: among remaining ties, prefer the combo whose drums are older
    // on average.
    const aAvgDate = a.drums.reduce((s,d)=>s+drumDateMs(d),0)/a.drums.length;
    const bAvgDate = b.drums.reduce((s,d)=>s+drumDateMs(d),0)/b.drums.length;
    if(aAvgDate !== bAvgDate) return aAvgDate - bAvgDate;
    return a.drums.length - b.drums.length;
  });

  return {results: results.slice(0,8), capped, poolSize: pool.length, metric};
}

// A drum can accumulate more than one Pollen or 3in1 test over time (a
// retest, same as Tutin's own retest case) -- this picks the one with
// the latest test date so a superseded result doesn't skew a batch's
// blend math, without needing the same explicit replace-vs-keep-both UI
// Tutin/Pollen imports have (Blend Batches are built by hand, not
// imported, so there's no equivalent import-time decision to make here).
function latestForDrum(drumId, tests){
  const rows = tests.filter(t=>t.drumId===drumId);
  if(rows.length===0) return null;
  return rows.reduce((best,r)=> (!best || (r.testDate||"") > (best.testDate||"")) ? r : best, null);
}

// Extra per-drum columns for the "review before you commit" drum tables
// -- Auto-select's Review batch step and the New Batch modal's picked-
// drums list. Manuka shows MGO (Test) (raw lab result) AND MGO (Current)
// (projected to asOfDateStr, same fixed-k model as the batch-level box)
// plus DHA, its real qualifying measures; the pollen-gated types
// (Rewarewa/Tawari/Rata/Kanuka) show their own Pollen %; Puatane has
// neither (it's a blend recipe, no single gating measure) so it only
// gets Tutin Pass. All types get Tutin Pass, since Tutin compliance
// always matters regardless of honey type. Reads the exact same
// latestForDrum data the BB Batch drum table and Candidate Drums table
// already use -- nothing new is computed or stored here beyond the
// MGO (Current) projection itself.
function blendDrumExtraColumnsHeaderHtml(honeyType){
  const pollenKey = HONEY_TYPE_POLLEN_KEY[honeyType];
  if(honeyType==="Manuka") return '<th>MGO (Test)</th><th>MGO (Current)</th><th>Forecast MGO</th>'+
    '<th>DHA (Test)</th><th>DHA (Current)</th><th>Forecast DHA</th>'+
    '<th>HMF (Test)</th><th>HMF (Current)</th><th>Forecast HMF</th><th>Tutin Pass</th>';
  if(pollenKey) return '<th>'+honeyType+' Pollen %</th><th>Tutin Pass</th>';
  return '<th>Tutin Pass</th>';
}

// Full <thead> for the "review before you commit" drum tables (Auto-
// select's Review batch step and the New Batch modal's picked-drums
// list). For Manuka this is a two-row grouped header -- MGO/DHA/HMF
// group labels on row 1 (each spanning its own Test/Current/Forecast
// trio), the trio sub-labels on row 2 -- so nine metric columns read as
// three grouped metrics instead of nine same-looking "<Metric> (<State>)"
// headers wrapping awkwardly side by side. Non-Manuka types only ever
// had 0-1 extra columns, so they keep the original single-row header.
// includeActionColumn adds a trailing blank header cell for the New
// Batch modal's per-row Remove button (the Auto-select Review table has
// no such column, so it passes false).
function blendDrumTableHeadHtml(honeyType, includeActionColumn){
  const pollenKey = HONEY_TYPE_POLLEN_KEY[honeyType];
  const actionTh = includeActionColumn ? '<th rowspan="2"></th>' : '';
  if(honeyType==="Manuka"){
    return '<thead>' +
      '<tr class="blend-thead-group"><th rowspan="2">Tank #</th><th rowspan="2">Drum</th><th rowspan="2">Net Wt (kg)</th>'+
        '<th colspan="3">MGO (mg/kg)</th><th colspan="3">DHA (mg/kg)</th><th colspan="3">HMF (mg/kg)</th>'+
        '<th rowspan="2">Tutin Pass</th>'+actionTh+'</tr>' +
      '<tr class="blend-thead-sub"><th>Test</th><th>Current</th><th>Forecast</th>'+
        '<th>Test</th><th>Current</th><th>Forecast</th>'+
        '<th>Test</th><th>Current</th><th>Forecast</th></tr>' +
    '</thead>';
  }
  const extraTh = pollenKey ? '<th>'+honeyType+' Pollen %</th>' : '';
  return '<thead><tr><th>Tank #</th><th>Drum</th><th>Net Wt (kg)</th>'+extraTh+'<th>Tutin Pass</th>'+actionTh+'</tr></thead>';
}
// forecastMonths/forecastK are optional -- when omitted, the Forecast
// MGO/DHA/HMF cells show "\u2014" rather than silently using 0 months (a
// caller that hasn't got a real forecast-controls value yet, e.g. before
// the preview's own months/k inputs have rendered).
function blendDrumExtraColumnsRowHtml(drum, honeyType, asOfDateStr, forecastMonths, forecastK){
  const pollenKey = HONEY_TYPE_POLLEN_KEY[honeyType];
  const tutin = latestForDrum(drum.id, db.tutinTests);
  const tutinCell = '<td>'+(tutin?tutin.tutinPassFail||"\u2014":"\u2014")+'</td>';
  if(honeyType==="Manuka"){
    const threeInOne = latestForDrum(drum.id, db.threeInOneTests);
    const asOf = asOfDateStr || new Date().toISOString().slice(0,10);
    const fixedK = getForecastK(getStorageTemperatureC());
    const tempC = getStorageTemperatureC();
    const hasForecastParams = forecastMonths!=null && forecastK!=null;
    const mgoCurrent = threeInOne ? computeForecastMgoForTest(threeInOne, 0, fixedK, asOf) : null;
    const mgoForecast = (threeInOne && hasForecastParams) ? computeForecastMgoForTest(threeInOne, forecastMonths, forecastK) : null;
    const eff = threeInOne && threeInOne.efficiencyPct!=null ? Number(threeInOne.efficiencyPct)/100 : 0.15;
    const dhaCurrent = (threeInOne && threeInOne.mgo!=null && threeInOne.dha!=null && mgoCurrent!=null)
      ? (eff>0 ? Math.max(0, Number(threeInOne.dha)-(mgoCurrent-Number(threeInOne.mgo))/eff) : Number(threeInOne.dha)) : null;
    const dhaForecast = (threeInOne && threeInOne.mgo!=null && threeInOne.dha!=null && mgoForecast!=null)
      ? (eff>0 ? Math.max(0, Number(threeInOne.dha)-(mgoForecast-Number(threeInOne.mgo))/eff) : Number(threeInOne.dha)) : null;
    const elapsedToAsOf = threeInOne && threeInOne.testDate ? Math.max(0, monthsBetween(threeInOne.testDate, asOf)) : 0;
    const todayStr = new Date().toISOString().slice(0,10);
    const elapsedToForecast = (threeInOne && threeInOne.testDate && hasForecastParams)
      ? Math.max(0, monthsBetween(threeInOne.testDate, todayStr)) + Number(forecastMonths||0) : 0;
    const hmfCurrent = (threeInOne && threeInOne.hmf!=null) ? computeHmfForecastValue(tempC, elapsedToAsOf, threeInOne.hmf) : null;
    const hmfForecast = (threeInOne && threeInOne.hmf!=null && hasForecastParams) ? computeHmfForecastValue(tempC, elapsedToForecast, threeInOne.hmf) : null;

    // Same "beyond validated range" flag as the batch-level metric boxes
    // (renderBlendMetricBoxesHtml), just per-drum instead of per-batch --
    // this row is already one specific drum's own test, so there's no
    // "any drum" check to do, just this drum's own elapsed time. A
    // compact icon-only marker (no label text) since table cells are
    // narrow; the tooltip carries the explanation. Shared across all
    // three metrics' Current/Forecast cells, same as the metric boxes,
    // since it's the same test's elapsed time driving all of them.
    const staleTitle = "This drum\u2019s 3-in-1 test is old enough that this figure is extrapolated past the 12 months of real lab data the forecast model was checked against.";
    const staleIcon = ' <span class="blend-stale-flag-sm" title="'+staleTitle+'">\u26a0</span>';
    const beyondCurrent = isBeyondValidatedForecastRange(elapsedToAsOf);
    const beyondForecast = hasForecastParams && isBeyondValidatedForecastRange(elapsedToForecast);

    return '<td>'+(threeInOne?fmtNum(threeInOne.mgo):"\u2014")+'</td>'+
           '<td>'+(mgoCurrent!=null?fmtNum(mgoCurrent):"\u2014")+(mgoCurrent!=null&&beyondCurrent?staleIcon:'')+'</td>'+
           '<td>'+(mgoForecast!=null?fmtNum(mgoForecast):"\u2014")+(mgoForecast!=null&&beyondForecast?staleIcon:'')+'</td>'+
           '<td>'+(threeInOne?fmtNum(threeInOne.dha):"\u2014")+'</td>'+
           '<td>'+(dhaCurrent!=null?fmtNum(dhaCurrent):"\u2014")+(dhaCurrent!=null&&beyondCurrent?staleIcon:'')+'</td>'+
           '<td>'+(dhaForecast!=null?fmtNum(dhaForecast):"\u2014")+(dhaForecast!=null&&beyondForecast?staleIcon:'')+'</td>'+
           '<td>'+(threeInOne&&threeInOne.hmf!=null?fmtNum(threeInOne.hmf):"\u2014")+'</td>'+
           '<td>'+(hmfCurrent!=null?fmtNum(hmfCurrent):"\u2014")+(hmfCurrent!=null&&beyondCurrent?staleIcon:'')+'</td>'+
           '<td>'+(hmfForecast!=null?fmtNum(hmfForecast):"\u2014")+(hmfForecast!=null&&beyondForecast?staleIcon:'')+'</td>'+tutinCell;
  }
  if(pollenKey){
    const pt = latestForDrum(drum.id, db.pollenTests);
    const pollenVal = pt && pt[pollenKey]!=null ? fmtNum(pt[pollenKey]) : "\u2014";
    return '<td>'+pollenVal+'</td>'+tutinCell;
  }
  return tutinCell;
}

// Short inline label for a New Batch drum-picker <option> -- shows the
// metric this honey type is actually gated on (MGO for Manuka, Pollen %
// for the pollen-gated types) so a person can tell candidate drums apart
// BEFORE adding one, not just afterward in the picked-drums table below.
// Reads the exact same latestForDrum data blendDrumExtraColumnsRowHtml
// already uses for that table, just formatted as one short string
// instead of table cells. Puatane has neither, so gets no MGO/Pollen
// segment (but still gets Tutin, see below).
//
// Also shows Tutin Pass/Fail for EVERY honey type (Manuka, Tawari,
// Rewarewa, Puatane, Kanuka, Rata) -- Tutin compliance always matters
// regardless of type, same convention blendDrumExtraColumnsHeaderHtml's
// "Tutin Pass" column already uses. And, Manuka-only, shows Forecast MGO
// (reusing the app's existing computeForecastMgoForTest formula -- real
// elapsed Test-Date-to-today plus forecastMonths further) so a person can
// see a drum's near-term trajectory before adding it, without needing to
// open the full preview widget first. forecastMonths/forecastK are only
// used for Manuka; other types ignore them entirely, per Jim's request,
// 2026-08-01.
function blendDrumInlineMetricLabel(drum, honeyType, forecastMonths, forecastK, currentAsOfDateStr){
  const targetMetric = HONEY_TYPE_TARGET_METRIC[honeyType];
  let label = "";
  const threeInOne = targetMetric==="mgo" ? latestForDrum(drum.id, db.threeInOneTests) : null;
  if(targetMetric==="mgo"){
    label += " \u00b7 MGO (Test) "+(threeInOne && threeInOne.mgo!=null ? fmtNum(threeInOne.mgo) : "\u2014");
    if(honeyType==="Manuka"){
      const asOf = currentAsOfDateStr || new Date().toISOString().slice(0,10);
      const fixedK = getForecastK(getStorageTemperatureC());
      const mgoCurrent = threeInOne ? computeForecastMgoForTest(threeInOne, 0, fixedK, asOf) : null;
      label += " \u00b7 MGO (Current) "+(mgoCurrent!=null ? fmtNum(mgoCurrent) : "\u2014");
      const forecastMgo = threeInOne ? computeForecastMgoForTest(threeInOne, forecastMonths, forecastK) : null;
      label += " \u00b7 Forecast MGO "+(forecastMgo!=null ? fmtNum(forecastMgo) : "\u2014");
    }
  } else if(targetMetric==="pollen"){
    const pollenKey = HONEY_TYPE_POLLEN_KEY[honeyType];
    const pt = latestForDrum(drum.id, db.pollenTests);
    const val = pt && pt[pollenKey]!=null ? fmtNum(pt[pollenKey]) : "\u2014";
    label += " \u00b7 "+honeyType+" "+val+"%";
  }
  const tutin = latestForDrum(drum.id, db.tutinTests);
  label += " \u00b7 Tutin "+(tutin ? (tutin.tutinPassFail||"\u2014") : "\u2014");
  return label;
}

// A drum is a "candidate" for a honey type if ANY of its Pollen or 3in1
// test rows has that type checked in honeyTypeCandidates -- tagging is
// cheap and provisional (see the multiSelect field's own comment), so a
// drum can show up as a candidate on several sub-tabs at once until
// someone actually assigns it to a batch. Already-assigned drums
// (blendBatchId set) are excluded -- they're shown under their batch
// instead, not still floating as an unassigned candidate.
function honeyTypeCandidateDrums(honeyType){
  const tagged = (tests) => tests.filter(t=>{
    let arr = [];
    try { arr = JSON.parse(t.honeyTypeCandidates || "[]"); } catch(e) { arr = []; }
    return arr.includes(honeyType);
  }).map(t=>t.drumId);
  const drumIds = new Set([...tagged(db.pollenTests), ...tagged(db.threeInOneTests)]);
  return db.drums.filter(d=>drumIds.has(d.id) && !d.blendBatchId);
}

// Display-only counterpart to honeyTypeCandidateDrums: shows every drum
// tagged for a type regardless of whether it's already assigned to a
// batch. honeyTypeCandidateDrums itself must stay unassigned-only, since
// findBlendCombos (the Auto-select solver) uses it as its pool for
// building a NEW batch -- an already-assigned drum can't be auto-picked
// into a different batch without first being removed from its current
// one -- this display-only version is used solely by renderBlendHoney's
// candidate table, so a tagged drum is always visible under its matching
// type even after being assigned elsewhere, without changing what the
// solver itself is allowed to consider.
function honeyTypeTaggedDrums(honeyType){
  const tagged = (tests) => tests.filter(t=>{
    let arr = [];
    try { arr = JSON.parse(t.honeyTypeCandidates || "[]"); } catch(e) { arr = []; }
    return arr.includes(honeyType);
  }).map(t=>t.drumId);
  const drumIds = new Set([...tagged(db.pollenTests), ...tagged(db.threeInOneTests)]);
  return db.drums.filter(d=>drumIds.has(d.id));
}

// Weighted-average blend math per the Pearson Square / weighted-average
// mass formula (see the "To blend bulk drums..." reference doc this
// feature was built from): Target % = sum(weight_i * value_i) /
// sum(weight_i). MGO/DHA/HMF/Tutin are weighted averages across member
// drums' latest 3in1/Tutin results. MPI markers are also a weighted
// average by kg since 2026-12-16 (K23 -- previously a plain SUM copied
// from the legacy tool's "Total 4-HPLA" columns), but with an untested
// drum counted as 0 rather than excluded -- see the MPI block in
// computeBlendAggregateForDrums. For everything else, a drum missing the relevant test is simply excluded
// from that particular average's numerator AND denominator, rather than
// silently treated as a zero, which would drag the average down for no
// real reason -- an untested drum tells you nothing about MGO, it
// doesn't mean MGO is 0.
// Reusable weighted-average-by-net-weight helper, extracted from
// computeBlendBatchAggregate's own local version so the new end-to-end
// Traceability report can use the exact same, already-tested aggregation
// logic rather than a second, potentially-diverging implementation.
function weightedAvgForDrums(drums, getValue){
  let sumWeighted = 0, sumWeight = 0;
  drums.forEach(d=>{
    const v = getValue(d);
    if(v==null || isNaN(v)) return;
    const w = Number(d.netWeightKg||0);
    sumWeighted += w*v; sumWeight += w;
  });
  return sumWeight>0 ? sumWeighted/sumWeight : null;
}

// Core aggregate math, decoupled from needing a real persisted batch --
// takes the drum list directly so a not-yet-created batch (the Review
// preview) can show the exact same calculations as a real one, not a
// re-implementation that could quietly drift out of sync with it.
//
// `asOfDateStr` (optional) is what "MGO (Current)" projects each drum's
// 3in1 test forward TO -- a real batch's made-date (batchMadeDate(batch),
// see 09-bb-batch.js), or today when no batch/date exists yet (Auto-
// select's initial search, a brand-new New Batch form with no code typed
// yet). Defaults to today if omitted. Deliberately uses a FIXED rate
// constant (getForecastK(getStorageTemperatureC()), the app's own
// temperature-fitted value, same as every Forecast MGO default) rather
// than the separately-adjustable Forecast MGO slider -- per explicit
// instruction, 2026-12-07: "Current" is meant to read as a settled fact
// (what MGO actually was/is as of the batch's own date), not a scenario
// you can tweak, which is what the adjustable Forecast box is for.
function computeBlendAggregateForDrums(drums, honeyType, targetPollenPct, asOfDateStr){
  const totalKg = drums.reduce((s,d)=>s+Number(d.netWeightKg||0),0);
  const pollenKey = HONEY_TYPE_POLLEN_KEY[honeyType];
  const weightedAvg = (getValue)=>weightedAvgForDrums(drums, getValue);

  const pollenPct = pollenKey ? weightedAvg(d=>{
    const t = latestForDrum(d.id, db.pollenTests);
    return (t && t[pollenKey]!=null) ? Number(t[pollenKey]) : null;
  }) : null;

  // Raw lab figure -- "MGO (Test)" -- exactly the same computation this
  // used to be the only MGO number the app showed, untouched.
  const mgo = weightedAvg(d=>{ const t=latestForDrum(d.id, db.threeInOneTests); return (t&&t.mgo!=null)?Number(t.mgo):null; });
  const dha = weightedAvg(d=>{ const t=latestForDrum(d.id, db.threeInOneTests); return (t&&t.dha!=null)?Number(t.dha):null; });
  const hmf = weightedAvg(d=>{ const t=latestForDrum(d.id, db.threeInOneTests); return (t&&t.hmf!=null)?Number(t.hmf):null; });
  const tutin = weightedAvg(d=>{ const t=latestForDrum(d.id, db.tutinTests); return (t&&t.tutinResult!=null)?Number(t.tutinResult):null; });

  // "MGO (Current)" -- each drum's test result carried forward to
  // asOfDateStr along the exact same curve Forecast MGO already uses
  // (computeForecastMgoForTest, 04-blend-honey.js top of file), just
  // with 0 additional months (we're projecting TO asOfDateStr, not
  // further beyond it) and the fixed temperature-derived k instead of a
  // user-adjustable one.
  const mgoAsOf = asOfDateStr || new Date().toISOString().slice(0,10);
  const fixedK = getForecastK(getStorageTemperatureC());
  const mgoCurrent = weightedAvg(d=>{
    const t = latestForDrum(d.id, db.threeInOneTests);
    return t ? computeForecastMgoForTest(t, 0, fixedK, mgoAsOf) : null;
  });

  // "DHA (Current)" -- same mass-balance derivation as computeBlendDhaForecastForDrums
  // above, just pinned to mgoAsOf (0 additional months) instead of the
  // adjustable Forecast horizon, so it stays in lockstep with MGO (Current).
  const dhaCurrent = weightedAvg(d=>{
    const t = latestForDrum(d.id, db.threeInOneTests);
    if(!t || t.mgo==null || t.dha==null) return null;
    const mCur = computeForecastMgoForTest(t, 0, fixedK, mgoAsOf);
    if(mCur==null) return null;
    const eff = Number(t.efficiencyPct!=null ? t.efficiencyPct : effFromRatio(t.dha, t.mgo))/100;
    return eff>0 ? Math.max(0, Number(t.dha) - (mCur-Number(t.mgo))/eff) : Number(t.dha);
  });

  // "HMF (Current)" -- the app's temperature-and-time-only model
  // (computeHmfForecastValue, 08-forecast-models.js), evaluated at
  // elapsed-to-mgoAsOf rather than elapsed-to-today -- independent of
  // DHA/MGO entirely, same convention computeBlendHmfForecastForDrums uses.
  const hmfCurrent = weightedAvg(d=>{
    const t = latestForDrum(d.id, db.threeInOneTests);
    if(!t || t.hmf==null) return null;
    const elapsed = t.testDate ? Math.max(0, monthsBetween(t.testDate, mgoAsOf)) : 0;
    return computeHmfForecastValue(getStorageTemperatureC(), elapsed, t.hmf);
  });

  // MPI Manuka Markers (3-PLA/2'-MAP/2-MBA/4-HPLA) are tested once per
  // TANK by the lab, not per drum -- confirmed against a real ALS
  // certificate, 2026-12-16 (report 26-24007): its "Sample ID" column
  // is the tank number itself ("AOR-0056", "AOR-0080"), never an
  // individual drum number. The result still has to be attached to one
  // specific drum in Other Test (the form requires picking a drum), so
  // a batch drum that isn't the exact drum the result happened to be
  // entered against used to show 0 here even though its own tank really
  // was tested. Now falls back to the latest such result from any OTHER
  // drum sharing the same tank number before giving up. See
  // known-issues.md K22.
  //
  // Batch value = weighted average by drum net kg, the same blend math
  // as MGO -- changed 2026-12-16 (K23) from a plain SUM. These markers
  // are concentrations (mg/kg), so blending two drums at 150 gives ~150,
  // not 300; the old sum overstated a batch against MPI's limits (e.g.
  // BB2612M2 showed 3-PLA 690 when the blend is ~217). Unlike MGO, an
  // untested drum counts as 0 here but its kg STAYS in the denominator
  // (per Jim, matching his blend calculator: "untested drums count as 0
  // for the MPI markers") -- the cautious reading, since untested honey
  // dilutes the blend's markers as far as anyone can prove.
  let mpiSum3pla=0, mpiSum2map=0, mpiSum2mba=0, mpiSum4hpla=0, mpiDrumCount=0;
  drums.forEach(d=>{
    let rows = db.otherTests.filter(t=>t.drumId===d.id && t.testType==="MPI Manuka Attributes");
    if(rows.length===0 && d.tankNumber){
      const tankDrumIds = new Set(db.drums.filter(dd=>dd.tankNumber===d.tankNumber).map(dd=>dd.id));
      rows = db.otherTests.filter(t=>tankDrumIds.has(t.drumId) && t.testType==="MPI Manuka Attributes");
    }
    if(rows.length===0) return;
    const latest = rows.reduce((best,r)=> (!best || (r.testDate||"")>(best.testDate||"")) ? r : best, null);
    const w = Number(d.netWeightKg||0);
    mpiSum3pla += w*Number(latest.mpi3pla||0); mpiSum2map += w*Number(latest.mpi2map||0);
    mpiSum2mba += w*Number(latest.mpi2mba||0); mpiSum4hpla += w*Number(latest.mpi4hpla||0);
    mpiDrumCount++;
  });
  const mpiAvg = (sum)=> (mpiDrumCount>0 && totalKg>0) ? sum/totalKg : null;
  const mpi3pla = mpiAvg(mpiSum3pla), mpi2map = mpiAvg(mpiSum2map);
  const mpi2mba = mpiAvg(mpiSum2mba), mpi4hpla = mpiAvg(mpiSum4hpla);

  const pollenPass = (pollenKey && pollenPct!=null && targetPollenPct!=null) ? (pollenPct >= Number(targetPollenPct)) : null;
  const tutinPass = tutin!=null ? (tutin <= 0.7) : null;

  return {drums, totalKg, pollenKey, pollenPct, pollenPass, mgo, mgoCurrent, mgoAsOf, dha, dhaCurrent, hmf, hmfCurrent, tutin, tutinPass, mpi3pla, mpi2map, mpi2mba, mpi4hpla, mpiDrumCount};
}

function computeBlendBatchAggregate(batch){
  const drums = db.drums.filter(d=>d.blendBatchId===batch.id);
  const madeDate = batchMadeDate(batch);
  return computeBlendAggregateForDrums(drums, batch.honeyType, batch.targetPollenPct, madeDate || undefined);
}

function switchBlendHoneyType(type){
  state.blendHoneyType = type;
  state.blendHoneySelectedBatchId = null; // a batch selected under one type doesn't make sense under another
  state.blendHoneyView = "types";
  renderWorkspace();
}

// ---- Drum Lookup: a second view inside Blend Honey (see state.blendHoneyView's
// own comment in 02-state.js). Deliberately minimal -- Jim's own framing was
// "just want to see if a drum has been use in a batch or not", so Tank
// Number/Drum or Bucket/Drum Number/Batch code are all read-only here
// (editing drum identity fields stays on the Drums tab, which already has
// real validation for them); Source is the one editable field, and it's
// the SAME d.source1 the Drums tab edits -- not a separate value -- per
// Jim's explicit confirmation. Batch code is never a free-typed value
// (deliberately NOT what the earlier screenshot's "not sure" suggested) --
// it's always the drum's real current blendBatchId resolved to its
// batchCode, so this view can never show a batch assignment that doesn't
// actually exist anywhere else in the app.
function switchToDrumLookupView(){
  state.blendHoneyView = "drumLookup";
  renderWorkspace();
}

function onDrumLookupSearch(v){
  state.drumLookupSearch = v;
  const el = document.getElementById("drum-lookup-tank-search");
  const cursorPos = el ? el.selectionStart : null;
  renderWorkspace();
  const newEl = document.getElementById("drum-lookup-tank-search");
  if(newEl){
    newEl.focus();
    if(cursorPos!=null) newEl.setSelectionRange(cursorPos, cursorPos);
  }
}

function selectDrumLookupTank(tankNumber){
  state.drumLookupTankNumber = tankNumber;
  renderWorkspace();
}

function filteredDrumLookupTankNumbers(){
  const q = state.drumLookupSearch.trim().toLowerCase();
  const tanks = distinctTankNumbers(); // from 12-render-tank-sidebar.js -- same real, free-text Tank Number values the Drums/Tutin/etc. sidebar already lists, not a separate lookup table
  return q ? tanks.filter(t=>t.toLowerCase().includes(q)) : tanks;
}

function updateDrumLookupSource(drumId, value){
  const drum = db.drums.find(d=>d.id===drumId);
  if(!drum) return;
  drum.source1 = value || "";
  recordChange();
  renderWorkspace();
}

function renderDrumLookupView(){
  const tankNumber = state.drumLookupTankNumber;
  const tanks = filteredDrumLookupTankNumbers();
  const rows = (tankNumber==null ? db.drums : db.drums.filter(d=>d.tankNumber===tankNumber))
    .slice().sort((a,b)=>(a.tankNumber||"").localeCompare(b.tankNumber||"", undefined, {numeric:true, sensitivity:"base"}) ||
      (a.drumNumber||"").localeCompare(b.drumNumber||"", undefined, {numeric:true, sensitivity:"base"}));

  const sidebarHtml =
    '<div class="bb-sidebar">' +
      '<div class="bb-sidebar-search"><input type="text" id="drum-lookup-tank-search" placeholder="Search tank #\u2026" value="'+escapeAttr(state.drumLookupSearch)+'" oninput="onDrumLookupSearch(this.value)"></div>' +
      '<div class="bb-sidebar-head">Tanks</div>' +
      '<div class="bb-sidebar-list" id="drum-lookup-sidebar-list">' +
        '<div class="bb-batch-row '+(tankNumber===null?"active":"")+'" onclick="selectDrumLookupTank(null)"><span>All tanks</span></div>' +
        (tanks.length===0 ? '<div class="empty-body" style="padding:16px;">No tanks match.</div>' :
          tanks.map(t=>'<div class="bb-batch-row '+(tankNumber===t?"active":"")+'" onclick="selectDrumLookupTank(\''+escapeAttr(t).replace(/'/g,"\\'")+'\')">' +
            '<span>'+escapeAttr(t)+'</span></div>').join('')) +
      '</div>' +
    '</div>';

  const tableHtml = rows.length===0
    ? '<div class="empty-body" style="padding:40px 20px;">'+(tankNumber?'No drums on tank '+escapeAttr(tankNumber)+'.':'No drums yet.')+'</div>'
    : '<table class="blend-table"><thead><tr><th>Tank Number</th><th>Drum or Bucket</th><th>Drum Number</th><th>Source</th><th>Batch code</th></tr></thead><tbody>' +
      rows.map(d=>{
        const batch = d.blendBatchId ? db.blendBatches.find(b=>b.id===d.blendBatchId) : null;
        return '<tr>' +
          '<td>'+escapeAttr(d.tankNumber||"\u2014")+'</td>' +
          '<td>'+escapeAttr(d.drumOrBucket||"\u2014")+'</td>' +
          '<td>'+escapeAttr(d.drumNumber||d.id)+'</td>' +
          '<td><input type="text" value="'+escapeAttr(d.source1||"")+'" onchange="updateDrumLookupSource(\''+d.id+'\',this.value)"></td>' +
          '<td>'+(batch ? escapeAttr(batch.batchCode) : '<span class="hint">\u2014 not used in a batch yet</span>')+'</td>' +
        '</tr>';
      }).join('') +
      '</tbody></table>';

  const html =
    '<div class="blend-section">' +
      '<div class="blend-section-head"><h3>Drum Lookup'+(tankNumber?' \u2014 '+escapeAttr(tankNumber):'')+'</h3></div>' +
      '<div class="bb-layout" style="min-height:420px;border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;">' +
        sidebarHtml +
        '<div class="bb-main" style="padding:0;overflow:auto;">' + tableHtml + '</div>' +
      '</div>' +
    '</div>';

  return html;
}

function fmtNum(v, dp){
  if(v==null || isNaN(v)) return "\u2014";
  return Number(v).toFixed(dp==null?1:dp);
}

function renderBlendHoney(){
  const container = document.getElementById("workspace-content");
  if(!container) return;
  if(!state.blendHoneyType || !HONEY_TYPES.includes(state.blendHoneyType)) state.blendHoneyType = HONEY_TYPES[0];
  const type = state.blendHoneyType;
  const batches = db.blendBatches.filter(b=>b.honeyType===type);
  const showAll = state.blendHoneyShowAllUnassigned;
  const candidates = showAll ? honeyTypeCandidateDrums(type) : honeyTypeTaggedDrums(type);
  const pollenKey = HONEY_TYPE_POLLEN_KEY[type];
  // What this candidate table's extra column should actually show is
  // about what the honey type is GATED on (HONEY_TYPE_TARGET_METRIC),
  // not merely whether it has a pollen-type key for classification
  // purposes (HONEY_TYPE_POLLEN_KEY) -- Manuka has the latter (it shares
  // "manukaKanuka" with Kanuka for pollen-type tagging) but is gated on
  // MGO, not pollen %. Same distinction already fixed for the New Batch
  // form and Auto-select's own target-field logic; this table just
  // hadn't been updated to match, which is why it showed a "Manuka
  // Pollen %" column that was always blank.
  const targetMetric = HONEY_TYPE_TARGET_METRIC[type];

  if(state.blendHoneySelectedBatchId && !batches.some(b=>b.id===state.blendHoneySelectedBatchId)) state.blendHoneySelectedBatchId = null;
  const selectedBatch = state.blendHoneySelectedBatchId ? batches.find(b=>b.id===state.blendHoneySelectedBatchId) : null;
  const q = state.blendHoneyBatchSearch.trim().toLowerCase();
  // Descending by batch code, e.g. BB2607M -> BB2606M -> BB2605M -- same
  // numeric-aware comparator as the Candidate drums Tank # sort below
  // (locale compare with numeric:true handles both the embedded numbers
  // in a code like "BB2607M" and purely numeric codes consistently),
  // just swapping a/b for descending instead of ascending.
  const filteredBatches = (q ? batches.filter(b=>b.batchCode.toLowerCase().includes(q)) : batches)
    .slice().sort((a,b)=>b.batchCode.localeCompare(a.batchCode, undefined, {numeric:true, sensitivity:"base"}));

  // Clicking a batch in the sidebar list (selectBlendHoneyBatch) re-
  // renders this whole tab -- this app has no partial DOM updates, so the
  // ENTIRE innerHTML below gets torn down and rebuilt on every click,
  // including the scrollable list itself. A brand new DOM node always
  // starts at scrollTop 0, so without this, clicking a batch partway down
  // a long list snapped the list back to the top every time. Save the
  // scroll position of the OLD list (if it exists) before replacing
  // innerHTML, then restore it onto the NEW list right after. Uses a
  // unique id, not the shared ".bb-sidebar-list" class (the BB Batch tab
  // has its own identically-classed list) -- querying by the shared class
  // would occasionally grab the OTHER tab's still-in-the-DOM list when
  // switching tabs, carrying over the wrong list's scroll position.
  const oldList = document.getElementById("blend-honey-sidebar-list");
  const listScrollTop = oldList ? oldList.scrollTop : 0;
  // Same reasoning, for the Candidate Drums table below the Batches
  // sidebar: it has no scrollbox of its own, it shares .blend-content
  // (the whole tab's main content scroll area) -- which is also torn
  // down and rebuilt here, so editing a drum's Honey Type Candidates
  // (see saveHoneyTypeCandidateEditor) was resetting it to the top too.
  const oldContent = document.getElementById("blend-honey-content-scroll");
  const contentScrollTop = oldContent ? oldContent.scrollTop : 0;
  // Same again for Drum Lookup's own tank sidebar list -- a different id,
  // since it's a completely separate list from blend-honey-sidebar-list
  // above (batch codes vs tank numbers) and both can't be torn down and
  // restored by the same saved scrollTop.
  const oldDrumLookupList = document.getElementById("drum-lookup-sidebar-list");
  const drumLookupListScrollTop = oldDrumLookupList ? oldDrumLookupList.scrollTop : 0;

  const view = state.blendHoneyView === "drumLookup" ? "drumLookup" : "types";

  container.innerHTML =
    '<div class="blend-honey">' +
      '<div class="blend-subtabs">' +
        HONEY_TYPES.map(t=>{
          const n = db.blendBatches.filter(b=>b.honeyType===t).length;
          return '<button class="blend-subtab '+(view==="types"&&t===type?"active":"")+'" onclick="switchBlendHoneyType(\''+t+'\')">'+t+' <span class="count">'+n+'</span></button>';
        }).join('') +
        '<button class="blend-subtab '+(view==="drumLookup"?"active":"")+'" onclick="switchToDrumLookupView()">Drum Lookup</button>' +
      '</div>' +
      '<div style="display:flex;align-items:center;gap:8px;padding:8px 16px;border-bottom:1px solid var(--border);font-size:12px;color:var(--text-2);">' +
        '<span>Storage temperature (used for all MGO/DHA/NPA/HMF forecasts):</span>' +
        '<select onchange="setStorageTemperatureC(Number(this.value))" style="font-size:12px;">' +
          [20,23,27].map(tc=>'<option value="'+tc+'" '+(getStorageTemperatureC()===tc?"selected":"")+'>'+tc+'\u00b0C</option>').join('') +
        '</select>' +
      '</div>' +
      (view==="drumLookup" ? '' :
      '<div style="padding:10px 16px;border-bottom:1px solid var(--border);display:flex;gap:8px;">' +
        (honeyTypeCandidateDrums(type).length>0 ? '<button class="tb-btn" onclick="openBlendAutoSelect(\''+type+'\')">Auto-select drums</button>' : '') +
        '<button class="tb-btn primary" onclick="openNewBlendBatchForm(\''+type+'\')">+ New Batch</button>' +
        (candidates.length>0 ? '<button class="tb-btn" title="Export the drums tagged as candidates for '+type+' to an Excel file" onclick="'+(type==="Manuka"?"exportManukaXlsx()":"exportHoneyTypeCandidatesPollenXlsx('"+type+"')")+'">'+ICONS.download+'Export to Excel</button>' : '') +
        (db.blendBatches.length>0 ? '<button class="tb-btn" title="Export every Blend Batch (all honey types) into one Excel file" onclick="exportAllBlendBatchesXlsx()">'+ICONS.download+'Export All Batches (Excel)</button>' : '') +
      '</div>') +
      '<div class="blend-content" id="blend-honey-content-scroll">' +

      (view==="drumLookup" ? renderDrumLookupView() :

        '<div class="blend-section">' +
          '<div class="blend-section-head"><h3>Batches \u2014 '+type+'</h3></div>' +
          '<div class="bb-layout" style="min-height:420px;border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;">' +
            '<div class="bb-sidebar">' +
              '<div class="bb-sidebar-search"><input type="text" id="blend-honey-batch-search" placeholder="Search batch codes\u2026" value="'+escapeAttr(state.blendHoneyBatchSearch)+'" oninput="onBlendHoneyBatchSearch(this.value)"></div>' +
              '<div class="bb-sidebar-head">'+type+' batches</div>' +
              '<div class="bb-sidebar-list" id="blend-honey-sidebar-list">' +
                (filteredBatches.length===0 ? '<div class="empty-body" style="padding:16px;">No batches yet for '+type+'.</div>' :
                  filteredBatches.map(b=>'<div class="bb-batch-row '+(selectedBatch&&selectedBatch.id===b.id?"active":"")+'" onclick="selectBlendHoneyBatch(\''+b.id+'\')">' +
                    '<span>'+escapeAttr(b.batchCode)+'</span></div>').join('')) +
              '</div>' +
            '</div>' +
            '<div class="bb-main" style="padding:16px;">' +
              (selectedBatch ? renderBlendBatchCard(selectedBatch) : '<div class="empty-body" style="padding:40px 20px;">Select a batch on the left.</div>') +
            '</div>' +
          '</div>' +
        '</div>' +

        '<div class="blend-section">' +
          '<div class="blend-section-head"><h3>Candidate drums \u2014 '+type+'</h3>' +
            '<label class="blend-hint" style="cursor:pointer;display:flex;align-items:center;gap:5px;"><input type="checkbox" '+(showAll?"checked":"")+' onchange="onBlendHoneyShowAllToggle(this.checked)"> Hide drums already assigned to another batch</label></div>' +
          (candidates.length===0
            ? '<div class="empty-body">'+(showAll?"No "+type+"-tagged, unassigned drums right now.":"No drums tagged as "+type+" candidates right now.")+'</div>'
            : '<table class="blend-table"><thead><tr><th>Tank #</th><th>Drum</th><th>Net Wt (kg)</th>'+(targetMetric==="mgo"?'<th>MGO</th>':targetMetric==="pollen"?'<th>'+type+' Pollen %</th>':'')+'<th>Honey Type Candidates</th><th>Assign to</th></tr></thead><tbody>' +
              // Descending by Tank #: text tank numbers Z->A, numeric
              // tank numbers 100->1 -- same numeric-aware comparator as
              // the Batches sidebar sort above, kept consistent across
              // all six honey-type tabs since they all share this one
              // function.
              candidates.slice().sort((a,b)=>(b.tankNumber||"").localeCompare(a.tankNumber||"", undefined, {numeric:true, sensitivity:"base"})).map(d=>{
                let extraCell = '';
                if(targetMetric==="mgo"){
                  const t3 = latestForDrum(d.id, db.threeInOneTests);
                  extraCell = '<td>'+(t3 && t3.mgo!=null ? fmtNum(t3.mgo) : "\u2014")+'</td>';
                } else if(targetMetric==="pollen"){
                  const pt = latestForDrum(d.id, db.pollenTests);
                  extraCell = '<td>'+(pt && pt[pollenKey]!=null ? fmtNum(pt[pollenKey]) : "\u2014")+'</td>';
                }
                const existingBatch = d.blendBatchId ? db.blendBatches.find(b=>b.id===d.blendBatchId) : null;
                const assignCell = existingBatch
                  ? '<span class="hint">Already in '+escapeAttr(existingBatch.batchCode)+'</span>'
                  : ('<select onchange="previewManualAssignment(\''+d.id+'\',this.value)">' +
                      '<option value="">\u2014 choose a batch \u2014</option>' +
                      batches.map(b=>'<option value="'+b.id+'">'+escapeAttr(b.batchCode)+'</option>').join('') +
                    '</select>');
                const currentTypes = candidateTypesForDrum(d.id);
                const candidatesCell = '<td><span style="margin-right:6px;">'+(currentTypes.length ? escapeAttr(currentTypes.join(", ")) : '<span class="hint">None</span>')+'</span>' +
                  '<a href="#" onclick="openHoneyTypeCandidateEditor(\''+d.id+'\');return false;">Edit</a></td>';
                return '<tr><td>'+(d.tankNumber||"\u2014")+'</td><td>'+(d.drumNumber||d.id)+'</td><td>'+fmtNum(d.netWeightKg)+'</td>'+
                  extraCell+
                  candidatesCell+
                  '<td>'+assignCell+'</td></tr>';
              }).join('') +
              '</tbody></table>')+
        '</div>'
      ) +

      '</div>' +
    '</div>';

  const newList = document.getElementById("blend-honey-sidebar-list");
  if(newList) newList.scrollTop = listScrollTop;
  const newContent = document.getElementById("blend-honey-content-scroll");
  if(newContent) newContent.scrollTop = contentScrollTop;
  const newDrumLookupList = document.getElementById("drum-lookup-sidebar-list");
  if(newDrumLookupList) newDrumLookupList.scrollTop = drumLookupListScrollTop;
}

// Every HONEY_TYPES entry that's checked on EITHER of a drum's Pollen or
// 3in1 test rows -- the same union honeyTypeCandidateDrums/
// honeyTypeTaggedDrums use to decide if a drum shows up under a type at
// all, exposed here so the Candidate Drums table can display and edit a
// drum's full tag set in one place instead of just the current tab's type.
function candidateTypesForDrum(drumId){
  const fromTests = (tests) => {
    const t = tests.find(t=>t.drumId===drumId);
    if(!t) return [];
    try { return JSON.parse(t.honeyTypeCandidates || "[]"); } catch(e) { return []; }
  };
  return HONEY_TYPES.filter(ht=>
    fromTests(db.pollenTests).includes(ht) || fromTests(db.threeInOneTests).includes(ht)
  );
}

let honeyTypeCandidateEditState = null; // {drumId, selected: string[]} while the editor modal is open

function openHoneyTypeCandidateEditor(drumId){
  honeyTypeCandidateEditState = {drumId, selected: candidateTypesForDrum(drumId)};
  renderHoneyTypeCandidateEditorModal();
}
function closeHoneyTypeCandidateEditor(){ honeyTypeCandidateEditState = null; renderHoneyTypeCandidateEditorModal(); }
function toggleHoneyTypeCandidateEditorType(honeyType, checked){
  const s = honeyTypeCandidateEditState;
  if(!s) return;
  s.selected = checked ? [...new Set([...s.selected, honeyType])] : s.selected.filter(t=>t!==honeyType);
  renderHoneyTypeCandidateEditorModal();
}
// Writes the editor's final selection to BOTH of the drum's Pollen and
// 3in1 test rows (whichever exist) -- same "touch every existing test
// row for this drum" pattern addHoneyTypeCandidateForDrum already uses
// for auto-tagging on batch assignment, extended here to also handle
// removals (a plain replace of the array) since this editor lets you
// take a type off, not just add one.
function saveHoneyTypeCandidateEditor(){
  const s = honeyTypeCandidateEditState;
  if(!s) return;
  [db.pollenTests, db.threeInOneTests].forEach(tests=>{
    tests.filter(t=>t.drumId===s.drumId).forEach(t=>{
      t.honeyTypeCandidates = JSON.stringify(s.selected);
    });
  });
  honeyTypeCandidateEditState = null;
  renderHoneyTypeCandidateEditorModal();
  recordChange();
  renderWorkspace();
}

function renderHoneyTypeCandidateEditorModal(){
  let el = document.getElementById("honey-type-candidate-editor-root");
  if(!honeyTypeCandidateEditState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "honey-type-candidate-editor-root"; document.body.appendChild(el); }
  const s = honeyTypeCandidateEditState;
  const drum = db.drums.find(d=>d.id===s.drumId);
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeHoneyTypeCandidateEditor()">' +
      '<div class="modal-card" style="max-width:380px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Honey Type Candidates</h3>' +
          '<button class="modal-close" onclick="closeHoneyTypeCandidateEditor()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<p style="font-size:12.5px;color:var(--text-2);margin:0 0 12px;">Drum '+escapeAttr((drum&&(drum.drumNumber||drum.id))||s.drumId)+(drum&&drum.tankNumber?' \u00b7 Tank '+escapeAttr(drum.tankNumber):'')+'. Checking a type here writes it to both the drum\u2019s Pollen and 3in1 test rows; unchecking removes it from both.</p>' +
          HONEY_TYPES.map(ht=>
            '<label style="display:flex;align-items:center;gap:8px;padding:4px 0;cursor:pointer;">' +
              '<input type="checkbox" '+(s.selected.includes(ht)?"checked":"")+' onchange="toggleHoneyTypeCandidateEditorType(\''+ht+'\',this.checked)"> '+ht +
            '</label>'
          ).join('') +
        '</div>' +
        '<div class="modal-footer">' +
          '<button class="tb-btn" onclick="closeHoneyTypeCandidateEditor()">Cancel</button>' +
          '<button class="tb-btn primary" onclick="saveHoneyTypeCandidateEditor()">Save</button>' +
        '</div>' +
      '</div>' +
    '</div>';
}

// Every keystroke here re-renders the whole page (this app's rendering
// model rebuilds via innerHTML on any state change -- no partial/virtual
// DOM), which tears down and recreates the <input> element itself. A
// plain re-render would lose focus and cursor position on every single
// character typed, forcing a re-click after each one. This saves the
// cursor position beforehand and restores focus + exact cursor position
// on the NEW input element afterward, so typing feels continuous.
function onBlendHoneyBatchSearch(v){
  state.blendHoneyBatchSearch = v;
  const el = document.getElementById("blend-honey-batch-search");
  const cursorPos = el ? el.selectionStart : null;
  renderWorkspace();
  const newEl = document.getElementById("blend-honey-batch-search");
  if(newEl){
    newEl.focus();
    if(cursorPos!=null) newEl.setSelectionRange(cursorPos, cursorPos);
  }
}
function selectBlendHoneyBatch(batchId){ state.blendHoneySelectedBatchId = batchId; renderWorkspace(); }

function onBlendHoneyShowAllToggle(checked){
  state.blendHoneyShowAllUnassigned = checked;
  renderWorkspace();
}
let blendForecastState = {}; // batchId -> {months, k}, persists across re-renders

function blendForecastParamsFor(batchId){
  if(!blendForecastState[batchId]) blendForecastState[batchId] = {months:6, k:getForecastK(getStorageTemperatureC())};
  return blendForecastState[batchId];
}
function onBlendForecastMonths(batchId, val){
  blendForecastParamsFor(batchId).months = Number(val)||0;
  renderWorkspace();
}
function onBlendForecastK(batchId, val){
  blendForecastParamsFor(batchId).k = Number(val)||0;
  renderWorkspace();
}

// Shared metric-boxes markup, used by both the permanent batch card and
// the Review preview -- takes the forecast onchange handlers as raw
// expressions so each caller can wire them to its own state (a real
// batch ID for the card, the in-progress preview for Review).
//
// madeDateKnown (optional): whether agg.mgoAsOf came from a real batch
// code/manual date, vs. the "no date yet, fell back to today" case --
// purely a display-note flag, doesn't change any math.
//
// forecastDha/forecastHmf: same Test/Current/Forecast three-way split as
// MGO now has, per explicit instruction, 2026-12-07 -- DHA (Current/
// Forecast) via the mass-balance derivation shared with MGO's model
// (computeBlendDhaForecastForDrums); HMF (Current/Forecast) via the
// app's independent temperature-and-time model (computeHmfForecastValue)
// -- see their own comments above computeBlendDhaForecast/
// computeBlendHmfForecast. All three Forecast figures share the one
// Months/k control (HMF's own model just doesn't use k).
function renderBlendMetricBoxesHtml(agg, honeyType, targetPollenPct, forecastMgo, forecastDha, forecastHmf, forecastMonths, forecastK, monthsOnchangeExpr, kOnchangeExpr, madeDateKnown){
  const isManuka = honeyType === "Manuka";
  const pollenRow = isManuka ? '' : (agg.pollenKey ? (
    '<div class="blend-metric"><span class="k">'+honeyType+' Pollen %</span><span class="v">'+fmtNum(agg.pollenPct)+'% <span class="target">(target \u2265 '+fmtNum(targetPollenPct,0)+'%)</span></span>' +
    '<span class="badge '+(agg.pollenPass===true?"ok":agg.pollenPass===false?"warn":"")+'">'+(agg.pollenPass==null?"No data":agg.pollenPass?"Pass":"Fail")+'</span></div>'
  ) : '<div class="blend-metric"><span class="k">Pollen %</span><span class="v">N/A \u2014 Puatane is a blend recipe, not a single-pollen-type claim</span></div>');

  const dateNote = madeDateKnown ? 'As of '+fmtDate(agg.mgoAsOf) : 'Date unknown \u2014 showing as of today';
  const monthsNote = 'at '+forecastMonths+' month'+(forecastMonths===1?"":"s");

  // Beyond-validated-range flag (see blendForecastBeyondValidatedRange's
  // own comment above, and FORECAST_VALIDATED_MONTHS in
  // 08-forecast-models.js): Current is checked to agg.mgoAsOf with 0
  // additional months (same convention computeBlendAggregateForDrums
  // itself uses for "Current"); Forecast is checked to today plus the
  // adjustable forecastMonths, matching how Forecast MGO/DHA/HMF are
  // actually computed everywhere else in this file. Only relevant for
  // Manuka -- the other honey types don't have a Test/Current/Forecast
  // trio at all.
  const beyondCurrent = isManuka && blendForecastBeyondValidatedRange(agg.drums, agg.mgoAsOf, 0);
  const beyondForecast = isManuka && blendForecastBeyondValidatedRange(agg.drums, new Date().toISOString().slice(0,10), forecastMonths);
  const staleFlag = ' <span class="blend-stale-flag" title="At least one drum\u2019s 3-in-1 test is old enough that this figure is extrapolated past the 12 months of real lab data (HB2405/HB2503) the forecast model was checked against \u2014 still the model\u2019s honest output, just beyond where it\u2019s been validated.">\u26a0 beyond validated range</span>';

  // One grouped card per metric, holding its Test/Current/Forecast trio
  // as three compact side-by-side stats -- same figures as three separate
  // boxes used to show, but a third of the tile count, so the metrics
  // block doesn't dominate the batch card/preview with repetitive tiles.
  const metricTrio = (label, unit, testVal, currentVal, forecastVal) => isManuka ? (
    '<div class="blend-metric-group"><div class="blend-metric-group-title"><span>'+label+'</span><span>'+unit+'</span></div>' +
      '<div class="blend-metric-group-stats">' +
        '<div class="blend-metric-stat"><span class="k">Test</span><span class="v">'+fmtNum(testVal)+'</span><span class="target">Raw lab result</span></div>' +
        '<div class="blend-metric-stat"><span class="k">Current</span><span class="v">'+fmtNum(currentVal)+'</span><span class="target">'+dateNote+(beyondCurrent?staleFlag:'')+'</span></div>' +
        '<div class="blend-metric-stat"><span class="k">Forecast</span><span class="v">'+fmtNum(forecastVal)+'</span><span class="target">'+monthsNote+(beyondForecast?staleFlag:'')+'</span></div>' +
      '</div>' +
    '</div>'
  ) : '';

  return '<div class="blend-metrics">' +
    pollenRow +
    metricTrio('MGO', 'mg/kg', agg.mgo, agg.mgoCurrent, forecastMgo) +
    metricTrio('DHA', 'mg/kg', agg.dha, agg.dhaCurrent, forecastDha) +
    metricTrio('HMF', 'mg/kg', agg.hmf, agg.hmfCurrent, forecastHmf) +
    '<div class="blend-metric"><span class="k">Tutin</span><span class="v">'+fmtNum(agg.tutin,3)+' mg/kg <span class="target">(legal limit 0.7)</span></span>'+
      '<span class="badge '+(agg.tutinPass===true?"ok":agg.tutinPass===false?"warn":"")+'">'+(agg.tutinPass==null?"No data":agg.tutinPass?"Pass":"Fail")+'</span></div>' +
    (isManuka ? '<div class="blend-metric"><span class="k">3-PLA / 2\'-MAP / 2-MBA / 4-HPLA (batch, weighted)</span><span class="v">'+fmtNum(agg.mpi3pla)+' / '+fmtNum(agg.mpi2map,2)+' / '+fmtNum(agg.mpi2mba,2)+' / '+fmtNum(agg.mpi4hpla,2)+' mg/kg ('+agg.mpiDrumCount+' drum'+(agg.mpiDrumCount===1?"":"s")+' tested)</span></div>' : '') +
    (isManuka ? '<div class="blend-metric" style="grid-column:1/-1;"><span class="k">Forecast settings</span>'+
      '<div style="display:flex;gap:8px;margin-top:4px;">' +
        '<label style="font-size:10.5px;color:var(--text-3);display:flex;align-items:center;gap:4px;">Months <input type="number" min="0" max="36" step="1" value="'+forecastMonths+'" style="width:44px;" onchange="'+monthsOnchangeExpr+'"></label>' +
        '<label style="font-size:10.5px;color:var(--text-3);display:flex;align-items:center;gap:4px;">k <input type="number" min="0" max="1" step="0.01" value="'+forecastK+'" style="width:52px;" onchange="'+kOnchangeExpr+'"></label>' +
      '</div>' +
      '<span class="target" style="display:block;margin-top:4px;">Drives all three Forecast figures above (HMF\u2019s own model doesn\u2019t use k)</span>' +
    '</div>' : '') +
  '</div>';
}

function renderBlendBatchCard(batch){
  const agg = computeBlendBatchAggregate(batch);
  const isManuka = batch.honeyType === "Manuka";
  const fp = blendForecastParamsFor(batch.id);
  const forecastMgo = computeBlendForecast(batch, fp.months, fp.k);
  const forecastDha = computeBlendDhaForecast(batch, fp.months, fp.k);
  const forecastHmf = computeBlendHmfForecast(batch, fp.months);
  const madeDateKnown = batchMadeDate(batch)!=null;

  return '<div class="blend-batch-card">' +
    '<div class="blend-batch-head">' +
      '<div><strong>'+escapeAttr(batch.batchCode)+'</strong> ' +
        '<button class="icon-btn" title="Rename batch" onclick="openRenameBatch(\''+batch.id+'\')">'+ICONS.pencil+'</button> ' +
        '<span class="hint">'+agg.drums.length+' drum'+(agg.drums.length===1?"":"s")+' \u00b7 '+fmtNum(agg.totalKg)+' kg total</span></div>' +
      '<div style="display:flex;gap:6px;align-items:center;">' +
        (isManuka ? '<label class="blend-target-edit" title="Used to calculate MGO (Current). Auto-filled from the batch code (YYMM, day assumed the 15th) when it follows the BB+YYMM+suffix pattern \u2014 edit to correct or add precision.">Made <input type="date" value="'+(batch.madeDate||batchMadeDateFromBatchCode(batch.batchCode)||"")+'" onchange="updateBatchMadeDate(\''+batch.id+'\',this.value)" style="width:132px"></label>' : '') +
        '<label class="blend-target-edit">Target % <input type="text" value="'+(batch.targetPollenPct==null?"":batch.targetPollenPct)+'" onchange="updateBatchTargetPct(\''+batch.id+'\',this.value)" style="width:56px"></label>' +
        '<button class="tb-btn" onclick="openAddDrumsToBatch(\''+batch.id+'\')">Add Drum(s)</button>' +
        '<button class="tb-btn" onclick="exportBlendBatchCsv(\''+batch.id+'\')">Export CSV</button>' +
        '<button class="tb-btn" onclick="exportBlendBatchXlsx(\''+batch.id+'\')">'+ICONS.download+'Export Excel</button>' +
        '<button class="tb-btn" style="color:var(--red)" onclick="deleteBlendBatch(\''+batch.id+'\')">Delete batch</button>' +
      '</div>' +
    '</div>' +
    renderBlendMetricBoxesHtml(agg, batch.honeyType, batch.targetPollenPct, forecastMgo, forecastDha, forecastHmf, fp.months, fp.k, "onBlendForecastMonths('"+batch.id+"',this.value)", "onBlendForecastK('"+batch.id+"',this.value)", madeDateKnown) +
    (agg.drums.length===0 ? '' :
      // Same grouped MGO/DHA/HMF (Test)/(Current)/(Forecast) columns the
      // Auto-select Review and New Batch picked-drums preview tables
      // show -- this is the PERMANENT batch card's own drum table (once
      // a batch is actually created), so it must match what those
      // preview tables promised, not just show Tank#/Drum/Net Wt.
      '<table class="blend-table">'+blendDrumTableHeadHtml(batch.honeyType, true)+'<tbody>' +
        agg.drums.map(d=>'<tr><td>'+(d.tankNumber||"\u2014")+'</td><td>'+(d.drumNumber||d.id)+'</td><td>'+fmtNum(d.netWeightKg)+'</td>'+
          blendDrumExtraColumnsRowHtml(d, batch.honeyType, agg.mgoAsOf, fp.months, fp.k) +
          '<td><button class="icon-btn" title="Remove from batch" onclick="removeDrumFromBatch(\''+d.id+'\')">'+ICONS.close+'</button></td></tr>').join('') +
      '</tbody></table>') +
  '</div>';
}

// ---- Rename an existing batch (Blend Honey sub-tabs AND BB Batch tab) ----
// batchCode is a plain, freely-editable string -- everything else
// (drums.blend_batch_id, blend_batch_jars.blend_batch_id) references the
// batch's stable id, per schema.sql, so renaming never needs to cascade
// to any other table the way pallet rename does. The batch's honeyType
// is deliberately left untouched by a rename, even if the new code's
// suffix would suggest a different type (e.g. renaming "BB2607W" to
// "BB2607M") -- renaming is a cosmetic/correction action, not a
// reclassification, and silently moving a batch to a different sub-tab
// as a side effect of a name edit would be a surprising, easy-to-miss
// consequence for something that reads as "just fixing a typo."
let renameBatchState = null; // {batchId, newCode} while the modal is open

function openRenameBatch(batchId){
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(!batch) return;
  renameBatchState = {batchId, newCode: batch.batchCode};
  renderRenameBatchModal();
}
function closeRenameBatch(){ renameBatchState = null; renderRenameBatchModal(); }
function onRenameBatchInput(value){ renameBatchState.newCode = value; }
function submitRenameBatch(){
  const s = renameBatchState;
  const batch = db.blendBatches.find(b=>b.id===s.batchId);
  if(!batch){ renameBatchState = null; renderRenameBatchModal(); return; }
  const newCode = (s.newCode||"").trim();
  if(!newCode){ showToast("Enter a batch code."); return; }
  const oldCode = batch.batchCode;
  const renaming = newCode.toLowerCase() !== oldCode.toLowerCase();
  // Same active-batch-code-uniqueness rule schema.sql enforces
  // (idx_blend_batches_code_active), same duplicate-check convention
  // submitNewBlendBatch already uses for brand-new batches -- excluding
  // this batch's own current row so renaming a code to itself (or just
  // changing case) doesn't false-positive against itself.
  if(renaming && db.blendBatches.some(b=>b.id!==batch.id && b.batchCode.toLowerCase()===newCode.toLowerCase())){
    showToast('A batch called "'+newCode+'" already exists.');
    return;
  }
  batch.batchCode = newCode;
  renameBatchState = null;
  renderRenameBatchModal();
  if(renaming) recordChange();
  showToast(renaming ? 'Renamed "'+oldCode+'" to "'+newCode+'".' : "No changes made.");
  renderWorkspace();
}
function renderRenameBatchModal(){
  let el = document.getElementById("rename-batch-modal-root");
  if(!renameBatchState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "rename-batch-modal-root"; document.body.appendChild(el); }
  const s = renameBatchState;
  const batch = db.blendBatches.find(b=>b.id===s.batchId);
  if(!batch){ renameBatchState = null; el.remove(); return; }
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeRenameBatch()">' +
      '<div class="modal-card" style="max-width:380px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Rename batch</h3>' +
          '<button class="modal-close" onclick="closeRenameBatch()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body"><div class="form-grid">' +
          '<div class="form-field full"><label for="rename-batch-input">Batch code</label>' +
            '<input type="text" id="rename-batch-input" value="'+escapeAttr(s.newCode)+'" oninput="onRenameBatchInput(this.value)" onkeydown="if(event.key===\'Enter\'){event.preventDefault();submitRenameBatch();}"></div>' +
        '</div></div>' +
        '<div class="modal-footer"><div class="tb-spacer"></div>' +
          '<button class="tb-btn" onclick="closeRenameBatch()">Cancel</button>' +
          '<button class="tb-btn primary" onclick="submitRenameBatch()">Save</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  const input = el.querySelector("#rename-batch-input");
  if(input){ input.focus(); input.select(); }
}


// Deliberately mirrors the New Batch form's own drum picker
// (eligibleDrumsForNewBlendBatch / addDrumToNewBlendBatch / the
// dropdown+Add button pattern in renderBlendBatchFormModal) rather than
// inventing a different interaction, so this feels consistent with a
// flow Jim already knows. The pool of eligible drums is the SAME
// honeyTypeCandidateDrums(batch.honeyType) used everywhere else in this
// file (Auto-select, New Batch, the Candidate Drums table's own "Assign
// to" dropdown) -- tagged as a candidate for this batch's honey type AND
// not already assigned to any batch (including this one), so a drum
// already in the batch, or in a different one, never shows up as
// pickable here. Picks are staged client-side (nothing written yet) and
// only committed in one batch write when Confirm is clicked -- same
// "select several, then commit once" shape as New Batch, and it means
// Cancel genuinely discards everything with no partial writes.
// Requirement: preserve all existing batch data -- this only ever sets
// blendBatchId on the newly-added drums and (via
// addHoneyTypeCandidateForDrum, same helper every other assignment path
// uses) tags their honeyTypeCandidates; batch.batchCode, honeyType,
// targetPollenPct, notes, and every already-member drum are untouched.
let addDrumsToBatchState = null; // {batchId, selectedDrumIds} while the modal is open

function openAddDrumsToBatch(batchId){
  addDrumsToBatchState = {batchId, selectedDrumIds: []};
  renderAddDrumsToBatchModal();
}
function closeAddDrumsToBatch(){ addDrumsToBatchState = null; renderAddDrumsToBatchModal(); }

// Same eligible-drum pool as eligibleDrumsForNewBlendBatch, just keyed
// off an existing batch's own honeyType instead of the New Batch form's
// in-progress f.honeyType.
function eligibleDrumsForAddToBatch(batch, selectedDrumIds){
  const picked = new Set(selectedDrumIds);
  return honeyTypeCandidateDrums(batch.honeyType).filter(d=>!picked.has(d.id));
}
function addDrumToAddDrumsBatch(drumId){
  if(!drumId) return;
  const s = addDrumsToBatchState;
  if(!s.selectedDrumIds.includes(drumId)) s.selectedDrumIds.push(drumId);
  renderAddDrumsToBatchModal();
}
function removeDrumFromAddDrumsBatch(drumId){
  const s = addDrumsToBatchState;
  s.selectedDrumIds = s.selectedDrumIds.filter(id=>id!==drumId);
  renderAddDrumsToBatchModal();
}
function confirmAddDrumsToBatch(){
  const s = addDrumsToBatchState;
  const batch = db.blendBatches.find(b=>b.id===s.batchId);
  if(!batch){ addDrumsToBatchState = null; renderAddDrumsToBatchModal(); return; }
  // Re-checked against the live drum list (not just trusted from when it
  // was staged) in case something else changed underneath the still-open
  // modal -- same caution submitNewBlendBatch's own drumIds.forEach uses.
  const drumIds = s.selectedDrumIds.filter(id=>{
    const d = db.drums.find(x=>x.id===id);
    return d && !d.blendBatchId;
  });
  drumIds.forEach(id=>{
    db.drums.find(d=>d.id===id).blendBatchId = batch.id;
    addHoneyTypeCandidateForDrum(id, batch.honeyType);
  });
  addDrumsToBatchState = null;
  renderAddDrumsToBatchModal();
  recordChange();
  showToast(drumIds.length>0
    ? "Added "+drumIds.length+" drum"+(drumIds.length===1?"":"s")+" to "+batch.batchCode+"."
    : "No drums were added.");
  renderWorkspace();
}

function renderAddDrumsToBatchModal(){
  let el = document.getElementById("add-drums-to-batch-root");
  if(!addDrumsToBatchState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "add-drums-to-batch-root"; document.body.appendChild(el); }
  const s = addDrumsToBatchState;
  const batch = db.blendBatches.find(b=>b.id===s.batchId);
  if(!batch){ addDrumsToBatchState = null; el.remove(); return; }

  const eligible = eligibleDrumsForAddToBatch(batch, s.selectedDrumIds);
  const pickerHtml = eligible.length===0
    ? '<div class="hint" style="padding:0 4px;">No unassigned '+batch.honeyType+' candidate drums available right now.</div>'
    : '<div style="display:flex;gap:8px;align-items:flex-end;">' +
        '<div class="form-field full" style="margin:0;flex:1;"><select id="add-drums-to-batch-picker">' +
          eligible.map(d=>'<option value="'+d.id+'">Tank '+escapeAttr(d.tankNumber||"\u2014")+' \u00b7 Drum '+escapeAttr(d.drumNumber||d.id)+' \u00b7 '+fmtNum(d.netWeightKg)+' kg</option>').join('') +
        '</select></div>' +
        '<button type="button" class="tb-btn" onclick="addDrumToAddDrumsBatch(document.getElementById(\'add-drums-to-batch-picker\').value)">Add</button>' +
      '</div>';

  const selectedDrums = s.selectedDrumIds.map(id=>db.drums.find(d=>d.id===id)).filter(Boolean);
  const selectedListHtml = selectedDrums.length===0 ? '' :
    '<table class="blend-table" style="margin-top:10px;"><thead><tr><th>Tank #</th><th>Drum</th><th>Net Wt (kg)</th><th></th></tr></thead><tbody>' +
      selectedDrums.map(d=>'<tr><td>'+escapeAttr(d.tankNumber||"\u2014")+'</td><td>'+escapeAttr(d.drumNumber||d.id)+'</td><td>'+fmtNum(d.netWeightKg)+'</td>'+
        '<td><button type="button" class="tb-btn danger" onclick="removeDrumFromAddDrumsBatch(\''+d.id+'\')">Remove</button></td></tr>').join('') +
    '</tbody></table>';

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeAddDrumsToBatch()">' +
      '<div class="modal-card" style="max-width:560px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Add drums to '+escapeAttr(batch.batchCode)+'</h3>' +
          '<button class="modal-close" onclick="closeAddDrumsToBatch()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<p style="font-size:12.5px;color:var(--text-2);margin:0 0 10px;">Only unassigned drums already tagged as '+batch.honeyType+' candidates are shown. Nothing is added until you confirm.</p>' +
          pickerHtml +
          selectedListHtml +
        '</div>' +
        '<div class="modal-footer">' +
          '<button class="tb-btn" onclick="closeAddDrumsToBatch()">Cancel</button>' +
          '<button class="tb-btn primary" onclick="confirmAddDrumsToBatch()" '+(selectedDrums.length===0?"disabled":"")+'>Add '+selectedDrums.length+' drum'+(selectedDrums.length===1?"":"s")+'</button>' +
        '</div>' +
      '</div>' +
    '</div>';
}

let blendBatchFormState = null; // {honeyType, batchCode, targetPollenPct, selectedDrumIds} while the New Batch modal is open

function openNewBlendBatchForm(honeyType){
  blendBatchFormState = {
    honeyType, batchCode:"", targetPollenPct: HONEY_TYPE_TARGET_METRIC[honeyType]==="pollen" ? 10 : null, selectedDrumIds: [],
    previewForecastMonths: 6, previewForecastK: getForecastK(getStorageTemperatureC()),
    // Drives the inline "Forecast MGO" shown in the Add Drums dropdown
    // itself (Manuka only) -- deliberately separate from
    // previewForecastMonths above (the existing post-selection preview
    // widget, default 6): this one defaults to 1 per Jim's request, since
    // it's meant as a quick near-term look at a drum before adding it,
    // not the same longer-horizon figure the batch preview shows.
    drumPickerForecastMonths: 1,
  };
  renderBlendBatchFormModal();
}
function closeBlendBatchForm(){ blendBatchFormState = null; renderBlendBatchFormModal(); }
function onBlendBatchFormInput(key, val){ blendBatchFormState[key] = val; }
function onNewBlendDrumPickerForecastMonths(value){
  blendBatchFormState.drumPickerForecastMonths = Number(value)||0;
  renderBlendBatchFormModal();
}

// Same eligible-drum pool the Auto-select solver uses (honeyTypeCandidateDrums --
// tagged for this honey type AND not already in a batch), minus whatever's
// already been picked into this in-progress batch, so the dropdown only
// ever offers a drum once. See openBlendAutoSelect's identical use of
// honeyTypeCandidateDrums for the pool this mirrors.
function eligibleDrumsForNewBlendBatch(f){
  const picked = new Set(f.selectedDrumIds);
  return honeyTypeCandidateDrums(f.honeyType).filter(d=>!picked.has(d.id));
}
function addDrumToNewBlendBatch(drumId){
  if(!drumId) return;
  const f = blendBatchFormState;
  if(!f.selectedDrumIds.includes(drumId)) f.selectedDrumIds.push(drumId);
  renderBlendBatchFormModal();
}
function removeDrumFromNewBlendBatch(drumId){
  const f = blendBatchFormState;
  f.selectedDrumIds = f.selectedDrumIds.filter(id=>id!==drumId);
  renderBlendBatchFormModal();
}
function onNewBlendPreviewForecastMonths(value){
  blendBatchFormState.previewForecastMonths = Number(value)||0;
  renderBlendBatchFormModal();
}
function onNewBlendPreviewForecastK(value){
  blendBatchFormState.previewForecastK = Number(value)||0;
  renderBlendBatchFormModal();
}

function submitNewBlendBatch(){
  const f = blendBatchFormState;
  const code = (f.batchCode||"").trim();
  if(!code){ showToast("Enter a batch code."); return; }
  if(db.blendBatches.some(b=>b.batchCode.toLowerCase()===code.toLowerCase())){
    showToast('A batch called "'+code+'" already exists.'); return;
  }
  // The Batch Code's own suffix (M/T/W/K/P/PL/R/MG/MR, base or numbered
  // 1-5) is the authoritative source for honey type -- not whichever
  // sub-tab the New Batch form was opened from. Every honeyTypeFromBatchCode
  // result is now also a real Blend Honey sub-tab (Maunga/Nga Miere joined
  // HONEY_TYPES 2026-08-05, see that array's own comment in
  // 09-bb-batch.js), so the HONEY_TYPES.includes() check below is a no-op
  // today -- kept as a defensive guard rather than removed, in case a
  // future honey type is ever added back WITHOUT its own sub-tab (reviving
  // the pattern Maunga/Nga Miere used to follow): that check is what would
  // stop this from creating a batch that vanishes from every sub-tab's
  // Batches list with no way to find it again from this screen. Falls
  // back to the sub-tab's type (f.honeyType) whenever the code doesn't
  // match a known suffix, so an irregular code never blocks batch creation.
  const codeDerivedType = honeyTypeFromBatchCode(code);
  const honeyType = (codeDerivedType && HONEY_TYPES.includes(codeDerivedType)) ? codeDerivedType : f.honeyType;
  const batchId = uuid();
  db.blendBatches.push({
    id: batchId, batchCode: code, honeyType: honeyType,
    targetPollenPct: f.targetPollenPct===null||f.targetPollenPct===""?null:Number(f.targetPollenPct),
    notes: "", madeDate: null,
  });
  // Same assignment as confirmBlendBatchFromPreview's combo.drums loop --
  // a drum picked here goes straight in, no separate "Assign to" step
  // needed afterwards. Re-checked against the live drum list (not just
  // trusted from when it was added to the picker) in case something else
  // changed underneath the still-open form.
  const drumIds = f.selectedDrumIds.filter(id=>{
    const d = db.drums.find(x=>x.id===id);
    return d && !d.blendBatchId;
  });
  drumIds.forEach(id=>{
    db.drums.find(d=>d.id===id).blendBatchId = batchId;
    addHoneyTypeCandidateForDrum(id, honeyType);
  });
  blendBatchFormState = null;
  renderBlendBatchFormModal();
  recordChange();
  showToast(drumIds.length>0
    ? "Created "+code+" with "+drumIds.length+" drum"+(drumIds.length===1?"":"s")+"."
    : "Batch created. Assign candidate drums to it below.");
  renderWorkspace();
  renderApp();
}

function renderBlendBatchFormModal(){
  let el = document.getElementById("blend-batch-form-root");
  if(!blendBatchFormState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "blend-batch-form-root"; document.body.appendChild(el); }
  const f = blendBatchFormState;
  // Whether to show a "Target pollen %" field is about what this honey
  // type is actually GATED on (HONEY_TYPE_TARGET_METRIC), not merely
  // whether it happens to have a pollen-type key for classification
  // purposes (HONEY_TYPE_POLLEN_KEY) -- Manuka has the latter (it shares
  // "manukaKanuka" with Kanuka for pollen-type tagging) but is gated on
  // MGO, not pollen %, same distinction the Auto-select flow already
  // makes correctly (see its own metricLabel).
  const showTarget = HONEY_TYPE_TARGET_METRIC[f.honeyType]==="pollen";

  const eligible = eligibleDrumsForNewBlendBatch(f);
  const forecastK = getForecastK(getStorageTemperatureC());
  // Manuka-only control for the dropdown's inline Forecast MGO figure --
  // separate from the post-selection preview widget's own months/k
  // inputs further down. Defaults to 1 month (drumPickerForecastMonths,
  // set in openNewBlendBatchForm), adjustable here.
  const drumPickerForecastControlHtml = f.honeyType!=="Manuka" ? '' :
    '<div class="hint" style="padding:0 4px 6px;">Forecast MGO at <input type="number" min="0" max="36" step="1" value="'+f.drumPickerForecastMonths+'" style="width:52px;" oninput="onNewBlendDrumPickerForecastMonths(this.value)"> months (at '+getStorageTemperatureC()+'\u00b0C, k='+forecastK.toFixed(3)+') \u2014 shown per drum in the list below.</div>';
  const drumPickerHtml = eligible.length===0
    ? '<div class="hint" style="padding:0 4px;">No unassigned '+f.honeyType+' candidate drums available right now.</div>'
    : drumPickerForecastControlHtml +
      '<div style="display:flex;gap:8px;align-items:flex-end;">' +
        '<div class="form-field full" style="margin:0;flex:1;"><select id="new-blend-drum-picker">' +
          eligible.map(d=>'<option value="'+d.id+'">Tank '+escapeAttr(d.tankNumber||"\u2014")+' \u00b7 Drum '+escapeAttr(d.drumNumber||d.id)+' \u00b7 '+fmtNum(d.netWeightKg)+' kg'+escapeAttr(blendDrumInlineMetricLabel(d, f.honeyType, f.drumPickerForecastMonths, forecastK, batchMadeDateFromBatchCode(f.batchCode)))+'</option>').join('') +
        '</select></div>' +
        '<button type="button" class="tb-btn" onclick="addDrumToNewBlendBatch(document.getElementById(\'new-blend-drum-picker\').value)">Add</button>' +
      '</div>';

  const selectedDrums = f.selectedDrumIds.map(id=>db.drums.find(d=>d.id===id)).filter(Boolean);
  const draftMadeDateForTable = batchMadeDateFromBatchCode(f.batchCode);
  const selectedListHtml = selectedDrums.length===0 ? '' :
    '<table class="blend-table" style="margin-top:10px;">'+blendDrumTableHeadHtml(f.honeyType, true)+'<tbody>' +
      selectedDrums.map(d=>'<tr><td>'+escapeAttr(d.tankNumber||"\u2014")+'</td><td>'+escapeAttr(d.drumNumber||d.id)+'</td><td>'+fmtNum(d.netWeightKg)+'</td>'+
        blendDrumExtraColumnsRowHtml(d, f.honeyType, draftMadeDateForTable || undefined, f.previewForecastMonths, f.previewForecastK) +
        '<td><button type="button" class="tb-btn danger" onclick="removeDrumFromNewBlendBatch(\''+d.id+'\')">Remove</button></td></tr>').join('') +
    '</tbody></table>';

  // Live preview of what this batch's figures would be with the drums
  // picked so far -- reuses the exact same computeBlendAggregateForDrums +
  // renderBlendMetricBoxesHtml the permanent batch card and Auto-select's
  // own "Review batch" step both use, so this reads exactly like that
  // familiar preview, not a different calculation or a different look.
  let previewHtml = '';
  if(selectedDrums.length>0){
    const targetForAgg = f.targetPollenPct===null||f.targetPollenPct===""?null:Number(f.targetPollenPct);
    // No real batch exists yet -- MGO (Current) projects to whatever
    // made-date the typed-so-far batch code implies, or today if the
    // code doesn't parse (or hasn't been typed yet), exactly matching
    // what the batch will show the moment it's actually created with
    // this same code.
    const draftMadeDate = batchMadeDateFromBatchCode(f.batchCode);
    const agg = computeBlendAggregateForDrums(selectedDrums, f.honeyType, targetForAgg, draftMadeDate || undefined);
    const forecastMgo = computeBlendForecastForDrums(selectedDrums, f.previewForecastMonths, f.previewForecastK);
    const forecastDha = computeBlendDhaForecastForDrums(selectedDrums, f.previewForecastMonths, f.previewForecastK);
    const forecastHmf = computeBlendHmfForecastForDrums(selectedDrums, f.previewForecastMonths);
    previewHtml = '<div style="margin-top:12px;">' +
      renderBlendMetricBoxesHtml(agg, f.honeyType, targetForAgg, forecastMgo, forecastDha, forecastHmf, f.previewForecastMonths, f.previewForecastK, "onNewBlendPreviewForecastMonths(this.value)", "onNewBlendPreviewForecastK(this.value)", draftMadeDate!=null) +
    '</div>';
  }

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeBlendBatchForm()">' +
      '<div class="modal-card" style="max-width:640px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>New '+f.honeyType+' Batch</h3><button class="modal-close" onclick="closeBlendBatchForm()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<div class="form-field full"><label>Batch code</label><input type="text" placeholder="e.g. BB2607M" value="'+escapeAttr(f.batchCode)+'" oninput="onBlendBatchFormInput(\'batchCode\',this.value)"></div>' +
          (showTarget ? '<div class="form-field full"><label>Target pollen % (minimum to qualify as monofloral '+f.honeyType+')</label><input type="text" value="'+(f.targetPollenPct==null?"":f.targetPollenPct)+'" oninput="onBlendBatchFormInput(\'targetPollenPct\',this.value)"></div>' :
            (f.honeyType==="Manuka"
              ? '<div class="hint" style="padding:0 4px;">Manuka\u2019s qualifying measure is MGO/DHA (see the 3in1/Other Test tabs), not a pollen percentage \u2014 its MGO/DHA/HMF figures will show below once you\u2019ve added drums.</div>'
              : '<div class="hint" style="padding:0 4px;">Puatane is a blend recipe/product line, so there\u2019s no single pollen-percentage target to set here.</div>')) +
          '<div class="form-field full" style="margin-top:14px;"><label>Add drums (optional \u2014 same as Auto-select\u2019s pool: unassigned '+f.honeyType+' candidate drums)</label>' + drumPickerHtml + '</div>' +
          selectedListHtml +
          previewHtml +
        '</div>' +
        '<div class="modal-footer"><button class="tb-btn" onclick="closeBlendBatchForm()">Cancel</button><button class="tb-btn primary" onclick="submitNewBlendBatch()">Create batch</button></div>' +
      '</div>' +
    '</div>';
}

// Auto-sets Honey Type Candidates on a drum's linked Pollen/3in1 test rows
// whenever it's assigned to a batch -- additive (adds the batch's honey
// type without clearing anything already there), so it plays nicely with
// manual editing: assigning a drum records "this type was confirmed by
// actually being used," it doesn't overwrite other candidates someone
// picked by hand.
// For imports specifically: Drums import (which creates batch links) runs
// before Pollen/3in1 imports in the normal workflow, so a newly-created
// test row's drum may ALREADY be batch-assigned -- this seeds its
// honeyTypeCandidates with that batch's type from the start, rather than
// only catching future assignments via addHoneyTypeCandidateForDrum.
function initialHoneyTypeCandidatesForDrum(drum){
  if(!drum || !drum.blendBatchId) return "[]";
  const batch = db.blendBatches.find(b=>b.id===drum.blendBatchId);
  return batch ? JSON.stringify([batch.honeyType]) : "[]";
}
function addHoneyTypeCandidateForDrum(drumId, honeyType){
  if(!honeyType) return;
  [db.pollenTests, db.threeInOneTests].forEach(tests=>{
    tests.filter(t=>t.drumId===drumId).forEach(t=>{
      let arr = [];
      try { arr = JSON.parse(t.honeyTypeCandidates || "[]"); } catch(e) { arr = []; }
      if(!arr.includes(honeyType)){
        arr.push(honeyType);
        t.honeyTypeCandidates = JSON.stringify(arr);
      }
    });
  });
}
