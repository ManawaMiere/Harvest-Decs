"use strict";

/* ============================= STORAGE TEMPERATURE & FORECAST MODELS ============================= */

// One global setting, per explicit instruction -- all drums assumed
// stored the same way. Defaults to 20C (the mildest of the 3 real
// benchmark temperatures) if never set.
function getStorageTemperatureC(){
  const v = Number(db.allMeta["forecast.storageTemperatureC"]);
  return [20,23,27].includes(v) ? v : 20;
}
function setStorageTemperatureC(tempC){
  db.allMeta["forecast.storageTemperatureC"] = tempC;
  const result = window.electronAPI.setMeta("forecast.storageTemperatureC", tempC);
  if(!result.ok) showToast("Save failed — " + result.error);
  renderWorkspace();
}

// k (the MGO conversion rate constant), refitted 2026-12-15 against 13
// real ALS NZ/Analytica lab forecast reports (the original 2026-08
// version only ever saw 2 of them, HB2405 and HB2503) -- refit together
// with the new effFromRatio() efficiency model just below, since k and
// efficiency were originally fitted as a pair and a flat-efficiency k
// doesn't carry over cleanly to a per-drum efficiency. Across all 117
// real data points this combination brings mean absolute MGO error down
// from 10.62 mg/kg (old model: flat 15% efficiency, these k values) to
// about 1.8-3.2 mg/kg depending on temperature.
const FORECAST_K_BY_TEMP = { 20: 0.0946, 23: 0.1472, 27: 0.2539 };
function getForecastK(tempC){
  return FORECAST_K_BY_TEMP[tempC] != null ? FORECAST_K_BY_TEMP[tempC] : FORECAST_K_BY_TEMP[20];
}

// DHA->MGO efficiency %, as a function of the drum's OWN DHA:MGO ratio
// at test time -- replaces the old flat 15% assumption, 2026-12-15.
// Fitted (3-parameter saturating curve, least-squares) against the same
// 13 real ALS NZ/Analytica forecast reports: true efficiency ranges from
// about 1% (low ratio, e.g. older/more-converted honey) to about 20%
// (high ratio), and tracks each report's own ratio almost exactly (max
// fit error 0.85 percentage points) -- far tighter than a flat 15% or
// even a simple linear fit (max error 3.87pp). Only ever checked against
// ratios of about 1.6-8.4 (the real reports' range), so the result is
// clamped to [0,25] rather than left to run away on an unusual drum
// outside that range -- the raw formula goes negative for a very low
// ratio and has no real data to validate an extreme high one.
function effFromRatio(dha, mgo){
  if(dha==null || mgo==null || Number(mgo)===0) return 15; // no ratio available -- same old flat default, not a guess either way
  const ratio = Number(dha)/Number(mgo);
  const eff = 37.69085713*(1-Math.exp(-0.37176216*ratio)) - 15.96797288;
  return Math.max(0, Math.min(25, eff));
}

// NPA from MGO: fitted directly against the same 18 real data points
// (both reports, all temperatures/times, plus each report's own initial
// values) -- NPA = 0.059*MGO + 0.84, mean absolute error 0.038, worst
// case 0.11 (on values the lab itself only reports to 1 decimal place).
// This matches the real reports' own description: "NPA values are
// calculated from the methylglyoxal concentration... based on published
// data comparing NPA and methylglyoxal" -- i.e. NPA is a direct
// conversion FROM whatever MGO value applies, not an independently
// time-evolving quantity, so this is applied to a forecasted MGO value
// rather than given its own separate time-based model.
function computeNpaFromMgo(mgo){
  if(mgo==null) return null;
  return 0.059*Number(mgo) + 0.84;
}

