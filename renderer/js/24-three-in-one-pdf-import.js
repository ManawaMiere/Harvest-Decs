"use strict";

/* ============================= 3IN1 PDF IMPORT ============================= */

// Three real report layouts have been seen for 3in1 (DHA/MGO/NPA/HMF)
// results, from Analytica/ALS. A fourth, structurally unrelated layout
// (Hill Laboratories' own "Certificate of Analysis") is handled entirely
// separately -- see parseHillLabsCertificateText below.
//
//  Format A -- "Forecast of DHA, MG, NPA and HMF in Honey": one "Initial
//  Test Results" row per sample, WITH its own Date Tested and DHA:MG Ratio
//  columns, e.g.:
//    "22-08862-1   HB2201   09/03/2022   408   54   7.6   3.8   7"
//  (labId, tank, date, dha, mgo, ratio, npa, hmf -- 8 tokens). The forecast
//  tables further down the same report (Maximum MG / Forecast Over Time)
//  are deliberately NOT extracted -- same "out of scope for this tab" call
//  already made for the 3in1 module itself (see its columns comment).
//
//  Format A2 -- same "Forecast..." report family, but WITHOUT the ratio
//  column (real report 20-06435, "Forecast of MG, NPA and HMF in Honey" --
//  note the title itself omits DHA too, even though DHA is still a data
//  column), e.g.:
//    "20-06435-8   HB2007   17/02/2020   457   68   4.4   9"
//  (labId, tank, date, dha, mgo, npa, hmf -- 7 tokens, date present but no
//  ratio). Previously unhandled -- neither the 10-token with-ratio pattern
//  nor the 6-token no-date-no-ratio pattern below matched a 7-token
//  with-date-no-ratio row, so this format silently imported nothing.
//
//  Format B -- "Certificate of Analysis" / "3in1 Honey Analysis": one or
//  more samples per report, WITHOUT a per-row date or ratio column, e.g.:
//    "17-14158-6   HB1718   117   25   2.4   4"
//  (labId, tank, dha, mgo, npa, hmf -- 6 tokens).
//
// Any format's numeric columns can be a "<" below-detection-limit
// reading instead of a plain number (e.g. "<40", real ALS Forecast report
// 26-14543) -- the leading "<" is captured optionally on every numeric
// column so those rows still match, and parse3in1PdfText below strips it
// before converting to a Number while recording which fields it applied
// to, so the distinction isn't silently lost (see belowLimitFields).
//
// All three regexes anchor on a Lab ID starting with a digit, which
// nothing in any of these reports' surrounding prose/forecast-table rows
// does (those all start with a word like "Storage"/"Maximum"/"DHA"/
// "Units"), so a single per-line scan trying the most specific (10-token)
// pattern first, then the 7-token one, then falling back to the loosest
// (6-token) one safely handles all three formats without needing to
// pre-detect which layout the PDF is.
const THREE_IN_ONE_ROW_WITH_RATIO_RE = /^([\d][\w-]*)\s+(\S+)\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(<?[\d.]+)\s+(<?[\d.]+)\s+(<?[\d.]+)\s+(<?[\d.]+)\s+(<?[\d.]+)\s*$/;
const THREE_IN_ONE_ROW_WITH_DATE_NO_RATIO_RE = /^([\d][\w-]*)\s+(\S+)\s+(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(<?[\d.]+)\s+(<?[\d.]+)\s+(<?[\d.]+)\s+(<?[\d.]+)\s*$/;
const THREE_IN_ONE_ROW_NO_RATIO_RE = /^([\d][\w-]*)\s+(\S+)\s+(<?[\d.]+)\s+(<?[\d.]+)\s+(<?[\d.]+)\s+(<?[\d.]+)\s*$/;

// Strips an optional leading "<" (below-detection-limit marker) from a
// captured numeric token, returning both the usable number and whether
// the "<" was present -- e.g. "<40" -> {value: 40, belowLimit: true}.
// Hill Laboratories' own "Certificate of Analysis" report -- structurally
// nothing like Formats A/A2/B above (each compound is its OWN row, not
// one row per drum), and a single table can list one sample or several
// side by side as columns. Two real sub-variants seen, handled uniformly
// below rather than as separate code paths, since both put every
// sample's values on the same physical line as their own unit, just with
// the compound's NAME sometimes landing on that same line and sometimes
// on an adjacent line instead (inconsistent even within one PDF -- see
// extractRowValues' own comment):
//
//  "Manuka Honey Analysis" (MGO, DHA, HMF, NPA order), e.g. one line:
//    "Methylglyoxal  mg/kg   59"
//  with "(MGO)" on the line below it -- name+unit+value all together for
//  MGO/NPA in this variant, but DHA/HMF's value+unit line comes BEFORE a
//  separate name line instead.
//
//  "Individual Tests" (NPA, Aerobic Count) + "3-in-1 Honey Analysis"
//  (DHA, HMF, MGO order), e.g.:
//    "Dihydroxyacetone (DHA)  mg/kg   20   14   21   95   26"
//  -- name+unit+values all on one line here for every compound, in most
//  blocks; NPA is the exception in some multi-sample blocks, where it
//  splits across lines the same way DHA/HMF do in the other variant.
//
// A single PDF can contain MULTIPLE separate sample blocks (e.g. one
// table for HB1901-HB1905, a second table further down for HB1906/
// BB1902T) -- each block is anchored on its own "Sample Name:" line, with
// the sample ID(s) themselves sitting on the line immediately BEFORE it
// (this report's layout puts the label below its own value row). A
// table's column count can also exceed the real sample count (a fixed-
// width template padded with "-" for unused slots, e.g. a 3-real-sample
// table with 5 rendered columns) -- values are read positionally
// starting right after the unit, for exactly as many columns as there
// are real sample IDs, so trailing padding columns are never mistaken
// for real data.
function parseHillLabsCertificateText(rawText){
  const lines = rawText.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const results = [];

  function parseHillLabsValueToken(tok){
    if(tok === "-") return null;
    const belowLimit = tok.charAt(0) === "<";
    const raw = (belowLimit ? tok.slice(1) : tok).replace(/,/g, "");
    const num = Number(raw);
    if(Number.isNaN(num)) return null;
    return {value: num, belowLimit};
  }

  // Finds the compound's unit token (searched from the END of the line,
  // since NPA's own unit is itself 3 words -- "% Phenol Equivalent" --
  // simplest to anchor on its last word, "Equivalent", the same way
  // MGO/DHA/HMF anchor on "mg/kg"), then reads exactly `sampleCount`
  // tokens immediately after it.
  function tryExtractFromLine(line, unitTokenRegex, sampleCount){
    const normalized = line.replace(/<\s+(\d)/g, "<$1"); // Hill Labs renders "<" and its number as separate text items -- "< 1.1", not "<1.1"
    const tokens = normalized.split(/\s+/);
    let unitIdx = -1;
    for(let i=tokens.length-1;i>=0;i--){ if(unitTokenRegex.test(tokens[i])){ unitIdx = i; break; } }
    if(unitIdx === -1) return null;
    const valueTokens = tokens.slice(unitIdx+1, unitIdx+1+sampleCount);
    if(valueTokens.length < sampleCount) return null;
    return valueTokens.map(parseHillLabsValueToken);
  }

  // Two passes per compound: (1) same-line name+values, tried first for
  // every compound so one with a genuine same-line row never falls
  // through to pass 2 unnecessarily; (2) name-only line with values on
  // an ADJACENT line, but only trusting that adjacent line if it doesn't
  // itself carry a DIFFERENT compound's own name -- guards against
  // stealing the neighboring compound's already-complete row (a real bug
  // hit during development: without this guard, HMF's search would grab
  // DHA's value whenever DHA's own name+value line happened to sit right
  // next to HMF's name-only line).
  function extractRowValues(blockLines, nameRegex, otherNameRegexes, unitTokenRegex, sampleCount){
    for(let li=0; li<blockLines.length; li++){
      if(!nameRegex.test(blockLines[li])) continue;
      const vals = tryExtractFromLine(blockLines[li], unitTokenRegex, sampleCount);
      if(vals) return vals;
    }
    for(let li=0; li<blockLines.length; li++){
      if(!nameRegex.test(blockLines[li])) continue;
      for(const adj of [blockLines[li-1], blockLines[li+1]]){
        if(!adj) continue;
        if(otherNameRegexes.some(r=>r.test(adj))) continue;
        const vals = tryExtractFromLine(adj, unitTokenRegex, sampleCount);
        if(vals) return vals;
      }
    }
    return null;
  }

  const sampleNameIdx = [];
  lines.forEach((l,i)=>{ if(/^Sample Name:?$/i.test(l)) sampleNameIdx.push(i); });
  if(sampleNameIdx.length === 0) return results; // not a Hill Labs report at all

  const MGO_NAME = /Methylglyoxal|\(MGO\)/i;
  const DHA_NAME = /Dihydroxyacetone|\(DHA\)/i;
  const HMF_NAME = /hydroxymethylfurfural|\(HMF\)/i;
  const NPA_NAME = /Non Peroxide Activity|\(NPA\)/i;
  const MG_UNIT = /^mg\/kg$/i, NPA_UNIT = /^Equivalent$/i;

  sampleNameIdx.forEach((idx, blockNum) => {
    const sampleIdsLine = lines[idx-1] || "";
    const sampleIds = sampleIdsLine.split(/\s+/).filter(Boolean);
    if(sampleIds.length === 0) return;

    const blockEnd = blockNum+1 < sampleNameIdx.length ? sampleNameIdx[blockNum+1]-1 : lines.length;
    const blockLines = lines.slice(idx, blockEnd);

    const mgoVals = extractRowValues(blockLines, MGO_NAME, [DHA_NAME,HMF_NAME,NPA_NAME], MG_UNIT, sampleIds.length);
    const dhaVals = extractRowValues(blockLines, DHA_NAME, [MGO_NAME,HMF_NAME,NPA_NAME], MG_UNIT, sampleIds.length);
    const hmfVals = extractRowValues(blockLines, HMF_NAME, [MGO_NAME,DHA_NAME,NPA_NAME], MG_UNIT, sampleIds.length);
    const npaVals = extractRowValues(blockLines, NPA_NAME, [MGO_NAME,DHA_NAME,HMF_NAME], NPA_UNIT, sampleIds.length);

    if(!mgoVals && !dhaVals && !hmfVals) return; // not a real 3in1 block (e.g. an Aerobic-Count-only block)

    sampleIds.forEach((tankNumber, i)=>{
      const mgo = mgoVals ? mgoVals[i] : null;
      const dha = dhaVals ? dhaVals[i] : null;
      const hmf = hmfVals ? hmfVals[i] : null;
      const npa = npaVals ? npaVals[i] : null;
      if(!mgo && !dha && !hmf) return; // this sample's column was "-" for everything relevant in this block
      results.push({
        labId: tankNumber, tankNumber, testDate: null,
        dha: dha?dha.value:null, mgo: mgo?mgo.value:null, dhaMgoRatio: null,
        npa: npa?npa.value:null, hmf: hmf?hmf.value:null,
        belowLimitFields: [
          dha&&dha.belowLimit&&"DHA", mgo&&mgo.belowLimit&&"MG",
          npa&&npa.belowLimit&&"NPA", hmf&&hmf.belowLimit&&"HMF",
        ].filter(Boolean),
      });
    });
  });

  return results;
}


function parseMaybeBelowLimit(token){
  const belowLimit = token.charAt(0) === "<";
  const value = Number(belowLimit ? token.slice(1) : token);
  return {value, belowLimit};
}

function parse3in1PdfText(rawText){
  const lines = rawText.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const results = [];
  lines.forEach(line=>{
    const withRatio = line.match(THREE_IN_ONE_ROW_WITH_RATIO_RE);
    if(withRatio){
      const [, labId, tankNumber, dd, mm, yyyy, dhaTok, mgoTok, ratioTok, npaTok, hmfTok] = withRatio;
      const dha = parseMaybeBelowLimit(dhaTok), mgo = parseMaybeBelowLimit(mgoTok),
            ratio = parseMaybeBelowLimit(ratioTok), npa = parseMaybeBelowLimit(npaTok), hmf = parseMaybeBelowLimit(hmfTok);
      results.push({
        labId, tankNumber,
        testDate: yyyy+"-"+mm.padStart(2,"0")+"-"+dd.padStart(2,"0"),
        dha: dha.value, mgo: mgo.value, dhaMgoRatio: ratio.value, npa: npa.value, hmf: hmf.value,
        belowLimitFields: [
          dha.belowLimit && "DHA", mgo.belowLimit && "MG", ratio.belowLimit && "Ratio",
          npa.belowLimit && "NPA", hmf.belowLimit && "HMF",
        ].filter(Boolean),
      });
      return;
    }
    const withDateNoRatio = line.match(THREE_IN_ONE_ROW_WITH_DATE_NO_RATIO_RE);
    if(withDateNoRatio){
      const [, labId, tankNumber, dd, mm, yyyy, dhaTok, mgoTok, npaTok, hmfTok] = withDateNoRatio;
      const dha = parseMaybeBelowLimit(dhaTok), mgo = parseMaybeBelowLimit(mgoTok),
            npa = parseMaybeBelowLimit(npaTok), hmf = parseMaybeBelowLimit(hmfTok);
      results.push({
        labId, tankNumber,
        testDate: yyyy+"-"+mm.padStart(2,"0")+"-"+dd.padStart(2,"0"),
        dha: dha.value, mgo: mgo.value, dhaMgoRatio: null, npa: npa.value, hmf: hmf.value,
        belowLimitFields: [dha.belowLimit && "DHA", mgo.belowLimit && "MG", npa.belowLimit && "NPA", hmf.belowLimit && "HMF"].filter(Boolean),
      });
      return;
    }
    const noRatio = line.match(THREE_IN_ONE_ROW_NO_RATIO_RE);
    if(noRatio){
      const [, labId, tankNumber, dhaTok, mgoTok, npaTok, hmfTok] = noRatio;
      const dha = parseMaybeBelowLimit(dhaTok), mgo = parseMaybeBelowLimit(mgoTok),
            npa = parseMaybeBelowLimit(npaTok), hmf = parseMaybeBelowLimit(hmfTok);
      results.push({
        labId, tankNumber, testDate: null,
        dha: dha.value, mgo: mgo.value, dhaMgoRatio: null, npa: npa.value, hmf: hmf.value,
        belowLimitFields: [dha.belowLimit && "DHA", mgo.belowLimit && "MG", npa.belowLimit && "NPA", hmf.belowLimit && "HMF"].filter(Boolean),
      });
    }
  });
  return results;
}


function triggerThreeInOnePdfImport(){ document.getElementById("threeinone-pdf-input").click(); }

async function handleThreeInOnePdfFile(evt){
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
    const rows0 = parse3in1PdfText(fullText);
    // Hill Laboratories' "Certificate of Analysis" is structurally
    // unrelated to Formats A/A2/B (see parseHillLabsCertificateText's own
    // comment) -- tried only when the primary parser finds nothing,
    // rather than merged into it, since detecting "is this even a Hill
    // Labs report" is already implicit in that function returning
    // nothing for anything else.
    const rows = rows0.length>0 ? rows0 : parseHillLabsCertificateText(fullText);
    if(rows.length===0){
      showToast("Couldn't find any 3in1 results in that PDF \u2014 check it's a Certificate of Analysis or Forecast report.");
      return;
    }
    // parseTutinReportDate is generic (just "Date Completed:" / "Report
    // Date" footer regexes, nothing Tutin-specific) -- reused as-is here
    // rather than duplicated, per the same convention already shared with
    // Pollen's report-date parsing.
    const reportDate = parseTutinReportDate(fullText);
    const pdfBase64 = arrayBufferToBase64(buf);
    openThreeInOneImportReview(rows, {pdfBase64, fileName: file.name, reportDate});
  } catch(err){
    showToast("Couldn't read that PDF \u2014 " + err.message);
  }
}

