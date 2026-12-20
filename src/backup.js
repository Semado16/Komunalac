'use strict';
// Šifrovana rezervna kopija CIJELE baze (sve tabele + sve datoteke), AES-256-GCM s ključem iz lozinke (scrypt).
// Provjera integriteta bez povrata i povrat u praznu bazu (scripts/restore.js).
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { AppError, audit } = require('./core');
const { now } = require('./db');

const MAGIC = Buffer.from('KJNB2');
// Redoslijed poštuje strane ključeve (za povrat)
const TABLES = ['departments', 'users', 'files', 'attachments', 'budget_accounts', 'plans', 'plan_versions', 'sameness_groups', 'plan_items',
  'plan_item_history', 'suppliers', 'cases', 'case_steps', 'market_research', 'protocol', 'offers', 'contracts', 'invoices', 'payments',
  'ledger', 'templates', 'documents', 'rules', 'holidays', 'deadlines', 'portal_events', 'audit_events', 'settings'];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function encrypt(buf, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(pass, salt, 32);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), enc]);
}
function decrypt(buf, pass) {
  if (!buf.subarray(0, 5).equals(MAGIC)) throw new AppError(400, 'Datoteka nije rezervna kopija Komunalac JN (v2)');
  const salt = buf.subarray(5, 21), iv = buf.subarray(21, 33), tag = buf.subarray(33, 49);
  const d = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(pass, salt, 32), iv);
  d.setAuthTag(tag);
  try { return Buffer.concat([d.update(buf.subarray(49)), d.final()]); }
  catch { throw new AppError(400, 'Pogrešna lozinka kopije ili oštećena datoteka'); }
}

async function createBackup(db, user, pass) {
  if (!pass || pass.length < 10) throw new AppError(400, 'Lozinka za šifrovanje kopije: najmanje 10 znakova');
  const dump = { app: 'Komunalac JN PRO', format: 2, created_at: now(), schema_version: (await db.get('SELECT version FROM schema_version')).version, tables: {} };
  await db.tx(async () => {   // dosljedan snimak
    for (const t of TABLES) {
      const rows = await db.all(`SELECT * FROM ${t}`);
      dump.tables[t] = t === 'files' ? rows.map(r => ({ ...r, data: Buffer.from(r.data).toString('base64'), sha256: sha(r.data) })) : rows;
    }
  });
  const out = encrypt(zlib.gzipSync(Buffer.from(JSON.stringify(dump))), pass);
  await audit(db, user, 'BACKUP_KREIRAN', 'backups', null, undefined, { files: dump.tables.files.length, size: out.length });
  return { buffer: out, name: `komunalac-jn-${dump.created_at.replace(/[:.]/g, '-')}.kjnb` };
}

function readBackup(buf, pass) {
  const dump = JSON.parse(zlib.gunzipSync(decrypt(buf, pass)).toString('utf8'));
  if (dump.format !== 2) throw new AppError(400, 'Nepoznat format kopije');
  return dump;
}

// Provjera bez povrata: SHA-256 svake datoteke i usklađenost s evidencijom priloga/dokumenata/predložaka
function verifyDump(dump) {
  const bad = [];
  const files = new Map(dump.tables.files.map(f => [f.path, f]));
  for (const f of dump.tables.files) if (sha(Buffer.from(f.data, 'base64')) !== f.sha256) bad.push(`${f.path}: oštećen sadržaj`);
  for (const t of ['attachments', 'documents', 'templates']) for (const r of dump.tables[t]) {
    const f = files.get(r.stored_path);
    if (!f) bad.push(`${t} ${r.id}: nedostaje datoteka`);
    else if (f.sha256 !== r.sha256) bad.push(`${t} ${r.id}: SHA-256 se ne slaže`);
  }
  const counts = Object.fromEntries(['plan_items', 'cases', 'documents', 'attachments', 'audit_events'].map(t => [t, dump.tables[t].length]));
  return { ok: !bad.length, created_at: dump.created_at, files: dump.tables.files.length, bad, counts };
}

async function testBackup(db, user, buf, pass) {
  const r = verifyDump(readBackup(buf, pass));
  await audit(db, user, 'BACKUP_PROVJEREN', 'backups', null, undefined, { ok: r.ok, ...r.counts });
  return r;
}

// Povrat u PRAZNU bazu (nakon migracija). Koristi scripts/restore.js.
async function restoreInto(db, buf, pass) {
  const dump = readBackup(buf, pass);
  const check = verifyDump(dump);
  if (!check.ok) throw new AppError(400, 'Kopija nije ispravna: ' + check.bad.slice(0, 5).join('; '));
  if ((await db.get('SELECT COUNT(*) n FROM users')).n > 0) throw new AppError(400, 'Ciljna baza nije prazna');
  await db.tx(async () => {
    await db.run('DELETE FROM settings'); await db.run('DELETE FROM holidays');
    await db.run('DELETE FROM templates'); await db.run('DELETE FROM rules'); await db.run('DELETE FROM files');
    for (const t of TABLES) for (const r of dump.tables[t]) {
      const row = { ...r };
      if (t === 'files') { row.data = Buffer.from(r.data, 'base64'); delete row.sha256; }
      await db.insert(t, row);
    }
    await db.run(`SELECT setval(pg_get_serial_sequence('audit_events','id'), COALESCE((SELECT MAX(id) FROM audit_events), 1))`);
  });
  return check;
}

module.exports = { createBackup, testBackup, restoreInto, readBackup, verifyDump, encrypt, decrypt };
