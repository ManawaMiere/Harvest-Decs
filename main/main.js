const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { openDatabase, loadAll, saveSnapshot, getMeta, setMeta, getAllMeta, validateBackupFile } = require('./db-layer');
const { generateHarvestDeclaration } = require('./harvest-declaration');
const { generateHarvestDeclarationPdf } = require('./harvest-declaration-pdf');
const { generatePackingSpec } = require('./packing-spec');
const { computeDataDir } = require('./data-dir');

// The database file's location depends on how the app is running:
//
// - Installed (regular Setup.exe): lives in Electron's userData
//   directory, which survives app updates/reinstalls but is tied to
//   this one PC's user account -- the normal, expected behavior for an
//   installed app.
// - Portable (Portable.exe, run directly off a USB/external drive):
//   electron-builder's portable launcher sets PORTABLE_EXECUTABLE_DIR to
//   the real folder the .exe was launched from (not the temp extraction
//   dir the app actually runs out of) -- using that instead of userData
//   means the data travels WITH the drive, so plugging it into a
//   different PC and running the same .exe there sees the same data.
//   Falling back to userData if that variable is ever missing (e.g. a
//   dev/test run outside the real portable launcher) keeps this safe
//   rather than crashing. The actual directory-choosing logic lives in
//   data-dir.js, kept Electron-independent so it's directly testable.
const IS_PORTABLE = !!process.env.PORTABLE_EXECUTABLE_DIR;
const DATA_DIR = computeDataDir(IS_PORTABLE, process.env.PORTABLE_EXECUTABLE_DIR, app.getPath('userData'));
if (IS_PORTABLE && !fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'manawa-honey-harvest.db');
const SCHEMA_PATH = path.join(__dirname, '..', 'schema.sql');

let db;

