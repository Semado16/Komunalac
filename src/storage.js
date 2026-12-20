'use strict';
// Repozitorij datoteka: sadržaj u tabeli files (Postgres), metapodaci i SHA-256 u attachments/documents/templates.
// Radi isto lokalno i na Vercelu (nema lokalnog diska).
const crypto = require('node:crypto');
const { now, uuid } = require('./db');
const { audit, AppError } = require('./core');

const safeName = n => String(n || 'datoteka').replace(/[^\w.\-čćžšđČĆŽŠĐ ]+/g, '_').slice(0, 120);
const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

async function writeRel(db, rel, buffer) {
  await db.run(`INSERT INTO files(path, data, size, created_at) VALUES (?,?,?,?)
                ON CONFLICT(path) DO UPDATE SET data = EXCLUDED.data, size = EXCLUDED.size`, rel, buffer, buffer.length, now());
}
async function readRel(db, rel) {
  const f = await db.get('SELECT data FROM files WHERE path = ?', rel);
  if (!f) throw new AppError(404, `Datoteka ne postoji: ${rel}`);
  return Buffer.from(f.data);
}

async function saveFile(db, user, { buffer, filename, mime, entity, entity_id, case_id, description }) {
  if (!buffer?.length) throw new AppError(400, 'Prazna datoteka');
  const id = uuid();
  const rel = `files/${new Date().getFullYear()}/${id}_${safeName(filename)}`;
  const row = { id, entity: entity ?? null, entity_id: entity_id ?? null, case_id: case_id ?? null, filename: safeName(filename),
    stored_path: rel, mime: mime ?? null, size: buffer.length, sha256: sha256(buffer), description: description ?? null,
    uploaded_by: user?.id, uploaded_at: now() };
  await db.tx(async () => {
    await writeRel(db, rel, buffer);
    await db.insert('attachments', row);
    await audit(db, user, 'PRILOG_DODAN', 'attachments', id, undefined, { filename: row.filename, sha256: row.sha256, entity, entity_id, case_id });
  });
  return row;
}

async function verify(db, att) {
  try { return sha256(await readRel(db, att.stored_path)) === att.sha256; } catch { return false; }
}

module.exports = { saveFile, writeRel, readRel, sha256, verify, safeName };
