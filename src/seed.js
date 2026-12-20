'use strict';
// Početni podaci: matrica pravila (pragovi i rokovi), državni praznici, osnovni predlošci, podaci o organu.
const fs = require('node:fs');
const path = require('node:path');
const { now, uuid } = require('./db');
const { BASE_TEMPLATES, buildDocx, sha256 } = require('./docgen');

const RULES = [
  // Pragovi (feninzi, bez PDV-a)
  { kind: 'PRAG', code: 'DIREKTNI_POJEDINACNO', name: 'Direktni sporazum – pojedinačna vrijednost do', value: 600000, article: 'ZJN čl. 87; Pravilnik čl. 13', source: 'ZJN BiH 39/14, 59/22, 50/24' },
  { kind: 'PRAG', code: 'DIREKTNI_GODISNJE', name: 'Direktni sporazum – istovrsne nabavke godišnje do', value: 1000000, article: 'ZJN čl. 87', source: 'ZJN BiH 39/14, 59/22, 50/24' },
  { kind: 'PRAG', code: 'KONKURENTSKI_ROBE_USLUGE', name: 'Konkurentski zahtjev – robe/usluge ispod', value: 5000000, article: 'ZJN čl. 87', source: 'ZJN BiH 39/14, 59/22, 50/24' },
  { kind: 'PRAG', code: 'KONKURENTSKI_RADOVI', name: 'Konkurentski zahtjev – radovi ispod', value: 8000000, article: 'ZJN čl. 87', source: 'ZJN BiH 39/14, 59/22, 50/24' },
  // Rokovi
  { kind: 'ROK', code: 'PLAN_OBJAVA', name: 'Objava plana nabavki', days: 30, trigger_event: 'Usvajanje finansijskog plana', article: 'Pravilnik čl. 5', source: 'Interni Pravilnik 2024' },
  { kind: 'ROK', code: 'DS_PRIJEM_PONUDA', name: 'Direktni: rok za prijem prijedloga cijene/ponude', days: 3, trigger_event: 'Slanje poziva', article: 'Pravilnik čl. 13', source: 'Interni Pravilnik 2024', procedure_type: 'DIREKTNI' },
  { kind: 'ROK', code: 'DS_IZVJESTAJ', name: 'Objava izvještaja o direktnom sporazumu', days: 30, trigger_event: 'Okončanje postupka', article: 'Uputstvo o objavama (80/22) čl. 10', source: 'AJN', procedure_type: 'DIREKTNI' },
  { kind: 'ROK', code: 'OSNOVNI_ELEMENTI', name: 'Objava osnovnih elemenata ugovora / izmjene', days: 30, trigger_event: 'Zaključenje ili izmjena ugovora', article: 'ZJN čl. 75(2)', source: 'ZJN BiH' },
  { kind: 'ROK', code: 'KONK_PONUDE', name: 'Konkurentski: minimalni rok za ponude', days: 10, trigger_event: 'Objava obavještenja', article: 'ZJN čl. 88', source: 'ZJN BiH', procedure_type: 'KONKURENTSKI', shift_to_workday: 0 },
  { kind: 'ROK', code: 'INT_ODLUKA_PRIPREMA', name: 'Priprema odluke o pokretanju', days: 3, trigger_event: 'Prijem inicijative', article: 'Pravilnik čl. 8–11', source: 'Interni Pravilnik 2024' },
  { kind: 'ROK', code: 'INT_ODLUKA_POTPIS', name: 'Potpis odluke o pokretanju', days: 3, trigger_event: 'Pripremljena odluka', article: 'Pravilnik čl. 8–11', source: 'Interni Pravilnik 2024' },
  { kind: 'ROK', code: 'INT_TD', name: 'Izrada tenderske dokumentacije', days: 7, trigger_event: 'Potpisana odluka', article: 'Pravilnik čl. 8–11', source: 'Interni Pravilnik 2024' },
  { kind: 'ROK', code: 'INT_ZAPISNIK', name: 'Zapisnik o otvaranju', days: 3, trigger_event: 'Otvaranje ponuda', article: 'Pravilnik čl. 8–11', source: 'Interni Pravilnik 2024' },
  { kind: 'ROK', code: 'INT_OCJENA', name: 'Pregled i ocjena ponuda', days: 7, trigger_event: 'Otvaranje ponuda', article: 'Pravilnik čl. 8–11', source: 'Interni Pravilnik 2024' },
  { kind: 'ROK', code: 'INT_DOKAZI', name: 'Preuzimanje dokaza izabranog ponuđača', days: 5, trigger_event: 'Dostava odluke', article: 'Pravilnik čl. 8–11', source: 'Interni Pravilnik 2024' },
];

const FIXED_HOLIDAYS = [['01-01', 'Nova godina'], ['01-02', 'Nova godina'], ['03-01', 'Dan nezavisnosti BiH'],
  ['05-01', 'Praznik rada'], ['05-02', 'Praznik rada'], ['11-25', 'Dan državnosti BiH']];

const ORG = {
  naziv_organa: 'JP „Komunalac“ d.d. Gradačac',
  adresa_organa: 'Gradačac',
};

function seed(db) {
  db.tx(() => {
    for (const r of RULES) {
      if (db.get('SELECT 1 FROM rules WHERE code = ?', r.code)) continue;
      db.insert('rules', {
        id: uuid(), kind: r.kind, code: r.code, name: r.name, article: r.article, source: r.source,
        version: '1.0', valid_from: '2024-01-01', procedure_type: r.procedure_type ?? null, trigger_event: r.trigger_event ?? null,
        days: r.days ?? null, calc: r.days != null ? 'KALENDARSKI' : null, shift_to_workday: r.shift_to_workday ?? 1,
        value: r.value ?? null, note: 'Predloženo pravilo – potrebna potvrda odgovorne osobe', active: 1,
      });
    }
    for (const y of [2026, 2027, 2028]) for (const [md, name] of FIXED_HOLIDAYS) {
      db.run('INSERT OR IGNORE INTO holidays(date,name) VALUES(?,?)', `${y}-${md}`, name);
    }
    for (const [k, v] of Object.entries(ORG)) if (db.setting(k) === undefined) db.setting(k, v);
  });
  seedTemplates(db);
}

function seedTemplates(db) {
  fs.mkdirSync(path.join(db.dataDir, 'templates'), { recursive: true });
  for (const t of BASE_TEMPLATES) {
    if (db.get('SELECT 1 FROM templates WHERE code = ?', t.code)) continue;
    const buf = buildDocx(t.body());
    const stored = `templates/${t.code}_v1.0.docx`;   // relativno u odnosu na data folder
    fs.writeFileSync(path.join(db.dataDir, stored), buf);
    db.insert('templates', {
      id: uuid(), code: t.code, name: t.name, procedure_type: t.procedure_type, subject_type: null,
      version: '1.0', valid_from: '2024-01-01', approved_by: null, source: 'Osnovni predložak aplikacije',
      provisional: 1, required_fields: JSON.stringify(t.required), stored_path: stored, sha256: sha256(buf),
      active: 1, created_at: now(),
    });
  }
}
module.exports = { seed, RULES };
