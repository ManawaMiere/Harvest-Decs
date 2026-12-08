"use strict";

/* ============================= TUTIN PDF IMPORT ============================= */

// Reads a lab Certificate of Analysis PDF (Analytica Laboratories or ALS NZ
// -- the two formats seen in real Manawa Honey Tutin reports) and pulls out
// each result row. A single lab result can cover more than one tank at once
// (a "composite" sample, e.g. "6 Sample Composite: HB1701; HB1706; ...") --
// see 06-features/tutin-pdf-import.md. This never auto-creates a Tutin test
// silently: every tank number goes through the review modal below so a
// person confirms (or picks, when more than one drum shares a tank number)
// which drum each result actually belongs to before anything is saved.

function triggerTutinPdfImport(){ document.getElementById("tutin-pdf-input").click(); }

async function handleTutinPdfFile(evt){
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
    const rows0 = parseTutinPdfText(fullText);
    // Hill Laboratories' "Certificate of Analysis" is structurally
    // unrelated to the Analytica/ALS format (see parseHillLabsTutinText's
    // own comment) -- tried only when the primary parser finds nothing.
    const rows = rows0.length>0 ? rows0 : parseHillLabsTutinText(fullText);
    if(rows.length===0){
      showToast("Couldn't find any Tutin results in that PDF \u2014 check it's a Certificate of Analysis.");
      return;
    }
    const reportDate = parseTutinReportDate(fullText);
    const pdfBase64 = arrayBufferToBase64(buf);
    openTutinImportReview(rows, {pdfBase64, fileName: file.name, reportDate});
  } catch(err){
    showToast("Couldn't read that PDF \u2014 " + err.message);
  }
}

// pdf.js hands back individual text fragments with no inherent grouping
// into table rows -- a single visual line of the PDF (e.g. one row of the
// results table) arrives as several separate items. Grouping by rounded
// vertical position (item.transform[5]) reconstructs each line, and
// sorting each line's items by horizontal position (transform[4]) puts
// the columns back in reading order -- otherwise words can arrive
// shuffled or run together with no space between them.
function groupTextItemsIntoLines(items){
  const rows = {};
  items.forEach(it=>{
    const y = Math.round(it.transform[5]);
    if(!rows[y]) rows[y] = [];
    rows[y].push(it);
  });
  return Object.keys(rows).sort((a,b)=>b-a).map(y=>
    rows[y].sort((a,b)=>a.transform[4]-b.transform[4]).map(it=>it.str).join(" ")
  );
}

// Matches a results-table row. A single record can span 2-3 physical text
// lines once pdf.js flattens the PDF's layout -- a long composite Sample
// ID list (e.g. "6 Sample Composite: HB1701; HB1706; HB1707; HB1708;
// HB1717; HB1719") wraps within its own table cell independently of the
// row's other columns, so the tank codes can appear both *before* and
// *after* the Lab ID / Result / MRL / Compliance on their own lines. The
// reliable anchors are: an optional "N Sample Composite:" intro phrase, the
// Lab ID's own number pattern (NN-NNNNN or NN-NNNNN-N, works for both
// Analytica and ALS lab reports), and the trailing Result/MRL/Compliance
// triplet -- everything else on the Lab ID's own line between the Lab ID
// and that triplet is additional wrapped tank codes, and a lookahead line
// with no Lab ID and no triplet is a trailing continuation of the same
// record's tank list. Verified against 3 real Certificates of Analysis
// (Analytica Laboratories 2017, ALS NZ 2025) covering single-sample,
// 3-sample, 4-sample, and 6-sample composite layouts.
const TUTIN_TANK_TOKEN_RE = /^[A-Za-z0-9-]+$/;
function looksLikeTutinTankList(str){
  const parts = str.split(/[;,]/).map(s=>s.trim()).filter(Boolean);
  if(parts.length===0) return null;
  if(!parts.every(t=>TUTIN_TANK_TOKEN_RE.test(t) && /\d/.test(t))) return null;
  return parts;
}
const TUTIN_LABID_RE = /\d{2}-\d{3,6}(?:-\d+)?/;
const TUTIN_TRIPLET_RE = /(<?[\d.]+)\s+(<?[\d.]+)\s+(PASS|FAIL|MAY\s*NOT\s*COMPLY)\s*$/i;
const TUTIN_COMPOSITE_INTRO_RE = /^(\d+)\s+Sample\s+Composite:\s*(.+)$/i;

