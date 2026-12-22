"use strict";

/* ============================= 3IN1 PDF IMPORT ============================= */

// Three real report layouts have been seen for 3in1 (DHA/MGO/NPA/HMF)
// results, from Analytica/ALS. A fourth, structurally unrelated layout
// (Hill Laboratories' own "Certificate of Analysis") is handled entirely
// separately -- see parseHillLabsCertificateText below. Hill Labs'
// single-sample certificates can ALSO carry their own Maximum MGO /
// Forecast Over Time forecast section (added 2026-12-15, real report
// 3169567 / samples HB2301, HB2302, HB2216, HB2217) -- see
// parseHillLabsForecastSection, called from within
// parseHillLabsCertificateText below.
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

  // A "Sample Name:" line's own sample ID(s) can render in EITHER of two
  // real positions: on the line immediately BEFORE it (this report's
  // layout puts the label below its own value row -- the only case
  // originally handled here), OR appended to the SAME line as the label
  // itself ("Sample Name:    HB2301" -- real report 3169567, Feb 2023
  // single-sample "Manuka Honey Analysis" template, discovered 2026-12-15
  // while adding Hill Labs forecast-table capture: this exact real
  // document previously imported NOTHING at all, not even its existing
  // MGO/DHA/HMF/NPA values, because the old same-line-only "Sample
  // Name:" regex never matched it and the before-line fallback read an
  // unrelated line instead). Both are tried for every match, same-line
  // first since it's unambiguous when present.
  const sampleBlocks = []; // {idx, sampleIdsLine}
  lines.forEach((l,i)=>{
    const m = l.match(/^Sample Name:?\s*(.*)$/i);
    if(!m) return;
    const sameLine = m[1].trim();
    sampleBlocks.push({idx: i, sampleIdsLine: sameLine || (lines[i-1] || "")});
  });
  if(sampleBlocks.length === 0) return results; // not a Hill Labs report at all

  const MGO_NAME = /Methylglyoxal|\(MGO\)/i;
  const DHA_NAME = /Dihydroxyacetone|\(DHA\)/i;
  const HMF_NAME = /hydroxymethylfurfural|\(HMF\)/i;
  const NPA_NAME = /Non Peroxide Activity|\(NPA\)/i;
  const MG_UNIT = /^mg\/kg$/i, NPA_UNIT = /^Equivalent$/i;

  sampleBlocks.forEach((block, blockNum) => {
    const idx = block.idx;
    const sampleIds = block.sampleIdsLine.split(/\s+/).filter(Boolean);
    if(sampleIds.length === 0) return;

    const blockEnd = blockNum+1 < sampleBlocks.length ? sampleBlocks[blockNum+1].idx-1 : lines.length;
    const blockLines = lines.slice(idx, blockEnd);

    const mgoVals = extractRowValues(blockLines, MGO_NAME, [DHA_NAME,HMF_NAME,NPA_NAME], MG_UNIT, sampleIds.length);
    const dhaVals = extractRowValues(blockLines, DHA_NAME, [MGO_NAME,HMF_NAME,NPA_NAME], MG_UNIT, sampleIds.length);
    const hmfVals = extractRowValues(blockLines, HMF_NAME, [MGO_NAME,DHA_NAME,NPA_NAME], MG_UNIT, sampleIds.length);
    const npaVals = extractRowValues(blockLines, NPA_NAME, [MGO_NAME,DHA_NAME,HMF_NAME], NPA_UNIT, sampleIds.length);

    if(!mgoVals && !dhaVals && !hmfVals) return; // not a real 3in1 block (e.g. an Aerobic-Count-only block)

    // The Maximum MGO / Forecast Over Time forecast section only ever
    // appears below a SINGLE-sample "Manuka Honey Analysis" block in
    // every real report seen so far -- the other (side-by-side,
    // multi-sample) Hill Labs variant has never been seen with one, so
    // rather than guess how it would even render across several
    // samples' columns, it's simply never attempted for those blocks.
    const forecastTable = sampleIds.length === 1 ? parseHillLabsForecastSection(blockLines) : null;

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
        forecastTable: forecastTable || undefined,
      });
    });
  });

  return results;
}

