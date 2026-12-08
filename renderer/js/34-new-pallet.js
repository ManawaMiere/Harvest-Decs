"use strict";

/* ============================= NEW PALLET ============================= */

function openPalletForm(){
  closeCombo();
  palletFormState = {mode:"new", originalPalletId:null, palletId:"", notes:""};
  renderPalletModal();
}

function openPalletEditForm(palletId){
  closeCombo();
  const p = db.pallets.find(x=>x.palletId===palletId);
  if(!p) return;
  palletFormState = {mode:"edit", originalPalletId:p.palletId, palletId:p.palletId, notes:p.notes||""};
  renderPalletModal();
}

function closePalletForm(){
  palletFormState = null;
  renderPalletModal();
}

function onPalletFormInput(key, value){
  palletFormState[key] = value;
}

function renderPalletModal(){
  let el = document.getElementById("pallet-modal-root");
  if(!palletFormState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "pallet-modal-root"; document.body.appendChild(el); }
  const isEdit = palletFormState.mode === "edit";
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closePalletForm()">' +
      '<div class="modal-card" style="max-width:420px" role="dialog" aria-modal="true">' +
        '<div class="modal-header">' +
          '<div><h3>'+(isEdit?"Edit pallet":"New pallet")+'</h3><div class="modal-sub">'+(isEdit?"Rename requires the pallet admin password":"Register a pallet before logging harvest lines against it")+'</div></div>' +
          '<button class="modal-close" onclick="closePalletForm()">'+ICONS.close+'</button>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div class="form-grid">' +
            '<div class="form-field full"><label for="pf-id">Pallet ID</label><input type="text" id="pf-id" placeholder="e.g. N235530" value="'+escapeAttr(palletFormState.palletId)+'" oninput="onPalletFormInput(\'palletId\',this.value)"></div>' +
            '<div class="form-field full"><label for="pf-notes">Notes (optional)</label><input type="text" id="pf-notes" value="'+escapeAttr(palletFormState.notes)+'" oninput="onPalletFormInput(\'notes\',this.value)"></div>' +
          '</div>' +
        '</div>' +
        '<div class="modal-footer">' +
          (isEdit ? '<button class="tb-btn" style="color:var(--red)" onclick="requestDeletePallet(\''+palletFormState.originalPalletId+'\')">'+ICONS.trash+'Delete pallet</button>' : '') +
          '<div class="tb-spacer"></div><button class="tb-btn" onclick="closePalletForm()">Cancel</button><button class="tb-btn primary" onclick="submitPalletForm()">'+(isEdit?"Save changes":"Add pallet")+'</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  const first = el.querySelector("#pf-id");
  if(first) first.focus();
}

async function submitPalletForm(){
  const mode = palletFormState.mode || "new";
  const id = palletFormState.palletId.trim();
  if(!id){ showToast("Enter a pallet ID."); return; }

  if(mode==="new"){
    if(db.pallets.some(p=>p.palletId.toLowerCase()===id.toLowerCase())){ showToast('Pallet "'+id+'" already exists.'); return; }
    db.pallets.push({palletId:id, notes:palletFormState.notes.trim()});
    state.selectedPalletId = id;
    if(state.activeTab==="dashboard") state.activeTab = "harvest";
    closePalletForm();
    recordChange();
    showToast("Pallet added. Now add its first harvest line.");
    renderApp();
    return;
  }

  // edit mode
  const original = palletFormState.originalPalletId;
  const renaming = id.toLowerCase() !== original.toLowerCase();
  if(renaming && db.pallets.some(p=>p.palletId.toLowerCase()===id.toLowerCase() && p.palletId!==original)){
    showToast('Pallet "'+id+'" already exists.');
    return;
  }
  if(renaming && !(await confirmAdminPassword('Renaming pallet "'+original+'" to "'+id+'"'))) return;

  const p = db.pallets.find(x=>x.palletId===original);
  p.notes = palletFormState.notes.trim();
  if(renaming){
    p.palletId = id;
    db.harvestRecords.forEach(h=>{ if(h.palletId===original) h.palletId = id; });
    if(state.selectedPalletId===original) state.selectedPalletId = id;
  }
  closePalletForm();
  recordChange();
  showToast(renaming ? 'Pallet renamed to "'+id+'".' : "Pallet notes saved.");
  renderApp();
  renderSidebarList();
}

// Change-password modal (Electron only -- design-decisions-log.md #27):
// moves the shed-floor password out of a hardcoded source constant and
// into the local database, so changing it doesn't need a new build. Not
// shown in the browser-artifact deployment, which has no persistence to
// save a changed value to anyway -- see openChangePasswordForm()'s caller.
function openChangePasswordForm(){
  changePasswordState = {};
  renderChangePasswordModal();
}

function closeChangePasswordForm(){
  changePasswordState = null;
  renderChangePasswordModal();
}

