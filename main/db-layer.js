// Pure SQLite persistence layer -- deliberately has NO dependency on the
// `electron` module, so it can be required and tested directly in plain
// Node (see ../09-tests/electron-db-layer.test.js), not only inside a real
// Electron process. main.js requires this and wires it to IPC.
//
// Uses node:sqlite (Node's own built-in SQLite, no npm package) rather than
// better-sqlite3 -- see ../04-decisions/design-decisions-log.md #20 for why:
// in short, better-sqlite3 needs a native module compiled on whatever
// machine runs `npm install`, which requires Python + a C++ toolchain most
// Windows PCs don't have by default (this is exactly what blocked the first
// install attempt). node:sqlite ships inside Node itself -- nothing to
// compile, ever, on any machine.

const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

// Every table the renderer's `db` object tracks, and the exact column order
// schema.sql defines for each -- used by both loadAll (SELECT *) and
// saveSnapshot (DELETE + bulk INSERT). Keeping this list in one place means
// adding a table only requires a change here, not scattered throughout.
//
// NOTE ON DELETES: the app deliberately does hard deletes, not soft deletes
// (see ../04-decisions/design-decisions-log.md #10) -- schema.sql's
// deleted_at/device_id columns exist for a *future* multi-device sync
// adapter and are intentionally left NULL/unused by this port. saveSnapshot
// below issues real DELETE statements, matching the app's actual current
// behavior rather than silently introducing soft-delete semantics nobody
// asked for yet.
// AUDIT_COLS_FULL/AUDIT_COLS_NO_UPDATED are appended to every table's own
// business columns below -- see the 2026-12-15 jsRowToSqlRow/saveSnapshot
// comments for why created_at/updated_at need special per-row handling
// (NOT NULL + DEFAULT columns can't just be listed like any other column).
// lab_pdf_attachments is the one table with no updated_at column in
// schema.sql, hence the separate list.
const AUDIT_COLS_FULL = ['created_at', 'updated_at', 'device_id'];
const AUDIT_COLS_NO_UPDATED = ['created_at', 'device_id'];

const TABLES = {
  sources:           { idCol: 'id',        cols: ['id', 'name', ...AUDIT_COLS_FULL] },
  apiary_sites:      { idCol: 'id',        cols: ['id', 'source_id', 'apiary_number', 'site_name', 'address', 'active', ...AUDIT_COLS_FULL] },
  honey_types:       { idCol: 'id',        cols: ['id', 'name', 'active', ...AUDIT_COLS_FULL] },
  blends:            { idCol: 'id',        cols: ['id', 'name', 'active', ...AUDIT_COLS_FULL] },
  tanks:             { idCol: 'id',        cols: ['id', 'name', 'active', ...AUDIT_COLS_FULL] },
  rmp_ids:           { idCol: 'id',        cols: ['id', 'name', 'active', ...AUDIT_COLS_FULL] },
  pallets:           { idCol: 'pallet_id', cols: ['pallet_id', 'notes', ...AUDIT_COLS_FULL] },
  harvest_records:   { idCol: 'id',        cols: ['id', 'pallet_id', 'apiary_site_id', 'harvest_date', 'honey_type', 'blend_honey_type', 'box_type', 'number_of_boxes', 'number_of_hives', 'quarantine', 'rmp_identifier', 'notes', ...AUDIT_COLS_FULL] },
  extraction_events: { idCol: 'id',        cols: ['id', 'harvest_record_id', 'tank_number', 'extraction_date', 'boxes_extracted', 'boxes_not_extracted', 'reason_notes', 'created_by', 'creation_authorized_at', ...AUDIT_COLS_FULL] },
  box_weights:       { idCol: 'id',        cols: ['id', 'extraction_event_id', 'full_box_weight_kg', 'wet_box_weight_kg', 'created_by', 'creation_authorized_at', ...AUDIT_COLS_FULL] },
  drums:             { idCol: 'id',        cols: ['id', 'pallet_id', 'tank_number', 'drum_or_bucket', 'drum_number', 'box_number', 'date_of_drum', 'gross_weight_kg', 'net_weight_kg', 'drum_weight_kg', 'colour', 'grade', 'notes', 'apiary_number', 'site_name', 'date_of_harvest', 'date_of_extraction', 'varietal_bk', 'blend_honey_type', 'source_1', 'source_2', 'blend_batch_id', ...AUDIT_COLS_FULL] },
  tutin_tests:       { idCol: 'id',        cols: ['id', 'pallet_id', 'drum_id', 'tank_number', 'tutin_result', 'mrl_tutin_limit', 'test_date', 'pdf_attachment_id', 'notes', ...AUDIT_COLS_FULL] },
  lab_pdf_attachments: { idCol: 'id',    cols: ['id', 'file_name', 'pdf_base64', 'report_date', ...AUDIT_COLS_NO_UPDATED] },
  three_in_one_tests: { idCol: 'id',     cols: ['id', 'pallet_id', 'drum_id', 'tank_number', 'test_date', 'dha', 'mgo', 'dha_mgo_ratio', 'npa', 'hmf', 'forecast_table_json', 'efficiency_pct', 'honey_type_candidates', 'honey_type_manual_override', 'pdf_attachment_id', 'notes', ...AUDIT_COLS_FULL] },
  pollen_tests:      { idCol: 'id',      cols: ['id', 'pallet_id', 'drum_id', 'tank_number', 'test_date', 'rubus', 'clover', 'kamahi', 'trefoil', 'rata_pohutukawa', 'hinau', 'five_finger', 'heath', 'willow', 'cabbage_crops', 'carrot_fennel', 'daisy_thistle', 'dandelion', 'flax', 'gorse', 'karaka', 'manuka_kanuka', 'matagouri', 'mint_thyme_lavender', 'pigeonwood', 'rewarewa', 'southern_beech', 'tawari', 'tawheowheo', 'vipers_bugloss', 'wattle', 'unidentified_pct', 'non_nectar_pct', 'total_pollen_counted', 'pollen_concentration', 'manuka', 'kanuka', 'tawhero_kamahi', 'quintinia', 'penny_royal', 'apaiacae', 'lotus', 'mahoe_melicytus', 'pittosporum', 'ranunculus', 'honey_type_candidates', 'honey_type_manual_override', 'pdf_attachment_id', 'notes', ...AUDIT_COLS_FULL] },
  other_tests:       { idCol: 'id',      cols: ['id', 'pallet_id', 'drum_id', 'tank_number', 'test_date', 'test_type', 'aerobic_plate_count', 'c4_whole_honey', 'c4_protein_extract', 'c4_difference', 'c4_percent', 'glyphosate_panel', 'glyphosate', 'glufosinate', 'ampa', 'mpi_3pla', 'mpi_2map', 'mpi_2mba', 'mpi_4hpla', 'mpi_classification', 'mpi_dna_cq', 'pdf_attachment_id', 'notes', ...AUDIT_COLS_FULL] },
  blend_batches:     { idCol: 'id',      cols: ['id', 'batch_code', 'honey_type', 'target_pollen_pct', 'best_before_date', 'made_date', 'notes', ...AUDIT_COLS_FULL] },
  products:          { idCol: 'id',      cols: ['id', 'name', 'kg_per_jar', 'active', ...AUDIT_COLS_FULL] },
  blend_batch_jars:  { idCol: 'id',      cols: ['id', 'blend_batch_id', 'product_id', 'jars_in_box', 'mgo', 'nz_labelled_box', 'nz_labelled_jars', 'china_labelled_box', 'china_labelled_jars', 'unlabelled_box', 'unlabelled_jars', 'notes', ...AUDIT_COLS_FULL] },
  tank_document_attachments: { idCol: 'id', cols: ['id', 'tank_number', 'file_name', 'mime_type', 'file_base64', 'uploaded_at', 'notes', ...AUDIT_COLS_FULL] },
};

// Every "this is a calendar date" column in the app, checked by saveSnapshot
// just before it's written (see isValidIsoDateOrEmpty/validateDateColumns
// below). Added 2026-12-15 (K7) after a past incident where roughly 2,000
// rows got saved as DD-Mon-YY instead of real ISO dates and nothing caught
// it until much later (see repairDdMmmYyDates above). This list is just the
// business-logic date columns -- it deliberately does NOT include
// created_at/updated_at/creation_authorized_at/uploaded_at, which are
// app-managed timestamps (date+time, always machine-generated), not
// user/import-facing calendar dates.
//
// drums.date_of_harvest/date_of_extraction were briefly added here, then
// removed the same day (K19/K20, 2026-12-15): they're not real calendar-date
// columns at all, despite the name. They're an editable trace/label snapshot
// (see applyTankBatchAutoFill(), renderer/js/06-manual-assignment-preview.js)
// auto-filled by joining every distinct contributing harvest/extraction date
// with fmtDate() -- the app's own DD-Mon-YY display formatter -- and " / ",
// e.g. "26-Feb-17 / 27-Feb-17 / 07-Mar-17". The grid column for both is
// type:"text" (not type:"date"), bulk import writes whatever text is in the
// spreadsheet cell with no ISO parsing, and the export code uses them raw
// with no fmtDate() call -- all consistent with the stored value already
// being in the app's display format, not ISO. Requiring ISO here (K7/K19)
// was a mistake: it doesn't match how the app itself writes this field, and
// forced a repair that converted correct DD-Mon-YY data into the wrong
// format. See repairDrumTraceDatesToDisplayFormat below, which reverses
// that conversion.
const DATE_COLUMNS_BY_TABLE = {
  harvest_records:     ['harvest_date'],
  extraction_events:   ['extraction_date'],
  drums:               ['date_of_drum'],
  tutin_tests:         ['test_date'],
  lab_pdf_attachments: ['report_date'],
  three_in_one_tests:  ['test_date'],
  pollen_tests:        ['test_date'],
  other_tests:         ['test_date'],
  blend_batches:       ['best_before_date', 'made_date'],
};

