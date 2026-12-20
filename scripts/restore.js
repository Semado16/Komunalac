'use strict';
// Povrat iz šifrovane kopije (.kjnb) u PRAZNU bazu.
// Upotreba:
//   KJN_BACKUP_PASSWORD=... node scripts/restore.js <kopija.kjnb> <novi-data-folder>     (lokalni ugrađeni Postgres)
//   KJN_BACKUP_PASSWORD=... DATABASE_URL=postgres://... node scripts/restore.js <kopija.kjnb>   (nova, prazna Postgres baza)
const fs = require('node:fs');
const path = require('node:path');
const { open } = require('../src/db');
const { restoreInto } = require('../src/backup');

const [file, target] = process.argv.slice(2);
const pass = process.env.KJN_BACKUP_PASSWORD;
const url = process.env.DATABASE_URL;
if (!file || !pass || (!target && !url)) {
  console.error('Upotreba: KJN_BACKUP_PASSWORD=... node scripts/restore.js <kopija.kjnb> <novi-data-folder>');
  process.exit(1);
}
if (!url && fs.existsSync(target) && fs.readdirSync(target).length) { console.error('Ciljni folder nije prazan.'); process.exit(1); }
(async () => {
  const db = await open(url ? { url } : { dir: path.join(path.resolve(target), 'pg') });
  const r = await restoreInto(db, fs.readFileSync(file), pass);
  await db.close();
  console.log(JSON.stringify(r, null, 2));
  console.log(url ? 'Povrat završen u bazu iz DATABASE_URL.' : `Povrat završen. Pokrenite: node server.js --data=${target}`);
})().catch(e => { console.error('Povrat nije uspio:', e.message); process.exit(2); });
