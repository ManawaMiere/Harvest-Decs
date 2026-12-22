"use strict";

/* ============================= TUTIN PDF PREVIEW ============================= */



let tutinPdfPreviewState = null; // {attachmentId, fileName} while the preview modal is open

function openTutinPdfPreview(attachmentId){
  const att = db.labPdfAttachments.find(a=>a.id===attachmentId);
  if(!att){ showToast("That PDF attachment could not be found."); return; }
  tutinPdfPreviewState = {attachmentId, fileName: att.fileName};
  renderTutinPdfPreviewModal();
  renderTutinPdfPages(att);
}

function closeTutinPdfPreview(){ tutinPdfPreviewState = null; renderTutinPdfPreviewModal(); }

function printTutinPdfPreview(){ window.print(); }
function downloadTutinPdfPreview(){
  if(!tutinPdfPreviewState) return;
  downloadLabPdfAttachmentById(tutinPdfPreviewState.attachmentId);
}

function base64ToUint8Array(base64){
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for(let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Saves a stored lab report PDF to disk as an actual file -- same
// Blob + temporary <a download> pattern as downloadCsv() elsewhere in the
// app, just with a PDF mime type. Used by the row-level Download button,
// the PDF preview modal's Download button, and (once 3in1 tests carry a
// pdfAttachmentId too, via the new "Attach lab report PDF" form field)
// works for Tutin, 3in1, and Pollen alike -- it's keyed purely off
// db.labPdfAttachments, not the active tab.
function downloadLabPdfAttachment(att){
  try{
    const bytes = base64ToUint8Array(att.pdfBase64);
    const blob = new Blob([bytes], {type:"application/pdf"});
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = att.fileName || "lab-report.pdf";
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch(err){
    showToast("Couldn't download that PDF \u2014 " + err.message);
  }
}
function downloadLabPdfAttachmentById(attachmentId){
  const att = db.labPdfAttachments.find(a=>a.id===attachmentId);
  if(!att){ showToast("That PDF attachment could not be found."); return; }
  downloadLabPdfAttachment(att);
}

function setTutinPdfStatus(text){
  const el = document.getElementById("tutin-pdf-status");
  if(el) el.textContent = text || "";
}

// Renders every page to its own <canvas>, appended directly into
// #tutin-pdf-pages. Deliberately does NOT go back through
// renderTutinPdfPreviewModal() once rendering starts -- that function
// replaces the modal's innerHTML wholesale, and a <canvas> element's
// drawn pixels are not part of its HTML serialization, so doing that
// after pages are drawn would silently wipe every rendered page back to
// blank. Status text updates (loading / error) go through the small
// #tutin-pdf-status node directly instead.
async function renderTutinPdfPages(att){
  const container = document.getElementById("tutin-pdf-pages");
  if(!container) return;
  if(typeof pdfjsLib === "undefined"){
    setTutinPdfStatus("PDF preview isn't available in this build.");
    return;
  }
  setTutinPdfStatus("Loading PDF\u2026");
  try{
    const data = base64ToUint8Array(att.pdfBase64);
    const doc = await pdfjsLib.getDocument({data}).promise;
    container.innerHTML = "";
    for(let i=1; i<=doc.numPages; i++){
      const page = await doc.getPage(i);
      const viewport = page.getViewport({scale: 1.4});
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.className = "tutin-pdf-page";
      container.appendChild(canvas);
      await page.render({canvasContext: canvas.getContext("2d"), viewport}).promise;
    }
    setTutinPdfStatus("");
  } catch(err){
    setTutinPdfStatus("Couldn't render that PDF \u2014 " + err.message);
  }
}

function renderTutinPdfPreviewModal(){
  let el = document.getElementById("tutin-pdf-preview-root");
  if(!tutinPdfPreviewState){ if(el) el.remove(); return; }
  if(el) return; // shell already built -- renderTutinPdfPages fills it in directly from here on
  el = document.createElement("div"); el.id = "tutin-pdf-preview-root"; document.body.appendChild(el);
  const s = tutinPdfPreviewState;
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeTutinPdfPreview()">' +
      '<div class="modal-card pdf-preview-card" role="dialog" aria-modal="true">' +
        '<div class="modal-header no-print"><h3>'+escapeAttr(s.fileName||"Lab report")+'</h3>' +
          '<div style="display:flex;gap:8px;align-items:center;">' +
            '<button class="tb-btn" onclick="downloadTutinPdfPreview()">'+ICONS.download+'Download</button>' +
            '<button class="tb-btn primary" onclick="printTutinPdfPreview()">'+ICONS.print+'Print</button>' +
            '<button class="modal-close" onclick="closeTutinPdfPreview()">'+ICONS.close+'</button>' +
          '</div>' +
        '</div>' +
        '<div class="modal-body pdf-preview-body">' +
          '<div id="tutin-pdf-status" class="pdf-preview-status no-print"></div>' +
          '<div id="tutin-pdf-pages" class="tutin-pdf-pages"></div>' +
        '</div>' +
      '</div>' +
    '</div>';
}



// Read-only preview of a 3in1 row's captured forecast_table_json -- the
// lab's own Maximum MG(O) + Forecast Over Time tables, imported by
// 24-three-in-one-pdf-import.js's parseAlsForecastSection() (ALS
// NZ/Analytica "Forecast..." reports, added 2026-12-15) or
// parseHillLabsForecastSection() (Hill Labs' own Certificate of Analysis
// forecast section, added 2026-12-15). Pure reference display: this never
// feeds the app's own Current/Forecast calculations (those stay on
// 08-forecast-models.js / 04-blend-honey.js throughout). Looked up fresh
// from db.threeInOneTests by row id (same convention as
// openTutinPdfPreview(attachmentId)) rather than passed as a parsed blob
// through onclick, so it always reflects the saved row.
let labForecastPreviewState = null; // {labName, modelVersion, maxMg, overTime} while the modal is open

function openLabForecastPreview(rowId){
  const t = db.threeInOneTests.find(t=>t.id===rowId);
  if(!t || !t.forecastTableJson){ showToast("No lab forecast table saved for this row."); return; }
  let parsed = null;
  try { parsed = JSON.parse(t.forecastTableJson); } catch(e){ /* fall through to the error toast below */ }
  if(!parsed){ showToast("That lab forecast table couldn't be read."); return; }
  labForecastPreviewState = parsed;
  renderLabForecastPreviewModal();
}
function closeLabForecastPreview(){ labForecastPreviewState = null; renderLabForecastPreviewModal(); }

// Temperatures and forecast-horizon months are NOT fixed across labs --
// ALS NZ/Analytica reports 20/23/27°C at 4/8/12 months, while Hill Labs'
// own forecast report (added 2026-12-15, see parseHillLabsForecastSection
// in 24-three-in-one-pdf-import.js) reports 20/27/34°C at 4/8/12/18/24
// months instead. Both tables below read their temperature/month lists
// straight from the stored data's own keys rather than assuming either
// lab's shape, so this same rendering code works for both.
const LAB_FORECAST_ROW_LABELS = {dha:"DHA (mg/kg)", mgo:"MGO (mg/kg)", dhaMgoRatio:"DHA:MG Ratio", npa:"NPA", hmf:"HMF (mg/kg)"};

function numericKeysSorted(obj){
  return Object.keys(obj||{}).map(Number).sort((a,b)=>a-b);
}

function renderLabForecastMaxMgTable(maxMg){
  if(!maxMg) return '<p style="font-size:12.5px;color:var(--text-3);">No Maximum MG table in this report.</p>';
  const temps = numericKeysSorted(maxMg);
  const rowKeys = ["weeksToReach","dha","mgo","dhaMgoRatio","npa","hmf"];
  const rowLabels = Object.assign({weeksToReach:"Weeks to reach"}, LAB_FORECAST_ROW_LABELS);
  return '<table style="width:100%;font-size:12.5px;border-collapse:collapse;margin-bottom:16px;">' +
    '<thead><tr><th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border);"></th>' +
      temps.map(tc=>'<th style="text-align:right;padding:6px 8px;border-bottom:1px solid var(--border);">'+tc+'°C</th>').join('') +
    '</tr></thead><tbody>' +
    rowKeys.map(key=>
      '<tr><td style="padding:6px 8px;border-bottom:1px solid var(--border);">'+rowLabels[key]+'</td>' +
        temps.map(tc=>{
          const v = maxMg[tc] ? maxMg[tc][key] : null;
          return '<td style="text-align:right;padding:6px 8px;border-bottom:1px solid var(--border);">'+(v==null?"—":v)+'</td>';
        }).join('') +
      '</tr>'
    ).join('') +
    '</tbody></table>';
}

function renderLabForecastOverTimeTable(overTime){
  if(!overTime) return '<p style="font-size:12.5px;color:var(--text-3);">No Forecast Over Time table in this report.</p>';
  const temps = numericKeysSorted(overTime);
  const months = temps.length ? numericKeysSorted(overTime[temps[0]]) : [];
  const rowKeys = ["dha","mgo","dhaMgoRatio","npa","hmf"];
  return '<div style="overflow-x:auto;"><table style="width:100%;font-size:12.5px;border-collapse:collapse;">' +
    '<thead><tr><th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border);"></th>' +
      temps.map(tc=>'<th colspan="'+months.length+'" style="text-align:center;padding:6px 8px;border-bottom:1px solid var(--border);">'+tc+'°C</th>').join('') +
    '</tr><tr><th style="padding:0 8px 6px;border-bottom:1px solid var(--border);"></th>' +
      temps.map(()=>months.map(m=>'<th style="text-align:right;padding:0 8px 6px;border-bottom:1px solid var(--border);font-weight:400;color:var(--text-3);">'+m+'mo</th>').join('')).join('') +
    '</tr></thead><tbody>' +
    rowKeys.map(key=>
      '<tr><td style="padding:6px 8px;border-bottom:1px solid var(--border);">'+LAB_FORECAST_ROW_LABELS[key]+'</td>' +
        temps.map(tc=>months.map(m=>{
          const v = (overTime[tc] && overTime[tc][m]) ? overTime[tc][m][key] : null;
          return '<td style="text-align:right;padding:6px 8px;border-bottom:1px solid var(--border);">'+(v==null?"—":v)+'</td>';
        }).join('')).join('') +
      '</tr>'
    ).join('') +
    '</tbody></table></div>';
}

function renderLabForecastPreviewModal(){
  let el = document.getElementById("lab-forecast-preview-root");
  if(!labForecastPreviewState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "lab-forecast-preview-root"; document.body.appendChild(el); }
  const s = labForecastPreviewState;
  const subtitle = [s.lab, s.modelVersion ? "Model "+s.modelVersion : null].filter(Boolean).join(" · ");
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeLabForecastPreview()">' +
      '<div class="modal-card" style="max-width:760px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><div><h3>Lab forecast table</h3>' +
          (subtitle ? '<div class="modal-sub">'+escapeAttr(subtitle)+'</div>' : '') +
          '</div><button class="modal-close" onclick="closeLabForecastPreview()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body" style="max-height:60vh;overflow-y:auto;padding:0 20px 16px;">' +
          '<p style="font-size:12px;color:var(--text-3);margin:12px 0;">Exactly as reported by the lab -- this is a reference copy only, and doesn’t feed this app’s own Current/Forecast figures.</p>' +
          '<h4 style="font-size:12.5px;margin:0 0 8px;">Maximum MG</h4>' +
          renderLabForecastMaxMgTable(s.maxMg) +
          '<h4 style="font-size:12.5px;margin:0 0 8px;">Forecast Over Time</h4>' +
          renderLabForecastOverTimeTable(s.overTime) +
        '</div>' +
        '<div class="modal-footer"><div class="tb-spacer"></div><button class="tb-btn primary" onclick="closeLabForecastPreview()">Close</button></div>' +
      '</div>' +
    '</div>';
}

let importResultState = null; // {harvestCount, extractionCount, weightCount, errors:[{sheet,row,message}]}
let genericImportResultState = null; // {title, counts:[{label,count}], errors:[{row,message}]} -- shared by all newer bulk imports (Drums, Tutin, 3in1, Pollen, Other Test, Blend Batch/Jars)

function openGenericImportResults(title, counts, errors){
  genericImportResultState = {title, counts, errors};
  renderGenericImportResultsModal();
}
function closeGenericImportResults(){ genericImportResultState = null; renderGenericImportResultsModal(); }

function renderGenericImportResultsModal(){
  let el = document.getElementById("generic-import-results-root");
  if(!genericImportResultState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "generic-import-results-root"; document.body.appendChild(el); }
  const r = genericImportResultState;
  const summary = r.counts.map(c=>c.count+' '+c.label+(c.count===1?'':'s')).join(', ') +
    (r.errors.length ? (' \u2014 '+r.errors.length+' row'+(r.errors.length===1?"":"s")+' skipped') : '');
  const body = r.errors.length
    ? '<div class="modal-body" style="max-height:320px;overflow-y:auto;padding:0 20px 16px;">' +
        '<table style="width:100%;font-size:12.5px;border-collapse:collapse;">' +
          '<thead><tr><th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border);">Row</th><th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border);">Issue</th></tr></thead><tbody>' +
          r.errors.slice(0,200).map(e=>'<tr><td style="padding:6px 8px;border-bottom:1px solid var(--border);">'+e.row+'</td><td style="padding:6px 8px;border-bottom:1px solid var(--border);">'+escapeAttr(e.message)+'</td></tr>').join('') +
          (r.errors.length>200 ? '<tr><td colspan="2" style="padding:6px 8px;color:var(--text-3);">...and '+(r.errors.length-200)+' more</td></tr>' : '') +
        '</tbody></table>' +
      '</div>'
    : '<div class="modal-body"><p style="font-size:12.5px;color:var(--text-2);">No issues.</p></div>';
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeGenericImportResults()">' +
      '<div class="modal-card" style="max-width:600px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>'+escapeAttr(r.title)+'</h3><button class="modal-close" onclick="closeGenericImportResults()">'+ICONS.close+'</button></div>' +
        '<div style="padding:14px 20px 0;font-size:13px;">'+summary+'</div>' +
        body +
        '<div class="modal-footer"><button class="tb-btn primary" onclick="closeGenericImportResults()">Close</button></div>' +
      '</div>' +
    '</div>';
}

// Shared by every tab's import: finds an existing drum by Tank Number +
// Drum Number (the natural composite key the historical spreadsheets use
// throughout), so Tutin/3in1/Pollen/Other Test imports land on the
// correct drum a prior Drums import created, rather than creating
// orphaned or duplicate records. Comparison is case-insensitive and
// trims whitespace, since real spreadsheet data is inconsistent about
// both. Drum Number is optional in the lookup -- if a row only gives a
// Tank Number and exactly one drum on that tank exists, that's an
// unambiguous match; if more than one drum shares the tank, an exact
// Drum Number match is required.
function findDrumByTankAndNumber(tankNumber, drumNumber){
  const tn = String(tankNumber||"").trim().toLowerCase();
  if(!tn) return null;
  const candidates = db.drums.filter(d=>String(d.tankNumber||"").trim().toLowerCase()===tn);
  if(candidates.length===0) return null;
  if(candidates.length===1) return candidates[0];
  const dn = String(drumNumber||"").trim().toLowerCase();
  if(!dn) return null;
  return candidates.find(d=>String(d.drumNumber||"").trim().toLowerCase()===dn) || null;
}

// Strict version for duplicate detection specifically: requires an exact
// Tank Number + Drum Number match, no "only one candidate on this tank"
// fallback. findDrumByTankAndNumber's fallback is correct for OTHER
// tabs' imports (Tutin/3in1/Pollen/Other Test), where a source row might
// not give a Drum Number at all and "the only drum on this tank" is a
// reasonable guess -- but for the Drums import's own dedup check this is
// exactly the wrong behavior: once ONE drum exists on a tank, this
// fallback would report every OTHER drum on that same tank as "already
// exists" too, since it never actually checks whether the drum numbers
// match. (Found via the real Drum.xlsx import test -- only 1 of 700+
// real drums landed before this was caught, because almost every tank
// has more than one drum.)
function drumExistsExact(tankNumber, drumNumber){
  const tn = String(tankNumber||"").trim().toLowerCase();
  const dn = String(drumNumber||"").trim().toLowerCase();
  return db.drums.some(d=>
    String(d.tankNumber||"").trim().toLowerCase()===tn &&
    String(d.drumNumber||"").trim().toLowerCase()===dn
  );
}


function openImportResults(result){
  importResultState = result;
  renderImportResultsModal();
}

function closeImportResults(){
  importResultState = null;
  renderImportResultsModal();
}

function renderImportResultsModal(){
  let el = document.getElementById("import-results-root");
  if(!importResultState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "import-results-root"; document.body.appendChild(el); }
  const r = importResultState;
  const summary =
    r.harvestCount+' harvest line'+(r.harvestCount===1?"":"s")+', '+
    r.extractionCount+' extraction session'+(r.extractionCount===1?"":"s")+', '+
    r.weightCount+' weight sample'+(r.weightCount===1?"":"s")+' imported'+
    (r.errors.length ? (' \u2014 '+r.errors.length+' row'+(r.errors.length===1?"":"s")+' skipped') : '');

  const body = r.errors.length
    ? '<div class="modal-body" style="max-height:320px;overflow-y:auto;padding:0 20px 16px;">' +
        '<table style="width:100%;font-size:12.5px;border-collapse:collapse;">' +
          '<thead><tr>' +
            '<th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border);">Sheet</th>' +
            '<th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border);">Row</th>' +
            '<th style="text-align:left;padding:6px 8px;border-bottom:1px solid var(--border);">Issue</th>' +
          '</tr></thead><tbody>' +
          r.errors.map(e=>
            '<tr>' +
              '<td style="padding:6px 8px;border-bottom:1px solid var(--border);white-space:nowrap;">'+escapeAttr(e.sheet)+'</td>' +
              '<td style="padding:6px 8px;border-bottom:1px solid var(--border);">'+e.row+'</td>' +
              '<td style="padding:6px 8px;border-bottom:1px solid var(--border);color:var(--red)">'+escapeAttr(e.message)+'</td>' +
            '</tr>'
          ).join("") +
        '</tbody></table>' +
      '</div>'
    : '<div class="modal-body"><p style="padding:0 20px 16px;color:var(--green)">Every row imported successfully \u2014 nothing skipped.</p></div>';

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeImportResults()">' +
      '<div class="modal-card" style="max-width:640px" role="dialog" aria-modal="true">' +
        '<div class="modal-header">' +
          '<div><h3>Import results</h3><div class="modal-sub">'+summary+'</div></div>' +
          '<button class="modal-close" onclick="closeImportResults()">'+ICONS.close+'</button>' +
        '</div>' +
        body +
        '<div class="modal-footer"><div class="tb-spacer"></div><button class="tb-btn primary" onclick="closeImportResults()">Close</button></div>' +
      '</div>' +
    '</div>';
}