// True for null/undefined/empty string (meaning "no date set", which every
// one of the columns above allows) or a real calendar date written as
// YYYY-MM-DD. Rejects anything else, including the old DD-Mon-YY format,
// a date with an out-of-range month/day (e.g. "2026-13-40"), or free text.
function isValidIsoDateOrEmpty(v) {
  if (v === null || v === undefined || v === '') return true;
  if (typeof v !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  if (month < 1 || month > 12) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

// Throws a clear, specific error (table/column/row id/the actual bad value)
// the first time any row of `table` has a malformed date, rather than
// letting it reach the database. Called from saveSnapshot for every table
// listed in DATE_COLUMNS_BY_TABLE, right before that table's INSERT.
function validateDateColumns(table, sqlRows) {
  const dateCols = DATE_COLUMNS_BY_TABLE[table];
  if (!dateCols) return;
  for (const row of sqlRows) {
    for (const col of dateCols) {
      if (!isValidIsoDateOrEmpty(row[col])) {
        const idCol = TABLES[table].idCol;
        throw new Error(
          `Save blocked: ${table}.${col} (row ${idCol}=${row[idCol]}) is "${row[col]}", ` +
          `which isn't a valid date (expected YYYY-MM-DD or empty).`
        );
      }
    }
  }
}

const TABLE_TO_JS_KEY = {
  sources: 'sources', apiary_sites: 'apiarySites', honey_types: 'honeyTypes',
  blends: 'blends', tanks: 'tanks', rmp_ids: 'rmpIds', pallets: 'pallets',
  harvest_records: 'harvestRecords', extraction_events: 'extractionEvents', box_weights: 'boxWeights',
  blend_batches: 'blendBatches', products: 'products',
  drums: 'drums', lab_pdf_attachments: 'labPdfAttachments', tutin_tests: 'tutinTests',
  three_in_one_tests: 'threeInOneTests', pollen_tests: 'pollenTests', other_tests: 'otherTests',
  blend_batch_jars: 'blendBatchJars',
  tank_document_attachments: 'tankDocumentAttachments',
};
const JS_KEY_TO_TABLE = Object.fromEntries(Object.entries(TABLE_TO_JS_KEY).map(([t, j]) => [j, t]));

// Maps the renderer's camelCase JS field names to schema.sql's snake_case
// column names, one direction each way. Kept explicit (not auto-derived
// from a naming convention) so a mismatch is a visible mapping-table bug,
// not a silent runtime surprise.
const JS_TO_SQL_FIELD = {
  id: 'id', name: 'name', sourceId: 'source_id', apiaryNumber: 'apiary_number',
  siteName: 'site_name', active: 'active', palletId: 'pallet_id', notes: 'notes', address: 'address',
  apiarySiteId: 'apiary_site_id', harvestDate: 'harvest_date', honeyType: 'honey_type',
  blendHoneyType: 'blend_honey_type', boxType: 'box_type', numberOfBoxes: 'number_of_boxes',
  numberOfHives: 'number_of_hives', quarantine: 'quarantine', rmpIdentifier: 'rmp_identifier',
  harvestRecordId: 'harvest_record_id', tankNumber: 'tank_number', extractionDate: 'extraction_date',
  boxesExtracted: 'boxes_extracted', boxesNotExtracted: 'boxes_not_extracted', reasonNotes: 'reason_notes',
  extractionEventId: 'extraction_event_id', fullBoxWeightKg: 'full_box_weight_kg', wetBoxWeightKg: 'wet_box_weight_kg',
  drumOrBucket: 'drum_or_bucket', drumNumber: 'drum_number', boxNumber: 'box_number',
  dateOfDrum: 'date_of_drum', grossWeightKg: 'gross_weight_kg', netWeightKg: 'net_weight_kg',
  drumWeightKg: 'drum_weight_kg', colour: 'colour', grade: 'grade',
  dateOfHarvest: 'date_of_harvest', dateOfExtraction: 'date_of_extraction', varietalBK: 'varietal_bk',
  source1: 'source_1', source2: 'source_2',
  drumId: 'drum_id', tutinResult: 'tutin_result', mrlTutinLimit: 'mrl_tutin_limit', tutinPassFail: 'tutin_pass_fail',
  testDate: 'test_date', pdfAttachmentId: 'pdf_attachment_id',
  dha: 'dha', mgo: 'mgo', dhaMgoRatio: 'dha_mgo_ratio', npa: 'npa', hmf: 'hmf',
  forecastTableJson: 'forecast_table_json',
  rubus: 'rubus', clover: 'clover', kamahi: 'kamahi', trefoil: 'trefoil',
  rataPohutukawa: 'rata_pohutukawa', hinau: 'hinau', fiveFinger: 'five_finger',
  heath: 'heath', willow: 'willow', cabbageCrops: 'cabbage_crops', carrotFennel: 'carrot_fennel',
  daisyThistle: 'daisy_thistle', dandelion: 'dandelion', flax: 'flax', gorse: 'gorse',
  karaka: 'karaka', manukaKanuka: 'manuka_kanuka', matagouri: 'matagouri',
  mintThymeLavender: 'mint_thyme_lavender', pigeonwood: 'pigeonwood', rewarewa: 'rewarewa',
  southernBeech: 'southern_beech', tawari: 'tawari', tawheowheo: 'tawheowheo',
  vipersBugloss: 'vipers_bugloss', wattle: 'wattle', unidentifiedPct: 'unidentified_pct',
  manuka: 'manuka', kanuka: 'kanuka', tawheroKamahi: 'tawhero_kamahi', quintinia: 'quintinia',
  pennyRoyal: 'penny_royal', apaiacae: 'apaiacae', lotus: 'lotus', mahoeMelicytus: 'mahoe_melicytus',
  pittosporum: 'pittosporum', ranunculus: 'ranunculus',
  nonNectarPct: 'non_nectar_pct', totalPollenCounted: 'total_pollen_counted',
  pollenConcentration: 'pollen_concentration',
  testType: 'test_type', aerobicPlateCount: 'aerobic_plate_count',
  c4WholeHoney: 'c4_whole_honey', c4ProteinExtract: 'c4_protein_extract',
  c4Difference: 'c4_difference', c4Percent: 'c4_percent',
  glyphosatePanel: 'glyphosate_panel', glyphosate: 'glyphosate', glufosinate: 'glufosinate', ampa: 'ampa',
  mpi3pla: 'mpi_3pla', mpi2map: 'mpi_2map', mpi2mba: 'mpi_2mba', mpi4hpla: 'mpi_4hpla',
  mpiClassification: 'mpi_classification', mpiDnaCq: 'mpi_dna_cq',
  honeyTypeCandidates: 'honey_type_candidates', blendBatchId: 'blend_batch_id', efficiencyPct: 'efficiency_pct',
  honeyTypeManualOverride: 'honey_type_manual_override',
  batchCode: 'batch_code', honeyType: 'honey_type', targetPollenPct: 'target_pollen_pct',
  kgPerJar: 'kg_per_jar', blendBatchId: 'blend_batch_id', productId: 'product_id',
  jarsInBox: 'jars_in_box', nzLabelledBox: 'nz_labelled_box', nzLabelledJars: 'nz_labelled_jars',
  chinaLabelledBox: 'china_labelled_box', chinaLabelledJars: 'china_labelled_jars',
  unlabelledBox: 'unlabelled_box', unlabelledJars: 'unlabelled_jars', shippersTotalJars: 'shippers_total_jars',
  bestBeforeDate: 'best_before_date', madeDate: 'made_date', varietal: 'varietal', size: 'size', unitsPerShipper: 'units_per_shipper',
  nzLabelledShippers: 'nz_labelled_shippers', nzLabelledUnits: 'nz_labelled_units',
  unlabelledShippers: 'unlabelled_shippers', unlabelledUnits: 'unlabelled_units',
  fileName: 'file_name', pdfBase64: 'pdf_base64', reportDate: 'report_date',
  mimeType: 'mime_type', fileBase64: 'file_base64', uploadedAt: 'uploaded_at',
  // Generic row-audit columns every table has (see AUDIT_COLS_FULL above).
  // Deliberately NOT named createdAt/createdBy -- those are already used by
  // the admin-authorization audit stamp (authorizeNewRecord(),
  // 09-bb-batch.js) for Extraction/Weight records, a separate piece of data
  // that doesn't persist yet either but is being left alone here on
  // purpose (2026-12-15 schema review, item K2 -- the two were split into
  // separate changes).
  dbCreatedAt: 'created_at', dbUpdatedAt: 'updated_at', deviceId: 'device_id',
  // The admin-authorization creator stamp (authorizeNewRecord(),
  // 09-bb-batch.js) on Extraction and Weight records -- added 2026-12-15
  // (K2, second half). createdAt here is the SAME JS field name the
  // renderer already stamps (row.createdAt = new Date().toISOString()),
  // now finally mapped so it actually persists -- to its OWN column
  // (creation_authorized_at), not the generic created_at/dbCreatedAt one,
  // so the two concepts ("when was this row saved" vs "when did the
  // admin approve creating it") can never collide or fight over which
  // value wins.
  createdBy: 'created_by', createdAt: 'creation_authorized_at',
};
const SQL_TO_JS_FIELD = Object.fromEntries(Object.entries(JS_TO_SQL_FIELD).map(([js, sql]) => [sql, js]));

function jsRowToSqlRow(jsRow) {
  const out = {};
  for (const [jsKey, val] of Object.entries(jsRow)) {
    const sqlKey = JS_TO_SQL_FIELD[jsKey];
    if (sqlKey) out[sqlKey] = (typeof val === 'boolean') ? (val ? 1 : 0) : val;
  }
  return out;
}

function sqlRowToJsRow(sqlRow) {
  const out = {};
  for (const [sqlKey, val] of Object.entries(sqlRow)) {
    const jsKey = SQL_TO_JS_FIELD[sqlKey];
    if (jsKey) out[jsKey] = val;
  }
  return out;
}

// node:sqlite has no db.transaction(fn) convenience wrapper (unlike
// better-sqlite3) -- this is the one-time helper for that, using plain
// BEGIN/COMMIT/ROLLBACK. See design-decisions-log.md #20.
function withTransaction(db, fn) {
  db.exec('BEGIN');
  try {
    fn();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function openDatabase(dbPath, schemaSqlPath) {
  const isFirstRun = dbPath === ':memory:' || !fs.existsSync(dbPath);
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  if (isFirstRun) {
    db.exec(fs.readFileSync(schemaSqlPath, 'utf8'));
  } else {
    // Lightweight migration for the Drums table (Tank Batch prototype),
    // added to schema.sql after some installs already have a database
    // file on disk -- schema.sql only runs on a brand-new file (see
    // isFirstRun above), so an existing install would otherwise throw
    // "no such table: drums" the first time this version's loadAll()
    // runs. IF NOT EXISTS makes this safe to run on every non-fresh
    // launch: a no-op once the table is already there.
    db.exec(`
      CREATE TABLE IF NOT EXISTS drums (
        id                  TEXT PRIMARY KEY,
        pallet_id           TEXT NOT NULL REFERENCES pallets(pallet_id),
        tank_number         TEXT NOT NULL,
        drum_or_bucket      TEXT NOT NULL DEFAULT 'Drum' CHECK (drum_or_bucket IN ('Drum','Bucket')),
        drum_number         TEXT,
        box_number          TEXT,
        date_of_drum        TEXT,
        gross_weight_kg     REAL,
        net_weight_kg       REAL,
        drum_weight_kg      REAL,
        colour              TEXT,
        grade               TEXT,
        notes               TEXT,
        apiary_number       TEXT,
        site_name           TEXT,
        date_of_harvest     TEXT,
        date_of_extraction  TEXT,
        varietal_bk         TEXT,
        blend_honey_type    TEXT,
        source_1            TEXT,
        source_2            TEXT,
        created_at          TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at          TEXT,
        device_id           TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_drums_pallet ON drums(pallet_id);
      CREATE INDEX IF NOT EXISTS idx_drums_tank   ON drums(tank_number);

      CREATE TABLE IF NOT EXISTS lab_pdf_attachments (
        id           TEXT PRIMARY KEY,
        file_name    TEXT NOT NULL,
        pdf_base64   TEXT NOT NULL,
        report_date  TEXT,
        created_at   TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at   TEXT,
        device_id    TEXT
      );

      CREATE TABLE IF NOT EXISTS tutin_tests (
        id                TEXT PRIMARY KEY,
        pallet_id         TEXT NOT NULL REFERENCES pallets(pallet_id),
        drum_id           TEXT NOT NULL REFERENCES drums(id) ON DELETE CASCADE,
        tank_number       TEXT,
        tutin_result      REAL,
        mrl_tutin_limit   REAL NOT NULL DEFAULT 0.7,
        tutin_pass_fail   TEXT GENERATED ALWAYS AS (
                            CASE WHEN tutin_result IS NULL THEN NULL
                                 WHEN tutin_result <= mrl_tutin_limit THEN 'Pass'
                                 ELSE 'Fail' END
                          ) STORED,
        test_date         TEXT,
        pdf_attachment_id TEXT REFERENCES lab_pdf_attachments(id) ON DELETE SET NULL,
        notes             TEXT,
        created_at        TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at        TEXT,
        device_id         TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_tutin_drum   ON tutin_tests(drum_id);
      CREATE INDEX IF NOT EXISTS idx_tutin_pallet ON tutin_tests(pallet_id);

      CREATE TABLE IF NOT EXISTS three_in_one_tests (
        id                TEXT PRIMARY KEY,
        pallet_id         TEXT NOT NULL REFERENCES pallets(pallet_id),
        drum_id           TEXT NOT NULL REFERENCES drums(id) ON DELETE CASCADE,
        tank_number       TEXT,
        test_date         TEXT,
        dha               REAL,
        mgo               REAL,
        dha_mgo_ratio     REAL,
        npa               REAL,
        hmf               REAL,
        pdf_attachment_id TEXT REFERENCES lab_pdf_attachments(id) ON DELETE SET NULL,
        notes             TEXT,
        created_at        TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at        TEXT,
        device_id         TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_3in1_drum   ON three_in_one_tests(drum_id);
      CREATE INDEX IF NOT EXISTS idx_3in1_pallet ON three_in_one_tests(pallet_id);

      CREATE TABLE IF NOT EXISTS pollen_tests (
        id                    TEXT PRIMARY KEY,
        pallet_id             TEXT NOT NULL REFERENCES pallets(pallet_id),
        drum_id               TEXT NOT NULL REFERENCES drums(id) ON DELETE CASCADE,
        tank_number           TEXT,
        test_date             TEXT,
        rubus                 REAL,
        clover                REAL,
        kamahi                REAL,
        trefoil               REAL,
        rata_pohutukawa       REAL,
        hinau                 REAL,
        five_finger           REAL,
        heath                 REAL,
        willow                REAL,
        cabbage_crops         REAL,
        carrot_fennel         REAL,
        daisy_thistle         REAL,
        dandelion             REAL,
        flax                  REAL,
        gorse                 REAL,
        karaka                REAL,
        manuka_kanuka         REAL,
        matagouri             REAL,
        mint_thyme_lavender   REAL,
        pigeonwood            REAL,
        rewarewa              REAL,
        southern_beech        REAL,
        tawari                REAL,
        tawheowheo            REAL,
        vipers_bugloss        REAL,
        wattle                REAL,
        unidentified_pct      REAL,
        non_nectar_pct        REAL,
        total_pollen_counted  REAL,
        pollen_concentration  REAL,
        pdf_attachment_id     TEXT REFERENCES lab_pdf_attachments(id) ON DELETE SET NULL,
        notes                 TEXT,
        created_at            TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at            TEXT,
        device_id             TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pollen_drum   ON pollen_tests(drum_id);
      CREATE INDEX IF NOT EXISTS idx_pollen_pallet ON pollen_tests(pallet_id);

      CREATE TABLE IF NOT EXISTS other_tests (
        id                    TEXT PRIMARY KEY,
        pallet_id             TEXT NOT NULL REFERENCES pallets(pallet_id),
        drum_id               TEXT NOT NULL REFERENCES drums(id) ON DELETE CASCADE,
        tank_number           TEXT,
        test_date             TEXT,
        test_type             TEXT NOT NULL CHECK (test_type IN ('Microbiology','C4 Sugars','Glyphosate','MPI Manuka Attributes','MPI Manuka Classification')),
        aerobic_plate_count   REAL,
        c4_whole_honey        REAL,
        c4_protein_extract    REAL,
        c4_difference         REAL,
        c4_percent            REAL,
        glyphosate_panel      TEXT CHECK (glyphosate_panel IS NULL OR glyphosate_panel IN ('Standard','Trace')),
        glyphosate            REAL,
        glufosinate           REAL,
        ampa                  REAL,
        mpi_3pla              REAL,
        mpi_2map              REAL,
        mpi_2mba              REAL,
        mpi_4hpla             REAL,
        mpi_classification    TEXT,
        mpi_dna_cq            REAL,
        pdf_attachment_id     TEXT REFERENCES lab_pdf_attachments(id) ON DELETE SET NULL,
        notes                 TEXT,
        created_at            TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at            TEXT,
        device_id             TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_other_test_drum   ON other_tests(drum_id);
      CREATE INDEX IF NOT EXISTS idx_other_test_pallet ON other_tests(pallet_id);

      CREATE TABLE IF NOT EXISTS blend_batches (
        id                  TEXT PRIMARY KEY,
        batch_code          TEXT NOT NULL,
        honey_type          TEXT NOT NULL CHECK (honey_type IN ('Manuka','Tawari','Rewarewa','Puatane','Kanuka','Rata')),
        target_pollen_pct   REAL,
        notes               TEXT,
        created_at          TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at          TEXT,
        device_id           TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_blend_batches_code_active ON blend_batches(batch_code) WHERE deleted_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_blend_batches_type ON blend_batches(honey_type);
    `);

    // ALTER TABLE ADD COLUMN has no "IF NOT EXISTS" in SQLite, and these
    // three columns are being added to tables that may already exist
    // (from a previous version of this same migration block) without
    // them -- a plain ALTER TABLE would throw "duplicate column" on any
    // install that already has it, and since these run inside one
    // multi-statement db.exec() elsewhere in this file, one duplicate-
    // column error would abort every statement after it in that same
    // call. addColumnIfMissing checks first via PRAGMA table_info rather
    // than relying on try/catch to swallow the error, so it's explicit
    // about what it's doing and safe to call on every non-fresh launch.
    addColumnIfMissing(db, 'drums', 'blend_batch_id', "TEXT REFERENCES blend_batches(id) ON DELETE SET NULL");
    db.exec('CREATE INDEX IF NOT EXISTS idx_drums_blend_batch ON drums(blend_batch_id)');
    addColumnIfMissing(db, 'three_in_one_tests', 'honey_type_candidates', "TEXT");
    addColumnIfMissing(db, 'three_in_one_tests', 'efficiency_pct', "REAL");
    addColumnIfMissing(db, 'three_in_one_tests', 'forecast_table_json', "TEXT");
    addColumnIfMissing(db, 'pollen_tests', 'honey_type_candidates', "TEXT");
    addColumnIfMissing(db, 'pollen_tests', 'manuka', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'kanuka', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'tawhero_kamahi', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'quintinia', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'penny_royal', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'apaiacae', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'lotus', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'mahoe_melicytus', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'pittosporum', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'ranunculus', "REAL");
    addColumnIfMissing(db, 'pollen_tests', 'honey_type_manual_override', "INTEGER DEFAULT 0");
    addColumnIfMissing(db, 'three_in_one_tests', 'honey_type_manual_override', "INTEGER DEFAULT 0");
    addColumnIfMissing(db, 'apiary_sites', 'address', "TEXT");

    db.exec(`
      CREATE TABLE IF NOT EXISTS products (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        kg_per_jar  REAL NOT NULL DEFAULT 0,
        active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
        created_at  TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at  TEXT,
        device_id   TEXT
      );

      CREATE TABLE IF NOT EXISTS blend_batch_jars (
        id                  TEXT PRIMARY KEY,
        blend_batch_id      TEXT NOT NULL REFERENCES blend_batches(id) ON DELETE CASCADE,
        product_id          TEXT REFERENCES products(id),
        jars_in_box         REAL,
        mgo                 REAL,
        nz_labelled_box     REAL,
        nz_labelled_jars    REAL,
        china_labelled_box  REAL,
        china_labelled_jars REAL,
        unlabelled_box      REAL,
        unlabelled_jars     REAL,
        shippers_total_jars REAL GENERATED ALWAYS AS (
                              COALESCE(nz_labelled_jars,0) + COALESCE(china_labelled_jars,0) + COALESCE(unlabelled_jars,0)
                            ) STORED,
        notes               TEXT,
        created_at          TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at          TEXT,
        device_id           TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_blend_batch_jars_batch ON blend_batch_jars(blend_batch_id);

      CREATE TABLE IF NOT EXISTS tank_document_attachments (
        id            TEXT PRIMARY KEY,
        tank_number   TEXT NOT NULL,
        file_name     TEXT NOT NULL,
        mime_type     TEXT,
        file_base64   TEXT NOT NULL,
        uploaded_at   TEXT NOT NULL DEFAULT (datetime('now')),
        notes         TEXT,
        created_at    TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at    TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at    TEXT,
        device_id     TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_tank_document_attachments_tank ON tank_document_attachments(tank_number);
    `);
    addColumnIfMissing(db, 'blend_batches', 'best_before_date', "TEXT");
    // made_date: manual override for a batch's made-date, used by MGO
    // (Current)'s projection (see batchMadeDate() in renderer/js/
    // 09-bb-batch.js) -- NULL means "derive it from the batch code
    // instead" (batchMadeDateFromBatchCode), not "unknown batch", so this
    // column is deliberately left unset on every batch that doesn't need
    // a manual correction.
    addColumnIfMissing(db, 'blend_batches', 'made_date', "TEXT");
    // created_by / creation_authorized_at: the admin-authorization creator
    // stamp for Extraction and Weight records (K2, 2026-12-15) -- see the
    // schema.sql comment above extraction_events.created_by for what it is
    // and why it's two separate columns, not reusing created_at/updated_at.
    addColumnIfMissing(db, 'extraction_events', 'created_by', "TEXT");
    addColumnIfMissing(db, 'extraction_events', 'creation_authorized_at', "TEXT");
    addColumnIfMissing(db, 'box_weights', 'created_by', "TEXT");
    addColumnIfMissing(db, 'box_weights', 'creation_authorized_at', "TEXT");
    runMigrations(db);
    ensureFkAndUniqueIndexes(db);
    ensureViews(db);
    repairDdMmmYyDates(db);
    repairDrumTraceDatesToDisplayFormat(db);
    repairFlatEfficiencyDefault(db);
  }
  return db;
}

// SQLite has no "ALTER TABLE ... DROP CONSTRAINT" -- relaxing drums.
// drum_or_bucket from CHECK(IN ('Drum','Bucket')) to plain text (real
// historical container data violates the old constraint outright: "White
// Drum", "Drum 3/4", "20lt Bucket", etc. -- found via a real bulk import
// where this silently rolled back the ENTIRE snapshot save on every row
// after the first few, since this app's persistence model deletes and
// reinserts everything on every change) requires the standard SQLite
// table-rebuild pattern: create a new table with the relaxed definition,
// copy every row across, drop the old table, rename the new one into
// place. Detected via sqlite_master's own stored CREATE TABLE text for
// drums, so this only runs (and only touches anything) on a database
// that genuinely still has the old constraint -- safe to call on every
// launch.
// Throws if the database's own foreign keys are inconsistent -- used
// right after a table-rebuild migration's copy, since nothing else
// checks that every row survived the copy with its references intact.
// Can't undo the rebuild at this point (the transaction has already
// committed), so this is a loud alarm rather than a rollback: given the
// rebuild only ever copies existing columns verbatim, a violation found
// here means the SOURCE data already had one, which is itself worth
// surfacing immediately rather than carrying forward silently (K3,
// 2026-12-15 schema review).
function assertNoForeignKeyViolations(db, migrationName) {
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length > 0) {
    throw new Error(
      migrationName + ': PRAGMA foreign_key_check found ' + violations.length +
      ' dangling foreign key reference(s) after the rebuild -- ' +
      JSON.stringify(violations.slice(0, 5))
    );
  }
}

function relaxDrumOrBucketConstraint(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='drums'`).get();
  if (!row || !row.sql || !row.sql.includes("CHECK (drum_or_bucket IN")) return; // already relaxed, or a fresh install that never had the old constraint

  db.exec('PRAGMA foreign_keys=OFF');
  try {
    withTransaction(db, () => {
      db.exec(`
        CREATE TABLE drums_new (
          id                  TEXT PRIMARY KEY,
          pallet_id           TEXT NOT NULL REFERENCES pallets(pallet_id),
          tank_number         TEXT NOT NULL,
          drum_or_bucket      TEXT NOT NULL DEFAULT 'Drum',
          drum_number         TEXT,
          box_number          TEXT,
          date_of_drum        TEXT,
          gross_weight_kg     REAL,
          net_weight_kg       REAL,
          drum_weight_kg      REAL,
          colour              TEXT,
          grade               TEXT,
          notes               TEXT,
          apiary_number       TEXT,
          site_name           TEXT,
          date_of_harvest     TEXT,
          date_of_extraction  TEXT,
          varietal_bk         TEXT,
          blend_honey_type    TEXT,
          source_1            TEXT,
          source_2            TEXT,
          blend_batch_id      TEXT REFERENCES blend_batches(id) ON DELETE SET NULL,
          created_at          TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at          TEXT,
          device_id           TEXT
        );
        INSERT INTO drums_new SELECT
          id, pallet_id, tank_number, drum_or_bucket, drum_number, box_number,
          date_of_drum, gross_weight_kg, net_weight_kg, drum_weight_kg, colour,
          grade, notes, apiary_number, site_name, date_of_harvest, date_of_extraction,
          varietal_bk, blend_honey_type, source_1, source_2, blend_batch_id,
          created_at, updated_at, deleted_at, device_id
        FROM drums;
        DROP TABLE drums;
        ALTER TABLE drums_new RENAME TO drums;
        CREATE INDEX IF NOT EXISTS idx_drums_pallet ON drums(pallet_id);
        CREATE INDEX IF NOT EXISTS idx_drums_blend_batch ON drums(blend_batch_id);
      `);
    });
    assertNoForeignKeyViolations(db, 'relaxDrumOrBucketConstraint');
  } finally {
    // Always restored, even if the rebuild above threw -- previously this
    // sat after withTransaction() with no try/finally, so a failed
    // rebuild left foreign keys OFF for the rest of the connection's
    // life (K3, 2026-12-15 schema review).
    db.exec('PRAGMA foreign_keys=ON');
  }
}

// Same rebuild pattern as relaxDrumOrBucketConstraint just above: SQLite
// can't ALTER a CHECK constraint, so expanding honey_type to allow
// 'Maunga' and 'Nga Miere' (real batch codes exist for both -- see
// honeyTypeFromBatchCode in the renderer) needs a full table rebuild.
// Detected the same way, via sqlite_master's stored CREATE TABLE text.
function expandHoneyTypeConstraint(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='blend_batches'`).get();
  if (!row || !row.sql || !row.sql.includes("'Rata'))")) return; // already expanded (or a fresh install that never had the narrower constraint)

  db.exec('PRAGMA foreign_keys=OFF');
  try {
    withTransaction(db, () => {
      db.exec(`
        CREATE TABLE blend_batches_new (
          id                  TEXT PRIMARY KEY,
          batch_code          TEXT NOT NULL,
          honey_type          TEXT NOT NULL CHECK (honey_type IN ('Manuka','Tawari','Rewarewa','Puatane','Kanuka','Rata','Maunga','Nga Miere')),
          target_pollen_pct   REAL,
          best_before_date    TEXT,
          made_date           TEXT,
          notes               TEXT,
          created_at          TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at          TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at          TEXT,
          device_id           TEXT
        );
        INSERT INTO blend_batches_new SELECT
          id, batch_code, honey_type, target_pollen_pct, best_before_date, made_date, notes,
          created_at, updated_at, deleted_at, device_id
        FROM blend_batches;
        DROP TABLE blend_batches;
        ALTER TABLE blend_batches_new RENAME TO blend_batches;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_blend_batches_code_active ON blend_batches(batch_code) WHERE deleted_at IS NULL;
        CREATE INDEX IF NOT EXISTS idx_blend_batches_type ON blend_batches(honey_type);
      `);
    });
    assertNoForeignKeyViolations(db, 'expandHoneyTypeConstraint');
  } finally {
    // Always restored, even if the rebuild above threw -- see the
    // matching comment in relaxDrumOrBucketConstraint above (K3,
    // 2026-12-15 schema review).
    db.exec('PRAGMA foreign_keys=ON');
  }
}

// Schema version, tracked via SQLite's own PRAGMA user_version -- added
// 2026-12-15 (K3, schema review) to replace deciding whether
// relaxDrumOrBucketConstraint/expandHoneyTypeConstraint still need to
// run by string-matching sqlite_master's stored CREATE TABLE text (now
// fragile insurance only -- each function still checks its own DDL text
// too, as a harmless second layer, but openDatabase() no longer relies
// on it to decide whether to even try).
//
// Version 1 = drums.drum_or_bucket relaxed from CHECK('Drum','Bucket')
// to plain text. Version 2 = blend_batches.honey_type expanded to
// include 'Maunga'/'Nga Miere'.
//
// Every real database today predates this counter, so user_version
// reads 0 on first run under this code. Rather than assume a 0 means
// "needs every migration from scratch", the bootstrap branch below
// checks the ACTUAL current schema once, the same way the old
// text-sniffing detection did, purely to work out which migrations a
// real database already has -- so upgrading to this version counter
// never re-runs a migration that's already applied. From then on, a
// plain version number comparison is all that's needed.
const CURRENT_SCHEMA_VERSION = 2;

function runMigrations(db) {
  const startingVersion = db.prepare('PRAGMA user_version').get().user_version;
  let version = startingVersion;

  if (version === 0) {
    const drumsRow = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='drums'`).get();
    const alreadyRelaxed = !drumsRow || !drumsRow.sql || !drumsRow.sql.includes("CHECK (drum_or_bucket IN");
    const batchesRow = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='blend_batches'`).get();
    const alreadyExpanded = !batchesRow || !batchesRow.sql || !batchesRow.sql.includes("'Rata'))");
    if (alreadyRelaxed) version = 1;
    if (alreadyRelaxed && alreadyExpanded) version = 2;
    // Bootstrap detection alone can conclude the DB is already fully
    // caught up (both already true) without either migration below ever
    // running -- persist that here, since neither branch's own
    // db.exec('PRAGMA user_version = ...') would otherwise fire and this
    // same bootstrap check would silently repeat on every future launch.
    if (version !== startingVersion) db.exec('PRAGMA user_version = ' + version);
  }

  if (version < 1) {
    relaxDrumOrBucketConstraint(db);
    version = 1;
    db.exec('PRAGMA user_version = ' + version);
  }
  if (version < 2) {
    expandHoneyTypeConstraint(db);
    version = 2;
    db.exec('PRAGMA user_version = ' + version);
  }
  // Version 3 (2026-12-15, K6 -- see addJsonValidCheckToThreeInOneTests/
  // addJsonValidCheckToPollenTests below) is deliberately NOT bumped to
  // unconditionally here the way 1 and 2 are above: those two rebuilds can
  // be blocked by real data (a row whose honey_type_candidates isn't valid
  // JSON), and unlike version 1/2's migrations, there's no way to repair
  // that automatically -- it needs a person to look at the flagged rows.
  // So this stays retry-on-every-launch (cheap: a couple of SELECTs) until
  // both tables are actually clean and the rebuild succeeds, rather than
  // marking the version done regardless and never trying again.
  if (version < 3) {
    const threeInOneDone = addJsonValidCheckToThreeInOneTests(db);
    const pollenDone = addJsonValidCheckToPollenTests(db);
    if (threeInOneDone && pollenDone) {
      version = 3;
      db.exec('PRAGMA user_version = ' + version);
    }
  }
}

// SQLite can't ALTER a CHECK constraint onto an existing column, so adding
// json_valid(honey_type_candidates) needs the same full-table-rebuild
// pattern as relaxDrumOrBucketConstraint/expandHoneyTypeConstraint above
// (K6, 2026-12-15 schema review). Unlike those two, a rebuild here can
// genuinely be blocked by real data -- an existing row whose
// honey_type_candidates already holds something that isn't valid JSON --
// so this pre-scans first and, if it finds any, records which rows via
// app_meta and leaves the table alone rather than attempting a rebuild
// that would fail (or silently moving on, which would let the CHECK
// never get added). Returns true once the table's CHECK is confirmed in
// place (whether it needed rebuilding this run or already had it), false
// if blocked by bad data -- runMigrations() above only advances past
// version 3 once both tables return true.
function addJsonValidCheckToThreeInOneTests(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='three_in_one_tests'`).get();
  if (!row || !row.sql || row.sql.includes('json_valid(honey_type_candidates)')) return true; // already done, or a fresh install that already has it

  const bad = db.prepare(
    `SELECT id FROM three_in_one_tests WHERE honey_type_candidates IS NOT NULL AND json_valid(honey_type_candidates) = 0`
  ).all();
  if (bad.length > 0) {
    setMeta(db, 'migrationBlocked.threeInOneJsonValid', JSON.stringify(bad.map((r) => r.id)));
    return false;
  }
  setMeta(db, 'migrationBlocked.threeInOneJsonValid', '');

  db.exec('PRAGMA foreign_keys=OFF');
  try {
    withTransaction(db, () => {
      db.exec(`
        CREATE TABLE three_in_one_tests_new (
          id                TEXT PRIMARY KEY,
          pallet_id         TEXT NOT NULL REFERENCES pallets(pallet_id),
          drum_id           TEXT NOT NULL REFERENCES drums(id) ON DELETE CASCADE,
          tank_number       TEXT,
          test_date         TEXT,
          dha               REAL,
          mgo               REAL,
          dha_mgo_ratio     REAL,
          npa               REAL,
          hmf               REAL,
          forecast_table_json TEXT,
          efficiency_pct    REAL,
          honey_type_candidates TEXT CHECK (honey_type_candidates IS NULL OR json_valid(honey_type_candidates)),
          honey_type_manual_override INTEGER DEFAULT 0 CHECK (honey_type_manual_override IN (0,1)),
          pdf_attachment_id TEXT REFERENCES lab_pdf_attachments(id) ON DELETE SET NULL,
          notes             TEXT,
          created_at        TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at        TEXT,
          device_id         TEXT
        );
        INSERT INTO three_in_one_tests_new SELECT
          id, pallet_id, drum_id, tank_number, test_date, dha, mgo, dha_mgo_ratio,
          npa, hmf, forecast_table_json, efficiency_pct, honey_type_candidates,
          honey_type_manual_override, pdf_attachment_id, notes,
          created_at, updated_at, deleted_at, device_id
        FROM three_in_one_tests;
        DROP TABLE three_in_one_tests;
        ALTER TABLE three_in_one_tests_new RENAME TO three_in_one_tests;
        CREATE INDEX IF NOT EXISTS idx_3in1_drum   ON three_in_one_tests(drum_id);
        CREATE INDEX IF NOT EXISTS idx_3in1_pallet ON three_in_one_tests(pallet_id);
        CREATE INDEX IF NOT EXISTS idx_3in1_pdf_attachment ON three_in_one_tests(pdf_attachment_id);
      `);
    });
    assertNoForeignKeyViolations(db, 'addJsonValidCheckToThreeInOneTests');
  } finally {
    db.exec('PRAGMA foreign_keys=ON');
  }
  return true;
}

// Same pattern as addJsonValidCheckToThreeInOneTests above, for
// pollen_tests' honey_type_candidates column (K6, 2026-12-15).
function addJsonValidCheckToPollenTests(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='pollen_tests'`).get();
  if (!row || !row.sql || row.sql.includes('json_valid(honey_type_candidates)')) return true;

  const bad = db.prepare(
    `SELECT id FROM pollen_tests WHERE honey_type_candidates IS NOT NULL AND json_valid(honey_type_candidates) = 0`
  ).all();
  if (bad.length > 0) {
    setMeta(db, 'migrationBlocked.pollenJsonValid', JSON.stringify(bad.map((r) => r.id)));
    return false;
  }
  setMeta(db, 'migrationBlocked.pollenJsonValid', '');

  db.exec('PRAGMA foreign_keys=OFF');
  try {
    withTransaction(db, () => {
      db.exec(`
        CREATE TABLE pollen_tests_new (
          id                    TEXT PRIMARY KEY,
          pallet_id             TEXT NOT NULL REFERENCES pallets(pallet_id),
          drum_id               TEXT NOT NULL REFERENCES drums(id) ON DELETE CASCADE,
          tank_number           TEXT,
          test_date             TEXT,
          rubus                 REAL,
          clover                REAL,
          kamahi                REAL,
          trefoil               REAL,
          rata_pohutukawa       REAL,
          hinau                 REAL,
          five_finger           REAL,
          heath                 REAL,
          willow                REAL,
          cabbage_crops         REAL,
          carrot_fennel         REAL,
          daisy_thistle         REAL,
          dandelion             REAL,
          flax                  REAL,
          gorse                 REAL,
          karaka                REAL,
          manuka_kanuka         REAL,
          matagouri             REAL,
          mint_thyme_lavender   REAL,
          pigeonwood            REAL,
          rewarewa              REAL,
          southern_beech        REAL,
          tawari                REAL,
          tawheowheo            REAL,
          vipers_bugloss        REAL,
          wattle                REAL,
          unidentified_pct      REAL,
          non_nectar_pct        REAL,
          total_pollen_counted  REAL,
          pollen_concentration  REAL,
          manuka                REAL,
          kanuka                REAL,
          tawhero_kamahi        REAL,
          quintinia             REAL,
          penny_royal           REAL,
          apaiacae              REAL,
          lotus                 REAL,
          mahoe_melicytus       REAL,
          pittosporum           REAL,
          ranunculus            REAL,
          honey_type_candidates TEXT CHECK (honey_type_candidates IS NULL OR json_valid(honey_type_candidates)),
          honey_type_manual_override INTEGER DEFAULT 0 CHECK (honey_type_manual_override IN (0,1)),
          pdf_attachment_id     TEXT REFERENCES lab_pdf_attachments(id) ON DELETE SET NULL,
          notes                 TEXT,
          created_at            TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at            TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at            TEXT,
          device_id             TEXT
        );
        INSERT INTO pollen_tests_new SELECT
          id, pallet_id, drum_id, tank_number, test_date, rubus, clover, kamahi,
          trefoil, rata_pohutukawa, hinau, five_finger, heath, willow, cabbage_crops,
          carrot_fennel, daisy_thistle, dandelion, flax, gorse, karaka, manuka_kanuka,
          matagouri, mint_thyme_lavender, pigeonwood, rewarewa, southern_beech, tawari,
          tawheowheo, vipers_bugloss, wattle, unidentified_pct, non_nectar_pct,
          total_pollen_counted, pollen_concentration, manuka, kanuka, tawhero_kamahi,
          quintinia, penny_royal, apaiacae, lotus, mahoe_melicytus, pittosporum,
          ranunculus, honey_type_candidates, honey_type_manual_override,
          pdf_attachment_id, notes, created_at, updated_at, deleted_at, device_id
        FROM pollen_tests;
        DROP TABLE pollen_tests;
        ALTER TABLE pollen_tests_new RENAME TO pollen_tests;
        CREATE INDEX IF NOT EXISTS idx_pollen_drum   ON pollen_tests(drum_id);
        CREATE INDEX IF NOT EXISTS idx_pollen_pallet ON pollen_tests(pallet_id);
        CREATE INDEX IF NOT EXISTS idx_pollen_pdf_attachment ON pollen_tests(pdf_attachment_id);
      `);
    });
    assertNoForeignKeyViolations(db, 'addJsonValidCheckToPollenTests');
  } finally {
    db.exec('PRAGMA foreign_keys=ON');
  }
  return true;
}

