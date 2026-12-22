"use strict";

/* ============================= STATE ============================= */

const state = {
  activeTab: "dashboard",
  selectedPalletId: null,
  sidebarSearch: "",
  sidebarStatusFilter: "all",
  gridSearch: "",
  toast: null,
  // Drums/Tutin/3in1/Pollen/Other Test are scoped by Tank Number, not
  // Pallet -- a tank is the natural grouping for lab data and drum
  // tracking, unlike Harvest/Extraction/Weight which are genuinely
  // pallet-based (physical groupings of boxes). null means "All tanks".
  selectedTankNumber: null,
  tankSidebarSearch: "",
  tankSidebarUnassignedOnly: false,
  blendHoneyShowAllUnassigned: false,
  blendHoneySelectedBatchId: null,
  blendHoneyBatchSearch: "",
  // Drum Lookup: a second view inside the Blend Honey tab (switched via its
  // own sub-tab button, alongside the honey-type ones), for "has this drum
  // already been used in a batch" at a glance -- not itself a honey type,
  // so it's a separate flag rather than another HONEY_TYPES entry (which
  // would wrongly make it subject to the honey_type CHECK constraint,
  // batch-creation flows, etc. that assume a real honey type). null tank
  // number means "All tanks", same convention as selectedTankNumber above.
  blendHoneyView: "types",
  drumLookupTankNumber: null,
  drumLookupSearch: "",
};

// Tabs that browse by Tank Number instead of Pallet. Referenced in many
// places (sidebar choice, New Record defaults, export scope) so it's a
// single named list rather than repeating the same 5-way check everywhere.
const TANK_SCOPED_TABS = ["drums","tutin","threeInOne","pollen","otherTest","documents"];

// The landing pallet for drums that have no real Harvest/Extraction/
// Weight lineage in this app -- either bulk-imported historical data, or
// a drum received from someone else and added by hand. Same placeholder
// either way: both cases mean "no pallet-based chain exists for this
// drum," so there's no reason to track them under different pallets.
const EXTERNAL_DRUMS_PALLET_ID = "HISTORICAL-IMPORT";
function ensureExternalDrumsPallet(){
  if(!db.pallets.some(p=>p.palletId===EXTERNAL_DRUMS_PALLET_ID)){
    db.pallets.push({palletId: EXTERNAL_DRUMS_PALLET_ID, notes: "Auto-created landing pallet for drums with no Harvest/Extraction/Weight history in this app -- bulk-imported historical data, or drums received from someone else and added by hand."});
  }
}

// Local-changes indicator: since this prototype has no persistence (see
// current-status.md), every edit is "unsaved" in the sense that it's gone on
// reload. This counter/pill exists to make that visible rather than let it be
// a silent surprise -- it's not a real sync mechanism, just an honest count
// of what's been changed since the page was loaded.
let unsavedChangeCount = 0;

// True when running inside the Electron shell (main/preload.js exposes
// this) -- false when this same HTML is opened as a plain browser file or
// Claude.ai artifact, so both modes keep working from one file. See
// ../04-decisions/design-decisions-log.md #19 for the full port design.
const IS_ELECTRON = typeof window !== "undefined" && !!window.electronAPI;
let lastPersistError = null;

// saveInFlight: true while an actual saveSnapshot IPC round-trip is in
// progress. saveQueued: true when recordChange() fired again WHILE one
// was already in flight -- rather than firing a second overlapping write
// (two concurrent full-snapshot writes to the same file is the real
// danger of going async here), that edit waits and gets picked up in one
// follow-up save the moment the current one finishes, always reading
// db.* fresh at that point rather than replaying stale queued data. See
// persistSnapshot's own comment below for the full picture -- this pair
// of flags is what makes going async from sendSync to invoke (2026-08-06)
// safe rather than just "faster."
let saveInFlight = false;
let saveQueued = false;

function recordChange(amount){
  unsavedChangeCount += (amount || 1);
  // fire-and-forget for normal callers (persistSnapshot's own queueing
  // prevents overlapping writes) -- the returned Promise is there so a
  // caller that genuinely needs to know the save finished (tests, mainly)
  // can await it; nothing in the app relies on awaiting this today.
  const savePromise = IS_ELECTRON ? persistSnapshot() : undefined;
  renderSyncPill();
  renderSaveFailBanner();
  return savePromise;
}

