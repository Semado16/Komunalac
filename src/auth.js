'use strict';
// Prijava: lozinke heširane scrypt-om, sesije u bazi (httpOnly kolačić), automatsko zaključavanje nakon neaktivnosti.
const crypto = require('node:crypto');
const { now, uuid } = require('./db');
const { AppError, audit } = require('./core');

const ROLES = {
  ADMIN: 'Administrator (korisnici i tehnička konfiguracija)',
  SLUZBENIK: 'Službenik za javne nabavke',
  FINANSIJE: 'Finansije / računovodstvo',
  SLUZBA: 'Nadležna služba (potreba i specifikacija)',
  PROTOKOL: 'Protokol (ulazni i izlazni akti)',
  DIREKTOR: 'Direktor (potpis / odobrenje)',
  UPRAVA: 'Uprava / Nadzorni odbor (plan)',
  REVIZOR: 'Revizor (samo čitanje)',
};
const IDLE_MIN = 30;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  const [alg, s, h] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const calc = crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(calc, Buffer.from(h, 'hex'));
}
function validatePassword(pw) {
  if (!pw || pw.length < 10) throw new AppError(400, 'Lozinka mora imati najmanje 10 znakova');
}

async function createUser(db, actor, { username, full_name, password, roles, department_id }) {
  if (!/^[a-z0-9._-]{3,32}$/i.test(username || '')) throw new AppError(400, 'Korisničko ime: 3–32 znaka (slova, brojevi, . _ -)');
  if (!full_name) throw new AppError(400, 'Ime i prezime je obavezno');
  validatePassword(password);
  const rs = (roles || []).filter(r => ROLES[r]);
  if (!rs.length) throw new AppError(400, 'Izaberite barem jednu ulogu');
  if (await db.get('SELECT 1 FROM users WHERE username = ?', username)) throw new AppError(400, 'Korisničko ime je zauzeto');
  const row = { id: uuid(), username, full_name, password_hash: hashPassword(password), roles: rs.join(','), department_id: department_id || null, active: 1, created_at: now() };
  await db.insert('users', row);
  await audit(db, actor, 'KORISNIK_KREIRAN', 'users', row.id, undefined, { username, full_name, roles: row.roles });
  return row;
}

async function login(db, username, password) {
  const u = await db.get('SELECT * FROM users WHERE username = ?', username || '');
  const fail = () => { throw new AppError(401, 'Pogrešno korisničko ime ili lozinka'); };
  if (!u || !u.active) { await audit(db, null, 'PRIJAVA_NEUSPJESNA', 'users', null, undefined, { username }); fail(); }
  if (u.locked_until && u.locked_until > now()) throw new AppError(423, 'Nalog je privremeno zaključan zbog neuspješnih prijava. Pokušajte za 15 minuta.');
  if (!verifyPassword(password || '', u.password_hash)) {
    const n = u.failed_logins + 1;
    await db.update('users', u.id, { failed_logins: n, locked_until: n >= 5 ? new Date(Date.now() + 15 * 60000).toISOString() : null });
    await audit(db, null, 'PRIJAVA_NEUSPJESNA', 'users', u.id, undefined, { username });
    fail();
  }
  await db.update('users', u.id, { failed_logins: 0, locked_until: null });
  const sid = crypto.randomBytes(32).toString('hex');
  await db.insert('sessions', { id: sid, user_id: u.id, expires_at: new Date(Date.now() + IDLE_MIN * 60000).toISOString(), created_at: now() });
  await audit(db, u, 'PRIJAVA', 'users', u.id);
  return sid;
}

async function sessionUser(db, sid) {
  if (!sid) return null;
  const s = await db.get('SELECT * FROM sessions WHERE id = ?', sid);
  if (!s) return null;
  if (s.expires_at < now()) { await db.run('DELETE FROM sessions WHERE id = ?', sid); return null; }
  const u = await db.get('SELECT id, username, full_name, roles, department_id, active FROM users WHERE id = ?', s.user_id);
  if (!u || !u.active) return null;
  await db.run('UPDATE sessions SET expires_at = ? WHERE id = ?', new Date(Date.now() + IDLE_MIN * 60000).toISOString(), sid);
  return { ...u, roles: u.roles.split(',') };
}

const hasRole = (user, ...roles) => !!user && roles.some(r => user.roles.includes(r));

module.exports = { ROLES, hashPassword, verifyPassword, validatePassword, createUser, login, sessionUser, hasRole, IDLE_MIN };