// Lightweight, always-safe index maintenance -- unlike the version-gated
// migrations above, this runs on EVERY open of an existing database (see
// openDatabase() below), not just once. Each piece here is independently
// idempotent (CREATE INDEX IF NOT EXISTS, or a check-then-create that
// bails out harmlessly if it's already correct), and some depend on real
// data being clean -- gating those behind a one-shot "done" flag would
// mean a launch that's blocked by dirty data (a genuine duplicate name,
// say) could never retry once the data's fixed. (K5/K6, 2026-12-15 schema
// review.)
function ensureFkAndUniqueIndexes(db) {
  // blend_batch_jars.product_id and four tables' pdf_attachment_id are
  // real foreign keys with no supporting index -- purely additive, can
  // never fail regardless of existing data.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tutin_pdf_attachment ON tutin_tests(pdf_attachment_id);
    CREATE INDEX IF NOT EXISTS idx_3in1_pdf_attachment ON three_in_one_tests(pdf_attachment_id);
    CREATE INDEX IF NOT EXISTS idx_pollen_pdf_attachment ON pollen_tests(pdf_attachment_id);
    CREATE INDEX IF NOT EXISTS idx_other_test_pdf_attachment ON other_tests(pdf_attachment_id);
    CREATE INDEX IF NOT EXISTS idx_blend_batch_jars_product ON blend_batch_jars(product_id);
  `);

  // products.name had no unique index at all (K5); the five existing
  // lookup-name indexes are case-sensitive, while the app treats these
  // names case-insensitively in the UI (K6). Both need a duplicate check
  // first -- building a COLLATE NOCASE unique index over data that
  // already has a case-variant collision (or, for products, any
  // duplicate at all) would throw.
  ensureNocaseUniqueIndex(db, 'products', 'idx_products_name_active');
  ensureNocaseUniqueIndex(db, 'sources', 'idx_sources_name_active');
  ensureNocaseUniqueIndex(db, 'honey_types', 'idx_honey_types_name_active');
  ensureNocaseUniqueIndex(db, 'blends', 'idx_blends_name_active');
  ensureNocaseUniqueIndex(db, 'tanks', 'idx_tanks_name_active');
  ensureNocaseUniqueIndex(db, 'rmp_ids', 'idx_rmp_ids_name_active');
}

// Makes sure pallet_status and box_weight_totals (schema.sql) exist, with
// their current (correct) definitions, on every database -- not just a
// fresh install. schema.sql's CREATE VIEW statements only ever ran on
// isFirstRun (openDatabase() above); an existing, upgraded database never
// picked them up, so on a real installed app these two views most likely
// never existed at all, however long ago they were added to schema.sql.
//
// Safe to just drop and recreate unconditionally on every launch, unlike
// the table rebuilds above: a view has no data of its own (it's just a
// saved query), so there's nothing to migrate, no dirty-data case to guard
// against, and recreating it is instant. This also means a later fix to
// either view's definition (such as this one, K4, fixing pallet_status
// double-counting boxes when a harvest line has more than one extraction)
// reaches every database automatically on next launch, the same way the
// index/CHECK work above does.
function ensureViews(db) {
  db.exec('DROP VIEW IF EXISTS pallet_status');
  db.exec(`
    CREATE VIEW pallet_status AS
    SELECT
      p.pallet_id,
      COALESCE(h.total_boxes_harvested, 0)        AS total_boxes_harvested,
      COALESCE(e.total_boxes_extracted, 0)        AS total_boxes_extracted,
      COALESCE(e.total_boxes_not_extracted, 0)    AS total_boxes_not_extracted,
      CASE
        WHEN COALESCE(h.total_boxes_harvested, 0) = 0 THEN 'no harvest recorded'
        WHEN COALESCE(e.total_boxes_extracted, 0) = 0 THEN 'awaiting extraction'
        WHEN COALESCE(e.total_boxes_extracted, 0) < COALESCE(h.total_boxes_harvested, 0) THEN 'partially extracted'
        ELSE 'fully extracted'
      END AS status
    FROM pallets p
    LEFT JOIN (
      SELECT pallet_id, SUM(number_of_boxes) AS total_boxes_harvested
      FROM harvest_records
      WHERE deleted_at IS NULL
      GROUP BY pallet_id
    ) h ON h.pallet_id = p.pallet_id
    LEFT JOIN (
      SELECT hr.pallet_id,
             SUM(ee.boxes_extracted)     AS total_boxes_extracted,
             SUM(ee.boxes_not_extracted) AS total_boxes_not_extracted
      FROM extraction_events ee
      JOIN harvest_records hr ON hr.id = ee.harvest_record_id AND hr.deleted_at IS NULL
      WHERE ee.deleted_at IS NULL
      GROUP BY hr.pallet_id
    ) e ON e.pallet_id = p.pallet_id
    WHERE p.deleted_at IS NULL
  `);

  db.exec('DROP VIEW IF EXISTS box_weight_totals');
  db.exec(`
    CREATE VIEW box_weight_totals AS
    SELECT
      bw.id                                    AS box_weight_id,
      bw.extraction_event_id,
      bw.net_weight_kg                         AS net_kg_per_box,
      ee.boxes_extracted,
      bw.net_weight_kg * ee.boxes_extracted    AS total_net_weight_kg
    FROM box_weights bw
    JOIN extraction_events ee ON ee.id = bw.extraction_event_id
    WHERE bw.deleted_at IS NULL AND ee.deleted_at IS NULL
  `);
}

// Creates (or upgrades to COLLATE NOCASE) a unique index on `table`.name,
// for the active (deleted_at IS NULL) rows only -- same shape as every
// existing lookup-name index. If `indexName` already exists and is
// already COLLATE NOCASE, this is a no-op. Otherwise it checks for a
// case-insensitive duplicate first (two rows whose names only differ by
// case -- or, for a table with no index yet, any duplicate at all) and,
// if found, records which names collide via app_meta and leaves the
// table's indexing exactly as it was, rather than crashing or silently
// giving up -- the next call (next app launch) tries again, so this
// self-heals the moment the real duplicate is renamed/merged.
function ensureNocaseUniqueIndex(db, table, indexName) {
  const existing = db.prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND name=?`).get(indexName);
  if (existing && existing.sql && existing.sql.toUpperCase().includes('COLLATE NOCASE')) return;

  const dupes = db.prepare(
    `SELECT name FROM ${table} WHERE deleted_at IS NULL GROUP BY name COLLATE NOCASE HAVING COUNT(*) > 1`
  ).all();
  if (dupes.length > 0) {
    setMeta(db, 'indexBlocked.' + indexName, JSON.stringify(dupes.map((d) => d.name)));
    return;
  }
  setMeta(db, 'indexBlocked.' + indexName, '');

  if (existing) db.exec(`DROP INDEX ${indexName}`);
  db.exec(`CREATE UNIQUE INDEX ${indexName} ON ${table}(name COLLATE NOCASE) WHERE deleted_at IS NULL`);
}