let threeInOneImportState = null; // {rows, picks, pdfBase64, fileName, reportDate} while the review modal is open

function openThreeInOneImportReview(rows, pdfInfo){
  // Same tank-level change as Tutin/Pollen's review above: each pick
  // applies to every drum on that tank, not one specific drum.
  const allTanks = allDistinctTankNumbers();
  const picks = rows.map((row, rowIndex)=>{
    const matched = allTanks.find(t=>sameText(t, row.tankNumber));
    return {
      rowIndex, pdfTankNumber: row.tankNumber,
      dha: row.dha, mgo: row.mgo, dhaMgoRatio: row.dhaMgoRatio, npa: row.npa, hmf: row.hmf, testDate: row.testDate,
      belowLimitFields: row.belowLimitFields || [],
      tankNumber: matched || null,
    };
  });
  threeInOneImportState = {rows, picks, pdfBase64: pdfInfo && pdfInfo.pdfBase64, fileName: pdfInfo && pdfInfo.fileName, reportDate: pdfInfo && pdfInfo.reportDate};
  renderThreeInOneImportModal();
}

function closeThreeInOneImportReview(){ threeInOneImportState = null; renderThreeInOneImportModal(); }

function onThreeInOneImportPickChange(pickIndex, tankNumber){
  threeInOneImportState.picks[pickIndex].tankNumber = tankNumber || null;
  renderThreeInOneImportModal();
}

