"use strict";

/* ============================= DOCUMENTS (TANK FILE ATTACHMENTS) ============================= */

// A completely different feature from the Tutin/3in1/Pollen "Import from
// PDF" flows elsewhere in the app: those PARSE a file's contents into
// structured test-result fields. This one does the opposite on purpose
// -- it stores the file exactly as uploaded and never reads a byte of
// it, for the case where you just need the original document (an
// invoice, correspondence, a certificate that isn't a lab test result,
// etc.) kept alongside a tank's other records, not turned into data.
// Linked by tank_number, same "applies to every drum on that tank"
// convention the PDF imports already use -- see drumsForTank.

let documentUploadState = null; // {mode: 'new'} | {mode: 'replace', attachmentId} while a file input is pending

function documentsForTank(tankNumber){
  return db.tankDocumentAttachments.filter(a=>a.tankNumber===tankNumber);
}

// Rough size from the base64 string's own length (base64 is ~4/3 the
// size of the original bytes) -- good enough for a human-readable list,
// not worth decoding just to measure.
function formatAttachmentSize(base64){
  if(!base64) return "";
  const bytes = base64.length * 0.75;
  if(bytes < 1024) return Math.round(bytes) + " B";
  if(bytes < 1024*1024) return (bytes/1024).toFixed(0) + " KB";
  return (bytes/(1024*1024)).toFixed(1) + " MB";
}

function triggerDocumentUpload(){
  documentUploadState = {mode: "new"};
  document.getElementById("document-upload-input").click();
}

function triggerReplaceDocument(attachmentId){
  documentUploadState = {mode: "replace", attachmentId};
  document.getElementById("document-upload-input").click();
}

async function handleDocumentUploadFile(evt){
  const file = evt.target.files[0];
  evt.target.value = "";
  const uploadState = documentUploadState;
  documentUploadState = null;
  if(!file || !uploadState) return;
  if(!state.selectedTankNumber){ showToast("Select a tank first."); return; }
  try{
    const buf = await file.arrayBuffer();
    const base64 = arrayBufferToBase64(buf);
    if(uploadState.mode === "replace"){
      const row = db.tankDocumentAttachments.find(a=>a.id===uploadState.attachmentId);
      if(!row){ showToast("That attachment no longer exists."); return; }
      row.fileName = file.name;
      row.mimeType = file.type || "";
      row.fileBase64 = base64;
      row.uploadedAt = new Date().toISOString();
      showToast("Replaced \u201c"+file.name+"\u201d.");
    } else {
      db.tankDocumentAttachments.push({
        id: uuid(), tankNumber: state.selectedTankNumber, fileName: file.name,
        mimeType: file.type || "", fileBase64: base64,
        uploadedAt: new Date().toISOString(), notes: "",
      });
      showToast("Attached \u201c"+file.name+"\u201d.");
    }
    recordChange();
    renderWorkspace();
  } catch(err){
    showToast("Couldn't read that file \u2014 " + err.message);
  }
}

async function openTankDocument(attachmentId){
  const row = db.tankDocumentAttachments.find(a=>a.id===attachmentId);
  if(!row) return;
  if(!IS_ELECTRON || !window.electronAPI.openAttachment){
    showToast("Opening files isn't available in this build.");
    return;
  }
  const result = await window.electronAPI.openAttachment(row.fileBase64, row.fileName);
  if(!result || !result.ok) showToast("Couldn't open that file \u2014 " + ((result && result.error) || "unknown error"));
}

async function saveTankDocumentAs(attachmentId){
  const row = db.tankDocumentAttachments.find(a=>a.id===attachmentId);
  if(!row) return;
  if(!IS_ELECTRON || !window.electronAPI.saveAttachmentAs){
    showToast("Saving files isn't available in this build.");
    return;
  }
  const result = await window.electronAPI.saveAttachmentAs(row.fileBase64, row.fileName);
  if(!result || !result.ok){
    if(!(result && result.canceled)) showToast("Couldn't save that file \u2014 " + ((result && result.error) || "unknown error"));
  }
}

