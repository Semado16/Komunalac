'use strict';
// Baza podataka: SQLite (ugrađen u Node.js, modul node:sqlite).
// Svi iznosi se čuvaju kao CIJELI BROJ FENINGA (1 KM = 100 feninga).
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const MIGRATIONS = [
  // ---------- 1: osnovna šema ----------
  `
  CREATE TABLE departments (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE
  );
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    roles TEXT NOT NULL,               -- zarezom odvojeno: ADMIN,SLUZBENIK,...
    department_id TEXT REFERENCES departments(id),
    active INTEGER NOT NULL DEFAULT 1,
    failed_logins INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    entity TEXT, entity_id TEXT, case_id TEXT,
    filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    mime TEXT, size INTEGER,
    sha256 TEXT NOT NULL,
    description TEXT,
    uploaded_by TEXT REFERENCES users(id),
    uploaded_at TEXT NOT NULL
  );

  CREATE TABLE budget_accounts (
    id TEXT PRIMARY KEY,
    year INTEGER NOT NULL,
    code TEXT NOT NULL,                -- finansijsko konto (NIJE isto što i JRJN/CPV)
    name TEXT NOT NULL,
    funding_source TEXT,
    allocated INTEGER NOT NULL DEFAULT 0,  -- iznos iz finansijskog plana (feninzi, bez PDV-a)
    confirmed_by TEXT REFERENCES users(id),
    confirmed_at TEXT,
    note TEXT,
    UNIQUE(year, code, funding_source)
  );

  CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    year INTEGER NOT NULL UNIQUE,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'NACRT',   -- NACRT, PRIVREMENI, USVOJEN
    adopted_at TEXT, adopted_basis TEXT,
    published_at TEXT, published_ref TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE plan_versions (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES plans(id),
    version_no INTEGER NOT NULL,
    kind TEXT NOT NULL,           -- UVOZ, IZMJENA, PORTAL (dokaz/poređenje), SNIMAK
    label TEXT,
    reason TEXT, basis TEXT,
    source_attachment_id TEXT REFERENCES attachments(id),
    snapshot_json TEXT NOT NULL,
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    UNIQUE(plan_id, version_no)
  );
  CREATE TABLE sameness_groups (
    id TEXT PRIMARY KEY,
    year INTEGER NOT NULL,
    name TEXT NOT NULL,
    justification TEXT NOT NULL,
    confirmed_by TEXT REFERENCES users(id),
    confirmed_at TEXT,
    UNIQUE(year, name)
  );
  CREATE TABLE plan_items (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES plans(id),
    category TEXT NOT NULL CHECK (category IN ('ROBE','USLUGE','RADOVI')),
    rbr INTEGER NOT NULL,
    name TEXT NOT NULL,
    cpv TEXT,                      -- jedan ili više CPV/JRJN kodova, zarezom
    procedure_type TEXT,           -- DIREKTNI, KONKURENTSKI, OTVORENI, PREGOVARACKI, ANEKS_II, IZUZECE, OSTALO
    contract_type TEXT,            -- UGOVOR, OKVIRNI, RACUN, NARUDZBENICA
    lots TEXT,
    duration TEXT,
    estimated_value INTEGER NOT NULL DEFAULT 0,
    funding_source TEXT,
    budget_account_id TEXT REFERENCES budget_accounts(id),
    account_code TEXT,             -- konto kako je naveden u planu (dok se ne poveže)
    department_id TEXT REFERENCES departments(id),
    responsible TEXT,
    planned_start TEXT, planned_end TEXT,
    note TEXT,
    portal_ref TEXT,
    sameness_group_id TEXT REFERENCES sameness_groups(id),
    status TEXT NOT NULL DEFAULT 'PLANIRANO',  -- PLANIRANO, U_TOKU, UGOVORENO, REALIZOVANO, STORNIRANO
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE(plan_id, category, rbr)
  );
  CREATE TABLE plan_item_history (
    id TEXT PRIMARY KEY,
    plan_item_id TEXT NOT NULL REFERENCES plan_items(id),
    plan_version_id TEXT REFERENCES plan_versions(id),
    field TEXT NOT NULL, old_value TEXT, new_value TEXT,
    reason TEXT NOT NULL, basis TEXT,
    user_id TEXT REFERENCES users(id),
    at TEXT NOT NULL
  );

  CREATE TABLE suppliers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    jib TEXT UNIQUE,
    pdv_number TEXT,
    vat_payer INTEGER NOT NULL DEFAULT 1,
    address TEXT, city TEXT,
    contact_person TEXT, email TEXT, phone TEXT,
    note TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE cases (
    id TEXT PRIMARY KEY,
    case_no TEXT NOT NULL UNIQUE,        -- interni evidencijski ID (nije protokolarni broj)
    year INTEGER NOT NULL,
    plan_item_id TEXT NOT NULL REFERENCES plan_items(id),
    title TEXT NOT NULL,
    procedure_type TEXT NOT NULL,
    estimated_value INTEGER NOT NULL,
    subject_spec TEXT,                    -- potvrđena specifikacija (tekst)
    spec_confirmed_by TEXT, spec_confirmed_at TEXT,
    value_for_money TEXT,                 -- obrazloženje vrijednosti za novac
    selected_offer_id TEXT,
    invitation_round INTEGER NOT NULL DEFAULT 1,   -- ponovljeni poziv povećava krug
    status TEXT NOT NULL DEFAULT 'U_TOKU', -- U_TOKU, BEZ_PONUDA, DODIJELJEN, ZAKLJUCEN, PONISTEN
    current_step TEXT,
    rule_version TEXT,
    responsible_user_id TEXT REFERENCES users(id),
    created_by TEXT REFERENCES users(id),
    created_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE TABLE case_steps (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    step_key TEXT NOT NULL,
    ord INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'OTVOREN',  -- OTVOREN, ZATVOREN
    note TEXT,
    closed_by TEXT REFERENCES users(id),
    closed_at TEXT,
    UNIQUE(case_id, step_key)
  );

  CREATE TABLE market_research (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    supplier_id TEXT REFERENCES suppliers(id),
    source_type TEXT NOT NULL,        -- EMAIL, PONUDA_PDF, WEB, KATALOG, TELEFON, RANIJI_UGOVOR
    source_ref TEXT,                  -- link / opis
    price_net INTEGER,
    research_date TEXT NOT NULL,
    attachment_id TEXT REFERENCES attachments(id),
    note TEXT,
    created_by TEXT, created_at TEXT NOT NULL
  );

  CREATE TABLE protocol (
    id TEXT PRIMARY KEY,
    direction TEXT NOT NULL CHECK (direction IN ('ULAZ','IZLAZ')),
    protocol_no TEXT NOT NULL,         -- unosi protokol; aplikacija NE izmišlja brojeve
    entry_date TEXT NOT NULL,
    entry_time TEXT,
    subject TEXT NOT NULL,
    case_id TEXT REFERENCES cases(id),
    supplier_id TEXT REFERENCES suppliers(id),
    document_id TEXT,
    attachment_id TEXT REFERENCES attachments(id),
    channel TEXT,                      -- EMAIL, POSTA, LICNO, PORTAL
    note TEXT,
    created_by TEXT, created_at TEXT NOT NULL,
    UNIQUE(direction, protocol_no, entry_date)
  );

  CREATE TABLE offers (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    supplier_id TEXT NOT NULL REFERENCES suppliers(id),
    received_at TEXT NOT NULL,          -- datum i vrijeme prijema
    round INTEGER NOT NULL DEFAULT 1,
    protocol_id TEXT REFERENCES protocol(id),
    timely INTEGER NOT NULL DEFAULT 1,
    price_net INTEGER NOT NULL,
    vat INTEGER NOT NULL DEFAULT 0,
    price_gross INTEGER NOT NULL,
    acceptable INTEGER,                 -- NULL = nije ocijenjeno, 1 = odgovara pozivu, 0 = ne
    assessment TEXT,
    attachment_id TEXT REFERENCES attachments(id),
    created_by TEXT, created_at TEXT NOT NULL
  );

  CREATE TABLE contracts (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    supplier_id TEXT NOT NULL REFERENCES suppliers(id),
    offer_id TEXT REFERENCES offers(id),
    kind TEXT NOT NULL,              -- UGOVOR, NARUDZBENICA, RACUN, OKVIRNI
    contract_no TEXT,
    signed_date TEXT NOT NULL,
    valid_from TEXT, valid_to TEXT,
    amount_net INTEGER NOT NULL,
    vat INTEGER NOT NULL DEFAULT 0,
    amount_gross INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'AKTIVAN',   -- AKTIVAN, ZAVRSEN, RASKINUT
    attachment_id TEXT REFERENCES attachments(id),
    created_by TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE invoices (
    id TEXT PRIMARY KEY,
    contract_id TEXT NOT NULL REFERENCES contracts(id),
    invoice_no TEXT NOT NULL,
    invoice_date TEXT NOT NULL,
    delivery_date TEXT,
    amount_net INTEGER NOT NULL,
    vat INTEGER NOT NULL DEFAULT 0,
    amount_gross INTEGER NOT NULL,
    attachment_id TEXT REFERENCES attachments(id),
    note TEXT,
    created_by TEXT, created_at TEXT NOT NULL,
    UNIQUE(contract_id, invoice_no)
  );
  CREATE TABLE payments (
    id TEXT PRIMARY KEY,
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    paid_date TEXT NOT NULL,
    amount_gross INTEGER NOT NULL,
    reference TEXT,
    created_by TEXT, created_at TEXT NOT NULL
  );

  -- Knjiga finansijskih kretanja po stavci plana. Svaki iznos je NETO (bez PDV-a).
  CREATE TABLE ledger (
    id TEXT PRIMARY KEY,
    plan_item_id TEXT NOT NULL REFERENCES plan_items(id),
    case_id TEXT REFERENCES cases(id),
    contract_id TEXT REFERENCES contracts(id),
    invoice_id TEXT REFERENCES invoices(id),
    entry_type TEXT NOT NULL CHECK (entry_type IN
      ('REZERVACIJA','OSLOBADJANJE','UGOVOR','ANEKS','STORNO_UGOVORA','REALIZACIJA','KOREKCIJA_REALIZACIJE','PLACANJE')),
    amount INTEGER NOT NULL,
    entry_date TEXT NOT NULL,
    note TEXT,
    created_by TEXT, created_at TEXT NOT NULL
  );

  CREATE TABLE templates (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    procedure_type TEXT,
    subject_type TEXT,
    version TEXT NOT NULL,
    valid_from TEXT NOT NULL,
    approved_by TEXT, source TEXT,
    provisional INTEGER NOT NULL DEFAULT 1,  -- 1 = privremeni predložak, treba ga zamijeniti službenim
    required_fields TEXT NOT NULL,           -- JSON niz
    stored_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    UNIQUE(code, version)
  );
  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    template_id TEXT NOT NULL REFERENCES templates(id),
    code TEXT NOT NULL,
    title TEXT NOT NULL,
    revision INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'NACRT',   -- NACRT, FINALIZOVAN, POTPISAN, ZAMIJENJEN
    stored_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    data_json TEXT NOT NULL,
    reason TEXT,
    signed_attachment_id TEXT REFERENCES attachments(id),
    created_by TEXT, created_at TEXT NOT NULL,
    finalized_by TEXT, finalized_at TEXT
  );

  CREATE TABLE rules (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('ROK','PRAG')),
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    article TEXT, source TEXT,
    version TEXT NOT NULL, valid_from TEXT NOT NULL,
    procedure_type TEXT,
    trigger_event TEXT,
    days INTEGER,
    calc TEXT,                -- KALENDARSKI, RADNI
    shift_to_workday INTEGER NOT NULL DEFAULT 1,
    value INTEGER,            -- za pragove (feninzi)
    note TEXT,
    approved_by TEXT, approved_at TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(code, version)
  );
  CREATE TABLE holidays (
    date TEXT PRIMARY KEY, name TEXT NOT NULL
  );
  CREATE TABLE deadlines (
    id TEXT PRIMARY KEY,
    case_id TEXT REFERENCES cases(id),
    rule_id TEXT REFERENCES rules(id),
    title TEXT NOT NULL,
    trigger_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OTVOREN',   -- OTVOREN, ISPUNJEN, OTKAZAN
    done_at TEXT, done_by TEXT,
    responsible_user_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE portal_events (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    kind TEXT NOT NULL,          -- IZVJESTAJ_DS, OSNOVNI_ELEMENTI, OBAVJESTENJE, OSTALO
    portal_no TEXT NOT NULL,
    event_date TEXT NOT NULL,
    confirmation TEXT,
    attachment_id TEXT REFERENCES attachments(id),
    created_by TEXT, created_at TEXT NOT NULL
  );

  CREATE TABLE audit_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    user_id TEXT, username TEXT,
    action TEXT NOT NULL,
    entity TEXT, entity_id TEXT,
    before_json TEXT, after_json TEXT,
    reason TEXT
  );
  -- Revizijski trag se ne može mijenjati ni brisati.
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_events BEGIN SELECT RAISE(ABORT, 'Revizijski trag je nepromjenjiv'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_events BEGIN SELECT RAISE(ABORT, 'Revizijski trag je nepromjenjiv'); END;

  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);

  CREATE INDEX ix_items_plan ON plan_items(plan_id);
  CREATE INDEX ix_ledger_item ON ledger(plan_item_id);
  CREATE INDEX ix_cases_item ON cases(plan_item_id);
  CREATE INDEX ix_deadlines_due ON deadlines(status, due_date);
  CREATE INDEX ix_audit_entity ON audit_events(entity, entity_id);
  `,
];