// Reads Hill Labs' own "Maximum MGO" + "Forecast Over Time" forecast
// section, printed below a single-sample "Manuka Honey Analysis" block
// (real report 3169567, samples HB2301/HB2302/HB2216/HB2217, added
// 2026-12-15). Structurally its own thing, not a variant of ALS/
// Analytica's equivalent section (parseAlsForecastSection above):
//
//  - Three fixed temperatures, 20/27/34°C (ALS: 20/23/27°C).
//  - Five forecast horizons, 4/8/12/18/24 months (ALS: 4/8/12 only).
//  - No DHA:MG ratio anywhere -- Hill Labs doesn't report it in this
//    section at all, so dhaMgoRatio is always left null, same convention
//    as every other "this report doesn't carry this field" case in this
//    file.
//  - "Maximum MGO" is one table with all 3 temperatures as columns, same
//    general shape as ALS's "Maximum MG" -- but "Forecast Over Time" is
//    THREE SEPARATE sub-tables, one full table per temperature (each
//    headed "Storage at X °C"), rather than ALS's one table with
//    temperature column-groups.
//  - A value can carry a leading "<" (below detection limit, e.g. "<30")
//    OR a leading ">" (the model's own time horizon was exceeded before
//    reaching this point, e.g. "> 104" weeks) -- ALS's forecast cells
//    only ever use "<". Either prefix is stripped to its bare threshold
//    number, same "drop the flag, keep the number" precedent numToken()
//    already sets for ALS's forecast cells above (the per-ROW
//    belowLimitFields tracking is only ever done for the main Initial
//    Test Results row, never inside a forecast table). The prefix and
//    its number can render with or without a space between them ("<1"
//    vs "< 10") -- both are normalized away before splitting on
//    whitespace.
function parseHillLabsForecastToken(tok){
  const prefix = (tok.charAt(0)==="<"||tok.charAt(0)===">") ? tok.charAt(0) : null;
  const raw = prefix ? tok.slice(1) : tok;
  const num = Number(raw);
  return Number.isNaN(num) ? null : num;
}
const HILL_FORECAST_NUM = "[<>]?[\\d.]+";
const HILL_MAXMG_ROW_RES = {
  weeks: new RegExp("^Storage time to max MGO\\*\\s+weeks\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")"),
  mgo:   new RegExp("^Maximum MGO\\*\\s+mg/kg\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")"),
  npa:   new RegExp("^Maximum NPA\\*\\s+% Phenol Equivalent\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")"),
  dha:   new RegExp("^DHA after this time\\*\\s+mg/kg\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")"),
  hmf:   new RegExp("^HMF after this time\\*\\s+mg/kg\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")\\s+("+HILL_FORECAST_NUM+")"),
};
const HILL_FORECAST_TEMPS = [20,27,34];
const HILL_FORECAST_MONTHS = [4,8,12,18,24];
const HILL_OVERTIME_SIX = "(?:"+HILL_FORECAST_NUM+"\\s+){5}"+HILL_FORECAST_NUM; // initial + 5 months = 6 numbers
const HILL_OVERTIME_ROW_RES = {
  mgo: new RegExp("^MGO\\*\\s+mg/kg\\s+("+HILL_OVERTIME_SIX+")"),
  npa: new RegExp("^NPA\\*\\s+% Phenol Equivalent\\s+("+HILL_OVERTIME_SIX+")"),
  dha: new RegExp("^DHA\\*\\s+mg/kg\\s+("+HILL_OVERTIME_SIX+")"),
  hmf: new RegExp("^HMF\\*\\s+mg/kg\\s+("+HILL_OVERTIME_SIX+")"),
};