function parseTutinPdfText(rawText){
  const lines = rawText.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const results = [];
  let pendingTanks = [];
  let i = 0;
  while(i < lines.length){
    const line = lines[i];
    const introMatch = line.match(TUTIN_COMPOSITE_INTRO_RE);
    if(introMatch){
      const tanks = looksLikeTutinTankList(introMatch[2]);
      if(tanks) pendingTanks = pendingTanks.concat(tanks);
      i++;
      continue;
    }
    const labMatch = line.match(TUTIN_LABID_RE);
    const tripletMatch = line.match(TUTIN_TRIPLET_RE);
    if(labMatch && tripletMatch){
      const labId = labMatch[0];
      const between = line.slice(labMatch.index + labId.length, tripletMatch.index).trim()
        .replace(/^Composite:\s*/i, ""); // real report 18-09113: "Composite:" lands mid-line here, not as its own intro line (see TUTIN_COMPOSITE_INTRO_RE), since the "N Sample" part wrapped onto the previous line by itself
      const midTanks = between ? (looksLikeTutinTankList(between) || []) : [];
      let tankNumbers = pendingTanks.concat(midTanks);
      pendingTanks = [];
      // Lookahead: does the next line continue this record's tank list
      // (no Lab ID, no triplet, no new composite intro, and it parses as
      // pure tank codes)?
      if(i+1 < lines.length){
        const next = lines[i+1];
        const nextHasLabId = TUTIN_LABID_RE.test(next);
        const nextHasTriplet = TUTIN_TRIPLET_RE.test(next);
        const nextIsIntro = TUTIN_COMPOSITE_INTRO_RE.test(next);
        if(!nextHasLabId && !nextHasTriplet && !nextIsIntro){
          const nextStripped = next.replace(/^Composite:\s*/i, ""); // same reasoning as the "between" fix above -- "Composite:" can land on this trailing continuation line instead of the between-text
          const trailing = looksLikeTutinTankList(nextStripped);
          if(trailing){
            // A purely-numeric "tank" (no letters at all) is never a real
            // standalone tank code in this domain -- it's the tail end of
            // the previous tank code, split across this line boundary
            // (real report 18-09113: "...HB1807;HB1808;HB1" ends one
            // line -- already past the triplet on that same line -- with
            // the orphaned "809" on its own line right after). Concatenate
            // onto the last collected tank rather than adding it as its
            // own (nonsensical) entry.
            if(trailing.length===1 && /^\d+$/.test(trailing[0]) && tankNumbers.length>0){
              tankNumbers[tankNumbers.length-1] += trailing[0];
            } else {
              tankNumbers = tankNumbers.concat(trailing);
            }
            i++;
          }
        }
      }
      if(tankNumbers.length > 0){
        // Result can be a below-detection-limit reading ("<0.01", real
        // Analytica report 20-06435) -- same convention as the 3in1
        // importer's parseMaybeBelowLimit, applied inline here since only
        // the result column (never MRL) has been seen below-limit in a
        // real report.
        const resultBelowLimit = tripletMatch[1].charAt(0) === "<";
        const resultValue = Number(resultBelowLimit ? tripletMatch[1].slice(1) : tripletMatch[1]);
        results.push({
          labId, tankNumbers,
          result: resultValue, mrl: Number(tripletMatch[2]), resultBelowLimit,
          compliance: /FAIL/i.test(tripletMatch[3]) ? "Fail" : (/PASS/i.test(tripletMatch[3]) ? "Pass" : "May Not Comply"),
        });
      }
      i++;
      continue;
    }
    i++;
  }
  return results;
}

