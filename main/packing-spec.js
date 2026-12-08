const fs = require('fs');
const path = require('path');
const PizZip = require('pizzip');
const Docxtemplater = require('docxtemplater');

const TEMPLATE_PATH = path.join(__dirname, 'templates', 'packing-spec-template.docx');

const BBD_MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
function formatBbd(isoDate) {
  if (!isoDate) return "";
  const d = new Date(isoDate + "T00:00:00");
  if (isNaN(d.getTime())) return isoDate;
  return BBD_MONTHS[d.getMonth()] + " " + d.getFullYear();
}

// The Pack & Label table in the template is a fixed 9-column table
// (Varietal, Size, Units/Shipper, Unlabelled Shippers/Units, NZ-labelled
// Shippers/Units, Total Shippers/Units) -- docxtemplater's row loop
// ({#packLines}...{/packLines}) handles rows fine, but has no built-in
// way to conditionally hide a whole COLUMN across every row. This strips
// the Unlabelled and/or NZ-labelled column PAIRS (never split apart --
// a shippers count without its matching units count isn't meaningful)
// from the header rows and the templated data row when every packLine
// has nothing in them, e.g. a batch that's 100% NZ-labelled with no
// unlabelled stock at all (the common case -- see the real screenshot
// this was built against).
//
// This only removes whole column PAIRS that are entirely unused across
// every line -- Varietal/Size/Units-per-Shipper/Totals are always kept.
// It never touches the "China" case: there's no China column in this
// template at all (China quantities get their own labelled row instead,
// see jarsRowsToPackLines in the renderer), so there's nothing to trim
// there.
//
// Deliberately conservative: every step is guarded by a structural
// assertion (expected table/row/cell counts) matching the ONE known
// template this ships with. If any of those don't hold -- the template
// file changed, or the assumptions here are wrong for some reason -- this
// bails out and returns the document completely untouched rather than
// risk producing a corrupt .docx. Losing the "hide empty columns" nicety
// is a much smaller problem than a Packing Spec that won't open in Word.
function stripUnusedPackLineColumns(documentXml, packLines) {
  try {
    const tblOpenMatches = [...documentXml.matchAll(/<w:tbl>/g)];
    const tblCloseMatches = [...documentXml.matchAll(/<\/w:tbl>/g)];
    // The Pack & Label table is the only genuinely nested <w:tbl> in the
    // document (the outer spec table uses <w:tblPrEx> row-level overrides
    // instead of its own separate <w:tbl>), so there are exactly 2 <w:tbl>
    // opens/closes total: the outer document table, and this one nested
    // inside its "Pack & Label" cell.
    if (tblOpenMatches.length !== 2 || tblCloseMatches.length !== 2) return documentXml;
    const nestedOpen = tblOpenMatches[1].index;
    const nestedCloseMatch = tblCloseMatches.find(m => m.index > nestedOpen);
    if (!nestedCloseMatch) return documentXml;
    const nestedClose = nestedCloseMatch.index + '</w:tbl>'.length;

    const before = documentXml.slice(0, nestedOpen);
    const tableXml = documentXml.slice(nestedOpen, nestedClose);
    const after = documentXml.slice(nestedClose);

    const gridCols = [...tableXml.matchAll(/<w:gridCol[^/]*\/>/g)].map(m => m[0]);
    const rowMatches = [...tableXml.matchAll(/<w:tr\b[\s\S]*?<\/w:tr>/g)];
    if (gridCols.length !== 9 || rowMatches.length !== 3) return documentXml;

    const groupHeaderRow = rowMatches[0][0];
    const subHeaderRow = rowMatches[1][0];
    const dataRow = rowMatches[2][0];
    const groupHeaderTcs = [...groupHeaderRow.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(m => m[0]);
    const subHeaderTcs = [...subHeaderRow.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(m => m[0]);
    const dataTcs = [...dataRow.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map(m => m[0]);
    if (groupHeaderTcs.length !== 6 || subHeaderTcs.length !== 9 || dataTcs.length !== 9) return documentXml;

    // Column order (0-indexed, matches gridCols/subHeaderTcs/dataTcs):
    // 0 Varietal, 1 Size, 2 Units/Shipper, 3 Unlabelled-Shippers,
    // 4 Unlabelled-Units, 5 NZ-Shippers, 6 NZ-Units, 7 Total-Shippers,
    // 8 Total-Units.
    const hasAny = (key) => packLines.some(l => Number(l[key] || 0) !== 0);
    const removeIdx = new Set();
    if (!hasAny('unlabelledShippers') && !hasAny('unlabelledUnits')) { removeIdx.add(3); removeIdx.add(4); }
    if (!hasAny('nzLabelledShippers') && !hasAny('nzLabelledUnits')) { removeIdx.add(5); removeIdx.add(6); }
    if (removeIdx.size === 0) return documentXml; // nothing unused -- leave the document exactly as-is

    // Group-header row: 6 cells for 9 columns (colspan=2 on the 3 grouped
    // headers) -- cols 3-4 map to group-cell 3 ("Unlabelled"), cols 5-6
    // map to group-cell 4 ("Label for NZ market"). Removing a group cell
    // requires BOTH its columns marked for removal, which is always true
    // by construction above (3&4 / 5&6 are only ever added together).
    const removeUnlabelledGroup = removeIdx.has(3) && removeIdx.has(4);
    const removeNzGroup = removeIdx.has(5) && removeIdx.has(6);
    const newGroupHeaderTcs = groupHeaderTcs.filter((_, i) => {
      if (i === 3 && removeUnlabelledGroup) return false;
      if (i === 4 && removeNzGroup) return false;
      return true;
    });
    const newSubHeaderTcs = subHeaderTcs.filter((_, i) => !removeIdx.has(i));
    const newDataTcs = dataTcs.filter((_, i) => !removeIdx.has(i));
    const newGridCols = gridCols.filter((_, i) => !removeIdx.has(i));

    const rebuildRow = (rowXml, tcs) => {
      const firstTc = rowXml.indexOf('<w:tc>');
      const lastTcEnd = rowXml.lastIndexOf('</w:tc>') + '</w:tc>'.length;
      return rowXml.slice(0, firstTc) + tcs.join('') + rowXml.slice(lastTcEnd);
    };
    const newGroupHeaderRow = rebuildRow(groupHeaderRow, newGroupHeaderTcs);
    const newSubHeaderRow = rebuildRow(subHeaderRow, newSubHeaderTcs);
    const newDataRow = rebuildRow(dataRow, newDataTcs);

    const gridStart = tableXml.indexOf('<w:tblGrid>') + '<w:tblGrid>'.length;
    const gridEnd = tableXml.indexOf('</w:tblGrid>');
    const newTableXml =
      tableXml.slice(0, gridStart) + newGridCols.join('') + tableXml.slice(gridEnd, rowMatches[0].index) +
      newGroupHeaderRow + newSubHeaderRow + newDataRow +
      tableXml.slice(rowMatches[2].index + rowMatches[2][0].length);

    return before + newTableXml + after;
  } catch (err) {
    return documentXml; // never let this optional trimming step break the export
  }
}

// data shape:
//   { specNumber, specDate, batchCode, summaryDescription, drumsToMixText,
//     honeyTests, processing, jarsAndLids, labelsAndLabelling, awardLabel,
//     bestBeforeDate (ISO date, formatted here into "Mon YYYY"),
//     mgo, palletAndDestination, timing,
//     packLines: [{varietal, size, unitsPerShipper, nzLabelledShippers,
//       nzLabelledUnits, unlabelledShippers, unlabelledUnits}, ...] }
// Returns a Buffer of the finished .docx file. Totals (Total Pack
// Shippers/Units) are computed here from NZ + Unlabelled, matching every
// real sample's own "Total Pack" column exactly -- not something the
// caller needs to pre-compute.
function generatePackingSpec(data) {
  const content = fs.readFileSync(TEMPLATE_PATH, 'binary');
  const zip = new PizZip(content);

  const packLines = (data.packLines || []).map(line => {
    const nzShippers = Number(line.nzLabelledShippers || 0);
    const nzUnits = Number(line.nzLabelledUnits || 0);
    const unlabelledShippers = Number(line.unlabelledShippers || 0);
    const unlabelledUnits = Number(line.unlabelledUnits || 0);
    return {
      varietal: line.varietal || '',
      size: line.size || '',
      unitsPerShipper: line.unitsPerShipper != null ? line.unitsPerShipper : '',
      nzLabelledShippers: nzShippers || '',
      nzLabelledUnits: nzUnits || '',
      unlabelledShippers: unlabelledShippers || '',
      unlabelledUnits: unlabelledUnits || '',
      totalShippers: (nzShippers + unlabelledShippers) || '',
      totalUnits: (nzUnits + unlabelledUnits) || '',
    };
  });
  const finalPackLines = packLines.length ? packLines : [{
    varietal: '', size: '', unitsPerShipper: '', nzLabelledShippers: '', nzLabelledUnits: '',
    unlabelledShippers: '', unlabelledUnits: '', totalShippers: '', totalUnits: '',
  }];

  // Only include columns that actually contain data -- trimmed BEFORE
  // handing the zip to Docxtemplater, working directly on the raw
  // template XML (docxtemplater's own templating only loops rows, so
  // conditional columns need this separate pass).
  const documentXml = zip.file('word/document.xml').asText();
  zip.file('word/document.xml', stripUnusedPackLineColumns(documentXml, finalPackLines));

  const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true });
  doc.render({
    specNumber: data.specNumber || '',
    specDate: data.specDate || '',
    batchCode: data.batchCode || '',
    summaryDescription: data.summaryDescription || '',
    drumsToMixText: data.drumsToMixText || '',
    honeyTests: data.honeyTests || '',
    processing: data.processing || '',
    jarsAndLids: data.jarsAndLids || '',
    labelsAndLabelling: data.labelsAndLabelling || '',
    awardLabel: data.awardLabel || '',
    bbdFormatted: formatBbd(data.bestBeforeDate),
    mgo: data.mgo || '',
    palletAndDestination: data.palletAndDestination || '',
    timing: data.timing || '',
    packLines: finalPackLines,
  });

  return doc.getZip().generate({ type: 'nodebuffer' });
}

module.exports = { generatePackingSpec, formatBbd, stripUnusedPackLineColumns };
