'use strict';
// Testovi prihvata iz specifikacije (poglavlje 8), na simuliranim podacima.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { open, uuid, now } = require('../src/db');
const { seed } = require('../src/seed');
const core = require('../src/core');
const importer = require('../src/importer');
const cases = require('../src/cases');
const docs = require('../src/documents');
const backup = require('../src/backup');
const storage = require('../src/storage');
const { writeXlsx } = require('../src/xlsx');
const { buildDocx } = require('../src/docgen');
const auth = require('../src/auth');

function freshDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kjn-test-'));
  const db = open(dir); seed(db);
  const user = auth.createUser(db, null, { username: 'test', full_name: 'Test Službenik', password: 'lozinka-za-test', roles: ['ADMIN', 'SLUZBENIK', 'FINANSIJE', 'PROTOKOL'] });
  return { db, dir, user: { ...user, roles: user.roles.split(',') } };
}

// Excel u formatu sličnom planu: sekcije ROBE / USLUGE / RADOVI, zbirni redovi, isti R.br. u više kategorija
function planXlsx(extra = []) {
  return writeXlsx([{ name: 'Plan 2027', rows: [
    ['PLAN JAVNIH NABAVKI ZA 2027. GODINU'],
    ['R.br.', 'Predmet nabavke', 'CPV', 'Vrsta postupka', 'Procijenjena vrijednost bez PDV-a', 'Konto', 'Izvor finansiranja', 'Planirani početak'],
    ['I ROBE'],
    [1, 'Kancelarijski materijal', '30192000-1', 'Direktni sporazum', 5000, '613400', 'Vlastita sredstva', '01.02.2027'],
    [2, 'Vreće sa logom', '18930000-7', 'Direktni sporazum', '6.000,00', '613400', 'Vlastita sredstva', 46419],
    [3, 'Polovno vozilo', '34110000-1', 'Konkurentski zahtjev', 14000, '821300', 'Vlastita sredstva', '01.03.2027'],
    [4, 'Mini bager polovni', '43260000-3', 'Konkurentski zahtjev', 30000, '821300', 'Vlastita sredstva', '01.04.2027'],
    [null, 'UKUPNO ROBE', null, null, 55000],
    ['II USLUGE'],
    [1, 'Održavanje vozila', '50110000-9', 'Direktni', 6000, '613700', 'Vlastita sredstva', '01.01.2027'],
    [2, 'Servis klima uređaja', '50730000-1', 'Direktni', 3000, '613700', 'Vlastita sredstva', '01.05.2027'],
    [28, 'Usluge štampe', '79810000-5', 'Direktni', 6000, '613900', 'Vlastita sredstva', '01.02.2027'],
    [null, 'UKUPNO USLUGE', null, null, 15000],
    ['III RADOVI'],
    [1, 'Sanacija krova', '45261900-3', 'Direktni', 5500, '821200', 'Vlastita sredstva', '01.06.2027'],
    ...extra,
  ] }]);
}
const IMPORT_OPTS = { sheets: [{ name: 'Plan 2027', headerRow: 1, categoryMode: 'SECTIONS',
  mapping: { rbr: 0, name: 1, cpv: 2, procedure_type: 3, estimated_value: 4, account_code: 5, funding_source: 6, planned_start: 7 } }] };

function setupPlan(db, user) {
  const plan = { id: uuid(), year: 2027, name: 'Plan 2027', status: 'NACRT', created_at: now() };
  db.insert('plans', plan);
  const parsed = importer.parse(planXlsx(), IMPORT_OPTS);
  importer.commit(db, user, { planId: plan.id, parsed, mode: 'PLAN' });
  return plan;
}
const item = (db, cat, rbr) => db.get('SELECT * FROM plan_items WHERE category = ? AND rbr = ?', cat, rbr);
const km = v => Math.round(v * 100);

