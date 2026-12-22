"use strict";

/* ============================= GRID RENDERING ============================= */

// Row-expansion state for the frozen-columns/expandable-detail-row grid
// layout (design-decisions-log.md #24) -- which rows currently have their
// detail panel open. Reset whenever the pallet or tab changes (alongside
// the other per-view UI state), same as everything else in `state`.
let expandedRowIds = new Set();
function toggleRowDetail(rowId){
  if(expandedRowIds.has(rowId)) expandedRowIds.delete(rowId); else expandedRowIds.add(rowId);
  renderWorkspace();
}

function renderGridTable(mod, rows){
  const frozenCols = mod.columns.filter(c=>c.frozen);
  const collapsedCols = mod.columns.filter(c=>!c.frozen);
  const hasDetail = collapsedCols.length > 0;

  let html = '<table class="grid"><thead><tr>';
  if(hasDetail) html += '<th class="col-expand-toggle"></th>';
  frozenCols.forEach(c=> html += '<th style="min-width:'+c.width+'px">'+c.label+'</th>');
  html += '<th style="width:96px"></th></tr></thead><tbody>';

  rows.slice().reverse().forEach(r=> html += renderRow(mod, r, frozenCols, collapsedCols, hasDetail));

  html += '</tbody></table>';
  return html;
}

function renderRow(mod, row, frozenCols, collapsedCols, hasDetail){
  const isOpen = expandedRowIds.has(row.id);
  let html = '<tr data-row-id="'+row.id+'"'+(row.isPlaceholder?' class="row-placeholder"':'')+'>';
  if(hasDetail){
    html += '<td class="col-expand-toggle"><button class="expand-btn'+(isOpen?" open":"")+'" title="'+(isOpen?"Collapse":"Expand")+' details" onclick="toggleRowDetail('+jsStr(row.id)+')">'+ICONS.chevronRight+'</button></td>';
  }
  frozenCols.forEach(c=>{ html += renderCell(c, row); });
  // Placeholder rows (untested drums on this tank) have nothing saved yet
  // to edit or delete -- clicking them opens the same form as "New",
  // just pre-filled to that drum, so there's a single Add-test action
  // instead of the usual Edit/Delete pair.
  html += '<td class="actions"><div class="row-actions">' +
    (row.isPlaceholder
      ? '<button class="icon-btn" title="Add test for this drum" onclick="openForm(\''+state.activeTab+'\','+jsStr(row.id)+')">'+ICONS.plus+'</button>'
      : (mod===MODULES.harvest ? '<button class="icon-btn split" title="Split harvest" onclick="requestSplitHarvest('+jsStr(row.id)+')">'+ICONS.split+'</button>' : '') +
        (row.pdfAttachmentId ? '<button class="icon-btn" title="View lab report PDF" onclick="openTutinPdfPreview('+jsStr(row.pdfAttachmentId)+')">'+ICONS.file+'</button>' : '') +
        (row.pdfAttachmentId ? '<button class="icon-btn" title="Download lab report PDF" onclick="downloadLabPdfAttachmentById('+jsStr(row.pdfAttachmentId)+')">'+ICONS.download+'</button>' : '') +
        (row.forecastTableJson ? '<button class="icon-btn" title="View lab forecast table" onclick="openLabForecastPreview('+jsStr(row.id)+')">'+ICONS.form+'</button>' : '') +
        '<button class="icon-btn edit" title="Edit in form" onclick="openForm(\''+state.activeTab+'\','+jsStr(row.id)+')">'+ICONS.pencil+'</button>' +
        '<button class="icon-btn danger" title="Delete" onclick="deleteRow(\''+state.activeTab+'\','+jsStr(row.id)+')">'+ICONS.trash+'</button>'
    ) +
    '</div></td></tr>';
  if(hasDetail){
    const colspan = frozenCols.length + 2; // + toggle column + actions column
    html += '<tr class="detail-row'+(isOpen?" open":"")+'" data-detail-for="'+row.id+'"><td colspan="'+colspan+'"><div class="detail-grid">' +
      collapsedCols.map(c=>renderDetailField(c, row)).join("") +
    '</div></td></tr>';
  }
  return html;
}

