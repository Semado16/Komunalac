'use strict';
// Ulaz za Vercel: sve /api/* rute idu u ovu serversku funkciju (vidi vercel.json).
// Baza: Postgres iz DATABASE_URL (Vercel → Storage → Neon postavlja ovu varijablu).
const { open } = require('../src/db');
const { seed } = require('../src/seed');
const { createApp } = require('../src/app');

let ready = null;
function getApp() {
  if (!ready) {
    ready = (async () => {
      const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
      if (!url) throw new Error('Nije podešena baza. U Vercel projektu dodajte Neon (Storage → Create Database) da bi se postavio DATABASE_URL, pa ponovo objavite.');
      const db = await open({ url });
      await seed(db);
      return createApp(db);
    })().catch(e => { ready = null; throw e; });
  }
  return ready;
}

module.exports = async (req, res) => {
  try {
    const app = await getApp();
    return app(req, res);
  } catch (e) {
    console.error(e);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: e.message.startsWith('Nije podešena') ? e.message : 'Baza trenutno nije dostupna: ' + e.message }));
  }
};