test('uvoz plana: sekcije, zbirni redovi, isti R.br. u Robama i Uslugama, ponovni uvoz ne duplira', () => {
  const { db, user } = freshDb();
  const parsed = importer.parse(planXlsx(), IMPORT_OPTS);
  assert.equal(parsed.errors.length, 0, JSON.stringify(parsed.errors));
  assert.equal(parsed.rows.length, 8);
  assert.equal(parsed.totals.ROBE.value, km(55000));
  assert.equal(parsed.totals.USLUGE.count, 3);
  assert.ok(parsed.skipped.some(s => /zbirni/.test(s.reason)));
  assert.equal(parsed.rows.find(r => r.rbr === 2 && r.category === 'ROBE').planned_start, '2027-02-01'); // Excel serijski datum
  assert.equal(parsed.rows.find(r => r.rbr === 2 && r.category === 'ROBE').procedure_type, 'DIREKTNI');

  const plan = setupPlan(db, user);
  assert.equal(db.get('SELECT COUNT(*) n FROM plan_items').n, 8);
  assert.ok(item(db, 'ROBE', 2) && item(db, 'USLUGE', 2), 'Robe 2 i Usluge 2 postoje odvojeno');
  const again = importer.commit(db, user, { planId: plan.id, parsed: importer.parse(planXlsx(), IMPORT_OPTS), mode: 'PLAN' });
  assert.equal(again.inserted, 0);
  assert.equal(db.get('SELECT COUNT(*) n FROM plan_items').n, 8);
  // Duplikat unutar datoteke se prijavljuje
  const dup = importer.parse(planXlsx([[1, 'Duplikat radova', '', 'Direktni', 100]]), IMPORT_OPTS);
  assert.ok(dup.errors.some(e => /duplikat/.test(e.message)));
});

test('izmjena kroz uvoz se ne primjenjuje tiho; portal verzija se poredi i razlike su vidljive', () => {
  const { db, user } = freshDb();
  const plan = setupPlan(db, user);
  const changed = writeXlsx([{ name: 'Plan 2027', rows: [[], ['R.br.', 'Predmet nabavke', 'CPV', 'Vrsta postupka', 'Procijenjena vrijednost bez PDV-a'],
    ['ROBE'], [2, 'Vreće sa logom', '18930000-7', 'Direktni', 6500]] }]);
  const opts = { sheets: [{ name: 'Plan 2027', headerRow: 1, categoryMode: 'SECTIONS', mapping: { rbr: 0, name: 1, cpv: 2, procedure_type: 3, estimated_value: 4 } }] };
  const r = importer.commit(db, user, { planId: plan.id, parsed: importer.parse(changed, opts), mode: 'PLAN', applyChanges: false });
  assert.equal(r.notApplied, 1);
  assert.equal(item(db, 'ROBE', 2).estimated_value, km(6000), 'vrijednost nije prepisana bez razloga');
  const p = importer.commit(db, user, { planId: plan.id, parsed: importer.parse(changed, opts), mode: 'PORTAL', label: 'Portal 04.05.2027' });
  const cmp = importer.compareSnapshots(importer.snapshot(db, plan.id), JSON.parse(db.get('SELECT snapshot_json FROM plan_versions WHERE id = ?', p.version.id).snapshot_json));
  assert.ok(cmp.changed.some(c => c.rbr === 2 && c.changes.some(x => x.field === 'estimated_value')), 'razlika Robe 2 je vidljiva');
  assert.throws(() => importer.commit(db, user, { planId: plan.id, parsed: importer.parse(changed, opts), mode: 'PLAN', applyChanges: true }), /razlog/);
});

function financeSetup(db, user, plan) {
  for (const [code, alloc] of [['613400', 20000], ['613700', 20000], ['613900', 10000], ['821300', 50000], ['821200', 10000]]) {
    const id = uuid();
    db.insert('budget_accounts', { id, year: 2027, code, name: `Konto ${code}`, funding_source: 'Vlastita sredstva', allocated: km(alloc), confirmed_by: user.id, confirmed_at: now() });
    db.run('UPDATE plan_items SET budget_account_id = ? WHERE account_code = ?', id, code);
  }
  const g = { id: uuid(), year: 2027, name: 'Promotivni materijal', justification: 'Ista namjena i isti krug dobavljača na tržištu', confirmed_by: user.id, confirmed_at: now() };
  db.insert('sameness_groups', g);
  db.run('UPDATE plan_items SET sameness_group_id = ? WHERE id = ?', g.id, item(db, 'ROBE', 2).id);
  const g2 = { id: uuid(), year: 2027, name: 'Štampa', justification: 'Grafičke usluge istog tržišta i namjene', confirmed_by: user.id, confirmed_at: now() };
  db.insert('sameness_groups', g2);
  db.run('UPDATE plan_items SET sameness_group_id = ? WHERE id = ?', g2.id, item(db, 'USLUGE', 28).id);
}
function supplier(db, name, vat = 1) {
  const s = { id: uuid(), name, vat_payer: vat, created_at: now() }; db.insert('suppliers', s); return s;
}
function att(db, user, caseId, name = 'dokaz.pdf') {
  return storage.saveFile(db, user, { buffer: Buffer.from('dokaz ' + name + Math.random()), filename: name, case_id: caseId }).id;
}

