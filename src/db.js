'use strict';
// Baza podataka: PostgreSQL.
//  - Na Vercelu / serveru: pravi Postgres (npr. Neon) preko DATABASE_URL.
//  - Lokalno i u testovima: ugrađeni Postgres (PGlite) u folderu podataka – ista SQL šema i ponašanje.
// Svi iznosi se čuvaju kao CIJELI BROJ FENINGA (1 KM = 100 feninga). Datoteke (prilozi, dokumenti) su u tabeli files.
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');

const MIGRATIONS = [
  // ---------- 1: osnovna šema ----------
  `
  CREATE TABLE departments (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE);
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    roles TEXT NOT NULL,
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
  -- Sadržaj svih datoteka (prilozi, generisani dokumenti, predlošci)
  CREATE TABLE files (
    path TEXT PRIMARY KEY,
    data BYTEA NOT NULL,
    size BIGINT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    entity TEXT, entity_id TEXT, case_id TEXT,
    filename TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    mime TEXT, size BIGINT,
    sha256 TEXT NOT NULL,
    description TEXT,
    uploaded_by TEXT REFERENCES users(id),
    uploaded_at TEXT NOT NULL
  );
  CREATE TABLE budget_accounts (
    id TEXT PRIMARY KEY,
    year INTEGER NOT NULL,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    funding_source TEXT,
    allocated BIGINT NOT NULL DEFAULT 0,
    confirmed_by TEXT REFERENCES users(id),
    confirmed_at TEXT,
    note TEXT,
    UNIQUE(year, code, funding_source)
  );
  CREATE TABLE plans (
    id TEXT PRIMARY KEY,
    year INTEGER NOT NULL UNIQUE,
    name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'NACRT',
    adopted_at TEXT, adopted_basis TEXT,
    published_at TEXT, published_ref TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE plan_versions (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES plans(id),
    version_no INTEGER NOT NULL,
    kind TEXT NOT NULL,
    label TEXT, reason TEXT, basis TEXT,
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
    cpv TEXT,
    procedure_type TEXT,
    contract_type TEXT,
    lots TEXT,
    duration TEXT,
    estimated_value BIGINT NOT NULL DEFAULT 0,
    funding_source TEXT,
    budget_account_id TEXT REFERENCES budget_accounts(id),
    account_code TEXT,
    department_id TEXT REFERENCES departments(id),
    responsible TEXT,
    planned_start TEXT, planned_end TEXT,
    note TEXT,
    portal_ref TEXT,
    sameness_group_id TEXT REFERENCES sameness_groups(id),
    status TEXT NOT NULL DEFAULT 'PLANIRANO',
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
    case_no TEXT NOT NULL UNIQUE,
    year INTEGER NOT NULL,
    plan_item_id TEXT NOT NULL REFERENCES plan_items(id),
    title TEXT NOT NULL,
    procedure_type TEXT NOT NULL,
    estimated_value BIGINT NOT NULL,
    subject_spec TEXT,
    spec_confirmed_by TEXT, spec_confirmed_at TEXT,
    value_for_money TEXT,
    selected_offer_id TEXT,
    invitation_round INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'U_TOKU',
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
    status TEXT NOT NULL DEFAULT 'OTVOREN',
    note TEXT,
    closed_by TEXT REFERENCES users(id),
    closed_at TEXT,
    UNIQUE(case_id, step_key)
  );
  CREATE TABLE market_research (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    supplier_id TEXT REFERENCES suppliers(id),
    source_type TEXT NOT NULL,
    source_ref TEXT,
    price_net BIGINT,
    research_date TEXT NOT NULL,
    attachment_id TEXT REFERENCES attachments(id),
    note TEXT,
    created_by TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE protocol (
    id TEXT PRIMARY KEY,
    direction TEXT NOT NULL CHECK (direction IN ('ULAZ','IZLAZ')),
    protocol_no TEXT NOT NULL,
    entry_date TEXT NOT NULL,
    entry_time TEXT,
    subject TEXT NOT NULL,
    case_id TEXT REFERENCES cases(id),
    supplier_id TEXT REFERENCES suppliers(id),
    document_id TEXT,
    attachment_id TEXT REFERENCES attachments(id),
    channel TEXT,
    note TEXT,
    created_by TEXT, created_at TEXT NOT NULL,
    UNIQUE(direction, protocol_no, entry_date)
  );
  CREATE TABLE offers (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    supplier_id TEXT NOT NULL REFERENCES suppliers(id),
    received_at TEXT NOT NULL,
    round INTEGER NOT NULL DEFAULT 1,
    protocol_id TEXT REFERENCES protocol(id),
    timely INTEGER NOT NULL DEFAULT 1,
    price_net BIGINT NOT NULL,
    vat BIGINT NOT NULL DEFAULT 0,
    price_gross BIGINT NOT NULL,
    acceptable INTEGER,
    assessment TEXT,
    attachment_id TEXT REFERENCES attachments(id),
    created_by TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE contracts (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    supplier_id TEXT NOT NULL REFERENCES suppliers(id),
    offer_id TEXT REFERENCES offers(id),
    kind TEXT NOT NULL,
    contract_no TEXT,
    signed_date TEXT NOT NULL,
    valid_from TEXT, valid_to TEXT,
    amount_net BIGINT NOT NULL,
    vat BIGINT NOT NULL DEFAULT 0,
    amount_gross BIGINT NOT NULL,
    status TEXT NOT NULL DEFAULT 'AKTIVAN',
    attachment_id TEXT REFERENCES attachments(id),
    created_by TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE invoices (
    id TEXT PRIMARY KEY,
    contract_id TEXT NOT NULL REFERENCES contracts(id),
    invoice_no TEXT NOT NULL,
    invoice_date TEXT NOT NULL,
    delivery_date TEXT,
    amount_net BIGINT NOT NULL,
    vat BIGINT NOT NULL DEFAULT 0,
    amount_gross BIGINT NOT NULL,
    attachment_id TEXT REFERENCES attachments(id),
    note TEXT,
    created_by TEXT, created_at TEXT NOT NULL,
    UNIQUE(contract_id, invoice_no)
  );
  CREATE TABLE payments (
    id TEXT PRIMARY KEY,
    invoice_id TEXT NOT NULL REFERENCES invoices(id),
    paid_date TEXT NOT NULL,
    amount_gross BIGINT NOT NULL,
    reference TEXT,
    created_by TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE ledger (
    id TEXT PRIMARY KEY,
    plan_item_id TEXT NOT NULL REFERENCES plan_items(id),
    case_id TEXT REFERENCES cases(id),
    contract_id TEXT REFERENCES contracts(id),
    invoice_id TEXT REFERENCES invoices(id),
    entry_type TEXT NOT NULL CHECK (entry_type IN
      ('REZERVACIJA','OSLOBADJANJE','UGOVOR','ANEKS','STORNO_UGOVORA','REALIZACIJA','KOREKCIJA_REALIZACIJE','PLACANJE')),
    amount BIGINT NOT NULL,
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
    provisional INTEGER NOT NULL DEFAULT 1,
    required_fields TEXT NOT NULL,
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
    status TEXT NOT NULL DEFAULT 'NACRT',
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
    calc TEXT,
    shift_to_workday INTEGER NOT NULL DEFAULT 1,
    value BIGINT,
    note TEXT,
    approved_by TEXT, approved_at TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE(code, version)
  );
  CREATE TABLE holidays (date TEXT PRIMARY KEY, name TEXT NOT NULL);
  CREATE TABLE deadlines (
    id TEXT PRIMARY KEY,
    case_id TEXT REFERENCES cases(id),
    rule_id TEXT REFERENCES rules(id),
    title TEXT NOT NULL,
    trigger_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'OTVOREN',
    done_at TEXT, done_by TEXT,
    responsible_user_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE portal_events (
    id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL REFERENCES cases(id),
    kind TEXT NOT NULL,
    portal_no TEXT NOT NULL,
    event_date TEXT NOT NULL,
    confirmation TEXT,
    attachment_id TEXT REFERENCES attachments(id),
    created_by TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE audit_events (
    id BIGSERIAL PRIMARY KEY,
    at TEXT NOT NULL,
    user_id TEXT, username TEXT,
    action TEXT NOT NULL,
    entity TEXT, entity_id TEXT,
    before_json TEXT, after_json TEXT,
    reason TEXT
  );
  -- Revizijski trag se ne može mijenjati ni brisati.
  CREATE FUNCTION audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $f$
    BEGIN RAISE EXCEPTION 'Revizijski trag je nepromjenjiv'; END $f$;
  CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_immutable();
  CREATE TRIGGER audit_no_truncate BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION audit_immutable();
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE INDEX ix_items_plan ON plan_items(plan_id);
  CREATE INDEX ix_ledger_item ON ledger(plan_item_id);
  CREATE INDEX ix_ledger_case ON ledger(case_id);
  CREATE INDEX ix_cases_item ON cases(plan_item_id);
  CREATE INDEX ix_deadlines_due ON deadlines(status, due_date);
  CREATE INDEX ix_audit_entity ON audit_events(entity_id);
  `,
];