function confirmThreeInOneImport(){
  const s = threeInOneImportState;
  let imported = 0, replaced = 0, skippedTanks = 0;

  const willImportAny = s.picks.some(p=>p.tankNumber && drumsForTank(p.tankNumber).length>0);
  let attachmentId = null;
  if(willImportAny && s.pdfBase64){
    attachmentId = uuid();
    db.labPdfAttachments.push({id: attachmentId, fileName: s.fileName||"3in1 report.pdf", pdfBase64: s.pdfBase64, reportDate: s.reportDate||""});
  }

  s.picks.forEach(pick=>{
    if(!pick.tankNumber){ skippedTanks++; return; }
    const drums = drumsForTank(pick.tankNumber);
    if(drums.length===0){ skippedTanks++; return; }
    drums.forEach(drum=>{
      // Same "only auto-replace when unambiguous" caution as Tutin/Pollen.
      const existing = threeInOneTestsForDrum(drum.id);
      const replaceId = existing.length===1 ? existing[0].id : null;
      // Tank Number and Pallet ID both come from the drum, same
      // convention/fix as Tutin and Pollen's confirm functions. The row's
      // own Date Tested (Format A) is preferred over the report-level date
      // when the PDF actually gave one -- it's the more precise of the two
      // (a report is often completed a day or more after the sample was
      // tested), falling back to the report date, then today, same as
      // Tutin/Pollen do when no per-row date exists at all.
      // When a field was reported as "<X" (below detection limit), the
      // numeric threshold (X) is stored as the value -- same as any other
      // reading, so forecasts/classification keep working unchanged --
      // but that context isn't silently lost: it's called out in notes.
      const belowLimitNote = pick.belowLimitFields.length
        ? " (" + pick.belowLimitFields.map(f=>f+" below detection limit").join(", ") + ")"
        : "";
      const rowData = {
        id: replaceId, palletId: drum.palletId, drumId: drum.id, tankNumber: drum.tankNumber,
        testDate: pick.testDate || s.reportDate || new Date().toISOString().slice(0,10),
        dha: pick.dha, mgo: pick.mgo, npa: pick.npa, hmf: pick.hmf,
        pdfAttachmentId: attachmentId,
        notes: (replaceId ? "Imported from PDF (replaces earlier test)" : "Imported from PDF") + belowLimitNote,
      };
      // Ratio only gets written when the report actually gave one (Format
      // A) -- Format B's Certificate of Analysis layout doesn't include a
      // DHA:MG Ratio column at all, so a replace shouldn't clobber whatever
      // ratio (if any) is already on file, and a new row keeps newRow()'s
      // own default (0) rather than a fabricated value.
      if(pick.dhaMgoRatio != null) rowData.dhaMgoRatio = pick.dhaMgoRatio;
      MODULES.threeInOne.save(rowData);
      if(replaceId) replaced++; else imported++;
    });
  });
  threeInOneImportState = null;
  renderThreeInOneImportModal();
  const parts = [];
  if(imported) parts.push(imported+" new");
  if(replaced) parts.push(replaced+" replaced");
  if(skippedTanks) parts.push(skippedTanks+" tank"+(skippedTanks===1?"":"s")+" skipped");
  showToast("3in1 import: "+parts.join(", ")+".");
  renderWorkspace();
  renderApp();
}