// One-time repair for a real, now-fixed bug: excelCellToText (bulk-import
// date-cell reading, shared by Drums' own Date of Drum/Harvest/Extraction
// columns and Tutin/3in1/Pollen/Other Test's "Date of Drum" column) used
// to run a real Excel date cell through formatDeclDate -- a DD-MMM-YY
// *display*-formatter meant only for Harvest Declaration PDF text -- and
// store that formatted string as the field's actual value, instead of a
// real ISO date. See the full story in renderer/js/17-drums-bulk-import.js's
// excelCellToText comment. Confirmed against the real production database
// (2026-08-01): every bulk-imported historical row across drums,
// tutin_tests, three_in_one_tests, pollen_tests, and other_tests had this
// problem (2,000+ rows) -- non-bulk-imported data (harvest_records,
// extraction_events, anything entered through the app's own forms) was
// unaffected, since only the Excel-reading path went through the buggy
// function.
//
// This repairs every already-corrupted row it can confidently interpret,
// converting DD-MMM-YY back to real ISO (YYYY-MM-DD) so native date
// inputs, sorting, and real date math (e.g. Forecast MGO's elapsed-time
// calculation) all work correctly against historical data too, not just
// newly-imported data going forward. A handful of drums.date_of_extraction
// values were found corrupted further still -- multiple dates concatenated
// with no separator (e.g. "16-Mar-17-17-Mar-17-20-Mar-17", apparently a
// multi-session extraction recorded as free text in the original
// spreadsheet) -- for those, the LAST date found is used as the single
// best interpretation (chronologically latest = most likely "completed
// on" date) rather than guessing further or discarding the row's date
// entirely; repairedCount/multiDateCount are recorded in app_meta so this
// can be reported back to a person reviewing the fix. Gated by an
// app_meta flag so it only actually scans once, not on every launch.
function repairDdMmmYyDates(db) {
  if (getMeta(db, 'dateFormatRepair.20260801') === 'done') return;
  const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const singleRe = /^(\d{2})-([A-Za-z]{3})-(\d{2})$/;
  const multiRe = /(\d{2})-([A-Za-z]{3})-(\d{2})/g;
  function toIso(dd, mon, yy) {
    const mi = MONTHS.indexOf(mon.toLowerCase());
    if (mi === -1) return null;
    const yyyy = Number(yy) <= 69 ? '20' + yy : '19' + yy; // same Y2K-style pivot convention used elsewhere for 2-digit years
    return yyyy + '-' + String(mi + 1).padStart(2, '0') + '-' + dd;
  }
  const targets = [
    ['drums', 'date_of_drum'], ['drums', 'date_of_harvest'], ['drums', 'date_of_extraction'],
    ['tutin_tests', 'test_date'], ['three_in_one_tests', 'test_date'],
    ['pollen_tests', 'test_date'], ['other_tests', 'test_date'],
  ];
  let repairedCount = 0, multiDateCount = 0;
  for (const [table, col] of targets) {
    const rows = db.prepare(`SELECT rowid, ${col} as v FROM ${table} WHERE ${col} IS NOT NULL AND ${col} != ''`).all();
    const update = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE rowid = ?`);
    for (const row of rows) {
      const v = row.v;
      const single = v.match(singleRe);
      if (single) {
        const iso = toIso(single[1], single[2], single[3]);
        if (iso) { update.run(iso, row.rowid); repairedCount++; }
        continue;
      }
      const matches = [...v.matchAll(multiRe)];
      if (matches.length > 1) {
        const last = matches[matches.length - 1];
        const iso = toIso(last[1], last[2], last[3]);
        if (iso) { update.run(iso, row.rowid); repairedCount++; multiDateCount++; }
      }
    }
  }
  setMeta(db, 'dateFormatRepair.20260801', 'done');
  setMeta(db, 'dateFormatRepair.20260801.repairedCount', String(repairedCount));
  setMeta(db, 'dateFormatRepair.20260801.multiDateCount', String(multiDateCount));
}

// One-off repair, 2026-12-15 (K19): repairDdMmmYyDates above already fixed
// the historical DD-Mon-YY backlog once (946 dates, 2026-08-01) and then
// marked itself permanently done -- but drums.date_of_harvest/
// date_of_extraction later picked up a *second* backlog of 510 old-format
// drums (almost certainly from a later bulk import), which repairDdMmmYyDates
// will never touch again since its own "done" flag is already set. Unlike
// that repair, this one does NOT collapse a multi-date field down to just
// the last date -- Jim confirmed a drum can genuinely be filled from more
// than one harvest run, so every date in a multi-date field is converted to
// ISO and KEPT, still separated by " / ", in its original order. Gated by
// its own one-off meta key (distinct from repairDdMmmYyDates's) so it
// doesn't re-run its work every launch, but also doesn't depend on, or
// interfere with, that older repair's flag.
// One-off repair, 2026-12-15 (K20) -- corrects the K19 repair above, same
// day. K19 (repairDrumMultiHarvestDates, now removed) wrongly treated
// drums.date_of_harvest/date_of_extraction as real ISO date columns and
// converted 510 drums' worth of values from the app's own DD-Mon-YY display
// format (e.g. "26-Feb-17 / 27-Feb-17 / 07-Mar-17") into ISO. That was a
// mistake: these two fields are an editable trace/label snapshot that
// applyTankBatchAutoFill() (renderer/js/06-manual-assignment-preview.js)
// has always written directly in DD-Mon-YY (joined with " / " for more than
// one contributing date) -- ISO was never their native format. This repair
// finds any value K19 converted (a single ISO date, or several joined by
// " / ") and converts it back to DD-Mon-YY, keeping every date and their
// original order -- the reverse of repairDdMmmYyDates' toIso(). Guarded by
// its own one-off meta key so it only ever undoes K19's specific mistake
// once; it does not touch any other table or column, and does not run
// again on data that's already in DD-Mon-YY (nothing there matches the ISO
// pattern it looks for).
function repairDrumTraceDatesToDisplayFormat(db) {
  if (getMeta(db, 'drumTraceDateFormat.20261215') === 'done') return;
  const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const isoRe = /^(\d{4})-(\d{2})-(\d{2})$/;
  function toDisplay(iso) {
    const m = isoRe.exec(iso);
    if (!m) return null;
    const mi = Number(m[2]) - 1;
    if (mi < 0 || mi > 11) return null;
    return m[3] + '-' + MONTHS[mi] + '-' + m[1].slice(-2);
  }
  const targets = [['drums', 'date_of_harvest'], ['drums', 'date_of_extraction']];
  let repairedCount = 0, multiDateKeptCount = 0, unrecognizedCount = 0;
  for (const [table, col] of targets) {
    const rows = db.prepare(`SELECT rowid, ${col} as v FROM ${table} WHERE ${col} IS NOT NULL AND ${col} != ''`).all();
    const update = db.prepare(`UPDATE ${table} SET ${col} = ? WHERE rowid = ?`);
    for (const row of rows) {
      const v = row.v;
      const parts = v.split(' / ');
      const isAllIso = parts.every(p => isoRe.test(p));
      if (!isAllIso) continue; // already DD-Mon-YY (or something else) -- nothing to undo
      const displayDates = parts.map(toDisplay).filter(Boolean);
      if (displayDates.length !== parts.length) { unrecognizedCount++; continue; }
      update.run(displayDates.join(' / '), row.rowid);
      repairedCount++;
      if (displayDates.length > 1) multiDateKeptCount++;
    }
  }
  setMeta(db, 'drumTraceDateFormat.20261215', 'done');
  setMeta(db, 'drumTraceDateFormat.20261215.repairedCount', String(repairedCount));
  setMeta(db, 'drumTraceDateFormat.20261215.multiDateKeptCount', String(multiDateKeptCount));
  setMeta(db, 'drumTraceDateFormat.20261215.unrecognizedCount', String(unrecognizedCount));
}

// One-off repair, 2026-12-15: every three_in_one_tests row ever created
// got a literal efficiency_pct of 15 (the old flat-default value) --
// including rows where the user never touched that field at all. Now
// that a NULL in this column means "compute it from this row's own
// DHA:MGO ratio" (effFromRatio(), renderer/js/08-forecast-models.js)
// rather than "assume 15", existing rows need to go back to NULL to
// actually benefit -- a real number here can no longer be told apart
// from "someone deliberately typed 15", so this is a one-time,
// best-effort data decision: every row still sitting at exactly the old
// default (efficiency_pct = 15) is reset to NULL. Jim confirmed this is
// safe (an obscure field nobody had reason to hand-edit) when approving
// the efficiency-model change itself, 2026-12-15. A row where the field
// was already something other than 15 is left untouched either way --
// that's already a real, distinguishable manual value. Gated by an
// app_meta flag so it only runs once, same convention as
// repairDdMmmYyDates just above.
function repairFlatEfficiencyDefault(db) {
  if (getMeta(db, 'efficiencyPctRepair.20261215') === 'done') return;
  const result = db.prepare(
    `UPDATE three_in_one_tests SET efficiency_pct = NULL WHERE efficiency_pct = 15`
  ).run();
  setMeta(db, 'efficiencyPctRepair.20261215', 'done');
  setMeta(db, 'efficiencyPctRepair.20261215.repairedCount', String(result.changes));
}

function addColumnIfMissing(db, table, column, columnDefSql) {
  const existing = db.prepare(`SELECT 1 FROM pragma_table_info(?) WHERE name = ?`).get(table, column);
  if (!existing) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${columnDefSql}`);
  }
}