const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();

// SQL piše "?" kao parametar (kao ranije); pretvaramo u $1, $2 … (zanemarujući tekst u navodnicima)
function toPg(sql) {
  let out = '', n = 0, inStr = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") inStr = !inStr;
    out += !inStr && ch === '?' ? `$${++n}` : ch;
  }
  return out;
}
const norm = v => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
const fixRow = r => {
  if (!r) return r;
  for (const k in r) if (r[k] instanceof Uint8Array && !Buffer.isBuffer(r[k])) r[k] = Buffer.from(r[k]);
  return r;
};

// ---------- Pokretači ----------
async function connectPg(url) {
  const pg = require('pg');
  pg.types.setTypeParser(20, v => Number(v));     // BIGINT -> broj (iznosi u feninzima su ispod 2^53)
  pg.types.setTypeParser(1700, v => Number(v));   // NUMERIC (SUM) -> broj
  const local = /sslmode=disable|@localhost|@127\.0\.0\.1/.test(url);
  const pool = new pg.Pool({ connectionString: url, max: +(process.env.KJN_DB_POOL || 3), ssl: local ? false : { rejectUnauthorized: false } });
  return {
    kind: 'postgres',
    query: (sql, p, client) => (client || pool).query(sql, p),
    exec: (sql, client) => (client || pool).query(sql),
    async transaction(fn) {
      const c = await pool.connect();
      try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
      catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
      finally { c.release(); }
    },
    close: () => pool.end(),
  };
}
async function connectPglite(dir) {
  const { PGlite } = require('@electric-sql/pglite');
  const parsers = { 20: v => Number(v), 1700: v => Number(v) };   // BIGINT i NUMERIC (SUM) -> broj
  const db = dir ? new PGlite(dir, { parsers }) : new PGlite({ parsers });
  await db.waitReady;
  return {
    kind: 'pglite',
    query: (sql, p, client) => (client || db).query(sql, p),
    exec: (sql, client) => (client || db).exec(sql),
    transaction: fn => db.transaction(tx => fn(tx)),   // PGlite zaključava bazu za vrijeme transakcije
    close: () => db.close(),
  };
}