function parseHillLabsForecastSection(blockLines){
  // Hill Labs renders a "<"/">" and its number as separate text items
  // sometimes ("< 10", "> 104") and not others ("<1") -- normalized away
  // the same way parseHillLabsCertificateText's own tryExtractFromLine
  // does for "<" alone, just covering both prefixes here.
  const lines = blockLines.map(l=>l.replace(/([<>])\s+(\d)/g, "$1$2"));

  const maxMgIdx = lines.findIndex(l=>/^Maximum MGO$/i.test(l));
  const overTimeIdx = lines.findIndex(l=>/^Forecast Over Time$/i.test(l));
  if(maxMgIdx===-1 && overTimeIdx===-1) return null; // no forecast section in this block at all

  let maxMg = null;
  if(maxMgIdx!==-1){
    const sectionEnd = overTimeIdx!==-1 ? overTimeIdx : lines.length;
    const section = lines.slice(maxMgIdx, sectionEnd);
    const found = {};
    Object.keys(HILL_MAXMG_ROW_RES).forEach(key=>{
      const re = HILL_MAXMG_ROW_RES[key];
      const line = section.find(l=>re.test(l));
      if(!line) return;
      const m = line.match(re);
      found[key] = [m[1], m[2], m[3]].map(parseHillLabsForecastToken);
    });
    if(Object.keys(found).length>0){
      maxMg = {};
      HILL_FORECAST_TEMPS.forEach((tempC,i)=>{
        maxMg[tempC] = {
          weeksToReach: found.weeks ? found.weeks[i] : null,
          dha: found.dha ? found.dha[i] : null,
          mgo: found.mgo ? found.mgo[i] : null,
          dhaMgoRatio: null, // not reported by Hill Labs in this section
          npa: found.npa ? found.npa[i] : null,
          hmf: found.hmf ? found.hmf[i] : null,
        };
      });
    }
  }

  let overTime = null;
  if(overTimeIdx!==-1){
    const stormTempIdx = [];
    lines.forEach((l,i)=>{ if(/^Storage at \d+\s*°C$/i.test(l)) stormTempIdx.push(i); });
    const relevantTempIdx = stormTempIdx.filter(i=>i>=overTimeIdx);
    if(relevantTempIdx.length>0){
      overTime = {};
      relevantTempIdx.forEach((tIdx,i)=>{
        const tempMatch = lines[tIdx].match(/^Storage at (\d+)/i);
        if(!tempMatch) return;
        const tempC = Number(tempMatch[1]);
        const subEnd = i+1<relevantTempIdx.length ? relevantTempIdx[i+1] : lines.length;
        const sub = lines.slice(tIdx, subEnd);
        const found = {};
        Object.keys(HILL_OVERTIME_ROW_RES).forEach(key=>{
          const re = HILL_OVERTIME_ROW_RES[key];
          const line = sub.find(l=>re.test(l));
          if(!line) return;
          const m = line.match(re);
          found[key] = m[1].trim().split(/\s+/).map(parseHillLabsForecastToken); // 6 tokens: initial + 4/8/12/18/24 months
        });
        if(Object.keys(found).length===0) return;
        overTime[tempC] = {};
        HILL_FORECAST_MONTHS.forEach((months,monthIdx)=>{
          const col = 1 + monthIdx; // column 0 is the shared Initial Value
          overTime[tempC][months] = {
            dha: found.dha ? found.dha[col] : null,
            mgo: found.mgo ? found.mgo[col] : null,
            dhaMgoRatio: null,
            npa: found.npa ? found.npa[col] : null,
            hmf: found.hmf ? found.hmf[col] : null,
          };
        });
      });
      if(Object.keys(overTime).length===0) overTime = null;
    }
  }

  if(!maxMg && !overTime) return null;
  return {lab: "Hill Labs", modelVersion: null, maxMg, overTime};
}


function parseMaybeBelowLimit(token){
  const belowLimit = token.charAt(0) === "<";
  const value = Number(belowLimit ? token.slice(1) : token);
  return {value, belowLimit};
}

// Reads the "Maximum MG" and "Forecast Over Time" tables that ALS NZ /
// Analytica's "Forecast of DHA, MG, NPA and HMF in Honey" report family
// prints below its Initial Test Results row -- the two sections the main
// row parser below has always deliberately skipped (see this file's own
// header comment history / schema.sql's three_in_one_tests.
// forecast_table_json comment for why that's now captured, not dropped).
// Only ever present on Format A/A2 reports (the ones with a per-row Date
// Tested) -- Format B's Certificate of Analysis layout, and the
// structurally unrelated Hill Labs report (parseHillLabsCertificateText),
// never have this section, so a report without one simply yields null
// here and the caller leaves forecastTable unset -- same "nothing to
// find" convention as every other optional field in this file.
//
// `sliceLines` is just the lines belonging to ONE sample (from that
// sample's own Initial Test Results row up to the next sample's row, or
// end of document) -- real reports seen so far only ever carry one
// Initial Test Results row per PDF, each followed by exactly one Maximum
// MG / Forecast Over Time pair, but scoping the search to a slice (rather
// than the whole document) keeps this correct even if a future report
// ever did carry more than one sample.
//
// Each numeric column can be a "<X" below-detection-limit reading, same
// convention as the row parser -- the leading "<" is stripped and the
// numeric threshold stored, same as the Initial Test Results columns do.
function numToken(tok){ return parseMaybeBelowLimit(tok).value; }
const FORECAST_NUM = "<?[\\d.]+";
const MAXMG_ROW_RES = {
  weeks: new RegExp("^Storage Time \\(weeks\\) required from date tested\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")"),
  dha:   new RegExp("^DHA \\(mg/kg\\) after this storage time\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")"),
  mgo:   new RegExp("^Maximum MG \\(mg/kg\\)\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")"),
  ratio: new RegExp("^Ratio DHA:MG\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")"),
  npa:   new RegExp("^Maximum NPA \\(%w/v phenol equivalent\\)\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")"),
  hmf:   new RegExp("^HMF \\(mg/kg\\) after this storage time\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")\\s+("+FORECAST_NUM+")"),
};
// Forecast Over Time rows: Initial Value + 3 temps x (4/8/12 months) = 10
// numbers per compound, in that fixed column order (20\u00b0C's 3 months,
// then 23\u00b0C's, then 27\u00b0C's).
const FORECAST_TEN = "(?:"+FORECAST_NUM+"\\s+){9}"+FORECAST_NUM;
const OVERTIME_ROW_RES = {
  dha:   new RegExp("^DHA \\(mg/kg\\)\\s+("+FORECAST_TEN+")"),
  mgo:   new RegExp("^MG \\(mg/kg\\)\\s+("+FORECAST_TEN+")"),
  ratio: new RegExp("^DHA:MG\\s+("+FORECAST_TEN+")"),
  npa:   new RegExp("^NPA\\s+("+FORECAST_TEN+")"),
  hmf:   new RegExp("^HMF \\(mg/kg\\)\\s+("+FORECAST_TEN+")"),
};
const FORECAST_TEMPS = [20,23,27];
const FORECAST_MONTHS = [4,8,12];

