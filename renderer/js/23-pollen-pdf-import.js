"use strict";

/* ============================= POLLEN PDF IMPORT ============================= */

// Same overall shape as the Tutin PDF import above (parse -> review/pick ->
// confirm), but simpler in one respect: unlike a Tutin composite, each
// parsed block in a real Pollen report already corresponds to exactly one
// tank -- there's no "one lab result covers several tanks" case to
// unpack. What Pollen reports DO vary on is which named floral types get
// listed at all (some reports only show the top 5 -- see
// POLLEN_TYPE_LABELS' individual match, which just leaves an unlisted
// type's field blank rather than assuming 0).

const POLLEN_TYPE_LABELS = [
  ["Rubus type (Rosaceae)", "rubus"],
  ["Clover type (Trifolium)", "clover"],
  ["Kamahi (Weinmannia racemosa)", "kamahi"],
  ["Trefoil (Lotus)", "trefoil"],
  ["Rata/Pohutukawa type (Metrosideros)", "rataPohutukawa"],
  ["Hinau (Elaeocarpus dentatus)", "hinau"],
  ["Five Finger (Pseudopanax arboreus)", "fiveFinger"],
  ["Heath type (Ericaeae)", "heath"],
  ["Willow (Salix)", "willow"],
  ["Cabbage, crops etc (Brassica spp.)", "cabbageCrops"],
  ["Carrot/Fennel family (Apiaceae)", "carrotFennel"],
  ["Daisy/Thistle type (Asteraceae)", "daisyThistle"],
  ["Dandelion type (Taraxacum)", "dandelion"],
  ["Flax (Phormium)", "flax"],
  ["Gorse (Ulex)", "gorse"],
  ["Karaka (Corynocarpus laevigatus)", "karaka"],
  ["Manuka/Kanuka type", "manukaKanuka"],
  ["Matagouri (Discaria toumatou)", "matagouri"],
  ["Mint, thyme, lavender etc. (Lamiaceae)", "mintThymeLavender"],
  ["Pigeonwood type (Hedycarya arborea)", "pigeonwood"],
  ["Rewarewa (Knightia excelsa)", "rewarewa"],
  ["Southern Beech type (Nothofagus)", "southernBeech"],
  ["Tawari (Ixerba brexiodes)", "tawari"],
  ["Tawheowheo (Quintinia)", "tawheowheo"],
  ["Vipers bugloss (Echium)", "vipersBugloss"],
  ["Wattle (Acacia)", "wattle"],
];
function escapeRegexLiteral(s){ return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
const POLLEN_TYPE_ENTRIES = POLLEN_TYPE_LABELS.map(([label,key])=>[key, new RegExp('^'+escapeRegexLiteral(label)+'\\s+([\\d.,]+)$')]);

// ---------------- ApiServe Limited report format ----------------
// A completely different layout from Analytica/ALS: one shared table of
// several samples (Lab Ref + Sample Ref columns), each sample's pollen
// breakdown given as 2-letter CODE + number pairs (e.g. "M 18 C 17 K 14")
// against a fixed legend printed at the bottom of every report, rather
// than one block per sample with full spelled-out labels. Detected
// separately from parsePollenPdfText/POLLEN_TYPE_ENTRIES above (tried
// first; this is the fallback for when that finds nothing), since trying
// to force both formats through one shared regex set would be fragile
// for both.
//
// Mapping built directly from ApiServe's own legend (a fixed key printed
// on every report, confirmed identical across real reports), matched
// against this app's actual field names. Prefers a MODERN
// POLLEN_TYPE_LABELS field when one exists, even where a same-named
// LEGACY field also exists (e.g. "L=Lotus" -> modern trefoil, i.e.
// "Trefoil (Lotus)" -- not the older standalone legacy "lotus" field --
// since legacy fields are "historical data only" by design, see
// 02-data-model.md). Falls back to a legacy field only where there's
// genuinely no modern equivalent (PennyRoyal, Melicytus, Pittosporum,
// Ranunculus). Codes with no matching field anywhere in the app at all
// (Broadleaf, Broom, Cheeseman, Caprosma, Eucalyptus, Fuschia,
// Goosefoot, Hebe, Hoheria, Kaka Beak, Kohia, Marbleleaf, Maire, Pukatea,
// Passion Vine, Rohutu, 7 finger, Soapberry, Wineberry) are simply
// skipped -- same "don't invent data for a field the app can't store"
// convention the top-5-only Analytica/ALS handling above already uses.
// "QU" is treated as an alias for "QN" (Quintinia) -- the report's own
// data table used "QU" while its printed legend key says "QN" for the
// same substance, a real inconsistency in ApiServe's own template.
const APISERVE_CODE_TO_KEY = {
  C: "clover", G: "gorse", K: "kamahi", L: "trefoil", M: "manukaKanuka", R: "rataPohutukawa",
  T: "mintThymeLavender", V: "vipersBugloss", W: "willow", AC: "wattle", AP: "carrotFennel",
  AS: "daisyThistle", BC: "cabbageCrops", BE: "southernBeech", DL: "dandelion",
  ER: "heath", HT: "heath", ML: "mahoeMelicytus", PG: "pigeonwood", PR: "pennyRoyal",
  PS: "fiveFinger", PT: "pittosporum", QN: "tawheowheo", QU: "tawheowheo", RB: "rubus",
  RN: "ranunculus", RR: "rewarewa", TW: "tawari", UI: "__unidentified__",
};

// A "Sample Ref" line, e.g. " 1108   HB 1706  " or the split-digit
// variant " 11 07   HB 1701  " (pdf.js occasionally splits a lab ref
// number's digits across a kerning gap) -- the reliable anchor is "HB"
// (or whatever tank prefix) followed by digits, with a lab-ref-looking
// number (possibly itself split by whitespace) somewhere before it on
// the same line. Tolerant of the tank number itself having a stray
// internal space too (e.g. "HB   1704").
const APISERVE_SAMPLE_REF_RE = /^[\d\s]{2,}\s+([A-Za-z]+)\s*(\d+)\s*$/;
// A pollen-data line: an even number of alternating CODE/number tokens,
// nothing else -- e.g. "M 18 C 17 K 14 L 10 RR 3 TW 3".
const APISERVE_CODE_TOKEN_RE = /^[A-Za-z]{1,3}$/;
const APISERVE_NUM_TOKEN_RE = /^[\d.]+$/;

function looksLikeApiServePollenDataLine(tokens){
  if(tokens.length < 2 || tokens.length % 2 !== 0) return false;
  for(let i=0; i<tokens.length; i+=2){
    if(!APISERVE_CODE_TOKEN_RE.test(tokens[i]) || !APISERVE_NUM_TOKEN_RE.test(tokens[i+1])) return false;
  }
  return true;
}

function parseApiServePollenPdfText(rawText){
  if(!/apiserve/i.test(rawText)) return [];
  const lines = rawText.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const results = [];
  let pendingTokens = null;
  for(const line of lines){
    const tokens = line.split(/\s+/);
    if(looksLikeApiServePollenDataLine(tokens)){
      pendingTokens = tokens;
      continue;
    }
    const m = line.match(APISERVE_SAMPLE_REF_RE);
    if(m && pendingTokens){
      const tankNumber = m[1].toUpperCase() + m[2];
      const block = {labId: null, tankNumber, pollenTypes: {}, unidentifiedPct: null, nonNectarPct: null, totalPollenCounted: null, pollenConcentration: null};
      for(let i=0; i<pendingTokens.length; i+=2){
        const key = APISERVE_CODE_TO_KEY[pendingTokens[i].toUpperCase()];
        if(!key) continue; // no matching field in the app -- skip, don't invent data
        const value = Number(pendingTokens[i+1]);
        if(key === "__unidentified__") block.unidentifiedPct = value;
        else block.pollenTypes[key] = value;
      }
      results.push(block);
      pendingTokens = null;
    }
  }
  return results;
}

// ApiServe prints "Date: 16 June 2017" (day + month name + year), unlike
// Analytica/ALS's "Date Completed: DD/MM/YYYY" numeric format -- see
// parseTutinReportDate above, kept separate rather than merged since the
// two formats don't overlap at all.
const APISERVE_MONTHS = {january:"01",february:"02",march:"03",april:"04",may:"05",june:"06",july:"07",august:"08",september:"09",october:"10",november:"11",december:"12"};
function parseApiServeReportDate(rawText){
  const m = rawText.match(/Date:\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})/i);
  if(!m) return null;
  const mo = APISERVE_MONTHS[m[2].toLowerCase()];
  if(!mo) return null;
  return m[3] + "-" + mo + "-" + m[1].padStart(2,"0");
}