const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();

function open(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'komunalac.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  return wrap(db, dataDir);
}

function migrate(db) {
  const v = db.prepare('PRAGMA user_version').get().user_version;
  for (let i = v; i < MIGRATIONS.length; i++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
}

function wrap(raw, dataDir) {
  let depth = 0;
  const api = {
    raw, dataDir,
    all: (sql, ...p) => raw.prepare(sql).all(...p),
    get: (sql, ...p) => raw.prepare(sql).get(...p),
    run: (sql, ...p) => raw.prepare(sql).run(...p),
    // Ugniježđene transakcije preko SAVEPOINT-a
    tx(fn) {
      const sp = `sp${depth++}`;
      raw.exec(depth === 1 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
      try {
        const r = fn();
        raw.exec(depth === 1 ? 'COMMIT' : `RELEASE ${sp}`);
        return r;
      } catch (e) {
        raw.exec(depth === 1 ? 'ROLLBACK' : `ROLLBACK TO ${sp}`);
        throw e;
      } finally { depth--; }
    },
    insert(table, obj) {
      const keys = Object.keys(obj);
      raw.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
        .run(...keys.map(k => norm(obj[k])));
      return obj;
    },
    update(table, id, obj) {
      const keys = Object.keys(obj);
      if (!keys.length) return;
      raw.prepare(`UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`)
        .run(...keys.map(k => norm(obj[k])), id);
    },
    setting(key, val) {
      if (val === undefined) return raw.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
      raw.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(val));
    },
  };
  return api;
}
function norm(v) {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

module.exports = { open, now, uuid };
