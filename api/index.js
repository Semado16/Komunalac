'use strict';
// Ulaz za Vercel: sve /api/* rute idu u ovu serversku funkciju (vidi vercel.json).
// Baza: Postgres iz DATABASE_URL (Vercel → Storage → Neon postavlja ovu varijablu).
const { open } = require('../src/db');
const { seed } = require('../src/seed');
const { createApp } = require('../src/app');

// Neon/Vercel postavlja DATABASE_URL ili POSTGRES_URL; ako je pri povezivanju zadat prefiks (npr. STORAGE), ime je STORAGE_URL / STORAGE_DATABASE_URL.
function findDbUrl() {
  const env = process.env;
  if (env.DATABASE_URL) return env.DATABASE_URL;
  if (env.POSTGRES_URL) return env.POSTGRES_URL;
  const keys = Object.keys(env).filter(k => /postgres(ql)?:\/\//.test(env[k] || '') && !/UNPOOLED|NON_POOLING|PRISMA/i.test(k));
  const pick = keys.find(k => /_DATABASE_URL$|_POSTGRES_URL$/.test(k)) || keys.find(k => /_URL$/.test(k));
  return pick ? env[pick] : null;
}

let ready = null;
function getApp() {
  if (!ready) {
    ready = (async () => {
      const url = findDbUrl();
      if (!url) {
        const seen = Object.keys(process.env).filter(k => /DATABASE|POSTGRES|^PG|NEON/i.test(k));
        throw new Error('Nije podešena baza. U Vercel projektu dodajte Neon (Storage → Create Database → Connect Project, ' +
          'označite Production), zatim Deployments → Redeploy. ' +
          (seen.length ? `Pronađene varijable: ${seen.join(', ')}.` : 'Projekat trenutno nema nijednu varijablu za bazu.'));
      }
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