function triggerPollenPdfImport(){ document.getElementById("pollen-pdf-input").click(); }

async function handlePollenPdfFile(evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  if(!file) return;
  if(typeof pdfjsLib === "undefined"){
    showToast("PDF reading isn't available in this build.");
    return;
  }
  try{
    const buf = await file.arrayBuffer();
    const doc = await pdfjsLib.getDocument({data: new Uint8Array(buf.slice(0))}).promise;
    let fullText = "";
    for(let i=1; i<=doc.numPages; i++){
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      fullText += groupTextItemsIntoLines(content.items).join("\n") + "\n";
    }
    let blocks = parsePollenPdfText(fullText);
    if(blocks.length===0) blocks = parseApiServePollenPdfText(fullText);
    if(blocks.length===0){
      showToast("Couldn't find any Pollen results in that PDF \u2014 check it's a Certificate of Analysis.");
      return;
    }
    const reportDate = parseTutinReportDate(fullText) || parseApiServeReportDate(fullText); // same "Date Completed:" pattern, both lab formats
    const pdfBase64 = arrayBufferToBase64(buf);
    openPollenImportReview(blocks, {pdfBase64, fileName: file.name, reportDate});
  } catch(err){
    showToast("Couldn't read that PDF \u2014 " + err.message);
  }
}

