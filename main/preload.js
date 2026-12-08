const { contextBridge, ipcRenderer } = require('electron');

// Synchronous IPC deliberately, not ipcRenderer.invoke's Promise-based API,
// for every channel EXCEPT saveSnapshot (see its own comment below for why
// that one changed 2026-08-06): the renderer's existing ~5800 lines of
// business logic (guards, Split Harvest, imports, etc. -- see
// ../06-features/ and ../04-decisions/) all treat `db.*` as a plain
// synchronous in-memory array. Rewriting every read/write call site to be
// async would mean touching dozens of places built and tested across many
// earlier sessions, for no real benefit -- local SQLite queries on this
// app's realistic data volumes (thousands of rows on one shed-floor PC,
// not millions) complete fast enough that a synchronous call never blocks
// the UI in a way a user would notice. See
// ../04-decisions/electron-port-decisions.md for the full reasoning.
// Async IPC (ipcRenderer.invoke), NOT the sendSync this app originally
// used -- see design history below. saveSnapshot is the one channel
// switched to async: everything else stays sendSync, since those really
// are fast/rare enough that sync is fine and simpler.
//
// ORIGINAL REASONING (superseded 2026-08-06, kept for context): sendSync
// was chosen because this app's realistic data volumes (thousands of
// rows on one shed-floor PC, not millions) make a full snapshot fast
// enough -- confirmed by benchmark, ~150ms against a real ~4,000-row
// production database -- that a synchronous call "never blocks the UI in
// a way a user would notice." That benchmark is still accurate for the
// write itself. What it doesn't account for is machine-specific disk I/O
// stalls (e.g. antivirus real-time-scanning the database file on write)
// that can make a single write take 30-50 seconds on a particular PC for
// reasons outside this app's control -- and because sendSync blocks the
// ENTIRE renderer thread, ANY slow write freezes every input on screen
// solid for its whole duration, however long that turns out to be.
// Switching this one channel to invoke means a slow write no longer
// freezes the UI, regardless of what's making it slow.
contextBridge.exposeInMainWorld('electronAPI', {
  loadAll: () => ipcRenderer.sendSync('db:loadAll'),
  saveSnapshot: (data) => ipcRenderer.invoke('db:saveSnapshot', data),
  markSeeded: () => ipcRenderer.sendSync('db:markSeeded'),
  setAdminPassword: (newPassword) => ipcRenderer.sendSync('db:setAdminPassword', newPassword),
  getDbPath: () => ipcRenderer.sendSync('db:getPath'),
  showDbFolder: () => ipcRenderer.invoke('app:showDbFolder'),
  backupDatabase: () => ipcRenderer.invoke('db:backup'),
  restoreDatabase: () => ipcRenderer.invoke('db:restore'),
  setMeta: (key, value) => ipcRenderer.sendSync('app:setMeta', key, value),
  exportHarvestDeclaration: (data) => ipcRenderer.invoke('harvestDeclaration:export', data),
  exportHarvestDeclarationPdf: (data) => ipcRenderer.invoke('harvestDeclaration:exportPdf', data),
  exportPackingSpec: (data) => ipcRenderer.invoke('packingSpec:export', data),
  openAttachment: (fileBase64, fileName) => ipcRenderer.invoke('attachment:open', { fileBase64, fileName }),
  saveAttachmentAs: (fileBase64, fileName) => ipcRenderer.invoke('attachment:saveAs', { fileBase64, fileName }),
});