// Pulls the lab's own report date out of the PDF text -- "Date Completed:
// DD/MM/YYYY" appears once near the top of every real report seen so far
// (both Analytica and ALS formats); "Report Date DD/MM/YYYY" in the
// footer is the fallback for any layout that omits the former. NZ date
// order (day/month/year), converted to this app's ISO yyyy-mm-dd
// convention (matches dateOfHarvest etc. elsewhere in the schema).
const REPORT_DATE_MONTHS = {jan:"01",feb:"02",mar:"03",apr:"04",may:"05",jun:"06",jul:"07",aug:"08",sep:"09",oct:"10",nov:"11",dec:"12"};
// Hill Laboratories' own "Certificate of Analysis" -- structurally
// unrelated to the Analytica/ALS tabular format above (each field is its
// own labeled row: "Tutin Result Evaluation | Pass/Fail | PASS", "Tutin |
// mg/kg | 0.013", "MRL as per Tutin in Honey Food Standard 2016 | mg/kg |
// 0.120" -- not one row per drum), and a composite sample's tank list
// lives in the Sample Name itself ("Composite of HB2306, HB2307, ... &
// HB2311"), not a separate composite-intro line. A table can hold one
// sample or several side by side as columns, and can mix Tutin data with
// completely unrelated sections (Manuka Honey Analysis, MPI Manuka 5
// Attributes, Microbiological Analysis) in the same table, with Tutin
// data present for only SOME of the columns (others show "-").
//
// Same "name and its value don't reliably land on the same physical
// line" complication as the 3in1 importer's own Hill Labs support (see
// parseHillLabsCertificateText in 24-three-in-one-pdf-import.js) -- e.g.
// "MRL as per Tutin in Honey Food" wraps onto its own line, with "Standard
// 2016" AND the field's actual mg/kg value landing on separate lines
// again from that.
function parseHillLabsSampleNameToTanks(name){
  let s = name.replace(/^Composite of:?\s*/i, "");
  s = s.replace(/,/g, " ").replace(/&/g, " ").replace(/\band\b/gi, " ");
  const tokens = s.split(/\s+/).map(t=>t.trim()).filter(Boolean);
  return tokens.filter(t => /^[A-Za-z0-9-]+$/.test(t) && /\d/.test(t));
}
// A composite's sample-name text can be split across several physical
// lines (a long tank list wraps within its own table cell), interleaved
// with completely unrelated columns' own (short, single-token) sample
// names -- observed pattern in every real report: any simple columns
// come first, and a composite description (if present) is always the
// LAST column. Greedily takes single tokens as their own column up to
// (columnCount-1), stopping early at the literal word "Composite" if hit
// sooner, then absorbs everything remaining into the final column.
function splitHillLabsSampleNameIntoColumns(concatenatedText, columnCount){
  const tokens = concatenatedText.split(/\s+/).filter(Boolean);
  const columns = [];
  let i = 0;
  while(columns.length < columnCount - 1 && i < tokens.length){
    if(/^Composite$/i.test(tokens[i])) break;
    columns.push(tokens[i]);
    i++;
  }
  const remainder = tokens.slice(i).join(" ");
  if(remainder) columns.push(remainder);
  return columns;
}
// A genuine data row or section header always carries a unit/marker word
// a sample-name line never does -- used to find where the sample-name
// text (sitting above its own "Sample Name:" label, per this report's
// layout) actually starts, walking backward from the label.
function hillLabsLooksLikeDataRowOrHeader(line){
  return /mg\/kg|cfu\s*\/\s*g|%\s|Analysis\b|Pass\/Fail|Yes\/No|Cq\b/i.test(line);
}
function hillLabsTryExtractTokens(line, unitTokenRegex, sampleCount){
  const tokens = line.split(/\s+/);
  let unitIdx = -1;
  for(let i=tokens.length-1;i>=0;i--){ if(unitTokenRegex.test(tokens[i])){ unitIdx = i; break; } }
  if(unitIdx === -1) return null;
  const valueTokens = tokens.slice(unitIdx+1, unitIdx+1+sampleCount);
  if(valueTokens.length < sampleCount) return null;
  return valueTokens;
}
// Same two-pass approach as parseHillLabsCertificateText's own
// extractRowValues (see that function's comment for the full reasoning):
// same-line name+values tried first for every field, adjacent-line
// fallback second, excluding an adjacent line that belongs to a
// DIFFERENT field's own name (guards against cross-field theft).
function hillLabsExtractField(blockLines, nameRegex, otherNameRegexes, unitTokenRegex, sampleCount){
  for(let li=0; li<blockLines.length; li++){
    if(!nameRegex.test(blockLines[li])) continue;
    const toks = hillLabsTryExtractTokens(blockLines[li], unitTokenRegex, sampleCount);
    if(toks) return toks;
  }
  for(let li=0; li<blockLines.length; li++){
    if(!nameRegex.test(blockLines[li])) continue;
    for(const adj of [blockLines[li-1], blockLines[li+1]]){
      if(!adj) continue;
      if(otherNameRegexes.some(r=>r.test(adj))) continue;
      const toks = hillLabsTryExtractTokens(adj, unitTokenRegex, sampleCount);
      if(toks) return toks;
    }
  }
  return null;
}
function parseHillLabsTutinText(rawText){
  const lines = rawText.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const results = [];

  const labNumberIdx = [];
  lines.forEach((l,i)=>{ if(/^Lab Number:?$/i.test(l)) labNumberIdx.push(i); });
  const sampleNameIdxAll = [];
  lines.forEach((l,i)=>{ if(/^Sample Name:?$/i.test(l)) sampleNameIdxAll.push(i); });
  if(labNumberIdx.length===0 || sampleNameIdxAll.length===0) return results; // not a Hill Labs report at all

  const RESULT_NAME = /^Tutin\s+mg\/kg\b|^Tutin$/i;
  const MRL_NAME = /MRL as per Tutin/i;
  const EVAL_NAME = /Tutin Result Evaluation/i;
  const MG_UNIT = /^mg\/kg$/i, PASSFAIL_UNIT = /^Pass\/Fail$/i;

  labNumberIdx.forEach((labIdx) => {
    // Lab Number values sit on the line right before the label -- used
    // only to count how many sample columns this block has.
    const labNumValuesLine = lines[labIdx-1] || "";
    const columnCount = labNumValuesLine.split(/\s+/).filter(Boolean).length;
    if(columnCount === 0) return;

    const sampleNameIdx = [...sampleNameIdxAll].reverse().find(i => i < labIdx);
    if(sampleNameIdx == null) return;

    let beforeStart = sampleNameIdx;
    while(beforeStart > 0 && !hillLabsLooksLikeDataRowOrHeader(lines[beforeStart-1]) && !/^Sample Type:/i.test(lines[beforeStart-1]) && sampleNameIdx-beforeStart < 25){
      beforeStart--;
    }
    const beforeLines = lines.slice(beforeStart, sampleNameIdx);
    const afterLines = lines.slice(sampleNameIdx+1, labIdx-1);
    const rawSampleNameText = beforeLines.concat(afterLines).join(" ");
    const columns = splitHillLabsSampleNameIntoColumns(rawSampleNameText, columnCount);
    if(columns.length !== columnCount) return; // malformed/unexpected block layout -- skip rather than risk misparsing

    const nextSampleNameIdx = sampleNameIdxAll.find(i => i > labIdx);
    const blockEnd = nextSampleNameIdx != null ? nextSampleNameIdx : lines.length;
    const blockLines = lines.slice(labIdx+1, blockEnd);

    const resultToks = hillLabsExtractField(blockLines, RESULT_NAME, [MRL_NAME,EVAL_NAME], MG_UNIT, columnCount);
    const mrlToks = hillLabsExtractField(blockLines, MRL_NAME, [RESULT_NAME,EVAL_NAME], MG_UNIT, columnCount);
    const evalToks = hillLabsExtractField(blockLines, EVAL_NAME, [MRL_NAME,RESULT_NAME], PASSFAIL_UNIT, columnCount);
    if(!resultToks && !mrlToks && !evalToks) return; // this block (e.g. a Manuka Honey Analysis-only table) has no Tutin data at all

    columns.forEach((col, i) => {
      const resultTok = resultToks ? resultToks[i] : "-";
      const mrlTok = mrlToks ? mrlToks[i] : "-";
      const evalTok = evalToks ? evalToks[i] : "-";
      if(resultTok === "-" && mrlTok === "-" && evalTok === "-") return; // this specific column has no Tutin data
      const tankNumbers = parseHillLabsSampleNameToTanks(col);
      if(tankNumbers.length === 0) return;
      const resultBelowLimit = resultTok.charAt(0) === "<";
      const result = Number(resultBelowLimit ? resultTok.slice(1) : resultTok);
      const mrl = Number(mrlTok);
      results.push({
        labId: null, tankNumbers,
        result: Number.isNaN(result) ? null : result,
        mrl: Number.isNaN(mrl) ? null : mrl,
        resultBelowLimit,
        compliance: /FAIL/i.test(evalTok) ? "Fail" : (/PASS/i.test(evalTok) ? "Pass" : (/MAY/i.test(evalTok) ? "May Not Comply" : null)),
      });
    });
  });

  return results;
}