// HMF over time: confirmed completely independent of a honey's DHA/MGO
// content, BUT NOT independent of the drum's own starting HMF -- checked
// against 13 real ALS NZ/Analytica forecast reports (added 2026-12-15;
// the original 2-report version of this table only ever saw HB2405 and
// HB2503, which both happened to start at HMF=2, which is why a fixed
// absolute curve looked right at the time). Across all 13 reports, the
// *increase* in HMF from each report's own starting value, at a given
// temperature/time checkpoint, is nearly identical regardless of that
// report's starting DHA/MGO/HMF (std dev 0-0.5 mg/kg at every
// temp/month checkpoint) -- so this table now holds DELTAS (growth
// above the drum's own 0-month/starting HMF), not absolute values, and
// computeHmfForecastValue() adds the drum's own tested HMF back on.
// Real checkpoints at 0/4/8/12 months for each of the 3 benchmark
// temperatures are used directly via linear interpolation between known
// points; months beyond 12 continue the final segment's slope, since no
// real data exists past that point to interpolate against.
const HMF_FORECAST_TABLE = {
  20: {0:0, 4:2, 8:5, 12:7},
  23: {0:0, 4:5, 8:10, 12:15},
  27: {0:0, 4:12, 8:23, 12:35},
};
// Validated time window: the fixed per-temperature k values above (fitted
// against HB2405/HB2503's real 4/8/12 month checkpoints) and the HMF
// lookup table just above (same two reports' real checkpoints, also only
// out to 12 months) are both only ever checked against real lab data up
// to 12 months. Past that, every Current/Forecast figure is the model
// continuing its own curve/slope with nothing real to compare it to --
// added 2026-12-09 after a real batch's MGO Current and Forecast had
// converged to the same ceiling value and its DHA Current/Forecast had
// crashed near zero, both a mathematically correct consequence of a 3in1
// test taken years before the batch, but far outside anything the model
// was actually validated against. This only flags that condition (see
// blendForecastBeyondValidatedRange in 04-blend-honey.js) -- it doesn't
// change or cap the numbers themselves, which stay the model's honest
// output either way.
const FORECAST_VALIDATED_MONTHS = 12;
function isBeyondValidatedForecastRange(totalMonths){
  return totalMonths!=null && totalMonths > FORECAST_VALIDATED_MONTHS;
}

// `startingHmf` is the drum's own tested HMF value (t.hmf) -- the table
// now holds growth deltas (see its own comment above), so every caller
// must pass the drum's own starting value through. Falls back to the
// old "assume starting HMF of 0" behaviour only if a caller omits it
// (shouldn't happen in practice -- every call site already null-checks
// t.hmf before calling this).
function computeHmfForecastValue(tempC, months, startingHmf){
  const table = HMF_FORECAST_TABLE[tempC] || HMF_FORECAST_TABLE[20];
  const base = Number(startingHmf||0);
  const checkpoints = [0,4,8,12];
  if(months<=0) return base + table[0];
  for(let i=0;i<checkpoints.length-1;i++){
    const a = checkpoints[i], b = checkpoints[i+1];
    if(months>=a && months<=b){
      const frac = (months-a)/(b-a);
      return base + table[a] + (table[b]-table[a])*frac;
    }
  }
  // Beyond 12 months: continue the 8->12 segment's slope rather than
  // flatlining or guessing at a new shape.
  const slope = (table[12]-table[8])/(12-8);
  return base + table[12] + slope*(months-12);
}

// NZ dd-Mon-yy format, matching every real sample exactly (e.g. "04-Feb-25").
const DECL_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function formatDeclDate(isoDate){
  if(!isoDate) return "";
  const d = new Date(isoDate+"T00:00:00");
  if(isNaN(d.getTime())) return isoDate;
  const dd = String(d.getDate()).padStart(2,"0");
  const yy = String(d.getFullYear()).slice(-2);
  return dd+"-"+DECL_MONTHS[d.getMonth()]+"-"+yy;
}

let harvestDeclState = {
  fromDate: "", toDate: "",
  rows: null, // null = not loaded yet; [] or [...] once "Load harvest records" has run
  declA: "Yes", declAExplanation: "",
  declB: "Yes", declBExplanation: "",
  declC: "Yes", declCExplanation: "",
  declD: "Yes", declE: "Yes",
  harvestDeclarationNumber: "",
  beekeeperSignatureBase64: null, beekeeperSignatureName: "",
  operatorSignatureBase64: null, operatorSignatureName: "",
};

