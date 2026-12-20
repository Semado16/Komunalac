'use strict';
// Repozitorij priloga: datoteke na disku (data/files), metapodaci i SHA-256 u bazi.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { now, uuid } = require('./db');
const { audit, AppError } = require('./core');

const safeName = n => String(n || 'datoteka').replace(/[^\w.\-čćžšđČĆŽŠĐ ]+/g, '_').slice(0, 120);
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

function abs(db, rel) {
  const p = path.resolve(db.dataDir, rel);
  if (!p.startsWith(path.resolve(db.dataDir) + path.sep)) throw new AppError(400, 'Neispravna putanja');
  return p;
}

function saveFile(db, user, { buffer, filename, mime, entity, entity_id, case_id, description }) {
  if (!buffer?.length) throw new AppError(400, 'Prazna datoteka');
  const id = uuid();
  const rel = `files/${new Date().getFullYear()}/${id}_${safeName(filename)}`;
  fs.mkdirSync(path.dirname(abs(db, rel)), { recursive: true });
  fs.writeFileSync(abs(db, rel), buffer, { flag: 'wx' });
  const row = { id, entity: entity ?? null, entity_id: entity_id ?? null, case_id: case_id ?? null, filename: safeName(filename),
    stored_path: rel, mime: mime ?? null, size: buffer.length, sha256: sha256(buffer), description: description ?? null,
    uploaded_by: user?.id, uploaded_at: now() };
  db.insert('attachments', row);
  audit(db, user, 'PRILOG_DODAN', 'attachments', id, undefined, { filename: row.filename, sha256: row.sha256, entity, entity_id, case_id });
  return row;
}

function writeRel(db, rel, buffer) {
  fs.mkdirSync(path.dirname(abs(db, rel)), { recursive: true });
  fs.writeFileSync(abs(db, rel), buffer);
}
const readRel = (db, rel) => fs.readFileSync(abs(db, rel));

function verify(db, att) {
  try { return sha256(readRel(db, att.stored_path)) === att.sha256; } catch { return false; }
}

module.exports = { saveFile, writeRel, readRel, abs, sha256, verify, safeName };