function loadAll(db) {
  const result = {};
  for (const table of Object.keys(TABLES)) {
    const rows = db.prepare(`SELECT * FROM ${table} WHERE deleted_at IS NULL`).all();
    result[TABLE_TO_JS_KEY[table]] = rows.map(sqlRowToJsRow);
  }
  return result;
}

// app_meta -- see schema.sql's comment above CREATE TABLE app_meta and
// design-decisions-log.md #23: distinguishes a genuinely fresh install from
// a database a user deliberately emptied via Reset, which look identical if
// you only check whether the data tables are empty.
function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM app_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function setMeta(db, key, value) {
  db.prepare('INSERT INTO app_meta (key, value) VALUES (@key, @value) ON CONFLICT(key) DO UPDATE SET value = @value')
    .run({ key, value });
}

// Generic read of every app_meta row as a plain {key: value} object -- used
// by the Harvest Declaration feature's settings (beekeeper/operator
// identity, signature images) so each new setting doesn't need its own
// bespoke IPC channel the way 'seeded'/'admin_password' historically did.
function getAllMeta(db) {
  const rows = db.prepare('SELECT key, value FROM app_meta').all();
  const out = {};
  rows.forEach(r => { out[r.key] = r.value; });
  return out;
}

function saveSnapshot(db, data) {
  const orderedTables = Object.values(JS_KEY_TO_TABLE); // parent-first order (matches insert order needed)
  // Every save is a full DELETE + re-INSERT of every row (not a real
  // UPDATE), so created_at/updated_at can't just be listed like any other
  // column: both are NOT NULL with their own DEFAULT (datetime('now')),
  // and an explicit NULL from jsRowToSqlRow (for a row that's never been
  // saved before, so has no dbCreatedAt/dbUpdatedAt yet) would override
  // that DEFAULT and crash the insert with a constraint violation. So both
  // get a real JS-computed value on every row, every save, instead of
  // relying on the column default:
  //   - created_at: preserved from the row's existing dbCreatedAt if it
  //     has one (first-write-wins -- a row loaded from the DB keeps the
  //     timestamp it already had); stamped to "now" only the first time a
  //     row is ever saved, becoming its permanent creation time from then
  //     on.
  //   - updated_at: always "now" at save time -- this was already its
  //     effective behavior (every save reinserts every row), it's just no
  //     longer silently discarded before reaching the renderer.
  // One `now` is fetched from SQLite itself (not computed in JS) so the
  // format matches exactly what the column's own DEFAULT would have
  // produced, and every row in the same save shares the same instant
  // rather than drifting row-to-row. (2026-12-15 schema review, item K2.)
  const nowStr = db.prepare(`SELECT datetime('now') AS now`).get().now;
  withTransaction(db, () => {
    // Delete children before parents (reverse of the insert order below) --
    // foreign_keys=ON means deleting a parent row while a child still
    // references it fails immediately, even mid-transaction.
    for (const table of [...orderedTables].reverse()) {
      db.prepare(`DELETE FROM ${table}`).run();
    }
    // Insert parents before children.
    for (const [jsKey, table] of Object.entries(JS_KEY_TO_TABLE)) {
      const cfg = TABLES[table];
      const rows = data[jsKey] || [];
      if (rows.length === 0) continue;
      const sqlCols = cfg.cols;
      const placeholders = sqlCols.map((c) => `@${c}`).join(', ');
      const insert = db.prepare(`INSERT INTO ${table} (${sqlCols.join(', ')}) VALUES (${placeholders})`);
      for (const jsRow of rows) {
        const sqlRow = jsRowToSqlRow(jsRow);
        const complete = {};
        for (const c of sqlCols) {
          if (c === 'created_at') complete[c] = sqlRow.created_at || nowStr;
          else if (c === 'updated_at') complete[c] = nowStr;
          else complete[c] = c in sqlRow ? sqlRow[c] : null;
        }
        validateDateColumns(table, [complete]);
        insert.run(complete);
      }
    }
  });
}