// url: Postgres konekcija (DATABASE_URL); bez url-a koristi se ugrađeni Postgres u folderu dir (ili u memoriji)
async function open({ url, dir } = {}) {
  const drv = url ? await connectPg(url) : await connectPglite(dir);
  const api = wrap(drv);
  await migrate(api);
  return api;
}

function wrap(drv) {
  const als = new AsyncLocalStorage();
  const client = () => als.getStore()?.client;
  let sp = 0;
  const q = async (sql, p = []) => (await drv.query(toPg(sql), p.map(norm), client())).rows.map(fixRow);
  const api = {
    kind: drv.kind,
    all: (sql, ...p) => q(sql, p),
    get: async (sql, ...p) => (await q(sql, p))[0],
    run: async (sql, ...p) => { const r = await drv.query(toPg(sql), p.map(norm), client()); return { changes: r.affectedRows ?? r.rowCount ?? 0 }; },
    exec: sql => drv.exec(sql, client()),
    // Transakcija; ugniježđene preko SAVEPOINT-a. Svi upiti unutar fn automatski idu kroz istu konekciju.
    async tx(fn) {
      const store = als.getStore();
      if (store) {
        const name = `sp${++sp}`;
        await drv.query(`SAVEPOINT ${name}`, [], store.client);
        try { const r = await fn(); await drv.query(`RELEASE SAVEPOINT ${name}`, [], store.client); return r; }
        catch (e) { await drv.query(`ROLLBACK TO SAVEPOINT ${name}`, [], store.client); throw e; }
      }
      return drv.transaction(c => als.run({ client: c }, fn));
    },
    async insert(table, obj) {
      const keys = Object.keys(obj);
      await q(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map(k => obj[k]));
      return obj;
    },
    async update(table, id, obj) {
      const keys = Object.keys(obj);
      if (!keys.length) return;
      await q(`UPDATE ${table} SET ${keys.map(k => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map(k => obj[k]), id]);
    },
    async setting(key, val) {
      if (val === undefined) return (await api.get('SELECT value FROM settings WHERE key = ?', key))?.value;
      await q('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value', [key, String(val)]);
    },
    close: () => drv.close(),
  };
  return api;
}

async function migrate(db) {
  await db.tx(async () => {
    if (db.kind === 'postgres') await db.run('SELECT pg_advisory_xact_lock(424242)');  // više instanci istovremeno
    await db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
    const row = await db.get('SELECT version FROM schema_version');
    let v = row?.version ?? 0;
    if (!row) await db.run('INSERT INTO schema_version(version) VALUES (0)');
    for (; v < MIGRATIONS.length; v++) {
      await db.exec(MIGRATIONS[v]);
      await db.run('UPDATE schema_version SET version = ?', v + 1);
    }
  });
}

module.exports = { open, now, uuid, toPg };