function parseTutinReportDate(rawText){
  const completedMatch = rawText.match(/Date\s+Completed:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  const m = completedMatch || rawText.match(/Report\s+Date\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  if(m){
    const [, d, mo, y] = m;
    return y + "-" + mo.padStart(2,"0") + "-" + d.padStart(2,"0");
  }
  // Hill Laboratories' own "Date Reported: DD-Mon-YYYY" (hyphenated
  // month name, 4-digit year -- e.g. "10-Feb-2023") -- a genuinely
  // different date format from the two slash-based ones above, needed
  // for Hill Labs' "Certificate of Analysis" reports (see
  // parseHillLabsCertificateText in 24-three-in-one-pdf-import.js),
  // which have no per-row date column of their own to fall back to
  // otherwise.
  const hillMatch = rawText.match(/Date\s+Reported:?\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})/i);
  if(hillMatch){
    const [, d, monName, y] = hillMatch;
    const mo = REPORT_DATE_MONTHS[monName.toLowerCase()];
    if(mo) return y + "-" + mo + "-" + d.padStart(2,"0");
  }
  return null;
}

// Chunked to avoid a call-stack blowout from String.fromCharCode.apply on
// a large typed array -- a real lab PDF can be a few hundred KB.
function arrayBufferToBase64(buffer){
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for(let i=0; i<bytes.length; i+=chunkSize){
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i+chunkSize));
  }
  return btoa(binary);
}