function renderThreeInOneImportModal(){
  let el = document.getElementById("threeinone-import-modal-root");
  if(!threeInOneImportState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "threeinone-import-modal-root"; document.body.appendChild(el); }
  const s = threeInOneImportState;
  const tankOptions = (current)=>
    '<option value="">\u2014 Skip this one \u2014</option>' +
    allDistinctTankNumbers().map(t=>'<option value="'+escapeAttr(t)+'" '+(t===current?"selected":"")+'>'+escapeAttr(t)+'</option>').join("");

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeThreeInOneImportReview()">' +
      '<div class="modal-card" style="max-width:780px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Review 3in1 import</h3>' +
          '<button class="modal-close" onclick="closeThreeInOneImportReview()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<p style="font-size:12.5px;color:var(--text-2);margin:0 0 12px;">Found '+s.picks.length+' tank result'+(s.picks.length===1?"":"s")+' in <strong>'+escapeAttr(s.fileName||"")+'</strong>. Each result is applied to every drum on its tank automatically. Pick the right tank if it wasn\u2019t matched, or skip it \u2014 nothing is saved until you confirm.</p>' +
          '<table class="grid" style="width:100%">' +
            '<thead><tr><th>Tank (from PDF)</th><th>DHA</th><th>MGO</th><th>Ratio</th><th>NPA</th><th>HMF</th><th>Apply to tank</th><th>Drums affected</th></tr></thead>' +
            '<tbody>' +
              s.picks.map((p,i)=>
                '<tr><td class="readonly"><span class="cell-pad">'+escapeAttr(p.pdfTankNumber)+'</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.belowLimitFields.includes("DHA")?"<":"")+p.dha+' mg/kg</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.belowLimitFields.includes("MG")?"<":"")+p.mgo+' mg/kg</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.dhaMgoRatio==null?"\u2014":(p.belowLimitFields.includes("Ratio")?"<":"")+p.dhaMgoRatio)+'</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.belowLimitFields.includes("NPA")?"<":"")+p.npa+'</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.belowLimitFields.includes("HMF")?"<":"")+p.hmf+' mg/kg</span></td>' +
                '<td><select onchange="onThreeInOneImportPickChange('+i+',this.value)">'+tankOptions(p.tankNumber)+'</select></td>' +
                '<td>'+drumsAffectedSummaryHtml(p.tankNumber, threeInOneTestsForDrum)+'</td>' +
                '</tr>'
              ).join("") +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="modal-footer">' +
          '<button class="tb-btn" onclick="closeThreeInOneImportReview()">Cancel</button>' +
          '<button class="tb-btn primary" onclick="confirmThreeInOneImport()">Import selected</button>' +
        '</div>' +
      '</div>' +
    '</div>';
}