function parseAlsForecastSection(sliceLines){
  const text = sliceLines.join("\n");
  const maxMgIdx = sliceLines.findIndex(l=>/^Maximum MG$/i.test(l));
  const overTimeIdx = sliceLines.findIndex(l=>/^Forecast Over Time$/i.test(l));
  if(maxMgIdx===-1 && overTimeIdx===-1) return null; // no forecast section in this slice at all

  const modelVersionMatch = text.match(/Model Version:\s*(\S.*\S|\S)/);
  const labMatch = text.match(/model developed by (ALS NZ|Analytica)/i);

  let maxMg = null;
  if(maxMgIdx!==-1){
    const sectionEnd = overTimeIdx!==-1 ? overTimeIdx : sliceLines.length;
    const section = sliceLines.slice(maxMgIdx, sectionEnd);
    const found = {};
    Object.keys(MAXMG_ROW_RES).forEach(key=>{
      const re = MAXMG_ROW_RES[key];
      const line = section.find(l=>re.test(l));
      if(!line) return;
      const m = line.match(re);
      found[key] = [m[1], m[2], m[3]].map(numToken);
    });
    if(Object.keys(found).length>0){
      maxMg = {};
      FORECAST_TEMPS.forEach((tempC,i)=>{
        maxMg[tempC] = {
          weeksToReach: found.weeks ? found.weeks[i] : null,
          dha: found.dha ? found.dha[i] : null,
          mgo: found.mgo ? found.mgo[i] : null,
          dhaMgoRatio: found.ratio ? found.ratio[i] : null,
          npa: found.npa ? found.npa[i] : null,
          hmf: found.hmf ? found.hmf[i] : null,
        };
      });
    }
  }

  let overTime = null;
  if(overTimeIdx!==-1){
    const section = sliceLines.slice(overTimeIdx);
    const found = {};
    Object.keys(OVERTIME_ROW_RES).forEach(key=>{
      const re = OVERTIME_ROW_RES[key];
      const line = section.find(l=>re.test(l));
      if(!line) return;
      const m = line.match(re);
      found[key] = m[1].trim().split(/\s+/).map(numToken); // 10 tokens: initial + 3x3 months
    });
    if(Object.keys(found).length>0){
      overTime = {};
      FORECAST_TEMPS.forEach((tempC,tempIdx)=>{
        overTime[tempC] = {};
        FORECAST_MONTHS.forEach((months,monthIdx)=>{
          const col = 1 + tempIdx*3 + monthIdx; // column 0 is the shared Initial Value
          overTime[tempC][months] = {
            dha: found.dha ? found.dha[col] : null,
            mgo: found.mgo ? found.mgo[col] : null,
            dhaMgoRatio: found.ratio ? found.ratio[col] : null,
            npa: found.npa ? found.npa[col] : null,
            hmf: found.hmf ? found.hmf[col] : null,
          };
        });
      });
    }
  }

  if(!maxMg && !overTime) return null;
  return {
    lab: labMatch ? labMatch[1] : null,
    modelVersion: modelVersionMatch ? modelVersionMatch[1] : null,
    maxMg, overTime,
  };
}

