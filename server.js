'use strict';
const path = require('node:path');
const { open } = require('./src/db');
const { seed } = require('./src/seed');
const { createApp } = require('./src/app');

// Podešavanja: varijable okruženja ili argumenti --port=3000 --data=folder --host=127.0.0.1
const arg = n => process.argv.find(a => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const DATA_DIR = path.resolve(__dirname, arg('data') || process.env.KJN_DATA_DIR || 'data');
const HOST = arg('host') || process.env.KJN_HOST || '127.0.0.1';   // samo ovaj računar; za mrežni rad vidi README
const PORT = +(arg('port') || process.env.KJN_PORT || 3000);

const db = open(DATA_DIR);
seed(db);
createApp(db).listen(PORT, HOST, () => {
  console.log(`Komunalac JN PRO radi na http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`Podaci: ${DATA_DIR}`);
});