// Kompletan direktni sporazum, vraća predmet
function runDirect(db, user, it, { price = 5400 } = {}) {
  const c = cases.createCase(db, user, { plan_item_id: it.id });
  assert.throws(() => cases.closeStep(db, user, c.id, 'PRIPREMA'), e => e.details?.some(d => /Specifikacija/.test(d)));
  assert.throws(() => cases.closeStep(db, user, c.id, 'TRZISTE'), /Prvo zatvorite/);
  cases.confirmSpec(db, user, c.id, 'Tehnička specifikacija nadležne službe, potvrđena.');
  cases.reserve(db, user, c.id);
  cases.closeStep(db, user, c.id, 'PRIPREMA');
  const s1 = supplier(db, 'Dobavljač A d.o.o.'), s2 = supplier(db, 'Dobavljač B d.o.o.');
  assert.throws(() => cases.addResearch(db, user, c.id, { research_date: '2027-02-01', source_type: 'EMAIL' }), /dokaz/);
  cases.addResearch(db, user, c.id, { supplier_id: s1.id, research_date: '2027-02-01', source_type: 'EMAIL', price_net: km(price + 200), attachment_id: att(db, user, c.id) });
  assert.throws(() => docs.generate(db, user, c.id, 'OBRAZAC_5', {}), e => e.details?.includes('rok_ponude'));
  assert.throws(() => cases.closeStep(db, user, c.id, 'TRZISTE'), e => e.details?.some(d => /Obrazac 4/.test(d)));
  const o4 = docs.generate(db, user, c.id, 'OBRAZAC_4', {});
  docs.finalize(db, user, o4.id);
  cases.closeStep(db, user, c.id, 'TRZISTE');
  // Poziv: protokol (stvarni broj unosi korisnik) + rok 3 dana
  db.insert('protocol', { id: uuid(), direction: 'IZLAZ', protocol_no: '01-123/27', entry_date: '2027-02-03', subject: 'Poziv', case_id: c.id, supplier_id: s1.id, created_at: now() });
  core.createDeadline(db, user, c.id, 'DS_PRIJEM_PONUDA', '2027-02-03');
  const o5 = docs.generate(db, user, c.id, 'OBRAZAC_5', { kontakt: 'Službenik JN, tel. 035/000-000', primalac: 'Dobavljač A d.o.o.' });
  docs.finalize(db, user, o5.id);
  cases.closeStep(db, user, c.id, 'POZIV');
  // Prijem: jedna prihvatljiva ponuda je dovoljna
  const off = cases.addOffer(db, user, c.id, { supplier_id: s1.id, received_at: '2027-02-05T10:15', price_net: km(price), attachment_id: att(db, user, c.id, 'ponuda.pdf') });
  const late = cases.addOffer(db, user, c.id, { supplier_id: s2.id, received_at: '2027-02-09T09:00', price_net: km(price - 500), attachment_id: att(db, user, c.id, 'kasna.pdf') });
  assert.equal(late.timely, 0, 'ponuda nakon roka (06.02. + pomjeranje za vikend = 08.02.) je zakašnjela');
  cases.closeStep(db, user, c.id, 'PRIJEM');
  assert.throws(() => cases.assessOffer(db, user, late.id, { acceptable: true, assessment: 'odgovara' }), /Zakašnjela/);
  cases.assessOffer(db, user, late.id, { acceptable: false, assessment: 'Zakašnjela ponuda, vraćena neotvorena' });
  cases.assessOffer(db, user, off.id, { acceptable: true, assessment: 'Odgovara pozivu i specifikaciji' });
  cases.selectOffer(db, user, c.id, { offer_id: off.id, value_for_money: 'Cijena je ispod informativnih cijena s tržišta i procijenjene vrijednosti.' });
  const z = docs.generate(db, user, c.id, 'ZABILJESKA_PONUDE', {});
  docs.finalize(db, user, z.id);
  cases.closeStep(db, user, c.id, 'PRIHVATANJE');
  return { c, off, s1 };
}

