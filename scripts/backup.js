'use strict';
// Šifrovana rezervna kopija iz komandne linije (npr. za Neon bazu, bez ograničenja veličine odgovora na Vercelu).
// Upotreba: KJN_BACKUP_PASSWORD=... DATABASE_URL=postgres://... node scripts/backup.js [izlazni-folder]
//           ili lokalno: KJN_BACKUP_PASSWORD=... node scripts/backup.js [izlazni-folder] --data=data
const fs = require('node:fs');
const path = require('node:path');
const { open } = require('../src/db');
const { createBackup } = require('../src/backup');

const arg = n => process.argv.find(a => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const outDir = path.resolve(process.argv.slice(2).find(a => !a.startsWith('--')) || 'backups');
const pass = process.env.KJN_BACKUP_PASSWORD;
const url = process.env.DATABASE_URL;
if (!pass) { console.error('Postavite KJN_BACKUP_PASSWORD (najmanje 10 znakova).'); process.exit(1); }
(async () => {
  const db = await open(url ? { url } : { dir: path.resolve(arg('data') || 'data', 'pg') });
  const b = await createBackup(db, { id: null, username: 'skripta' }, pass);
  await db.close();
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, b.name), b.buffer);
  console.log(`Kopija sačuvana: ${path.join(outDir, b.name)} (${(b.buffer.length / 1048576).toFixed(2)} MB)`);
})().catch(e => { console.error('Kopija nije uspjela:', e.message); process.exit(2); });