function renderChangePasswordModal(){
  let el = document.getElementById("change-password-modal-root");
  if(!changePasswordState){ if(el) el.remove(); return; }
  if(!el){ el = document.createElement("div"); el.id = "change-password-modal-root"; document.body.appendChild(el); }
  el.innerHTML =
    '<div class="modal-overlay" onclick="if(event.target===this) closeChangePasswordForm()">' +
      '<div class="modal-card" style="max-width:380px" role="dialog" aria-modal="true">' +
        '<div class="modal-header">' +
          '<div><h3>Change admin password</h3><div class="modal-sub">Used for pallet rename/delete, Reset, and creating new Extraction/Weight records</div></div>' +
          '<button class="modal-close" onclick="closeChangePasswordForm()">'+ICONS.close+'</button>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div class="form-grid">' +
            '<div class="form-field full"><label for="cp-current">Current password</label><input type="password" id="cp-current" autocomplete="off"></div>' +
            '<div class="form-field full"><label for="cp-new">New password</label><input type="password" id="cp-new" autocomplete="off"></div>' +
            '<div class="form-field full"><label for="cp-confirm">Confirm new password</label><input type="password" id="cp-confirm" autocomplete="off"></div>' +
          '</div>' +
        '</div>' +
        '<div class="modal-footer">' +
          '<div class="tb-spacer"></div><button class="tb-btn" onclick="closeChangePasswordForm()">Cancel</button><button class="tb-btn primary" onclick="submitChangePassword()">Save password</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  const first = el.querySelector("#cp-current");
  if(first) first.focus();
}

function submitChangePassword(){
  const current = document.getElementById("cp-current").value;
  const next = document.getElementById("cp-new").value;
  const confirmVal = document.getElementById("cp-confirm").value;
  if(current !== ADMIN_PASSWORD){ showToast("Current password is incorrect."); return; }
  if(!next){ showToast("Enter a new password."); return; }
  if(next !== confirmVal){ showToast("New password and confirmation don't match."); return; }
  const result = window.electronAPI.setAdminPassword(next);
  if(!result.ok){ showToast("Could not save the new password \u2014 " + result.error); return; }
  ADMIN_PASSWORD = next;
  closeChangePasswordForm();
  showToast("Password updated.");
}

async function requestDeletePallet(palletId){
  // The landing pallet for drums with no real Harvest/Extraction/Weight
  // lineage in this app (bulk-imported historical data, or drums added
  // by hand) is never actually empty even when it has zero harvest
  // records -- it's where years of real drums and lab tests live. It
  // used to be deletable like any ordinary pallet, which silently broke
  // every future save the moment someone did (the drums/tests left
  // behind would fail the database's foreign-key check on the very next
  // write, anywhere in the app). Refusing outright here is simpler and
  // safer than trying to word a warning strong enough for something this
  // destructive.
  if(palletId===EXTERNAL_DRUMS_PALLET_ID){
    showToast('"'+palletId+'" is the built-in landing pallet for historical/bulk-imported drums and can’t be deleted.');
    return;
  }
  // Child count now includes drums on this pallet, not just harvest
  // records -- a pallet can have real drums (and their lab tests)
  // attached directly with zero harvest records (e.g. one manually
  // added here rather than via Harvest/Extraction), and that case needs
  // the same cascade warning + password gate as a pallet with harvest
  // lines, not the plain "delete this empty pallet?" confirm.
  const drumCount = db.drums.filter(d=>d.palletId===palletId).length;
  const childCount = harvestRecordsForPallet(palletId).length + drumCount;
  if(childCount===0){
    if(!confirm('Delete pallet "'+palletId+'"? This cannot be undone.')) return;
    performDeletePallet(palletId);
    return;
  }
  if(!confirm('Pallet "'+palletId+'" has '+childCount+' linked record(s) (harvest lines and/or drums), plus their linked extraction sessions, box weights, and lab tests. Deleting it will cascade-delete all of that. Continue?')) return;
  if(!(await confirmAdminPassword('Cascade-deleting pallet "'+palletId+'"'))) return;
  performDeletePallet(palletId);
}

function performDeletePallet(palletId){
  const hrIds = harvestRecordsForPallet(palletId).map(h=>h.id);
  const eeIds = db.extractionEvents.filter(e=>hrIds.includes(e.harvestRecordId)).map(e=>e.id);
  db.boxWeights = db.boxWeights.filter(w=>!eeIds.includes(w.extractionEventId));
  db.extractionEvents = db.extractionEvents.filter(e=>!hrIds.includes(e.harvestRecordId));
  db.harvestRecords = db.harvestRecords.filter(h=>h.palletId!==palletId);
  // Cascade drums (and their lab tests) on this pallet too -- same
  // cascade the Drums module's own row-delete already does (see
  // MODULES.drums.remove in 09-bb-batch.js), just applied to every drum
  // on the pallet being deleted rather than one drum at a time. Without
  // this, any drum left on this pallet would still reference a pallet_id
  // that no longer exists, and the database's own foreign-key rule
  // rejects that -- silently failing every save afterwards, app-wide,
  // until someone fixes the SQLite file by hand.
  const drumIds = db.drums.filter(d=>d.palletId===palletId).map(d=>d.id);
  db.tutinTests = db.tutinTests.filter(t=>!drumIds.includes(t.drumId));
  db.threeInOneTests = db.threeInOneTests.filter(t=>!drumIds.includes(t.drumId));
  db.pollenTests = db.pollenTests.filter(t=>!drumIds.includes(t.drumId));
  db.otherTests = db.otherTests.filter(t=>!drumIds.includes(t.drumId));
  db.drums = db.drums.filter(d=>d.palletId!==palletId);
  db.pallets = db.pallets.filter(p=>p.palletId!==palletId);
  if(state.selectedPalletId===palletId){
    state.selectedPalletId = db.pallets.length ? db.pallets[0].palletId : null;
  }
  closePalletForm();
  recordChange();
  showToast('Pallet "'+palletId+'" deleted.');
  renderApp();
  renderSidebarList();
}