test('Robe 2 (6.000 KM): kompletan direktni sporazum i finansijski primjer iz specifikacije', () => {
  const { db, user } = freshDb();
  const plan = setupPlan(db, user); financeSetup(db, user, plan);
  const it = item(db, 'ROBE', 2);
  const { c } = runDirect(db, user, it, { price: 5400 });
  let f = core.itemFinance(db, it.id);
  assert.equal(f.reserved, km(6000)); assert.equal(f.free, 0, 'nakon rezervacije 6.000 slobodno je 0');

  assert.throws(() => cases.addContract(db, user, c.id, { kind: 'UGOVOR', signed_date: '2027-02-10', amount_net: km(5400) }), /potpisani/);
  const k = cases.addContract(db, user, c.id, { kind: 'UGOVOR', contract_no: 'U-15/27', signed_date: '2027-02-10', amount_net: km(5400), attachment_id: att(db, user, c.id, 'ugovor.pdf') });
  f = core.itemFinance(db, it.id);
  assert.equal(f.reserved, 0); assert.equal(f.contracted, km(5400)); assert.equal(f.free, km(600), 'rezervacija oslobođena, slobodno 600');
  cases.closeStep(db, user, c.id, 'ZAKLJUCENJE');

  cases.addInvoice(db, user, k.id, { invoice_no: 'R-1', invoice_date: '2027-03-01', amount_net: km(2000) });
  f = core.itemFinance(db, it.id);
  assert.equal(f.realized, km(2000)); assert.equal(f.remainingDelivery, km(3400)); assert.equal(f.free, km(600), 'isporuka ne mijenja slobodna sredstva');
  assert.throws(() => cases.addInvoice(db, user, k.id, { invoice_no: 'R-2', invoice_date: '2027-03-02', amount_net: km(3500) }), /aneks/);

  // Objava: bez dokaza nema statusa „objavljeno“
  assert.throws(() => cases.closeStep(db, user, c.id, 'OBJAVA'), e => e.details.some(d => /Izvještaj/.test(d)));
  assert.throws(() => cases.addPortalEvent(db, user, c.id, { kind: 'IZVJESTAJ_DS', portal_no: '123', event_date: '2027-02-20' }), /dokaz/);
  cases.addPortalEvent(db, user, c.id, { kind: 'IZVJESTAJ_DS', portal_no: '1234-7-1-5-27', event_date: '2027-02-20', confirmation: 'Potvrda s portala' });
  cases.addPortalEvent(db, user, c.id, { kind: 'OSNOVNI_ELEMENTI', portal_no: '1234-7-1-6-27', event_date: '2027-02-20', confirmation: 'Potvrda s portala' });
  const o3 = docs.generate(db, user, c.id, 'OBRAZAC_3', {}); docs.finalize(db, user, o3.id);
  cases.closeStep(db, user, c.id, 'OBJAVA');
  assert.equal(db.get('SELECT status FROM cases WHERE id = ?', c.id).status, 'ZAKLJUCEN');
  assert.equal(db.get(`SELECT COUNT(*) n FROM deadlines WHERE case_id = ? AND status = 'OTVOREN'`, c.id).n, 0, 'svi rokovi ispunjeni');
});

test('Usluge 28 (6.000 KM): istovrsne nabavke preko 10.000 KM blokiraju direktni sporazum', () => {
  const { db, user } = freshDb();
  const plan = setupPlan(db, user); financeSetup(db, user, plan);
  const it = item(db, 'USLUGE', 28);
  assert.equal(core.checkProcedure(db, it.id).ok, true);
  // dodati istovrsnu stavku od 5.000 KM u istu grupu → ukupno 11.000
  const other = item(db, 'USLUGE', 1);
  db.run('UPDATE plan_items SET sameness_group_id = ?, estimated_value = ? WHERE id = ?', it.sameness_group_id, km(5000), other.id);
  const chk = core.checkProcedure(db, it.id);
  assert.equal(chk.ok, false);
  assert.match(chk.blocking.join(' '), /Istovrsne nabavke/);
  const c = cases.createCase(db, user, { plan_item_id: it.id });
  cases.confirmSpec(db, user, c.id, 'Specifikacija usluga štampe, potvrđena.');
  cases.reserve(db, user, c.id);
  assert.throws(() => cases.closeStep(db, user, c.id, 'PRIPREMA'), e => e.details.some(d => /Istovrsne/.test(d)));
});