let tutinImportState = null; // {rows, picks, pdfBase64, fileName, reportDate} while the PDF import review modal is open

function openTutinImportReview(rows, pdfInfo){
  // Tutin is tank-scoped (TANK_SCOPED_TABS), so state.selectedPalletId
  // isn't meaningful here. A composite lab result can also list tank
  // numbers that have nothing to do with whichever tank happens to be
  // selected in the sidebar right now (e.g. HB2503/HB2504/HB2505 while
  // viewing tank HB2505), so this searches every tank in the system, not
  // just the current one.
  //
  // Each pick applies to a whole TANK, not a single drum -- if HB2505 has
  // drums D1/D2/D3, the imported result is written to all three
  // automatically. That's a deliberate change from picking one specific
  // drum: a lab result describes the honey in the tank, and every drum
  // drawn from that tank shares it, so there's nothing for a person to
  // choose per-drum here. The dropdown only exists for the case where the
  // PDF's tank label doesn't match anything on file yet (typo, or not
  // entered) and a person needs to redirect it to the real tank.
  const allTanks = allDistinctTankNumbers();
  const picks = [];
  rows.forEach((row, rowIndex)=>{
    row.tankNumbers.forEach(pdfTankNumber=>{
      const matched = allTanks.find(t=>sameText(t, pdfTankNumber));
      picks.push({
        rowIndex, pdfTankNumber, result: row.result, mrl: row.mrl, compliance: row.compliance,
        tankNumber: matched || null, // the real tank # this will be applied to; null = no match yet, needs a manual pick or stays skipped
      });
    });
  });
  tutinImportState = {rows, picks, pdfBase64: pdfInfo && pdfInfo.pdfBase64, fileName: pdfInfo && pdfInfo.fileName, reportDate: pdfInfo && pdfInfo.reportDate};
  renderTutinImportModal();
}

function closeTutinImportReview(){ tutinImportState = null; renderTutinImportModal(); }

function onTutinImportPickChange(pickIndex, tankNumber){
  tutinImportState.picks[pickIndex].tankNumber = tankNumber || null;
  renderTutinImportModal();
}

function confirmTutinImport(){
  const s = tutinImportState;
  let imported = 0, replaced = 0, skippedTanks = 0;

  // One attachment row for the whole PDF, shared by every test created
  // from it -- not one copy per tank, even for a 6-tank composite, and
  // not one per drum either now that a tank can fan out to several. Only
  // created if at least one pick will actually import something (a
  // wrong/empty import shouldn't leave an orphaned attachment behind).
  const willImportAny = s.picks.some(p=>p.tankNumber && drumsForTank(p.tankNumber).length>0);
  let attachmentId = null;
  if(willImportAny && s.pdfBase64){
    attachmentId = uuid();
    db.labPdfAttachments.push({id: attachmentId, fileName: s.fileName||"Tutin report.pdf", pdfBase64: s.pdfBase64, reportDate: s.reportDate||""});
  }

  s.picks.forEach(pick=>{
    if(!pick.tankNumber){ skippedTanks++; return; }
    const drums = drumsForTank(pick.tankNumber);
    if(drums.length===0){ skippedTanks++; return; }
    drums.forEach(drum=>{
      // Auto-replace only when this drum has exactly one existing Tutin
      // test -- unambiguous, same "don't guess" caution as everywhere
      // else in this app. A drum with several existing tests (multiple
      // past retests already on file) gets a new one added rather than
      // silently picking which of several to overwrite.
      const existing = tutinTestsForDrum(drum.id);
      const replaceId = existing.length===1 ? existing[0].id : null;
      const rowData = {
        id: replaceId, palletId: drum.palletId, drumId: drum.id, tankNumber: drum.tankNumber,
        tutinResult: pick.result, mrlTutinLimit: pick.mrl,
        testDate: s.reportDate || new Date().toISOString().slice(0,10),
        pdfAttachmentId: attachmentId,
        notes: replaceId ? "Imported from PDF (replaces earlier test)" : "Imported from PDF",
      };
      MODULES.tutin.save(rowData);
      if(replaceId) replaced++; else imported++;
    });
  });
  tutinImportState = null;
  renderTutinImportModal();
  const parts = [];
  if(imported) parts.push(imported+" new");
  if(replaced) parts.push(replaced+" replaced");
  if(skippedTanks) parts.push(skippedTanks+" tank"+(skippedTanks===1?"":"s")+" skipped");
  showToast("Tutin import: "+parts.join(", ")+".");
  renderWorkspace();
  renderApp();
}

