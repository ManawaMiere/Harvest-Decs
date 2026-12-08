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
const TABLES = {
  sources:           { idCol: 'id',        cols: ['id', 'name'] },
  apiary_sites:      { idCol: 'id',        cols: ['id', 'source_id', 'apiary_number', 'site_name', 'address', 'active'] },
  honey_types:       { idCol: 'id',        cols: ['id', 'name', 'active'] },
  blends:            { idCol: 'id',        cols: ['id', 'name', 'active'] },
  tanks:             { idCol: 'id',        cols: ['id', 'name', 'active'] },
  rmp_ids:           { idCol: 'id',        cols: ['id', 'name', 'active'] },
  pallets:           { idCol: 'pallet_id', cols: ['pallet_id', 'notes'] },
  harvest_records:   { idCol: 'id',        cols: ['id', 'pallet_id', 'apiary_site_id', 'harvest_date', 'honey_type', 'blend_honey_type', 'box_type', 'number_of_boxes', 'number_of_hives', 'quarantine', 'rmp_identifier', 'notes'] },
  extraction_events: { idCol: 'id',        cols: ['id', 'harvest_record_id', 'tank_number', 'extraction_date', 'boxes_extracted', 'boxes_not_extracted', 'reason_notes'] },
  box_weights:       { idCol: 'id',        cols: ['id', 'extraction_event_id', 'full_box_weight_kg', 'wet_box_weight_kg'] },
  drums:             { idCol: 'id',        cols: ['id', 'pallet_id', 'tank_number', 'drum_or_bucket', 'drum_number', 'box_number', 'date_of_drum', 'gross_weight_kg', 'net_weight_kg', 'drum_weight_kg', 'colour', 'grade', 'notes', 'apiary_number', 'site_name', 'date_of_harvest', 'date_of_extraction', 'varietal_bk', 'blend_honey_type', 'source_1', 'source_2', 'blend_batch_id'] },
  tutin_tests:       { idCol: 'id',        cols: ['id', 'pallet_id', 'drum_id', 'tank_number', 'tutin_result', 'mrl_tutin_limit', 'test_date', 'pdf_attachment_id', 'notes'] },
  lab_pdf_attachments: { idCol: 'id',    cols: ['id', 'file_name', 'pdf_base64', 'report_date'] },
  three_in_one_tests: { idCol: 'id',     cols: ['id', 'pallet_id', 'drum_id', 'tank_number', 'test_date', 'dha', 'mgo', 'dha_mgo_ratio', 'npa', 'hmf', 'efficiency_pct', 'honey_type_candidates', 'honey_type_manual_override', 'pdf_attachment_id', 'notes'] },
  pollen_tests:      { idCol: 'id',      cols: ['id', 'pallet_id', 'drum_id', 'tank_number', 'test_date', 'rubus', 'clover', 'kamahi', 'trefoil', 'rata_pohutukawa', 'hinau', 'five_finger', 'heath', 'willow', 'cabbage_crops', 'carrot_fennel', 'daisy_thistle', 'dandelion', 'flax', 'gorse', 'karaka', 'manuka_kanuka', 'matagouri', 'mint_thyme_lavender', 'pigeonwood', 'rewarewa', 'southern_beech', 'tawari', 'tawheowheo', 'vipers_bugloss', 'wattle', 'unidentified_pct', 'non_nectar_pct', 'total_pollen_counted', 'pollen_concentration', 'manuka', 'kanuka', 'tawhero_kamahi', 'quintinia', 'penny_royal', 'apaiacae', 'lotus', 'mahoe_melicytus', 'pittosporum', 'ranunculus', 'honey_type_candidates', 'honey_type_manual_override', 'pdf_attachment_id', 'notes'] },
  other_tests:       { idCol: 'id',      cols: ['id', 'pallet_id', 'drum_id', 'tank_number', 'test_date', 'test_type', 'aerobic_plate_count', 'c4_whole_honey', 'c4_protein_extract', 'c4_difference', 'c4_percent', 'glyphosate_panel', 'glyphosate', 'glufosinate', 'ampa', 'mpi_3pla', 'mpi_2map', 'mpi_2mba', 'mpi_4hpla', 'mpi_classification', 'mpi_dna_cq', 'pdf_attachment_id', 'notes'] },
  blend_batches:     { idCol: 'id',      cols: ['id', 'batch_code', 'honey_type', 'target_pollen_pct', 'best_before_date', 'made_date', 'notes'] },
  products:          { idCol: 'id',      cols: ['id', 'name', 'kg_per_jar', 'active'] },
  blend_batch_jars:  { idCol: 'id',      cols: ['id', 'blend_batch_id', 'product_id', 'jars_in_box', 'mgo', 'nz_labelled_box', 'nz_labelled_jars', 'china_labelled_box', 'china_labelled_jars', 'unlabelled_box', 'unlabelled_jars', 'notes'] },
  tank_document_attachments: { idCol: 'id', cols: ['id', 'tank_number', 'file_name', 'mime_type', 'file_base64', 'uploaded_at', 'notes'] },
};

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
    addColumnIfMissing(db, 'three_in_one_tests', 'efficiency_pct', "REAL DEFAULT 15");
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
    relaxDrumOrBucketConstraint(db);
    expandHoneyTypeConstraint(db);
    repairDdMmmYyDates(db);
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
function relaxDrumOrBucketConstraint(db) {
  const row = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='drums'`).get();
  if (!row || !row.sql || !row.sql.includes("CHECK (drum_or_bucket IN")) return; // already relaxed, or a fresh install that never had the old constraint

  db.exec('PRAGMA foreign_keys=OFF');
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
  db.exec('PRAGMA foreign_keys=ON');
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
  db.exec('PRAGMA foreign_keys=ON');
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
        for (const c of sqlCols) complete[c] = c in sqlRow ? sqlRow[c] : null;
        insert.run(complete);
      }
    }
  });
}

module.exports = { TABLES, openDatabase, loadAll, saveSnapshot, getMeta, setMeta, getAllMeta, jsRowToSqlRow, sqlRowToJsRow };