// All cells are read-only display now (item 3 -- see design-decisions-log.md
// #23): every column type renders as formatted plain text inside the same
// `.readonly`/`cell-pad` treatment the computed columns already used, rather
// than the input/select elements this used to render. Creating, editing,
// splitting, and deleting a record now happens exclusively through the
// dedicated buttons (New Harvest/Extraction/Weight, Edit in form, Split,
// Delete) -- never by clicking directly into a grid cell.
//
// cellContent() holds the actual per-type formatting logic, shared between
// the frozen main-row cells (renderCell) and the collapsed detail-row
// fields (renderDetailField) -- see design-decisions-log.md #24.
function cellContent(col, row){
  const val = row[col.key];
  switch(col.type){
    case "bool":
      return val ? "Yes" : "No";
    case "apiarySelect":
      return escapeAttr(apiaryLabel(val));
    case "lookupCombo":
    case "select":
    case "text":
      return val==null || val==="" ? "\u2014" : escapeAttr(String(val));
    case "number":
      return val==null ? "0" : val;
    case "date":
      return fmtDateOrDash(val);
    case "harvestSelect": {
      const hr = harvestRecord(val);
      return hr ? escapeAttr(hr.honeyType+" @ "+apiaryLabel(hr.apiarySiteId)+" \u00b7 "+fmtDate(hr.harvestDate)) : "\u2014";
    }
    case "extractionSelect": {
      const ee = db.extractionEvents.find(e=>e.id===val);
      return ee ? escapeAttr("Tank "+ee.tankNumber+" \u00b7 "+fmtDate(ee.extractionDate)+" \u00b7 "+ee.boxesExtracted+" boxes") : "\u2014";
    }
    case "drumSelect": {
      const d = db.drums.find(d=>d.id===val);
      return d ? escapeAttr("Tank "+(d.tankNumber||"\u2014")+" \u00b7 Drum "+(d.drumNumber||d.id)) : "\u2014";
    }
    case "pdfAttach": {
      const att = val ? db.labPdfAttachments.find(a=>a.id===val) : null;
      return att ? escapeAttr(att.fileName) : "\u2014";
    }
    case "forecastTableStatus": {
      // val is forecastTableJson (a JSON string or null) -- same
      // "\u2713 found (lab name)" wording the PDF-import review screen
      // already uses, so a row's status reads the same whether you're
      // looking at the import review or the saved grid afterward.
      if(!val) return "\u2014";
      let parsed = null;
      try { parsed = JSON.parse(val); } catch(e) { parsed = null; }
      return parsed ? escapeAttr("\u2713 found"+(parsed.lab ? " ("+parsed.lab+")" : "")) : "\u2014";
    }
    case "multiSelect": {
      let arr = [];
      try { arr = JSON.parse(val || "[]"); } catch(e) { arr = []; }
      return arr.length ? escapeAttr(arr.join(", ")) : "\u2014";
    }
    case "computedTutinPassFail": {
      const result = row.tutinResult;
      const limit = Number(row.mrlTutinLimit||0);
      if(result==null || result==="") return "\u2014";
      // MRL-Tutin limit of exactly 1000 is a deliberate marker, not a
      // real MRL -- the actual legal MRL for tutin is always 0.7 mg/kg,
      // so 1000 can never occur from a genuine lab result. Reused (per
      // explicit confirmation) to flag drums that don't need tutin
      // testing because they were harvested before 31 December (see the
      // Food (Tutin in Honey) Standard 2016's Option 2), rather than
      // adding a whole new database column for the same outcome.
      if(limit===1000) return "PassDec31";
      return Number(result) <= limit ? "Pass" : "Fail";
    }
    case "computedRemaining": {
      const hr = harvestRecord(row.harvestRecordId);
      if(!hr) return "\u2014";
      const used = extractedSoFar(row.harvestRecordId, row.id) + Number(row.boxesExtracted||0) + Number(row.boxesNotExtracted||0);
      const remaining = hr.numberOfBoxes - used;
      return remaining+' of '+hr.numberOfBoxes;
    }
    case "computedNet": {
      const net = Number(row.fullBoxWeightKg||0) - Number(row.wetBoxWeightKg||0);
      return fmt(net,1);
    }
    case "computedTotalNet": {
      const total = totalNetWeightForWeightRow(row);
      return fmt(total,1);
    }
    default:
      return val==null?"\u2014":val;
  }
}

function renderCell(col, row){
  return '<td class="readonly"><span class="cell-pad">'+cellContent(col, row)+'</span></td>';
}

function renderDetailField(col, row){
  return '<div class="detail-field"><span class="k">'+escapeAttr(col.label)+'</span><span class="v">'+cellContent(col, row)+'</span></div>';
}

// Maps each MODULES key to its backing db array. findRow() used to be a
// hardcoded ternary (harvest / extraction / else-boxWeights) that silently
// missed any module added after Weights -- Drums fell through to
// db.boxWeights and "Edit in form" on an existing drum quietly failed to
// find its row. Table-driven so adding a module (e.g. Tutin) can't
// reintroduce the same bug by omission.
const MODULE_ARRAY_KEY = {
  harvest: 'harvestRecords', extraction: 'extractionEvents', weights: 'boxWeights',
  drums: 'drums', tutin: 'tutinTests', threeInOne: 'threeInOneTests', pollen: 'pollenTests',
  otherTest: 'otherTests',
};
function findRow(moduleKey, id){
  const arr = db[MODULE_ARRAY_KEY[moduleKey]] || [];
  return arr.find(r=>String(r.id)===String(id));
}