// Shared by Tutin/3in1/Pollen's review modals: shows which drums a chosen
// tank will actually affect, and which of them already have a test on
// file (so it's clear a "replace" is about to happen there), without
// requiring the person to pick anything drum-by-drum.
function drumsAffectedSummaryHtml(tankNumber, existingTestsForDrumFn){
  if(!tankNumber) return '<span class="cell-pad" style="color:var(--text-3)">\u2014 pick a tank \u2014</span>';
  const drums = drumsForTank(tankNumber);
  if(drums.length===0) return '<span class="cell-pad" style="color:var(--text-3)">No drums on this tank yet</span>';
  const labels = drums.map(d=>{
    const hasExisting = existingTestsForDrumFn(d.id).length===1;
    return (d.drumNumber||d.id) + (hasExisting ? " (replace)" : "");
  });
  return '<span class="cell-pad">'+drums.length+' drum'+(drums.length===1?"":"s")+': '+escapeAttr(labels.join(", "))+'</span>';
}

function renderTutinImportModal(){
  let el = document.getElementById("tutin-import-modal-root");
  if(!tutinImportState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "tutin-import-modal-root"; document.body.appendChild(el); }
  const s = tutinImportState;
  const tankOptions = (current)=>
    '<option value="">\u2014 Skip this one \u2014</option>' +
    allDistinctTankNumbers().map(t=>'<option value="'+escapeAttr(t)+'" '+(t===current?"selected":"")+'>'+escapeAttr(t)+'</option>').join("");

  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeTutinImportReview()">' +
      '<div class="modal-card" style="max-width:700px" role="dialog" aria-modal="true">' +
        '<div class="modal-header"><h3>Review Tutin import</h3>' +
          '<button class="modal-close" onclick="closeTutinImportReview()">'+ICONS.close+'</button></div>' +
        '<div class="modal-body">' +
          '<p style="font-size:12.5px;color:var(--text-2);margin:0 0 12px;">Found '+s.picks.length+' tank result'+(s.picks.length===1?"":"s")+' across '+s.rows.length+' lab record'+(s.rows.length===1?"":"s")+'. Each result is applied to every drum on its tank automatically. Pick the right tank if it wasn\u2019t matched, or skip it \u2014 nothing is saved until you confirm.</p>' +
          '<table class="grid" style="width:100%">' +
            '<thead><tr><th>Tank (from PDF)</th><th>Result</th><th>MRL</th><th>Lab result</th><th>Apply to tank</th><th>Drums affected</th></tr></thead>' +
            '<tbody>' +
              s.picks.map((p,i)=>
                '<tr><td class="readonly"><span class="cell-pad">'+escapeAttr(p.pdfTankNumber)+'</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+p.result+' mg/kg</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+p.mrl+' mg/kg</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+p.compliance+'</span></td>' +
                '<td><select onchange="onTutinImportPickChange('+i+',this.value)">'+tankOptions(p.tankNumber)+'</select></td>' +
                '<td>'+drumsAffectedSummaryHtml(p.tankNumber, tutinTestsForDrum)+'</td>' +
                '</tr>'
              ).join("") +
            '</tbody>' +
          '</table>' +
        '</div>' +
        '<div class="modal-footer">' +
          '<button class="tb-btn" onclick="closeTutinImportReview()">Cancel</button>' +
          '<button class="tb-btn primary" onclick="confirmTutinImport()">Import selected</button>' +
        '</div>' +
      '</div>' +
    '</div>';
}