// Parses one or more sample blocks out of a Pollen Certificate of
// Analysis. A block starts wherever a lab sample ID line (e.g.
// "23-30202-1") is immediately followed by the tank number on its own
// line, and runs until the next block starts or the text ends. Named
// pollen types are matched against POLLEN_TYPE_ENTRIES by exact-line
// match (not startsWith, since some labels are prefixes of longer
// surrounding text); an unlisted type on a "top 5 only" report is simply
// left out of that block's pollenTypes rather than assumed to be 0.
function parsePollenPdfText(rawText){
  const lines = rawText.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const results = [];
  let current = null;
  const labIdRe = /^\d+-\d+-\d+$/;
  const tankRe = /^[A-Za-z0-9-]+$/;
  for(let i=0; i<lines.length; i++){
    const line = lines[i];
    if(labIdRe.test(line) && i+1<lines.length && tankRe.test(lines[i+1])){
      if(current) results.push(current);
      current = {labId: line, tankNumber: lines[i+1], pollenTypes: {}, unidentifiedPct:null, nonNectarPct:null, totalPollenCounted:null, pollenConcentration:null};
      i++;
      continue;
    }
    if(!current) continue;
    let m;
    if((m = line.match(/^Unidentified\s+([\d.,]+)$/i))){ current.unidentifiedPct = Number(m[1].replace(/,/g,'')); continue; }
    if((m = line.match(/^Non-nectar Plant Pollen\*?\s+([\d.,]+)$/i))){ current.nonNectarPct = Number(m[1].replace(/,/g,'')); continue; }
    if((m = line.match(/^Total Pollen Counted.*?\s+([\d.,]+)$/i))){ current.totalPollenCounted = Number(m[1].replace(/,/g,'')); continue; }
    if((m = line.match(/^Pollen Concentration.*?\s+([\d.,]+)$/i))){ current.pollenConcentration = Number(m[1].replace(/,/g,'')); continue; }
    for(const [key, re] of POLLEN_TYPE_ENTRIES){
      const mm = line.match(re);
      if(mm){ current.pollenTypes[key] = Number(mm[1].replace(/,/g,'')); break; }
    }
  }
  if(current) results.push(current);
  return results;
}

let pollenImportState = null; // {blocks, picks, pdfBase64, fileName, reportDate} while the review modal is open

function openPollenImportReview(blocks, pdfInfo){
  // Same tank-level change as Tutin's openTutinImportReview: each pick
  // applies to every drum on that tank, not one specific drum -- see the
  // comment there for the reasoning.
  const allTanks = allDistinctTankNumbers();
  const picks = blocks.map((block, blockIndex)=>{
    const matched = allTanks.find(t=>sameText(t, block.tankNumber));
    return {
      blockIndex, pdfTankNumber: block.tankNumber,
      tankNumber: matched || null,
    };
  });
  pollenImportState = {blocks, picks, pdfBase64: pdfInfo && pdfInfo.pdfBase64, fileName: pdfInfo && pdfInfo.fileName, reportDate: pdfInfo && pdfInfo.reportDate};
  renderPollenImportModal();
}

function closePollenImportReview(){ pollenImportState = null; renderPollenImportModal(); }

function onPollenImportPickChange(pickIndex, tankNumber){
  pollenImportState.picks[pickIndex].tankNumber = tankNumber || null;
  renderPollenImportModal();
}

