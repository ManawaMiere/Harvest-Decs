const fs = require('fs');
const path = require('path');
const PizZip = require('pizzip');
const Docxtemplater = require('docxtemplater');

const TEMPLATE_PATH = path.join(__dirname, 'templates', 'harvest-declaration-template.docx');

// Replaces a plain-text marker (e.g. "SIGNATURE_PLACEHOLDER_BEEKEEPER")
// inside word/document.xml with a real embedded image: adds the image
// bytes to word/media/, registers a relationship for it in
// word/_rels/document.xml.rels, then swaps the marker's whole <w:r> run
// for a <w:drawing> run referencing that relationship. Standard OOXML
// technique, deliberately not dependent on a third-party "docx image
// module" package -- the free ones available on npm are unmaintained and
// incompatible with current docxtemplater versions (confirmed during
// development: docxtemplater-image-module-free throws on docxtemplater
// 3.x because it calls an API the library no longer exports). The
// SIGNATURE_PLACEHOLDER_* markers (not docxtemplater {tag} syntax) are
// deliberate too -- docxtemplater's own {%name} syntax is reserved for
// its image-module convention and renders as "undefined" without one
// loaded, so a plain non-delimited string is used instead and swapped
// out in this separate pass, after docxtemplater's own render.
function insertSignatureImage(zip, marker, imageBuffer, imageExt, widthEmu, heightEmu) {
  const mediaFileName = `signature_${marker.toLowerCase()}.${imageExt}`;
  zip.file(`word/media/${mediaFileName}`, imageBuffer);

  // BUG FIX (2026-08-08): a signature uploaded as PNG (jpeg was the only
  // extension the template originally shipped with, from its own
  // placeholder images) produced a media part with NO corresponding
  // entry in [Content_Types].xml -- an OPC package is invalid per spec
  // if any part's content type can't be resolved, and Word's strict
  // parser rejected it outright with "Word found unreadable content."
  // Confirmed independently two ways: python-docx raising "no content
  // type for partname" on the exact same file, and grep showing zero
  // <Default Extension="png"...> entries in a real broken export.
  // Registers the extension's content type if it isn't already declared
  // -- handles any image type, not just the specific one that happened
  // to trigger this, and is a no-op if a later signature reuses an
  // extension already registered by an earlier one in the same export.
  const contentTypesPath = '[Content_Types].xml';
  let contentTypesXml = zip.file(contentTypesPath).asText();
  const extLower = imageExt.toLowerCase();
  const alreadyDeclared = new RegExp(`<Default Extension="${extLower}"`, 'i').test(contentTypesXml);
  if (!alreadyDeclared) {
    const mimeType = extLower === 'jpg' ? 'image/jpeg' : `image/${extLower}`;
    const defaultEntry = `<Default Extension="${extLower}" ContentType="${mimeType}"/>`;
    contentTypesXml = contentTypesXml.replace('</Types>', defaultEntry + '</Types>');
    zip.file(contentTypesPath, contentTypesXml);
  }

  const relsPath = 'word/_rels/document.xml.rels';
  let relsXml = zip.file(relsPath).asText();
  const relIds = [...relsXml.matchAll(/Id="rId(\d+)"/g)].map(m => parseInt(m[1], 10));
  const newRelId = 'rId' + (Math.max(0, ...relIds) + 1);
  const relEntry = `<Relationship Id="${newRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${mediaFileName}"/>`;
  relsXml = relsXml.replace('</Relationships>', relEntry + '</Relationships>');
  zip.file(relsPath, relsXml);

  let docXml = zip.file('word/document.xml').asText();
  const drawingXml =
    `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${widthEmu}" cy="${heightEmu}"/>` +
    `<wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="1" name="${marker}"/>` +
    `<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="1" name="${marker}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${newRelId}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${widthEmu}" cy="${heightEmu}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

  const runRegex = new RegExp(`<w:r>(?:(?!</w:r>).)*?${marker}(?:(?!</w:r>).)*?</w:r>`, 's');
  if (!runRegex.test(docXml)) {
    // Marker missing entirely means no signature was provided for this
    // slot -- leave the cell as whatever plain text is already there
    // (blank) rather than throwing, since a signature is optional at
    // export time (someone may not have uploaded one yet).
    return;
  }
  docXml = docXml.replace(runRegex, drawingXml);
  zip.file('word/document.xml', docXml);
}

function base64ToBuffer(base64) {
  const commaIdx = base64.indexOf(',');
  const raw = commaIdx >= 0 ? base64.slice(commaIdx + 1) : base64;
  return Buffer.from(raw, 'base64');
}

function extForMimeOrDataUrl(base64) {
  const m = base64.match(/^data:image\/(\w+);base64,/);
  if (m) return m[1] === 'jpg' ? 'jpeg' : m[1];
  return 'png';
}

// data shape:
//   { beekeeperName, beekeeperAddress, beekeeperListingId, beekeeperIdCode,
//     operatorName, operatorAddress, operatorRmpId,
//     rows: [{productType, boxType, numberOfBoxes, identifiedAs, apiaryCode, placeOfGathering, harvestDate}, ...],
//     declAYes, declANo, declAExplanation, declBYes, declBNo, ... declEYes, declENo,
//     declarationDate, harvestDeclarationNumber,
//     beekeeperSignatureBase64 (optional, data URL or raw base64),
//     operatorSignatureBase64 (optional) }
// Returns a Buffer of the finished .docx file.
function generateHarvestDeclaration(data) {
  const content = fs.readFileSync(TEMPLATE_PATH, 'binary');
  const zip = new PizZip(content);
  const doc = new Docxtemplater(zip, { paragraphLoop: true, linebreaks: true });

  doc.render({
    beekeeperName: data.beekeeperName || '',
    beekeeperAddress: data.beekeeperAddress || '',
    beekeeperListingId: data.beekeeperListingId || '',
    beekeeperIdCode: data.beekeeperIdCode || '',
    operatorName: data.operatorName || '',
    operatorAddress: data.operatorAddress || '',
    operatorRmpId: data.operatorRmpId || '',
    rows: data.rows && data.rows.length ? data.rows : [{
      productType: '', boxType: '', numberOfBoxes: '', identifiedAs: '', apiaryCode: '', placeOfGathering: '', harvestDate: '',
    }],
    declAYes: data.declAYes || '', declANo: data.declANo || '', declAExplanation: data.declAExplanation || '',
    declBYes: data.declBYes || '', declBNo: data.declBNo || '',
    declCYes: data.declCYes || '', declCNo: data.declCNo || '',
    declDYes: data.declDYes || '', declDNo: data.declDNo || '',
    declEYes: data.declEYes || '', declENo: data.declENo || '',
    declarationDate: data.declarationDate || '',
    harvestDeclarationNumber: data.harvestDeclarationNumber || '',
  });

  const outZip = doc.getZip();

  // Original signature images in the real samples are roughly 0.87in x
  // 0.32in (beekeeper) and 0.76in x 0.32in (operator) -- matched here so
  // an uploaded signature doesn't look stretched or tiny relative to the
  // rest of the form. 914400 EMU per inch (the standard OOXML unit).
  if (data.beekeeperSignatureBase64) {
    insertSignatureImage(outZip, 'SIGNATURE_PLACEHOLDER_BEEKEEPER',
      base64ToBuffer(data.beekeeperSignatureBase64), extForMimeOrDataUrl(data.beekeeperSignatureBase64),
      Math.round(0.87 * 914400), Math.round(0.32 * 914400));
  }
  if (data.operatorSignatureBase64) {
    insertSignatureImage(outZip, 'SIGNATURE_PLACEHOLDER_OPERATOR',
      base64ToBuffer(data.operatorSignatureBase64), extForMimeOrDataUrl(data.operatorSignatureBase64),
      Math.round(0.76 * 914400), Math.round(0.32 * 914400));
  }

  return outZip.generate({ type: 'nodebuffer' });
}

module.exports = { generateHarvestDeclaration };
