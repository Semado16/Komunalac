'use strict';
// REŽIM OBUKE: puni ZASEBAN folder podataka simuliranim podacima (odvojeno od stvarnih evidencija).
// Upotreba: node scripts/demo.js [folder]   (podrazumijevano: demo-data)
// Pokretanje obuke: node server.js --data=demo-data --port=3001
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { open, uuid, now } = require('../src/db');
const { seed } = require('../src/seed');
const auth = require('../src/auth');
const importer = require('../src/importer');
const cases = require('../src/cases');
const docs = require('../src/documents');
const storage = require('../src/storage');
const core = require('../src/core');
const { writeXlsx } = require('../src/xlsx');

const dir = path.resolve(__dirname, '..', process.argv[2] || 'demo-data');
if (fs.existsSync(path.join(dir, 'pg'))) { console.error(`Folder ${dir} već sadrži bazu. Obrišite ga za novu obuku.`); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });
(async () => {
const db = await open({ dir: path.join(dir, 'pg') }); await seed(db);
await db.setting('naziv_organa', 'JP „Komunalac“ d.d. Gradačac – OBUKA (simulirani podaci)');
const password = 'obuka-' + crypto.randomBytes(6).toString('hex');
const u = await auth.createUser(db, null, { username: 'obuka', full_name: 'Službenik (obuka)', password, roles: ['ADMIN', 'SLUZBENIK', 'FINANSIJE', 'PROTOKOL', 'SLUZBA', 'DIREKTOR'] });
const user = { ...u, roles: u.roles.split(',') };
fs.writeFileSync(path.join(dir, 'PRISTUP_OBUKA.txt'), `Režim obuke – simulirani podaci\nKorisničko ime: obuka\nLozinka: ${password}\n`);

const km = v => Math.round(v * 100);
const plan = { id: uuid(), year: 2027, name: 'Plan javnih nabavki za 2027. godinu (OBUKA)', status: 'NACRT', created_at: now() };
await db.insert('plans', plan);
const rows = [
  ['PLAN JAVNIH NABAVKI ZA 2027. GODINU – SIMULACIJA'],
  ['R.br.', 'Predmet nabavke', 'CPV', 'Vrsta postupka', 'Procijenjena vrijednost bez PDV-a', 'Konto', 'Izvor finansiranja', 'Služba', 'Planirani početak'],
  ['I ROBE'],
  [1, 'Kancelarijski materijal', '30192000-1', 'Direktni sporazum', 4500, '613400', 'Vlastita sredstva', 'Opća služba', '01.02.2027'],
  [2, 'Vreće sa logom', '18930000-7', 'Direktni sporazum', 6000, '613400', 'Vlastita sredstva', 'Komunalna služba', '01.03.2027'],
  [3, 'Polovno vozilo', '34110000-1', 'Konkurentski zahtjev', 14000, '821300', 'Vlastita sredstva', 'Komunalna služba', '01.03.2027'],
  [4, 'Radna odjeća i obuća', '18100000-0', 'Konkurentski zahtjev', 25000, '613400', 'Vlastita sredstva', 'Opća služba', '01.04.2027'],
  [5, 'Električna energija', '09310000-5', 'Otvoreni postupak', 780000, '613100', 'Vlastita sredstva', 'Finansije', '01.10.2027'],
  [null, 'UKUPNO ROBE', null, null, 829500],
  ['II USLUGE'],
  [1, 'Održavanje vozila', '50110000-9', 'Konkurentski zahtjev', 30000, '613700', 'Vlastita sredstva', 'Komunalna služba', '01.01.2027'],
  [2, 'Servis klima uređaja', '50730000-1', 'Direktni sporazum', 3000, '613700', 'Vlastita sredstva', 'Opća služba', '01.05.2027'],
  [28, 'Usluge štampe', '79810000-5', 'Direktni sporazum', 6000, '613900', 'Vlastita sredstva', 'Opća služba', '01.02.2027'],
  [29, 'Grafički dizajn promotivnog materijala', '79822500-7', 'Direktni sporazum', 4500, '613900', 'Vlastita sredstva', 'Opća služba', '01.06.2027'],
  [null, 'UKUPNO USLUGE', null, null, 43500],
  ['III RADOVI'],
  [1, 'Sanacija krova upravne zgrade', '45261900-3', 'Direktni sporazum', 5500, '821200', 'Vlastita sredstva', 'Tehnička služba', '01.06.2027'],
];
const buf = writeXlsx([{ name: 'Plan 2027', rows }]);
const att = await storage.saveFile(db, user, { buffer: buf, filename: 'Plan_JN_2027_simulacija.xlsx', entity: 'plan_import' });
const parsed = importer.parse(buf, { sheets: [{ name: 'Plan 2027', headerRow: 1, categoryMode: 'SECTIONS',
  mapping: { rbr: 0, name: 1, cpv: 2, procedure_type: 3, estimated_value: 4, account_code: 5, funding_source: 6, department: 7, planned_start: 8 } }] });
await importer.commit(db, user, { planId: plan.id, parsed, mode: 'PLAN', attachmentId: att.id, label: 'Excel (simulacija)' });

for (const [code, name, alloc] of [['613100', 'Energija', 800000], ['613400', 'Materijal i sitni inventar', 40000], ['613700', 'Usluge održavanja', 40000],
  ['613900', 'Ugovorene usluge', 12000], ['821200', 'Rekonstrukcija i investiciono održavanje', 10000], ['821300', 'Nabavka opreme', 20000]]) {
  const id = uuid();
  await db.insert('budget_accounts', { id, year: 2027, code, name, funding_source: 'Vlastita sredstva', allocated: km(alloc), confirmed_by: user.id, confirmed_at: now() });
  await db.run('UPDATE plan_items SET budget_account_id = ? WHERE account_code = ?', id, code);
}
const item = async (c, r) => await db.get('SELECT * FROM plan_items WHERE category = ? AND rbr = ?', c, r);
const group = async (name, justification, ...items) => {
  const g = { id: uuid(), year: 2027, name, justification, confirmed_by: user.id, confirmed_at: now() };
  await db.insert('sameness_groups', g);
  for (const it of items) await db.run('UPDATE plan_items SET sameness_group_id = ? WHERE id = ?', g.id, it.id);
};
await group('Promotivni materijal sa logom', 'Ista namjena (promocija), isti krug dobavljača na tržištu', await item('ROBE', 2));
await group('Grafičke usluge', 'Štampa i grafički dizajn – isto tržište i povezana namjena', await item('USLUGE', 28), await item('USLUGE', 29));
await group('Kancelarijski materijal', 'Potrošni kancelarijski materijal', await item('ROBE', 1));

const sup = async (name, city, email) => { const s = { id: uuid(), name, city, email, vat_payer: 1, created_at: now() }; await db.insert('suppliers', s); return s; };
const s1 = await sup('Promo Print d.o.o.', 'Gradačac', 'ponude@promoprint.example');
const s2 = await sup('Reklam Studio d.o.o.', 'Tuzla', 'info@reklamstudio.example');
await sup('Kancelarija Plus d.o.o.', 'Brčko', 'prodaja@kplus.example');

// Predmet Robe 2 – vođen do koraka „Prihvatanje“ (za vježbu preostalih koraka)
const it = await item('ROBE', 2);
const c = await cases.createCase(db, user, { plan_item_id: it.id });
await cases.confirmSpec(db, user, c.id, 'PVC vreće 120 l sa štampom logotipa „Komunalac“ u dvije boje, debljina min. 40 µm, 5.000 komada, isporuka u roku 15 dana.');
await cases.reserve(db, user, c.id);
await cases.closeStep(db, user, c.id, 'PRIPREMA');
const proof = async n => (await storage.saveFile(db, user, { buffer: Buffer.from(`Simulirani dokaz: ${n}`), filename: `${n}.txt`, case_id: c.id })).id;
await cases.addResearch(db, user, c.id, { supplier_id: s1.id, source_type: 'EMAIL', research_date: '2027-02-15', price_net: km(5600), attachment_id: await proof('upit_promoprint') });
await cases.addResearch(db, user, c.id, { supplier_id: s2.id, source_type: 'WEB', research_date: '2027-02-15', price_net: km(5900), source_ref: 'Cjenovnik na web stranici (simulacija)' });
await docs.finalize(db, user, (await docs.generate(db, user, c.id, 'OBRAZAC_4', {})).id);
await cases.closeStep(db, user, c.id, 'TRZISTE');
for (const s of [s1, s2]) await db.insert('protocol', { id: uuid(), direction: 'IZLAZ', protocol_no: `OB-${s === s1 ? 1 : 2}/27`, entry_date: '2027-02-17', entry_time: '09:00', subject: 'Poziv za dostavu prijedloga cijene – Vreće sa logom', case_id: c.id, supplier_id: s.id, channel: 'EMAIL', created_by: user.id, created_at: now() });
await core.createDeadline(db, user, c.id, 'DS_PRIJEM_PONUDA', '2027-02-17');
await docs.finalize(db, user, (await docs.generate(db, user, c.id, 'OBRAZAC_5', { primalac: 'Promo Print d.o.o.; Reklam Studio d.o.o.', kontakt: 'Službenik za JN, tel. 035/000-000' })).id);
await cases.closeStep(db, user, c.id, 'POZIV');
const p1 = { id: uuid(), direction: 'ULAZ', protocol_no: 'OB-3/27', entry_date: '2027-02-19', entry_time: '10:20', subject: 'Ponuda – Vreće sa logom', case_id: c.id, supplier_id: s1.id, created_by: user.id, created_at: now() };
await db.insert('protocol', p1);
await cases.addOffer(db, user, c.id, { supplier_id: s1.id, received_at: '2027-02-19T10:20', price_net: km(5400), protocol_id: p1.id, attachment_id: await proof('ponuda_promoprint') });
await cases.closeStep(db, user, c.id, 'PRIJEM');

console.log(`Obuka pripremljena u: ${dir}`);
console.log(`Pristupni podaci su u: ${path.join(dir, 'PRISTUP_OBUKA.txt')}`);
await db.close();
})().catch(e => { console.error(e); process.exit(1); });