test('nema ponuda: ponovljeni poziv, predmet se ne označava dodijeljenim; poništenje oslobađa rezervaciju', () => {
  const { db, user } = freshDb();
  const plan = setupPlan(db, user); financeSetup(db, user, plan);
  const it = item(db, 'ROBE', 2);
  const { c } = runDirect(db, user, it);
  cases.repeatInvitation(db, user, c.id, 'Izabrani ponuđač odustao');
  const v = cases.caseView(db, c.id);
  assert.equal(v.case.status, 'U_TOKU'); assert.equal(v.case.current_step, 'POZIV'); assert.equal(v.offers.length, 0);
  assert.equal(v.allOffers.length, 2, 'ponude prethodnog kruga ostaju u spisu');
  cases.cancelCase(db, user, c.id, 'Potreba prestala');
  assert.equal(core.itemFinance(db, it.id).free, km(6000));
  assert.equal(db.get('SELECT status FROM plan_items WHERE id = ?', it.id).status, 'PLANIRANO');
});

test('raskid ugovora oslobađa neiskorišteni dio; korekcija računa', () => {
  const { db, user } = freshDb();
  const plan = setupPlan(db, user); financeSetup(db, user, plan);
  const it = item(db, 'ROBE', 2);
  const { c } = runDirect(db, user, it);
  const k = cases.addContract(db, user, c.id, { kind: 'UGOVOR', signed_date: '2027-02-10', amount_net: km(5400), attachment_id: att(db, user, c.id) });
  const inv = cases.addInvoice(db, user, k.id, { invoice_no: 'R-1', invoice_date: '2027-03-01', amount_net: km(2000) });
  cases.correctInvoice(db, user, inv.id, { amount_net: -km(100), reason: 'Knjižno odobrenje' });
  assert.equal(core.itemFinance(db, it.id).realized, km(1900));
  cases.terminateContract(db, user, k.id, 'Sporazumni raskid');
  const f = core.itemFinance(db, it.id);
  assert.equal(f.contracted, km(1900)); assert.equal(f.free, km(4100));
});

test('vozilo: kontrola dokumenta otkriva pogrešnu godinu, raniji broj i „mini bager“', () => {
  const { db, user } = freshDb();
  const plan = setupPlan(db, user); financeSetup(db, user, plan);
  const it = item(db, 'ROBE', 3);
  db.run(`UPDATE plan_items SET procedure_type = 'DIREKTNI', estimated_value = ? WHERE id = ?`, km(5000), it.id); // samo za otvaranje predmeta u MVP 1
  const c = cases.createCase(db, user, { plan_item_id: it.id, title: 'Polovno vozilo' });
  const p = t => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`;
  const td = buildDocx([p('Tenderska dokumentacija – polovno vozilo, datum 14.12.2026.'), p('Naslovna strana: 14.12.2025.'),
    p(`Aneks 2, broj: 01-555/25, predmet ${c.case_no}`), p('Nacrt ugovora: isporuka polovni mini bager'), p('Cijena do 14.000 KM')].join(''));
  const r = docs.checkConsistency(db, c.id, td);
  const all = r.issues.map(i => i.text).join(' | ');
  assert.match(all, /2025/);
  assert.match(all, /mini|bager/i);
  assert.match(all, /više godina/);
});

test('revizijski trag je nepromjenjiv; rezervna kopija se vraća i provjerava', () => {
  const { db, user } = freshDb();
  setupPlan(db, user);
  assert.throws(() => db.run('DELETE FROM audit_events'), /nepromjenjiv/);
  assert.throws(() => db.run(`UPDATE audit_events SET action = 'x'`), /nepromjenjiv/);
  const b = backup.createBackup(db, user, 'tajna-lozinka-123');
  const t = backup.testRestore(db, user, b.file, 'tajna-lozinka-123');
  assert.equal(t.ok, true); assert.equal(t.counts.plan_items, 8);
  assert.throws(() => backup.testRestore(db, user, b.file, 'pogresna-lozinka'), /lozinka/);
});

test('rokovi: kalendarski dani s pomjeranjem na radni dan, praznici', () => {
  assert.equal(core.addDays('2027-02-03', 3), '2027-02-08'); // subota → ponedjeljak
  assert.equal(core.addDays('2027-04-28', 3, { holidays: new Set(['2027-05-01', '2027-05-02']) }), '2027-05-03');
  assert.equal(core.parseKM('2.016.000,00'), 201600000);
  assert.equal(core.parseKM('6.000'), 600000);
  assert.equal(core.parseKM(835000), 83500000);
});
