"use strict";

/* ============================= HONEY TYPE CLASSIFICATION HIERARCHY ============================= */

// Rewarewa/Tawari/Kanuka/Rata pollen-percentage field keys, used by the
// Highest Pollen Rule. "Kanuka" here means pollen_tests.kanuka (the
// standalone historical-data column), not the modern combined
// manuka_kanuka column -- the rule needs Kanuka considered independently
// of Manuka, and Manuka is deliberately excluded from this comparison
// entirely (it's decided by the Manuka Rule above this one, never by
// pollen count).
const HIGHEST_POLLEN_RULE_TYPES = [
  { type: "Rewarewa", key: "rewarewa" },
  { type: "Tawari", key: "tawari" },
  { type: "Kanuka", key: "kanuka" },
  { type: "Rata", key: "rataPohutukawa" },
];

// Implements the exact classification hierarchy, highest priority first:
//   1. Batch Rule: drum already assigned to a batch -> that batch's
//      honey type. Overrides everything below.
//   2. Manuka Rule: the drum's 3in1 test has MGO data (any recorded
//      value, including 0 -- "contains MGO data" means the field was
//      actually measured, not that the value is positive) -> "Manuka".
//   3. Highest Pollen Rule: no MGO data, but the drum's pollen test has a
//      value for at least one of Rewarewa/Tawari/Kanuka/Rata -> whichever
//      of those four is highest (ties broken by this same left-to-right
//      order, arbitrarily but deterministically).
//   4. Fallback Rule: no MGO data and no Rewarewa/Tawari/Kanuka/Rata
//      pollen data at all -> "Puatane".
// Manual overrides are NOT handled here -- this function always computes
// what the hierarchy alone would produce; runHoneyTypeClassification
// (the bulk runner) is what actually checks honeyTypeManualOverride
// before applying this result, since "manual wins" is about whether to
// USE this answer, not part of computing it.
function classifyDrumHoneyType(drumId){
  const drum = db.drums.find(d=>d.id===drumId);
  if(!drum) return null;

  // 1. Batch Rule -- highest priority of the 4 base rules.
  if(drum.blendBatchId){
    const batch = db.blendBatches.find(b=>b.id===drum.blendBatchId);
    if(batch) return batch.honeyType;
  }

  // 2. Manuka Rule -- "contains MGO data" means the field was actually
  // measured, but MGO=0 AND DHA=0 simultaneously is not a genuine
  // reading -- confirmed against real imported data, where this exact
  // 0.0/0.0 pattern appeared far too often (152 of 526 real 3in1 tests)
  // to be true lab measurements; real DHA/MGO tests essentially never
  // land on precisely zero for both markers at once. This pattern is the
  // historical import's "no 3in1 test was actually done" placeholder,
  // not data, so it falls through to the pollen-based rules below
  // instead of triggering a false Manuka classification. A genuine
  // MGO=0 paired with a real nonzero DHA still counts as real data.
  const threeInOne = latestForDrum(drumId, db.threeInOneTests);
  const hasRealMgoData = threeInOne && threeInOne.mgo!=null && !(Number(threeInOne.mgo)===0 && Number(threeInOne.dha)===0);
  if(hasRealMgoData){
    return "Manuka";
  }

  // 3. Highest Pollen Rule -- only among Rewarewa/Tawari/Kanuka/Rata.
  const pollen = latestForDrum(drumId, db.pollenTests);
  if(pollen){
    let best = null, bestValue = -Infinity;
    HIGHEST_POLLEN_RULE_TYPES.forEach(({type, key})=>{
      const v = pollen[key];
      if(v!=null && v>bestValue){ bestValue = v; best = type; }
    });
    if(best) return best;
  }

  // 4. Fallback Rule -- no MGO, no relevant pollen data at all.
  return "Puatane";
}