// The 5 real compliance options from the Food (Tutin in Honey) Standard
// 2016 (confirmed against MPI's own published guidance, not guessed --
// see https://www.mpi.govt.nz/food-business/honey-bee-products-processing-requirements/managing-tutin-contamination-in-honey),
// for declaration (a)'s "which option(s) has/have been met" dropdown.
// Kept reasonably short since the PDF's own Explanation field is a
// single-line (non-multiline) box, ~454pt wide.
const TUTIN_STANDARD_OPTIONS = [
  "Option 1 - Laboratory testing",
  "Option 2 - Supers placed after 1 Jul, harvested by 31 Dec same year",
  "Option 3 - Hives sited where forage radius has no significant tutu",
  "Option 4 - Hives sited in bottom two-thirds of South Island (below 42\u00b0S)",
  "Option 5 - Low risk demonstrated by targeted testing over time",
];

// All three handlers below now auto-save on every change (see
// saveHarvestDeclStateField's own comment, 07-harvest-declaration.js) --
// per Jim's explicit "stores all info every time I use it" request,
// 2026-12-09. No debounce/"Save" button: these are infrequent field
// changes (a handful of dates/dropdowns/short text fields per
// declaration), not per-keystroke-expensive, and the behaviour matches
// how setStorageTemperatureC and other single-field settings already
// auto-save immediately elsewhere in this app.
function onHarvestDeclDateField(key, val){ harvestDeclState[key] = val; saveHarvestDeclStateField(key, val); }
function onHarvestDeclToggle(key, val){
  harvestDeclState[key] = val;
  saveHarvestDeclStateField(key, val);
  renderWorkspace();
}
function onHarvestDeclField(key, val){ harvestDeclState[key] = val; saveHarvestDeclStateField(key, val); }

// Builds one declaration row per Harvest record in range. Product type is
// always "Honey" (the only product this app tracks); Box Type and Number
// of Boxes come straight off the harvest line; "Identified as" is the
// Apiary Site's address (see schema.sql's comment on apiary_sites.address
// for why that's a separate field from site_name); Apiary code is the
// Apiary Number; "Place of honey gathering" is the Source name (the
// landowner the hives sit on -- matches the real samples exactly, e.g.
// "Kevin Messiter"); Date of harvest is reformatted to the NZ dd-Mon-yy
// style every real sample uses. Sorted chronologically by the raw ISO
// date (not the formatted string, which wouldn't sort correctly).
function harvestDeclarationRows(fromDate, toDate){
  return db.harvestRecords
    .filter(hr => hr.harvestDate && hr.harvestDate>=fromDate && hr.harvestDate<=toDate)
    .slice()
    .sort((a,b)=> (a.harvestDate||"").localeCompare(b.harvestDate||""))
    .map(hr=>{
      const site = db.apiarySites.find(a=>a.id===hr.apiarySiteId);
      const source = (site && site.sourceId) ? db.sources.find(s=>s.id===site.sourceId) : null;
      return {
        productType: "Honey",
        boxType: hr.boxType || "",
        numberOfBoxes: hr.numberOfBoxes!=null ? String(hr.numberOfBoxes) : "",
        identifiedAs: site ? (site.address||"") : "",
        apiaryCode: site ? (site.apiaryNumber||"") : "",
        placeOfGathering: source ? source.name : "",
        harvestDate: formatDeclDate(hr.harvestDate),
        _rawDate: hr.harvestDate,
      };
    });
}

function loadHarvestDeclRows(){
  if(!harvestDeclState.fromDate || !harvestDeclState.toDate){
    showToast("Pick a from and to date first.");
    return;
  }
  harvestDeclState.rows = harvestDeclarationRows(harvestDeclState.fromDate, harvestDeclState.toDate);
  renderWorkspace();
}

