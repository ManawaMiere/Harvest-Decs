const fs = require('fs');
const path = require('path');
const { PDFDocument } = require('pdf-lib');

const TEMPLATE_PATH = path.join(__dirname, 'templates', 'harvest-declaration-template.pdf');

// Exact field names from the real fillable PDF (Harvest_Declaration_14_
// February_2022_fillable_form.pdf) -- confirmed via pypdf field/position
// inspection, not guessed. Checkbox Yes/No pairs and which Explanation
// field belongs to which declaration were confirmed by each field's X/Y
// position on the page (Yes column is the lower X, i.e. left; No is
// higher X, right; explanations sit directly below their declaration's
// checkbox row) -- declarations (d) and (e) have no explanation field in
// the real form, matching the source document's own text (only a, b, c
// prompt for further detail on "No").
const ROW_FIELD_KEYS = [
  "Product type Use one row for each day of harvestRow",
  "Quantity In kgs or the number of supers boxes etcRow",
  "Identified as optional For beekeepers traceability useRow",
  "Apiary sites identification codeRow",
  "Place of honey gathering mandatory for export to China Refer to the China OMARRow",
  "Date of harvest Use one row for each day of harvestRow",
];

const DECLARATION_CHECKBOXES = {
  declA: { yes: "Check Box3", no: "Check Box5", explanation: "Explanation 1" },
  declB: { yes: "Check Box4", no: "Check Box7", explanation: "Explanation 2" },
  declC: { yes: "Check Box1", no: "Check Box6", explanation: "Explanation 3" },
  declD: { yes: "Check Box8", no: "Check Box2" },
  declE: { yes: "Check Box11", no: "Check Box10" },
};

// pdf-lib's own text-auto-sizing (used whenever a field's font size isn't
// set explicitly) scales purely off the field's HEIGHT, ignoring width
// and text length entirely -- confirmed by inspecting a real generated
// PDF's appearance stream directly: a 41pt-tall, 75pt-WIDE consignment
// table cell got a 25pt font for the word "Honey", wildly oversized for
// that narrow a column even though the field's height alone "justified"
// it to pdf-lib's heuristic. The original form's own default appearance
// actually specifies font size 0 (the real PDF-spec convention for
// "auto-shrink to fit"), which pdf-lib doesn't implement -- so the fix
// is to stop relying on its heuristic altogether and set an explicit,
// sensible fixed size per field instead. Narrower fields (the
// consignment table's cells) get a smaller size than the wider
// header/signature fields, chosen to comfortably fit realistic content
// without overflowing.
const HEADER_FONT_SIZE = 10;
const ROW_FONT_SIZE = 8.5;

function setTextIfExists(form, name, value, fontSize) {
  try {
    const field = form.getTextField(name);
    field.setText(value == null ? "" : String(value));
    field.setFontSize(fontSize || HEADER_FONT_SIZE);
  } catch (e) {
    // A genuinely missing field would be a real problem, but this keeps
    // one unexpected name from taking down the whole export -- surfaces
    // as a blank field rather than a crash.
  }
}

// Determines the image type from a data URL (e.g. "data:image/png;base64,...")
// so the right pdf-lib embed method is used -- falls back to PNG if the
// mime type is missing or unrecognized, matching the same fallback
// harvest-declaration.js (the .docx export) already uses for consistency
// between the two export paths.
function extForMimeOrDataUrl(base64) {
  const m = base64.match(/^data:image\/(\w+);base64,/);
  if (m) return m[1] === "jpg" ? "jpeg" : m[1];
  return "png";
}
function base64ToBytes(base64) {
  const commaIdx = base64.indexOf(",");
  const raw = commaIdx >= 0 ? base64.slice(commaIdx + 1) : base64;
  return Buffer.from(raw, "base64");
}

// Draws an actual signature IMAGE onto the page at the given text field's
// real position, then removes that field from the form so its own
// (otherwise now-empty) widget box doesn't render on top of the image --
// AcroForm field widgets are a separate annotation layer that most PDF
// viewers draw above the page content, so leaving the field in place
// would risk the image being obscured or an empty editable box floating
// over it.
//
// This exists because the PDF export previously only ever wrote the
// signer's typed NAME as text into this field, never the actual
// signature image -- even when one had been uploaded and saved via the
// "Upload signature" feature -- while the .docx export path (see
// insertSignatureImage in harvest-declaration.js) already correctly
// embeds the real image. The field's own "plain text fields can't hold
// an image as their value" limitation is real, but that only rules out
// setting the image AS the field's value -- drawing an image onto the
// page at the field's own coordinates, then removing the now-redundant
// field, sidesteps that limitation entirely and is a standard PDF
// technique for this exact situation.
async function drawSignatureImageOverField(pdfDoc, form, fieldName, base64DataUrl) {
  let field;
  try { field = form.getTextField(fieldName); } catch (e) { return; }
  const widgets = field.acroField.getWidgets();
  if (widgets.length === 0) return;
  const widget = widgets[0];
  const rect = widget.getRectangle();
  const pageRef = widget.P();
  const page = pdfDoc.getPages().find(p => p.ref === pageRef);
  if (!page) return;

  const ext = extForMimeOrDataUrl(base64DataUrl);
  const bytes = base64ToBytes(base64DataUrl);
  let image;
  try {
    image = ext === "jpeg" ? await pdfDoc.embedJpg(bytes) : await pdfDoc.embedPng(bytes);
  } catch (e) {
    // A corrupt/unsupported image file shouldn't take down the whole
    // export -- falls through to leaving the field as-is (empty, since
    // setTextIfExists is never called for this field once an image was
    // attempted), same graceful-degradation approach as setTextIfExists.
    return;
  }

  // Fills the field's box completely (both width and height, small
  // padding), rather than preserving the source image's original aspect
  // ratio -- deliberately, per explicit confirmation against a real
  // reference (Jim's own manually-signed copy of this exact form).
  // Signature images from a signature pad/photo are typically a much
  // squarer/taller shape than this field's own proportions (the field
  // itself is ~168 x 24pt, roughly 7:1 wide; a typical signature capture
  // is closer to 1.3-1.6:1) -- and this field has essentially zero room
  // to grow taller (it sits wedged directly against the row above and
  // below on the real form, ~2pt gap each side), so strict aspect-ratio
  // preservation was scaling almost entirely off the tiny height,
  // leaving most of the box's width empty and the signature reading as
  // small and thin. Filling the box uses all the space actually
  // available and reads as a normal, appropriately-sized signature --
  // confirmed by comparing against Jim's own reference copy, where the
  // signature was filled in at a similarly generous size, not kept to
  // its original proportions either.
  const drawWidth = rect.width - 4;
  const drawHeight = rect.height - 4;
  page.drawImage(image, {
    x: rect.x + (rect.width - drawWidth) / 2,
    y: rect.y + (rect.height - drawHeight) / 2,
    width: drawWidth,
    height: drawHeight,
  });

  form.removeField(field);
}