// Bulk-applies classifyDrumHoneyType to every drum's linked Pollen and
// 3in1 test rows, skipping any row a person has manually edited
// (honeyTypeManualOverride) -- this is where "manual overrides win" is
// actually enforced, every time this runs, not just once. Sets
// honeyTypeCandidates to exactly [classification] (replacing whatever
// was auto-set previously), since re-running this is meant to reflect
// the current state of things (new lab results, new batch assignments),
// not just fill in blanks left over from the last run.
function runHoneyTypeClassification(scopeDrumIds){
  let classified = 0, skippedManual = 0, skippedNoData = 0, reconciled = 0, placeholderFixed = 0;
  const drumIds = scopeDrumIds || db.drums.map(d=>d.id);
  drumIds.forEach(drumId=>{
    const result = classifyDrumHoneyType(drumId);
    if(!result) return;

    // Conflict check first: if this drum has BOTH a Pollen test and a
    // 3in1 test, and their honeyTypeCandidates genuinely differ, that
    // divergence is itself the bug being fixed here -- a drum showing
    // under two different Blend Honey sub-tabs at once, confirmed via
    // direct testing. This overrides manual-protection for these two
    // specific rows, since a real conflict needs resolving either way;
    // going forward, onMultiSelectToggle (the manual-edit handler) keeps
    // a drum's two test rows in sync so this conflict can't recur.
    const pollenRow = db.pollenTests.find(t=>t.drumId===drumId);
    const threeInOneRow = db.threeInOneTests.find(t=>t.drumId===drumId);
    if(pollenRow && threeInOneRow && pollenRow.honeyTypeCandidates!==threeInOneRow.honeyTypeCandidates){
      pollenRow.honeyTypeCandidates = JSON.stringify([result]);
      threeInOneRow.honeyTypeCandidates = JSON.stringify([result]);
      pollenRow.honeyTypeManualOverride = true;
      threeInOneRow.honeyTypeManualOverride = true;
      reconciled++;
      return;
    }

    // Placeholder-data correction: a drum currently tagged "Manuka" whose
    // 3in1 test shows MGO=0 AND DHA=0 together is very likely tagged that
    // way only because of the historical import's no-test placeholder
    // (see classifyDrumHoneyType's Manuka Rule comment -- confirmed
    // against real data: this exact 0.0/0.0 pattern was far too common
    // to be genuine measurements). This overrides manual-protection
    // specifically for this narrow, evidenced case, since the "Manuka"
    // tag itself was very likely produced by the same flawed 0/0
    // interpretation in the first place, not a genuine business decision
    // -- regardless of how the manual-override flag ended up set.
    const currentlyManuka = [pollenRow, threeInOneRow].some(row => {
      if(!row) return false;
      try { return JSON.parse(row.honeyTypeCandidates||"[]").includes("Manuka"); } catch(e) { return false; }
    });
    const hasPlaceholderMgo = threeInOneRow && Number(threeInOneRow.mgo)===0 && Number(threeInOneRow.dha)===0;
    if(currentlyManuka && hasPlaceholderMgo && result!=="Manuka"){
      [pollenRow, threeInOneRow].forEach(row=>{
        if(!row) return;
        row.honeyTypeCandidates = JSON.stringify([result]);
        row.honeyTypeManualOverride = true;
      });
      placeholderFixed++;
      return;
    }

    let touchedAny = false;
    [db.pollenTests, db.threeInOneTests].forEach(tests=>{
      tests.filter(t=>t.drumId===drumId).forEach(t=>{
        if(t.honeyTypeManualOverride){ skippedManual++; return; }
        t.honeyTypeCandidates = JSON.stringify([result]);
        touchedAny = true;
      });
    });
    if(touchedAny) classified++; else skippedNoData++;
  });
  recordChange();
  renderWorkspace();
  showToast("Classified "+classified+" drum"+(classified===1?"":"s")+
    (reconciled?"; fixed "+reconciled+" drum"+(reconciled===1?"":"s")+" with conflicting Pollen/3in1 tags (was showing under multiple tabs)":"")+
    (placeholderFixed?"; corrected "+placeholderFixed+" drum"+(placeholderFixed===1?"":"s")+" wrongly tagged Manuka from a no-test MGO=0/DHA=0 placeholder":"")+
    (skippedManual?"; "+skippedManual+" row"+(skippedManual===1?"":"s")+" left untouched (manually set)":"")+
    (skippedNoData?"; "+skippedNoData+" drum"+(skippedNoData===1?"":"s")+" had no Pollen/3in1 test to tag":"")+".");
}

function assignDrumToBatch(drumId, batchId){
  if(!batchId) return;
  const drum = db.drums.find(d=>d.id===drumId);
  if(!drum) return;
  drum.blendBatchId = batchId;
  const batch = db.blendBatches.find(b=>b.id===batchId);
  if(batch) addHoneyTypeCandidateForDrum(drumId, batch.honeyType);
  recordChange();
  renderWorkspace();
  showToast("Drum assigned to batch.");
}