function registerIpcHandlers() {
  ipcMain.on('db:loadAll', (event) => {
    try {
      // `seeded` distinguishes a genuinely fresh install from a database a
      // user deliberately emptied via Reset -- both have zero rows in every
      // data table, so the renderer can't tell them apart from the data
      // alone. See db-layer.js's getMeta/setMeta and design-decisions-log.md
      // #23 for the bug this fixes (Reset appeared to work, but the next
      // launch silently re-seeded the full dataset again).
      //
      // `adminPassword`, same app_meta table (decision #27): moves the
      // shed-floor misclick-guard password out of a hardcoded source-code
      // constant, so changing it doesn't require a new build. Falls back to
      // the original default if never explicitly set (fresh install).
      event.returnValue = {
        ok: true,
        data: loadAll(db),
        seeded: getMeta(db, 'seeded') === 'true',
        adminPassword: getMeta(db, 'admin_password') || 'manawa2026',
        // Generic key-value settings (Harvest Declaration beekeeper/operator
        // identity + signature images, and any future setting) -- see
        // getAllMeta()'s own comment for why this is generic rather than
        // adding a bespoke IPC channel per setting.
        allMeta: getAllMeta(db),
      };
    } catch (err) {
      event.returnValue = { ok: false, error: String(err) };
    }
  });

  // ipcMain.handle, not .on -- pairs with preload.js's ipcRenderer.invoke
  // for this one channel (see that file's comment for why). saveSnapshot's
  // own work here is unchanged/still synchronous C++-backed SQLite calls;
  // what changed is that the RENDERER no longer blocks waiting for this to
  // finish, however long it takes.
  ipcMain.handle('db:saveSnapshot', async (event, data) => {
    try {
      saveSnapshot(db, data);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.on('db:markSeeded', (event) => {
    try {
      setMeta(db, 'seeded', 'true');
      event.returnValue = { ok: true };
    } catch (err) {
      event.returnValue = { ok: false, error: String(err) };
    }
  });

  ipcMain.on('db:setAdminPassword', (event, newPassword) => {
    try {
      setMeta(db, 'admin_password', newPassword);
      event.returnValue = { ok: true };
    } catch (err) {
      event.returnValue = { ok: false, error: String(err) };
    }
  });

  ipcMain.on('app:setMeta', (event, key, value) => {
    try {
      setMeta(db, key, value);
      event.returnValue = { ok: true };
    } catch (err) {
      event.returnValue = { ok: false, error: String(err) };
    }
  });

  ipcMain.on('db:getPath', (event) => {
    event.returnValue = DB_PATH;
  });

  ipcMain.handle('app:showDbFolder', () => {
    shell.showItemInFolder(DB_PATH);
  });

  // Backup: VACUUM INTO produces a clean, consistent single-file copy of
  // the live database without needing to close the connection or risk
  // reading a partially-written file mid-transaction -- the standard,
  // SQLite-recommended way to back up a database that's still open and
  // in use, unlike a raw fs.copyFileSync of the live file.
  ipcMain.handle('db:backup', async () => {
    try {
      const defaultName = 'manawa-honey-backup-' + new Date().toISOString().slice(0, 10) + '.db';
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Backup Database',
        defaultPath: defaultName,
        filters: [{ name: 'Database Backup', extensions: ['db'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      const escapedPath = filePath.replace(/'/g, "''");
      db.exec(`VACUUM INTO '${escapedPath}'`);
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Restore: closes the live connection (releases the file lock), backs
  // up whatever is CURRENTLY there first as a safety net (so a restore
  // is itself always recoverable), then replaces the database file with
  // the chosen backup and reopens it -- reopening runs the normal
  // migration path, so restoring an older backup still gets brought
  // current, same as any other existing-database launch.
  ipcMain.handle('db:restore', async () => {
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog({
        title: 'Restore Database',
        properties: ['openFile'],
        filters: [{ name: 'Database Backup', extensions: ['db'] }],
      });
      if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true };
      const chosenPath = filePaths[0];

      // A real check -- not just "is this some SQLite file", but "is this
      // actually a Harvest Decs database" (has every table this app
      // expects). Catches a random .db file, a backup from a very
      // different version of the app, or a half-copied/corrupted file,
      // before it ever gets the chance to replace real data. (2026-12-15,
      // K8 -- previously this only checked the file's first 16 bytes.)
      const check = validateBackupFile(chosenPath);
      if (!check.ok) {
        return { ok: false, error: check.reason };
      }

      db.close();
      const safetyBackupPath = path.join(DATA_DIR, 'pre-restore-backup-' + Date.now() + '.db');
      fs.copyFileSync(DB_PATH, safetyBackupPath);
      fs.copyFileSync(chosenPath, DB_PATH);
      db = openDatabase(DB_PATH, SCHEMA_PATH);
      return { ok: true, safetyBackupPath };
    } catch (err) {
      try { db = openDatabase(DB_PATH, SCHEMA_PATH); } catch (e2) { /* best effort recovery */ }
      return { ok: false, error: String(err) };
    }
  });

  // Generates the filled Harvest Declaration .docx (see
  // ./harvest-declaration.js) and asks the user where to save it via a
  // native Save dialog -- async (unlike most of this app's IPC, see
  // preload.js's comment on why the rest is synchronous) because both the
  // dialog and the file write genuinely need to be, and this isn't a
  // hot/frequent operation where the extra Promise plumbing costs anything.
  ipcMain.handle('harvestDeclaration:export', async (event, data) => {
    try {
      const buffer = generateHarvestDeclaration(data);
      const defaultName = 'Harvest_Declaration_' + (data.declarationDate || 'export') + '.docx';
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save Harvest Declaration',
        defaultPath: defaultName,
        filters: [{ name: 'Word Document', extensions: ['docx'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      fs.writeFileSync(filePath, buffer);
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Fills the REAL fillable MPI PDF form directly (see
  // ./harvest-declaration-pdf.js) rather than recreating the layout --
  // an alternative to the .docx export above, added because the .docx
  // path was reported to error in practice. Simpler under the hood too:
  // the PDF's own signature fields are plain text, so there's no OOXML
  // image-embedding step needed here at all.
  ipcMain.handle('harvestDeclaration:exportPdf', async (event, data) => {
    try {
      const buffer = await generateHarvestDeclarationPdf(data);
      const defaultName = 'Harvest_Declaration_' + (data.declarationDate || 'export') + '.pdf';
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save Harvest Declaration (PDF)',
        defaultPath: defaultName,
        filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      fs.writeFileSync(filePath, buffer);
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Generates a Packing Specification .docx (see ./packing-spec.js) for a
  // BB Batch and asks where to save it, same async-for-a-good-reason
  // pattern as the Harvest Declaration export just above.
  ipcMain.handle('packingSpec:export', async (event, data) => {
    try {
      const buffer = generatePackingSpec(data);
      const defaultName = (data.batchCode || 'Packing_Spec') + '_' + (data.processing || 'Raw').replace(/\s+/g, '_') + '.docx';
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save Packing Specification',
        defaultPath: defaultName,
        filters: [{ name: 'Word Document', extensions: ['docx'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      fs.writeFileSync(filePath, buffer);
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Opens an attached document (any file type -- PDF, Word, Excel, etc.)
  // in the user's default application for that file type, via a temp
  // file -- there's no way to natively render or print arbitrary formats
  // inside the app itself, so this hands off to whatever the OS already
  // has installed for it (Word for .docx, Excel for .xlsx, the system PDF
  // viewer, etc.), including that application's own Print command --
  // deliberately not a bespoke print pipeline per file type. The temp
  // file is written into its own fresh subfolder (named after the
  // original file, so a person opening it from the OS's "recent files"
  // still sees a sensible name) and intentionally left in place rather
  // than cleaned up immediately, since the just-opened application is
  // still reading it; OS temp-directory cleanup handles it eventually,
  // same tradeoff any "open with default app" flow makes.
  ipcMain.handle('attachment:open', async (event, { fileBase64, fileName }) => {
    try {
      const tempDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'manawa-attachment-'));
      const tempPath = path.join(tempDir, fileName);
      fs.writeFileSync(tempPath, Buffer.from(fileBase64, 'base64'));
      const openError = await shell.openPath(tempPath);
      if (openError) return { ok: false, error: openError };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  // Saves an attached document's original bytes to a location the user
  // picks, via a native Save dialog -- same pattern as the exports above,
  // just writing the attachment's own already-stored bytes back out
  // unchanged instead of generating a new file.
  ipcMain.handle('attachment:saveAs', async (event, { fileBase64, fileName }) => {
    try {
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: 'Save Attachment',
        defaultPath: fileName,
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      fs.writeFileSync(filePath, Buffer.from(fileBase64, 'base64'));
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // win.webContents.openDevTools(); // uncomment while developing
}

app.whenReady().then(() => {
  db = openDatabase(DB_PATH, SCHEMA_PATH);
  registerIpcHandlers();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (db) db.close();
  if (process.platform !== 'darwin') app.quit();
});