function confirmPollenImport(){
  const s = pollenImportState;
  let imported = 0, replaced = 0, skippedTanks = 0;

  const willImportAny = s.picks.some(p=>p.tankNumber && drumsForTank(p.tankNumber).length>0);
  let attachmentId = null;
  if(willImportAny && s.pdfBase64){
    attachmentId = uuid();
    db.labPdfAttachments.push({id: attachmentId, fileName: s.fileName||"Pollen report.pdf", pdfBase64: s.pdfBase64, reportDate: s.reportDate||""});
  }

  s.picks.forEach(pick=>{
    if(!pick.tankNumber){ skippedTanks++; return; }
    const drums = drumsForTank(pick.tankNumber);
    if(drums.length===0){ skippedTanks++; return; }
    const block = s.blocks[pick.blockIndex];
    drums.forEach(drum=>{
      // Same "only auto-replace when unambiguous" caution as Tutin.
      const existing = pollenTestsForDrum(drum.id);
      const replaceId = existing.length===1 ? existing[0].id : null;
      const row = {
        id: replaceId, palletId: drum.palletId, drumId: drum.id, tankNumber: drum.tankNumber,
        testDate: s.reportDate || new Date().toISOString().slice(0,10),
        pdfAttachmentId: attachmentId,
        notes: replaceId ? "Imported from PDF (replaces earlier test)" : "Imported from PDF",
      };
      // Only fields the report actually listed get written -- a "top 5
      // only" report leaves the rest at whatever they were before (0 on a
      // new row, unchanged on a replace), rather than zeroing out types the
      // report never claimed to have measured. Writes every key actually
      // present in block.pollenTypes, not just the modern
      // POLLEN_TYPE_LABELS subset -- the ApiServe parser (see below) can
      // legitimately produce legacy-only field keys (pennyRoyal,
      // mahoeMelicytus, pittosporum, ranunculus) that have no modern
      // equivalent at all.
      Object.keys(block.pollenTypes).forEach(key=>{
        if(block.pollenTypes[key] != null) row[key] = block.pollenTypes[key];
      });
      // Kanuka Pollen % (the standalone "historical" field) is auto-filled
      // from the modern combined Manuka/Kanuka result when the report has
      // one -- real Pollen reports never list a separate standalone
      // "Kanuka" line to conflict with (see POLLEN_TYPE_LABELS above), so
      // this always uses the parsed Manuka/Kanuka value outright, REPLACING
      // any existing standalone Kanuka value on this drum's test rather
      // than adding to it or leaving Kanuka % blank. Per Jim's request,
      // 2026-08-01. Rata/Pohutukawa needs no separate handling here -- it
      // already maps directly to rataPohutukawa via the loop above.
      if(block.pollenTypes.manukaKanuka != null) row.kanuka = block.pollenTypes.manukaKanuka;
      if(block.unidentifiedPct != null) row.unidentifiedPct = block.unidentifiedPct;
      if(block.nonNectarPct != null) row.nonNectarPct = block.nonNectarPct;
      if(block.totalPollenCounted != null) row.totalPollenCounted = block.totalPollenCounted;
      if(block.pollenConcentration != null) row.pollenConcentration = block.pollenConcentration;
      MODULES.pollen.save(row);
      if(replaceId) replaced++; else imported++;
    });
  });
  pollenImportState = null;
  renderPollenImportModal();
  const parts = [];
  if(imported) parts.push(imported+" new");
  if(replaced) parts.push(replaced+" replaced");
  if(skippedTanks) parts.push(skippedTanks+" tank"+(skippedTanks===1?"":"s")+" skipped");
  showToast("Pollen import: "+parts.join(", ")+".");
  renderWorkspace();
  renderApp();
}

function renderPollenImportModal(){
  const root = document.getElementById("pollen-import-modal-root") || (()=>{ const el=document.createElement("div"); el.id="pollen-import-modal-root"; document.body.appendChild(el); return el; })();
  if(!pollenImportState){ root.innerHTML=""; return; }
  const s = pollenImportState;
  const tankOptions = (current)=>
    '<option value="">\u2014 Skip this one \u2014</option>' +
    allDistinctTankNumbers().map(t=>'<option value="'+escapeAttr(t)+'" '+(t===current?"selected":"")+'>'+escapeAttr(t)+'</option>').join("");
  root.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closePollenImportReview()">' +
      '<div class="modal-card" style="max-width:680px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Review Pollen import</h3>' +
          '<button class="modal-close" onclick="closePollenImportReview()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<p style="font-size:12.5px;color:var(--text-2);margin:0 0 12px;">Found '+s.picks.length+' sample'+(s.picks.length===1?"":"s")+' in <strong>'+escapeAttr(s.fileName||"")+'</strong>. Each sample is applied to every drum on its tank automatically. Pick the right tank if it wasn\u2019t matched, or skip it. Nothing is saved until you confirm.</p>' +
          '<table class="grid" style="width:100%">' +
            '<thead><tr><th>Tank (from PDF)</th><th>Apply to tank</th><th>Drums affected</th></tr></thead>' +
            '<tbody>' +
              s.picks.map((p,i)=>
                '<tr><td class="readonly"><span class="cell-pad">'+escapeAttr(p.pdfTankNumber)+'</span></td>' +
                '<td><select onchange="onPollenImportPickChange('+i+',this.value)">'+tankOptions(p.tankNumber)+'</select></td>' +
                '<td>'+drumsAffectedSummaryHtml(p.tankNumber, pollenTestsForDrum)+'</td></tr>'
              ).join("") +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="modal-footer">' +
          '<button class="tb-btn" onclick="closePollenImportReview()">Cancel</button>' +
          '<button class="tb-btn primary" onclick="confirmPollenImport()">Import selected</button>' +
        '</div>' +
      '</div>' +
    '</div>';
}