function parse3in1PdfText(rawText){
  const lines = rawText.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  const results = [];
  // Format A/A2 matches (the only ones that can carry a forecast
  // section) record their own line index so the forecast section search
  // below can be scoped to "this sample's own slice of the document" --
  // from its row to whichever comes first of the next sample's row or
  // end of document.
  const forecastEligible = [];
  lines.forEach((line, lineIndex)=>{
    const withRatio = line.match(THREE_IN_ONE_ROW_WITH_RATIO_RE);
    if(withRatio){
      const [, labId, tankNumber, dd, mm, yyyy, dhaTok, mgoTok, ratioTok, npaTok, hmfTok] = withRatio;
      const dha = parseMaybeBelowLimit(dhaTok), mgo = parseMaybeBelowLimit(mgoTok),
            ratio = parseMaybeBelowLimit(ratioTok), npa = parseMaybeBelowLimit(npaTok), hmf = parseMaybeBelowLimit(hmfTok);
      const row = {
        labId, tankNumber,
        testDate: yyyy+"-"+mm.padStart(2,"0")+"-"+dd.padStart(2,"0"),
        dha: dha.value, mgo: mgo.value, dhaMgoRatio: ratio.value, npa: npa.value, hmf: hmf.value,
        belowLimitFields: [
          dha.belowLimit && "DHA", mgo.belowLimit && "MG", ratio.belowLimit && "Ratio",
          npa.belowLimit && "NPA", hmf.belowLimit && "HMF",
        ].filter(Boolean),
      };
      results.push(row);
      forecastEligible.push({row, lineIndex});
      return;
    }
    const withDateNoRatio = line.match(THREE_IN_ONE_ROW_WITH_DATE_NO_RATIO_RE);
    if(withDateNoRatio){
      const [, labId, tankNumber, dd, mm, yyyy, dhaTok, mgoTok, npaTok, hmfTok] = withDateNoRatio;
      const dha = parseMaybeBelowLimit(dhaTok), mgo = parseMaybeBelowLimit(mgoTok),
            npa = parseMaybeBelowLimit(npaTok), hmf = parseMaybeBelowLimit(hmfTok);
      const row = {
        labId, tankNumber,
        testDate: yyyy+"-"+mm.padStart(2,"0")+"-"+dd.padStart(2,"0"),
        dha: dha.value, mgo: mgo.value, dhaMgoRatio: null, npa: npa.value, hmf: hmf.value,
        belowLimitFields: [dha.belowLimit && "DHA", mgo.belowLimit && "MG", npa.belowLimit && "NPA", hmf.belowLimit && "HMF"].filter(Boolean),
      };
      results.push(row);
      forecastEligible.push({row, lineIndex});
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
      // Format B (no date, no ratio) never carries a forecast section --
      // not added to forecastEligible.
    }
  });

  forecastEligible.forEach((entry, i)=>{
    const sliceEnd = i+1<forecastEligible.length ? forecastEligible[i+1].lineIndex : lines.length;
    const slice = lines.slice(entry.lineIndex, sliceEnd);
    entry.row.forecastTable = parseAlsForecastSection(slice);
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
      forecastTable: row.forecastTable || null,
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
      // Same "only write it when the report actually had one" rule as
      // the ratio above -- a replace on a report with no forecast
      // section (e.g. a plain Certificate of Analysis re-test) leaves
      // whatever forecast table is already on file untouched rather than
      // clobbering it with null.
      if(pick.forecastTable) rowData.forecastTableJson = JSON.stringify(pick.forecastTable);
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
            '<thead><tr><th>Tank (from PDF)</th><th>DHA</th><th>MGO</th><th>Ratio</th><th>NPA</th><th>HMF</th><th>Forecast table</th><th>Apply to tank</th><th>Drums affected</th></tr></thead>' +
            '<tbody>' +
              s.picks.map((p,i)=>
                '<tr><td class="readonly"><span class="cell-pad">'+escapeAttr(p.pdfTankNumber)+'</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.belowLimitFields.includes("DHA")?"<":"")+p.dha+' mg/kg</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.belowLimitFields.includes("MG")?"<":"")+p.mgo+' mg/kg</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.dhaMgoRatio==null?"\u2014":(p.belowLimitFields.includes("Ratio")?"<":"")+p.dhaMgoRatio)+'</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.belowLimitFields.includes("NPA")?"<":"")+p.npa+'</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.belowLimitFields.includes("HMF")?"<":"")+p.hmf+' mg/kg</span></td>' +
                '<td class="readonly"><span class="cell-pad">'+(p.forecastTable?"\u2713 found"+(p.forecastTable.lab?" ("+escapeAttr(p.forecastTable.lab)+")":""):"\u2014")+'</span></td>' +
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