// Snapshot write-through: sends the ENTIRE current in-memory dataset to the
// main process on every change, which replaces the SQLite tables' contents
// wholesale inside one transaction (see main/db-layer.js). Deliberately
// simple over efficient -- this app's realistic data volumes (thousands of
// rows on one shed-floor PC, not millions) make a full snapshot fast enough
// that a user would never notice, and it guarantees every mutation path in
// this ~5800-line app is covered without having to hook dozens of
// individual call sites one at a time (a much higher-risk, easier-to-miss-
// a-spot approach). A future refinement could move to incremental
// per-mutation SQL if this app's scale ever changes dramatically.
// Assigns a loadAll() result's data onto the in-memory db object -- used
// both at startup and after a Restore, so both paths can't quietly drift
// out of sync with each other on what tables actually get loaded.
function applyLoadedData(data){
  db.sources = data.sources;
  db.apiarySites = data.apiarySites;
  db.honeyTypes = data.honeyTypes;
  db.blends = data.blends;
  db.tanks = data.tanks;
  db.rmpIds = data.rmpIds;
  db.pallets = data.pallets;
  db.harvestRecords = data.harvestRecords;
  db.extractionEvents = data.extractionEvents;
  db.boxWeights = data.boxWeights;
  db.drums = data.drums;
  db.tutinTests = data.tutinTests;
  db.labPdfAttachments = data.labPdfAttachments;
  db.threeInOneTests = data.threeInOneTests;
  db.pollenTests = data.pollenTests;
  db.otherTests = data.otherTests;
  db.blendBatches = data.blendBatches;
  db.products = data.products;
  db.blendBatchJars = data.blendBatchJars;
  db.tankDocumentAttachments = data.tankDocumentAttachments;
}

async function performBackup(){
  if(!IS_ELECTRON) return;
  const result = await window.electronAPI.backupDatabase();
  if(result.canceled) return;
  if(!result.ok){ showToast("Backup failed \u2014 " + result.error); return; }
  showToast("Backed up to " + result.filePath);
}

async function performRestore(){
  if(!IS_ELECTRON) return;
  if(!(await confirmAdminPassword("Restoring the database (replaces all current data)"))) return;
  if(!confirm("This will REPLACE all data currently in the app with the contents of the backup file you choose. Your current data is automatically backed up first, but this cannot be undone from within the app. Continue?")) return;
  const result = await window.electronAPI.restoreDatabase();
  if(result.canceled) return;
  if(!result.ok){ showToast("Restore failed \u2014 " + result.error); return; }
  const reload = window.electronAPI.loadAll();
  if(reload.ok){
    db.allMeta = reload.allMeta || {};
    applyLoadedData(reload.data);
    state.selectedPalletId = db.pallets.length ? db.pallets[0].palletId : null;
    state.activeTab = "dashboard";
    unsavedChangeCount = 0;
    lastPersistError = null; // a successful restore means the live database is now known-good, same reasoning as the unsavedChangeCount reset above
    renderSyncPill();
    renderApp();
    showToast("Database restored. Your previous data was saved to " + result.safetyBackupPath);
  } else {
    showToast("Restored, but couldn't reload \u2014 please restart the app.");
  }
}

function persistSnapshot(){
  if(!IS_ELECTRON) return;
  // If a save is already in flight, don't fire a second overlapping
  // write -- just flag that another one is needed once this one
  // finishes. That follow-up save (below) always reads db.* fresh at
  // the time it actually runs, so it naturally picks up this and any
  // other edits that happened during the wait, without needing to track
  // what specifically changed.
  if(saveInFlight){ saveQueued = true; return; }
  saveInFlight = true;
  renderSyncPill(); // shows "Saving..." immediately, before the actual await below
  return window.electronAPI.saveSnapshot({
    sources: db.sources, apiarySites: db.apiarySites, honeyTypes: db.honeyTypes,
    blends: db.blends, tanks: db.tanks, rmpIds: db.rmpIds, pallets: db.pallets,
    harvestRecords: db.harvestRecords, extractionEvents: db.extractionEvents,
    boxWeights: db.boxWeights, drums: db.drums, tutinTests: db.tutinTests,
    labPdfAttachments: db.labPdfAttachments, threeInOneTests: db.threeInOneTests,
    pollenTests: db.pollenTests, otherTests: db.otherTests, blendBatches: db.blendBatches,
    products: db.products, blendBatchJars: db.blendBatchJars, tankDocumentAttachments: db.tankDocumentAttachments,
  }).then(result => {
    if(!result.ok){
      lastPersistError = result.error;
      showToast("Save failed \u2014 " + result.error);
    } else {
      lastPersistError = null;
      unsavedChangeCount = 0; // it's genuinely saved now, not just "changed this session"
    }
  }).catch(err => {
    // saveSnapshot itself already catches and returns {ok:false}; this
    // only fires for something going wrong in the IPC round-trip itself
    // (e.g. the main process crashing mid-call), which the old sendSync
    // version could never distinguish from a normal failure -- worth its
    // own message rather than silently swallowing it.
    lastPersistError = String(err);
    showToast("Save failed \u2014 " + err);
  }).finally(() => {
    saveInFlight = false;
    renderSyncPill();
    renderSaveFailBanner();
    if(saveQueued){
      saveQueued = false;
      persistSnapshot(); // catch up with whatever changed during the wait; fire-and-forget, same as recordChange's own call
    }
  });
}