// data shape: same as generateHarvestDeclaration (harvest-declaration.js,
// the .docx export) -- specNumber isn't used here (that belongs to
// Packing Spec), but everything else lines up: beekeeperName,
// beekeeperAddress, beekeeperListingId, beekeeperIdCode, operatorName,
// operatorAddress, operatorRmpId, rows[] (up to 7 -- the real paper form
// only has 7 row slots, so any rows beyond the 7th are simply not
// representable here and are dropped, unlike the .docx export's
// unlimited repeating table), declAYes/declANo/declAExplanation through
// declEYes/declENo, declarationDate, harvestDeclarationNumber,
// beekeeperSignatureBase64/operatorSignatureBase64 (optional, data URL or
// raw base64 -- when present, the real signature image is drawn onto the
// page at the signature field's own position, same as the .docx export
// already does; see drawSignatureImageOverField's own comment for why
// that's a page-content draw rather than the field's text value. Falls
// back to leaving the field blank, same as before, when no signature has
// been uploaded yet).
// Returns a Buffer of the finished, filled PDF.
async function generateHarvestDeclarationPdf(data) {
  const templateBytes = fs.readFileSync(TEMPLATE_PATH);
  const pdfDoc = await PDFDocument.load(templateBytes);
  const form = pdfDoc.getForm();

  setTextIfExists(form, "Beekeeper name", data.beekeeperName);
  setTextIfExists(form, "Beekeeping business address owner of hives", data.beekeeperAddress);
  setTextIfExists(form, "Beekeeper listing ID as assigned by MPI or the relevant RMP ID or Food Act riskbased measure ID", data.beekeeperListingId);
  setTextIfExists(form, "Beekeeper identification code as contained in the Apiarist Register operated under the American Foulbrood Pest Management Plan", data.beekeeperIdCode);
  setTextIfExists(form, "Processingextraction Operator name", data.operatorName);
  setTextIfExists(form, "Operator business address", data.operatorAddress);
  setTextIfExists(form, "RMP ID or Food Act ID", data.operatorRmpId);

  const rows = (data.rows || []).slice(0, 7);
  rows.forEach((row, idx) => {
    const rowNum = idx + 1;
    const values = [row.productType, row.numberOfBoxes ? (row.numberOfBoxes + (row.boxType ? " x " + row.boxType : "")) : row.boxType, row.identifiedAs, row.apiaryCode, row.placeOfGathering, row.harvestDate];
    ROW_FIELD_KEYS.forEach((keyPrefix, colIdx) => {
      setTextIfExists(form, keyPrefix + rowNum, values[colIdx], ROW_FONT_SIZE);
    });
  });

  Object.keys(DECLARATION_CHECKBOXES).forEach(declKey => {
    const cfg = DECLARATION_CHECKBOXES[declKey];
    const isYes = !!data[declKey + "Yes"];
    try {
      const yesBox = form.getCheckBox(cfg.yes);
      const noBox = form.getCheckBox(cfg.no);
      if (isYes) { yesBox.check(); noBox.uncheck(); }
      else { yesBox.uncheck(); noBox.check(); }
    } catch (e) { /* checkbox missing -- leave both unset rather than crash */ }
    if (cfg.explanation) {
      setTextIfExists(form, cfg.explanation, data[declKey + "Explanation"]);
    }
  });

  setTextIfExists(form, "Date", data.declarationDate);
  setTextIfExists(form, "Harvest declaration number as assigned by the processingextraction Operator", data.harvestDeclarationNumber);
  setTextIfExists(form, "Date_2", data.declarationDate);

  // Real signature image if one was uploaded and saved (see
  // drawSignatureImageOverField's own comment for why this replaces the
  // field entirely rather than just setting its text) -- falls back to
  // the typed name in the plain text field when no image is available,
  // same as before, so a declaration can still be exported before a
  // signature has been uploaded.
  if (data.beekeeperSignatureBase64) {
    await drawSignatureImageOverField(pdfDoc, form, "Beekeeper signature", data.beekeeperSignatureBase64);
  } else {
    setTextIfExists(form, "Beekeeper signature", "");
  }
  if (data.operatorSignatureBase64) {
    await drawSignatureImageOverField(pdfDoc, form, "Processingextraction Operator signature", data.operatorSignatureBase64);
  } else {
    setTextIfExists(form, "Processingextraction Operator signature", "");
  }

  return Buffer.from(await pdfDoc.save());
}

module.exports = { generateHarvestDeclarationPdf };