// Checks that a chosen backup file is actually a usable Harvest Decs
// database, before main.js lets it overwrite the live one. Added 2026-12-15
// (K8) -- the previous check only looked at the file's first 16 bytes to
// confirm it was *some* SQLite file, which would happily accept a random
// unrelated .db file, a backup from a very different version of the app,
// or a half-copied/corrupted file, and only reveal the problem once it had
// already replaced your real data.
//
// Opens the file read-only (so this check itself can never modify or lock
// the chosen file) and confirms every table this app expects (TABLES,
// above) is actually present. Returns { ok: true } if it looks like a real
// Harvest Decs database, or { ok: false, reason } with a specific,
// human-readable explanation otherwise. Never throws -- every failure mode
// (not a SQLite file at all, a SQLite file missing expected tables, a
// locked/unreadable file) is caught and turned into a reason string, so the
// caller can always show it directly to the person restoring.
function validateBackupFile(filePath) {
  let db;
  try {
    db = new DatabaseSync(filePath, { readOnly: true });
  } catch (err) {
    return { ok: false, reason: 'That file doesn\'t look like a real database backup (' + String(err.message || err) + ').' };
  }
  try {
    const present = new Set(
      db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((r) => r.name)
    );
    const missing = Object.keys(TABLES).filter((t) => !present.has(t));
    if (missing.length > 0) {
      return {
        ok: false,
        reason: 'That file is a SQLite database, but not a Harvest Decs one -- it\'s missing expected tables (' + missing.join(', ') + ').',
      };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'Couldn\'t read that file as a database (' + String(err.message || err) + ').' };
  } finally {
    try { db.close(); } catch (e2) { /* best effort */ }
  }
}

module.exports = { TABLES, openDatabase, loadAll, saveSnapshot, getMeta, setMeta, getAllMeta, jsRowToSqlRow, sqlRowToJsRow, validateBackupFile };