// Guards against closing the app while a save is genuinely still in
// flight (or another edit came in during one and is queued right behind
// it) -- otherwise closing the window mid-write risks losing that last
// edit. Electron's BrowserWindow respects the loaded page's own
// beforeunload the same way a real browser tab does: returning a truthy
// value here triggers Electron's native "leave this page?" confirmation,
// blocking the close until it's dismissed -- by which point the save has
// almost always already finished, since these are sub-second under
// normal conditions (see persistSnapshot's own comment above for the one
// known exception, and going async in the first place as the actual fix
// for it -- this guard is a safety net for the rare remaining edge case,
// not a substitute for that fix).
if(typeof window !== "undefined"){
  window.addEventListener("beforeunload", (e) => {
    if(IS_ELECTRON && (saveInFlight || saveQueued)){
      e.preventDefault();
      e.returnValue = "";
    }
  });
}

function syncPillClass(){
  if(IS_ELECTRON) return "sync-pill" + (!saveInFlight && lastPersistError ? " warn" : "");
  return "sync-pill" + (unsavedChangeCount>0 ? " warn" : "");
}
function syncPillTitle(){
  if(IS_ELECTRON){
    if(saveInFlight) return "Saving to the local database on this PC\u2026";
    return lastPersistError
      ? "The last save failed \u2014 " + lastPersistError
      : "Saved to the local database on this PC.";
  }
  return unsavedChangeCount>0
    ? "Nothing persists on reload \u2014 export before closing if you need to keep this."
    : "No changes made yet this session.";
}
function syncPillHtml(){
  if(IS_ELECTRON){
    if(saveInFlight) return '<span class="sync-dot"></span>Saving\u2026';
    return lastPersistError
      ? '<span class="sync-dot"></span>Save failed \u2014 see toast'
      : '<span class="sync-dot"></span>Saved locally';
  }
  if(unsavedChangeCount===0) return '<span class="sync-dot"></span>Local \u00b7 no changes this session';
  return '<span class="sync-dot"></span>Local \u00b7 '+unsavedChangeCount+' unsaved change'+(unsavedChangeCount===1?"":"s");
}
function renderSyncPill(){
  const el = document.getElementById("sync-pill");
  if(!el) return;
  el.className = syncPillClass();
  el.title = syncPillTitle();
  el.innerHTML = syncPillHtml();
}

// U4, 2026-12-15: a save failure used to only show a toast (gone after a
// few seconds) plus the small sync pill in the header -- easy to miss
// entirely, with no sign anything was wrong anywhere near the form itself,
// and editing could carry on as if nothing happened. This banner is the
// extra, hard-to-miss layer: it sits in the page's normal layout right
// under the header (pushing the tabs/content down, not covering them) and
// stays up for as long as lastPersistError is set -- i.e. until a save
// genuinely succeeds, not just until the person notices and keeps typing.
// renderApp() includes renderSaveFailBannerHtml() in its one-shot innerHTML
// rebuild (10-render-shell.js); this function is the between-rebuilds
// patch, called from the exact same spots as renderSyncPill() above so the
// two always agree.
function renderSaveFailBannerHtml(){
  const show = !!lastPersistError;
  return '<div class="save-fail-banner'+(show?" show":"")+'" id="save-fail-banner">' +
    'Save failed — your last change hasn\'t been saved to the database. ' + escapeAttr(lastPersistError || "") +
  '</div>';
}
function renderSaveFailBanner(){
  const el = document.getElementById("save-fail-banner");
  if(!el) return; // not in the DOM yet -- the next renderApp() picks up the current state anyway
  el.className = "save-fail-banner" + (lastPersistError ? " show" : "");
  el.textContent = lastPersistError
    ? ("Save failed — your last change hasn't been saved to the database. " + lastPersistError)
    : "";
}