function onHarvestDeclSignatureFile(which, evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    harvestDeclState[which+"SignatureBase64"] = reader.result;
    harvestDeclState[which+"SignatureName"] = file.name;
    renderWorkspace();
    showToast("Signature image loaded \u2014 remember to Save settings to keep it for next time.");
  };
  reader.readAsDataURL(file);
}
function saveHarvestDeclSignatures(){
  if(harvestDeclState.beekeeperSignatureBase64) saveHarvestDeclSetting("beekeeperSignature", harvestDeclState.beekeeperSignatureBase64);
  if(harvestDeclState.operatorSignatureBase64) saveHarvestDeclSetting("operatorSignature", harvestDeclState.operatorSignatureBase64);
  showToast("Signatures saved \u2014 will be reused automatically on future exports.");
}

function saveHarvestDeclBusinessSettings(){
  HARVEST_DECL_SETTINGS_KEYS.forEach(key=>{
    const el = document.getElementById("hd-"+key);
    if(el) saveHarvestDeclSetting(key, el.value);
  });
  showToast("Beekeeper/Operator settings saved.");
}

function buildHarvestDeclarationPayload(){
  const s = harvestDeclState;
  const beekeeperSig = s.beekeeperSignatureBase64 || harvestDeclSetting("beekeeperSignature") || null;
  const operatorSig = s.operatorSignatureBase64 || harvestDeclSetting("operatorSignature") || null;
  const declarationDate = formatDeclDate(s.toDate) || formatDeclDate(new Date().toISOString().slice(0,10));

  return {
    beekeeperName: harvestDeclSetting("beekeeperName"),
    beekeeperAddress: harvestDeclSetting("beekeeperAddress"),
    beekeeperListingId: harvestDeclSetting("beekeeperListingId"),
    beekeeperIdCode: harvestDeclSetting("beekeeperIdCode"),
    operatorName: harvestDeclSetting("operatorName"),
    operatorAddress: harvestDeclSetting("operatorAddress"),
    operatorRmpId: harvestDeclSetting("operatorRmpId"),
    rows: s.rows.map(r=>({productType:r.productType, boxType:r.boxType, numberOfBoxes:r.numberOfBoxes, identifiedAs:r.identifiedAs, apiaryCode:r.apiaryCode, placeOfGathering:r.placeOfGathering, harvestDate:r.harvestDate})),
    declAYes: s.declA==="Yes" ? "\u2714" : "", declANo: s.declA==="No" ? "\u2714" : "", declAExplanation: s.declAExplanation,
    declBYes: s.declB==="Yes" ? "\u2714" : "", declBNo: s.declB==="No" ? "\u2714" : "", declBExplanation: s.declBExplanation,
    declCYes: s.declC==="Yes" ? "\u2714" : "", declCNo: s.declC==="No" ? "\u2714" : "", declCExplanation: s.declCExplanation,
    declDYes: s.declD==="Yes" ? "\u2714" : "", declDNo: s.declD==="No" ? "\u2714" : "",
    declEYes: s.declE==="Yes" ? "\u2714" : "", declENo: s.declE==="No" ? "\u2714" : "",
    declarationDate,
    harvestDeclarationNumber: s.harvestDeclarationNumber,
    beekeeperSignatureBase64: beekeeperSig,
    operatorSignatureBase64: operatorSig,
  };
}

async function exportHarvestDeclarationDocx(){
  const s = harvestDeclState;
  if(!s.rows || s.rows.length===0){
    showToast("Load harvest records for a date range first.");
    return;
  }
  const payload = buildHarvestDeclarationPayload();
  const result = await window.electronAPI.exportHarvestDeclaration(payload);
  if(result.canceled) return;
  if(!result.ok){ showToast("Export failed \u2014 " + result.error); return; }
  showToast("Saved to " + result.filePath);
}

// Fills the real fillable MPI PDF form directly -- an alternative export
// path added because the .docx export was reported to error in practice.
// The PDF form only has 7 fixed row slots (a real paper-form constraint,
// not a bug), so anything beyond 7 harvest rows in the selected range
// won't all fit -- flagged to the user rather than silently dropped.
async function exportHarvestDeclarationPdf(){
  const s = harvestDeclState;
  if(!s.rows || s.rows.length===0){
    showToast("Load harvest records for a date range first.");
    return;
  }
  if(s.rows.length>7){
    showToast("This PDF form only has 7 row slots \u2014 only the first 7 harvest rows will appear. Consider a narrower date range, or use the Word export instead.");
  }
  const payload = buildHarvestDeclarationPayload();
  const result = await window.electronAPI.exportHarvestDeclarationPdf(payload);
  if(result.canceled) return;
  if(!result.ok){ showToast("Export failed \u2014 " + result.error); return; }
  showToast("Saved to " + result.filePath);
}