function deleteTankDocument(attachmentId){
  const row = db.tankDocumentAttachments.find(a=>a.id===attachmentId);
  if(!row) return;
  if(!confirm("Delete \u201c"+row.fileName+"\u201d? This can't be undone.")) return;
  db.tankDocumentAttachments = db.tankDocumentAttachments.filter(a=>a.id!==attachmentId);
  recordChange();
  renderWorkspace();
  showToast("Deleted \u201c"+row.fileName+"\u201d.");
}

function renderDocuments(){
  const container = document.getElementById("workspace-content");
  if(!container) return;
  const tankNumber = state.selectedTankNumber;

  if(!tankNumber){
    container.innerHTML = '<div class="empty" style="padding:60px 20px;">' + ICONS.inbox +
      '<div class="empty-title">Select a tank</div>' +
      '<div class="empty-body">Choose a tank from the list on the left to view and manage its attached documents.</div>' +
    '</div>';
    return;
  }

  const drums = drumsForTank(tankNumber);
  const drumLabel = drums.length===0 ? "No drums on this tank yet" : drums.map(d=>d.drumNumber||d.id).join(", ");
  const attachments = documentsForTank(tankNumber);

  const rowsHtml = attachments.length===0
    ? '<div class="empty-body" style="padding:16px 4px;">No documents attached to this tank yet.</div>'
    : '<table class="grid" style="width:100%">' +
        '<thead><tr><th>File</th><th>Uploaded</th><th>Size</th><th style="width:260px"></th></tr></thead>' +
        '<tbody>' +
          attachments.map(a=>
            '<tr>' +
              '<td class="readonly"><span class="cell-pad">'+ICONS.file+' '+escapeAttr(a.fileName)+'</span></td>' +
              '<td class="readonly"><span class="cell-pad">'+fmtDate((a.uploadedAt||"").slice(0,10))+'</span></td>' +
              '<td class="readonly"><span class="cell-pad">'+formatAttachmentSize(a.fileBase64)+'</span></td>' +
              '<td><div style="display:flex;gap:4px;padding:4px;">' +
                '<button class="icon-btn" title="Open (view/print via your default app for this file type)" onclick="openTankDocument(\''+a.id+'\')">'+ICONS.print+'</button>' +
                '<button class="icon-btn" title="Save a copy" onclick="saveTankDocumentAs(\''+a.id+'\')">'+ICONS.download+'</button>' +
                '<button class="icon-btn" title="Replace this file" onclick="triggerReplaceDocument(\''+a.id+'\')">'+ICONS.pencil+'</button>' +
                '<button class="icon-btn" title="Delete" onclick="deleteTankDocument(\''+a.id+'\')">'+ICONS.trash+'</button>' +
              '</div></td>' +
            '</tr>'
          ).join("") +
        '</tbody>' +
      '</table>';

  container.innerHTML = '' +
    '<div class="toolbar">' +
      '<div style="font-size:13px;color:var(--text-2);">Tank <strong style="color:var(--text-1)">'+escapeAttr(tankNumber)+'</strong> \u2014 '+drums.length+' drum'+(drums.length===1?"":"s")+': '+escapeAttr(drumLabel)+'</div>' +
      '<div class="tb-spacer"></div>' +
      '<button class="tb-btn primary" onclick="triggerDocumentUpload()">'+ICONS.upload+'Attach document</button>' +
    '</div>' +
    '<input type="file" id="document-upload-input" style="display:none" onchange="handleDocumentUploadFile(event)">' +
    '<div style="padding:16px;">' +
      '<p style="font-size:12.5px;color:var(--text-2);margin:0 0 12px;">Files attached here are stored exactly as uploaded and never read or parsed by the app \u2014 use Tutin/3in1/Pollen\u2019s own \u201cImport from PDF\u201d if you want lab results extracted into real fields. Every file here applies to this whole tank and all '+drums.length+' of its drums.</p>' +
      rowsHtml +
    '</div>';
}
