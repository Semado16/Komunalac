'use strict';
// Šifrovana rezervna kopija baze i svih priloga (AES-256-GCM, ključ iz lozinke preko scrypt-a),
// provjera integriteta i probni povrat u privremeni folder.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const PizZip = require('pizzip');
const { DatabaseSync } = require('node:sqlite');
const { AppError, audit } = require('./core');
const { now } = require('./db');

const MAGIC = Buffer.from('KJNB1');
const DIRS = ['files', 'documents', 'templates'];

function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out); else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

function encrypt(buf, pass) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(pass, salt, 32);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, salt, iv, c.getAuthTag(), enc]);
}
function decrypt(buf, pass) {
  if (!buf.subarray(0, 5).equals(MAGIC)) throw new AppError(400, 'Datoteka nije rezervna kopija Komunalac JN');
  const salt = buf.subarray(5, 21), iv = buf.subarray(21, 33), tag = buf.subarray(33, 49);
  const key = crypto.scryptSync(pass, salt, 32);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  try { return Buffer.concat([d.update(buf.subarray(49)), d.final()]); }
  catch { throw new AppError(400, 'Pogrešna lozinka kopije ili oštećena datoteka'); }
}

function createBackup(db, user, pass) {
  if (!pass || pass.length < 10) throw new AppError(400, 'Lozinka za šifrovanje kopije: najmanje 10 znakova');
  const dir = path.join(db.dataDir, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now().replace(/[:.]/g, '-');
  const tmpDb = path.join(os.tmpdir(), `kjn-${stamp}.db`);
  db.raw.exec(`VACUUM INTO '${tmpDb.replace(/'/g, "''")}'`);
  const zip = new PizZip();
  const manifest = { created_at: now(), app: 'Komunalac JN PRO', files: {} };
  const dbBuf = fs.readFileSync(tmpDb); fs.unlinkSync(tmpDb);
  zip.file('komunalac.db', dbBuf); manifest.files['komunalac.db'] = sha(dbBuf);
  for (const d of DIRS) for (const rel of walk(path.join(db.dataDir, d))) {
    const b = fs.readFileSync(path.join(db.dataDir, d, rel));
    zip.file(`${d}/${rel}`, b); manifest.files[`${d}/${rel}`] = sha(b);
  }
  zip.file('manifest.json', JSON.stringify(manifest, null, 1));
  const out = encrypt(zip.generate({ type: 'nodebuffer', compression: 'DEFLATE' }), pass);
  const file = path.join(dir, `komunalac-jn-${stamp}.kjnb`);
  fs.writeFileSync(file, out);
  audit(db, user, 'BACKUP_KREIRAN', 'backups', path.basename(file), undefined, { files: Object.keys(manifest.files).length, size: out.length });
  return { file: path.basename(file), size: out.length, files: Object.keys(manifest.files).length };
}

// Raspakuje kopiju u targetDir i provjerava SHA-256 svih datoteka i ispravnost baze.
function restoreTo(buf, pass, targetDir) {
  const zip = new PizZip(decrypt(buf, pass));
  const manifest = JSON.parse(zip.file('manifest.json').asText());
  const bad = [];
  fs.mkdirSync(targetDir, { recursive: true });
  for (const [name, hash] of Object.entries(manifest.files)) {
    const f = zip.file(name);
    if (!f) { bad.push(`${name}: nedostaje`); continue; }
    const b = f.asNodeBuffer();
    if (sha(b) !== hash) bad.push(`${name}: neispravan SHA-256`);
    const p = path.join(targetDir, name);
    if (!path.resolve(p).startsWith(path.resolve(targetDir))) throw new AppError(400, 'Neispravna putanja u kopiji');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, b);
  }
  const rdb = new DatabaseSync(path.join(targetDir, 'komunalac.db'));
  const integrity = rdb.prepare('PRAGMA integrity_check').get().integrity_check;
  const counts = Object.fromEntries(['plan_items', 'cases', 'documents', 'attachments', 'audit_events']
    .map(t => [t, rdb.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n]));
  rdb.close();
  return { created_at: manifest.created_at, files: Object.keys(manifest.files).length, bad, integrity, counts };
}

function testRestore(db, user, fileName, pass) {
  const file = path.join(db.dataDir, 'backups', path.basename(fileName));
  if (!fs.existsSync(file)) throw new AppError(404, 'Kopija ne postoji');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kjn-restore-'));
  try {
    const r = restoreTo(fs.readFileSync(file), pass, tmp);
    audit(db, user, 'BACKUP_PROVJEREN', 'backups', fileName, undefined, { ok: !r.bad.length && r.integrity === 'ok', ...r.counts });
    return { ok: !r.bad.length && r.integrity === 'ok', ...r };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

function listBackups(db) {
  const dir = path.join(db.dataDir, 'backups');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.kjnb')).sort().reverse()
    .map(f => ({ file: f, size: fs.statSync(path.join(dir, f)).size, created: fs.statSync(path.join(dir, f)).mtime.toISOString() }));
}

module.exports = { createBackup, restoreTo, testRestore, listBackups, encrypt, decrypt };