function renderHarvestDeclaration(){
  const container = document.getElementById("workspace-content");
  if(!container) return;
  const s = harvestDeclState;

  const settingsFieldsHtml = [
    ["beekeeperName","Beekeeper name"], ["beekeeperAddress","Beekeeping business address"],
    ["beekeeperListingId","Beekeeper listing ID (MPI/RMP)"], ["beekeeperIdCode","Beekeeper identification code (AFB Register)"],
    ["operatorName","Processing/extraction Operator name"], ["operatorAddress","Operator business address"],
    ["operatorRmpId","RMP ID or Food Act ID"],
  ].map(([key,label])=>
    '<div class="form-field"><label>'+label+'</label><input type="text" id="hd-'+key+'" value="'+escapeAttr(harvestDeclSetting(key))+'"></div>'
  ).join("");

  const beekeeperSigPreview = s.beekeeperSignatureBase64 || harvestDeclSetting("beekeeperSignature");
  const operatorSigPreview = s.operatorSignatureBase64 || harvestDeclSetting("operatorSignature");

  const rowsPreviewHtml = s.rows===null ? '' : (
    s.rows.length===0
      ? '<div class="empty-body">No Harvest records fall in that date range.</div>'
      : '<table class="blend-table"><thead><tr><th>Product</th><th>Box Type</th><th># Boxes</th><th>Identified as</th><th>Apiary Code</th><th>Place of Gathering</th><th>Date</th></tr></thead><tbody>'+
          s.rows.map(r=>'<tr><td>'+r.productType+'</td><td>'+r.boxType+'</td><td>'+r.numberOfBoxes+'</td><td>'+escapeAttr(r.identifiedAs)+'</td><td>'+r.apiaryCode+'</td><td>'+escapeAttr(r.placeOfGathering)+'</td><td>'+fmtDate(r.harvestDate)+'</td></tr>').join("")+
        '</tbody></table>'
  );

  // fieldType: null (no explanation field -- d, e), "dropdown" (a, from
  // the real Tutin Standard options), or "text" (b, c -- freeform "which
  // product/date/code" details). Per explicit confirmation (a real
  // exported declaration where all 5 answers were "Yes" still had an
  // explanation filled in under a/b/c), this is always available, not
  // conditionally hidden behind selecting "No" -- the real form doesn't
  // actually require "No" for these to be worth noting something down.
  const declRow = (key, label, fieldType)=>
    '<div class="blend-batch-card" style="margin-bottom:10px;padding:12px 14px;">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">' +
        '<span style="font-size:12.5px;">'+label+'</span>' +
        '<select onchange="onHarvestDeclToggle(\''+key+'\',this.value)" style="flex-shrink:0;">' +
          '<option value="Yes" '+(s[key]==="Yes"?"selected":"")+'>Yes</option>' +
          '<option value="No" '+(s[key]==="No"?"selected":"")+'>No</option>' +
        '</select>' +
      '</div>' +
      (fieldType==="dropdown" ?
        '<div class="form-field" style="margin-top:8px;"><label>Which option(s) in the Food (Tutin in Honey) Standard 2016 has/have been met</label>' +
          '<select onchange="onHarvestDeclField(\''+key+'Explanation\',this.value)">' +
            '<option value="" '+(!s[key+"Explanation"]?"selected":"")+'>\u2014 Select an option \u2014</option>' +
            TUTIN_STANDARD_OPTIONS.map(opt=>'<option value="'+escapeAttr(opt)+'" '+(s[key+"Explanation"]===opt?"selected":"")+'>'+escapeAttr(opt)+'</option>').join('') +
          '</select>' +
        '</div>' :
       fieldType==="text" ?
        '<div class="form-field" style="margin-top:8px;"><label>Details (e.g. product name, date, and code), if relevant</label>' +
          '<input type="text" value="'+escapeAttr(s[key+"Explanation"])+'" oninput="onHarvestDeclField(\''+key+'Explanation\',this.value)"></div>' :
       '') +
    '</div>';

  container.innerHTML =
    '<div class="blend-content">' +
      '<div class="blend-section">' +
        '<div class="blend-section-head"><h3>Beekeeper / Operator settings</h3><span class="blend-hint">Saved once, reused on every declaration.</span></div>' +
        '<div class="form-grid">' + settingsFieldsHtml + '</div>' +
        '<div style="margin-top:10px;display:flex;gap:16px;align-items:center;flex-wrap:wrap;">' +
          '<button class="tb-btn primary" onclick="saveHarvestDeclBusinessSettings()">Save settings</button>' +
          '<label class="tb-btn" style="cursor:pointer;">Upload beekeeper signature<input type="file" accept="image/*" style="display:none" onchange="onHarvestDeclSignatureFile(\'beekeeper\',event)"></label>' +
          (beekeeperSigPreview ? '<img src="'+beekeeperSigPreview+'" style="height:28px;border:1px solid var(--border);border-radius:4px;">' : '<span class="blend-hint">No beekeeper signature yet</span>') +
          '<label class="tb-btn" style="cursor:pointer;">Upload operator signature<input type="file" accept="image/*" style="display:none" onchange="onHarvestDeclSignatureFile(\'operator\',event)"></label>' +
          (operatorSigPreview ? '<img src="'+operatorSigPreview+'" style="height:28px;border:1px solid var(--border);border-radius:4px;">' : '<span class="blend-hint">No operator signature yet</span>') +
          '<button class="tb-btn" onclick="saveHarvestDeclSignatures()">Save signatures</button>' +
        '</div>' +
      '</div>' +

      '<div class="blend-section">' +
        '<div class="blend-section-head"><h3>Harvest records for this declaration</h3></div>' +
        '<div class="form-grid">' +
          '<div class="form-field"><label>From date</label><input type="date" value="'+s.fromDate+'" oninput="onHarvestDeclDateField(\'fromDate\',this.value)"></div>' +
          '<div class="form-field"><label>To date</label><input type="date" value="'+s.toDate+'" oninput="onHarvestDeclDateField(\'toDate\',this.value)"></div>' +
        '</div>' +
        '<div style="margin-top:10px;"><button class="tb-btn primary" onclick="loadHarvestDeclRows()">Load harvest records</button></div>' +
        '<div style="margin-top:12px;">'+rowsPreviewHtml+'</div>' +
      '</div>' +

      '<div class="blend-section">' +
        '<div class="blend-section-head"><h3>Declarations</h3></div>' +
        declRow("declA", "a) Does this honey need to be tested for tutin prior to sale or export?", "dropdown") +
        declRow("declB", "b) Only agricultural compounds permitted for use in beehives/equipment have been used.", "text") +
        declRow("declC", "c) Bee products and equipment stored/transported to minimise contamination.", "text") +
        declRow("declD", "d) All apiaries operated in compliance with the American Foulbrood Pest Management Plan.") +
        declRow("declE", "e) Any feeding of bees during harvest complies with the Animal Products Notice.") +
      '</div>' +

      '<div class="blend-section">' +
        '<div class="form-field" style="max-width:280px;"><label>Harvest declaration number (optional, assigned by the Operator)</label><input type="text" value="'+escapeAttr(s.harvestDeclarationNumber)+'" oninput="onHarvestDeclField(\'harvestDeclarationNumber\',this.value)"></div>' +
        '<div style="margin-top:14px;display:flex;gap:10px;"><button class="tb-btn primary" onclick="exportHarvestDeclarationDocx()">Export as Word Document</button><button class="tb-btn primary" onclick="exportHarvestDeclarationPdf()">Export as PDF</button></div>' +
      '</div>' +
    '</div>';
}
