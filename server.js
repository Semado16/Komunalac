'use strict';
// Lokalno pokretanje. Bez DATABASE_URL koristi se ugrađeni Postgres (PGlite) u folderu podataka.
// Sa DATABASE_URL (npr. Neon) aplikacija radi nad istom bazom kao i na Vercelu.
const path = require('node:path');
const { open } = require('./src/db');
const { seed } = require('./src/seed');
const { createApp } = require('./src/app');

// Podešavanja: varijable okruženja ili argumenti --port=3000 --data=folder --host=127.0.0.1
const arg = n => process.argv.find(a => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const DATA_DIR = path.resolve(__dirname, arg('data') || process.env.KJN_DATA_DIR || 'data');
const HOST = arg('host') || process.env.KJN_HOST || '127.0.0.1';   // samo ovaj računar; za mrežni rad vidi README
const PORT = +(arg('port') || process.env.KJN_PORT || 3000);
const URL = process.env.DATABASE_URL || process.env.POSTGRES_URL;

(async () => {
  const db = await open(URL ? { url: URL } : { dir: path.join(DATA_DIR, 'pg') });
  await seed(db);
  createApp(db).listen(PORT, HOST, () => {
    console.log(`Komunalac JN PRO radi na http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(URL ? 'Baza: Postgres (DATABASE_URL)' : `Baza: ugrađeni Postgres u ${path.join(DATA_DIR, 'pg')}`);
  });
})().catch(e => { console.error('Pokretanje nije uspjelo:', e); process.exit(1); });
