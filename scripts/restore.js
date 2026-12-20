'use strict';
// Povrat iz šifrovane kopije u NOVI (prazan) folder podataka.
// Upotreba: node scripts/restore.js <kopija.kjnb> <novi-data-folder>
// Lozinka se unosi preko varijable okruženja KJN_BACKUP_PASSWORD.
const fs = require('node:fs');
const { restoreTo } = require('../src/backup');

const [file, target] = process.argv.slice(2);
const pass = process.env.KJN_BACKUP_PASSWORD;
if (!file || !target || !pass) {
  console.error('Upotreba: KJN_BACKUP_PASSWORD=... node scripts/restore.js <kopija.kjnb> <novi-data-folder>');
  process.exit(1);
}
if (fs.existsSync(target) && fs.readdirSync(target).length) { console.error('Ciljni folder nije prazan.'); process.exit(1); }
const r = restoreTo(fs.readFileSync(file), pass, target);
console.log(JSON.stringify(r, null, 2));
if (r.bad.length || r.integrity !== 'ok') { console.error('UPOZORENJE: kopija nije ispravna.'); process.exit(2); }
console.log(`Povrat završen. Pokrenite aplikaciju sa KJN_DATA_DIR=${target}`);
