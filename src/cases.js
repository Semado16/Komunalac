'use strict';
// Predmeti i vođeni tok DIREKTNOG SPORAZUMA. Korak se zatvara tek kada su ispunjeni uslovi i postoje dokazi.
const { now, uuid } = require('./db');
const { AppError, audit, itemFinance, ledgerEntry, checkProcedure, createDeadline, completeDeadlines, fmtKM, accountFinance } = require('./core');

const CAT_LABEL = { ROBE: 'Robe', USLUGE: 'Usluge', RADOVI: 'Radovi' };
const planLabel = it => `${CAT_LABEL[it.category]} ${it.rbr}`;

const DIRECT_STEPS = [
  { key: 'PRIPREMA', title: 'Priprema', who: 'Službenik JN, nadležna služba, finansije', doc: '—',
    article: 'Pravilnik čl. 7; ZJN čl. 87',
    help: 'Provjerite da je nabavka u planu, da postoje potvrđena sredstva na kontu i da je istovrsnost u granicama praga. Nadležna služba dostavlja i potvrđuje specifikaciju. Finansije rezervišu sredstva.' },
  { key: 'TRZISTE', title: 'Provjera tržišta', who: 'Službenik JN', doc: 'Obrazac 4 – zabilješka o prethodnoj provjeri tržišta',
    article: 'Pravilnik čl. 7 i 21',
    help: 'Prikupite informativne cijene (e-mail, PDF ponuda, web, katalog). Za svaki izvor sačuvajte datum i dokaz. Zatim generišite i finalizujte Obrazac 4.' },
  { key: 'POZIV', title: 'Poziv za cijenu / ponudu', who: 'Službenik JN, protokol', doc: 'Obrazac 5 – poziv za dostavu prijedloga cijene',
    article: 'Pravilnik čl. 13 i 21',
    help: 'Generišite Obrazac 5 sa istim uslovima za sve pozvane. Pošaljite poziv i evidentirajte izlazni akt u protokolu (broj dodjeljuje protokol). Rok za prijem je 3 dana od slanja.' },
  { key: 'PRIJEM', title: 'Prijem ponuda', who: 'Protokol, službenik JN', doc: '—', article: 'Pravilnik čl. 13',
    help: 'Evidentirajte svaki prijedlog cijene: datum i vrijeme prijema, ponuđač, cijena i dokaz. Dovoljna je jedna ponuda koja odgovara pozivu. Ako ponuda nema, dokumentujte ishod i ponovite poziv.' },
  { key: 'PRIHVATANJE', title: 'Prihvatanje ponude', who: 'Službenik JN / ovlašteno lice', doc: 'Zabilješka o pristiglim ponudama (čl. 13(6))',
    article: 'Pravilnik čl. 13(6)',
    help: 'Ocijenite da li ponude odgovaraju pozivu, izaberite ponudu i obrazložite vrijednost za novac. Generišite i finalizujte zabilješku.' },
  { key: 'ZAKLJUCENJE', title: 'Zaključenje', who: 'Ovlašteno lice, finansije', doc: 'Ugovor / narudžbenica / račun',
    article: 'Pravilnik čl. 13',
    help: 'Evidentirajte ugovor, narudžbenicu ili račun prema planu i priložite potpisani dokument. Rezervacija se oslobađa, a knjiži se ugovorena obaveza. Nema posebne odluke o izboru niti obavezne komisije.' },
  { key: 'OBJAVA', title: 'Objava i arhiva', who: 'Službenik JN', doc: 'Izvještaj o DS na e-Nabavkama; Obrazac 3',
    article: 'Uputstvo 80/22 čl. 10; ZJN čl. 75(2)',
    help: 'Objavite izvještaj o direktnom sporazumu na portalu e-Nabavke (ručno) i unesite stvarni broj i datum objave uz dokaz. Status „objavljeno“ postoji tek nakon dokaza. Finalizujte Obrazac 3.' },
];

async function nextCaseNo(db, year) {
  const last = await db.get(`SELECT case_no FROM cases WHERE year = ? ORDER BY case_no DESC LIMIT 1`, year);
  const n = last ? parseInt(last.case_no.split('-').pop(), 10) + 1 : 1;
  return `JN-${year}-${String(n).padStart(3, '0')}`;
}

async function createCase(db, user, { plan_item_id, title, estimated_value }) {
  return await db.tx(async () => {
    const item = await db.get(`SELECT i.*, p.year FROM plan_items i JOIN plans p ON p.id = i.plan_id WHERE i.id = ?`, plan_item_id);
    if (!item) throw new AppError(404, 'Stavka plana ne postoji');
    if (item.status === 'STORNIRANO') throw new AppError(400, 'Stavka je stornirana');
    if (item.procedure_type !== 'DIREKTNI')
      throw new AppError(400, `MVP 1 podržava vođeni tok samo za direktni sporazum (stavka: ${item.procedure_type || 'nije navedeno'}). Konkurentski i otvoreni postupak dolaze u MVP 2.`);
    const value = estimated_value ?? item.estimated_value;
    const fin = await itemFinance(db, item.id);
    if (value > fin.free) throw new AppError(400, `Slobodno za nove predmete na stavci je ${fmtKM(fin.free)}, a traži se ${fmtKM(value)}.`);
    const id = uuid();
    const row = { id, case_no: await nextCaseNo(db, item.year), year: item.year, plan_item_id: item.id, title: title || item.name,
      procedure_type: 'DIREKTNI', estimated_value: value, status: 'U_TOKU', current_step: 'PRIPREMA',
      rule_version: 'DS-1.0', responsible_user_id: user?.id, created_by: user?.id, created_at: now() };
    await db.insert('cases', row);
    for (const [i, s] of DIRECT_STEPS.entries()) await db.insert('case_steps', { id: uuid(), case_id: id, step_key: s.key, ord: i, status: 'OTVOREN' });
    if (item.status === 'PLANIRANO') await db.update('plan_items', item.id, { status: 'U_TOKU', updated_at: now() });
    await audit(db, user, 'PREDMET_POKRENUT', 'cases', id, undefined, row);
    return row;
  });
}

async function caseContext(db, caseId) {
  const c = await db.get('SELECT * FROM cases WHERE id = ?', caseId);
  if (!c) throw new AppError(404, 'Predmet ne postoji');
  const item = await db.get(`SELECT i.*, p.year, p.status plan_status FROM plan_items i JOIN plans p ON p.id = i.plan_id WHERE i.id = ?`, c.plan_item_id);
  const steps = await db.all('SELECT * FROM case_steps WHERE case_id = ? ORDER BY ord', caseId);
  const research = await db.all(`SELECT m.*, s.name supplier_name, a.filename FROM market_research m LEFT JOIN suppliers s ON s.id = m.supplier_id
                           LEFT JOIN attachments a ON a.id = m.attachment_id WHERE m.case_id = ? ORDER BY research_date`, caseId);
  const offers = await db.all(`SELECT o.*, s.name supplier_name, s.vat_payer, a.filename, p.protocol_no FROM offers o JOIN suppliers s ON s.id = o.supplier_id
                         LEFT JOIN attachments a ON a.id = o.attachment_id LEFT JOIN protocol p ON p.id = o.protocol_id
                         WHERE o.case_id = ? ORDER BY received_at`, caseId);
  const documents = await db.all(`SELECT d.*, t.name template_name, t.provisional FROM documents d JOIN templates t ON t.id = d.template_id
                            WHERE d.case_id = ? ORDER BY d.code, d.revision DESC`, caseId);
  const protocol = await db.all(`SELECT p.*, s.name supplier_name FROM protocol p LEFT JOIN suppliers s ON s.id = p.supplier_id WHERE p.case_id = ? ORDER BY entry_date, entry_time`, caseId);
  const contracts = await db.all(`SELECT k.*, s.name supplier_name, a.filename FROM contracts k JOIN suppliers s ON s.id = k.supplier_id
                            LEFT JOIN attachments a ON a.id = k.attachment_id WHERE k.case_id = ?`, caseId);
  for (const k of contracts) {
    k.invoices = await db.all('SELECT * FROM invoices WHERE contract_id = ? ORDER BY invoice_date', k.id);
    for (const inv of k.invoices) inv.payments = await db.all('SELECT * FROM payments WHERE invoice_id = ?', inv.id);
    k.amendments = await db.all(`SELECT * FROM ledger WHERE contract_id = ? AND entry_type = 'ANEKS'`, k.id);
  }
  const allOffers = offers;
  const roundOffers = offers.filter(o => o.round === c.invitation_round);
  const portal = await db.all('SELECT * FROM portal_events WHERE case_id = ? ORDER BY event_date', caseId);
  const deadlines = await db.all(`SELECT d.*, r.code rule_code, r.article FROM deadlines d LEFT JOIN rules r ON r.id = d.rule_id WHERE d.case_id = ? ORDER BY due_date`, caseId);
  const attachments = await db.all('SELECT * FROM attachments WHERE case_id = ? ORDER BY uploaded_at', caseId);
  const caseLedger = await db.all('SELECT * FROM ledger WHERE case_id = ? ORDER BY created_at', caseId);
  const caseReserved = caseLedger.reduce((s, l) => s + (l.entry_type === 'REZERVACIJA' ? l.amount : l.entry_type === 'OSLOBADJANJE' ? -l.amount : 0), 0);
  const finance = await itemFinance(db, item.id);
  const account = item.budget_account_id ? await accountFinance(db, item.budget_account_id) : null;
  return { case: c, item: { ...item, label: planLabel(item) }, steps, research, offers: roundOffers, allOffers, documents, protocol, contracts, portal,
    deadlines, attachments, ledger: caseLedger, caseReserved, finance, account };
}

const latestDoc = (ctx, code) => ctx.documents.find(d => d.code === code && d.status !== 'ZAMIJENJEN');
const docDone = (ctx, code) => ['FINALIZOVAN', 'POTPISAN'].includes(latestDoc(ctx, code)?.status);

// Uslovi za zatvaranje koraka: lista {ok, text}
async function requirements(db, ctx, key) {
  const c = ctx.case, R = [];
  const req = (ok, text) => R.push({ ok: !!ok, text });
  switch (key) {
    case 'PRIPREMA': {
      const pc = await checkProcedure(db, ctx.item.id, { value: c.estimated_value, procedure: 'DIREKTNI' });
      req(pc.ok, pc.ok ? 'Vrijednost i istovrsnost u granicama direktnog sporazuma' : pc.blocking.join(' '));
      req(ctx.item.sameness_group_id, 'Stavka je svrstana u potvrđenu grupu istovrsnosti (obrazloženje službenika)');
      req(c.subject_spec && c.spec_confirmed_at, 'Specifikacija nadležne službe je unesena i potvrđena');
      req(ctx.account && ctx.account.confirmed, 'Konto finansijskog plana je povezan i raspoloživost potvrdilo računovodstvo');
      req(ctx.caseReserved >= c.estimated_value, `Sredstva su rezervisana (${fmtKM(ctx.caseReserved)} od ${fmtKM(c.estimated_value)})`);
      break;
    }
    case 'TRZISTE':
      req(ctx.research.length > 0, 'Postoji barem jedan izvor cijena');
      req(ctx.research.length && ctx.research.every(r => r.attachment_id || r.source_ref), 'Svaki izvor cijena ima dokaz (prilog ili link/opis)');
      req(docDone(ctx, 'OBRAZAC_4'), 'Obrazac 4 je generisan i finalizovan');
      break;
    case 'POZIV':
      req(docDone(ctx, 'OBRAZAC_5'), 'Obrazac 5 je generisan i finalizovan');
      req(ctx.protocol.some(p => p.direction === 'IZLAZ'), 'Poziv je poslan i evidentiran u protokolu kao izlazni akt');
      req(ctx.deadlines.some(d => d.rule_code === 'DS_PRIJEM_PONUDA' && d.status !== 'OTKAZAN'), 'Rok za prijem ponuda je obračunat (3 dana od slanja)');
      break;
    case 'PRIJEM':
      req(ctx.offers.length > 0, 'Evidentirana je barem jedna pristigla ponuda (ako ih nema: „Nema ponuda – ponovi poziv“)');
      req(ctx.offers.every(o => o.received_at && (o.attachment_id || o.protocol_id)), 'Svaka ponuda ima datum/vrijeme prijema i dokaz (prilog ili protokol)');
      break;
    case 'PRIHVATANJE': {
      const sel = ctx.offers.find(o => o.id === c.selected_offer_id);
      req(ctx.offers.every(o => o.acceptable !== null), 'Sve ponude su ocijenjene (odgovara / ne odgovara pozivu)');
      req(sel && sel.acceptable === 1 && sel.timely === 1, 'Izabrana je blagovremena ponuda koja odgovara pozivu');
      req(sel && sel.price_net <= ctx.caseReserved + ctx.finance.free, 'Cijena izabrane ponude je pokrivena rezervisanim/slobodnim sredstvima');
      req((c.value_for_money || '').trim().length >= 20, 'Obrazloženje vrijednosti za novac je uneseno');
      req(docDone(ctx, 'ZABILJESKA_PONUDE'), 'Zabilješka o pristiglim ponudama je finalizovana');
      break;
    }
    case 'ZAKLJUCENJE':
      req(ctx.contracts.length > 0, 'Evidentiran je ugovor / narudžbenica / račun');
      req(ctx.contracts.every(k => k.attachment_id), 'Priložen je potpisani dokument');
      break;
    case 'OBJAVA':
      req(ctx.portal.some(p => p.kind === 'IZVJESTAJ_DS' && p.portal_no), 'Izvještaj o direktnom sporazumu objavljen na e-Nabavkama (broj i datum objave)');
      if (ctx.contracts.some(k => ['UGOVOR', 'OKVIRNI'].includes(k.kind)))
        req(ctx.portal.some(p => p.kind === 'OSNOVNI_ELEMENTI' && p.portal_no), 'Objavljeni osnovni elementi ugovora (ZJN čl. 75(2))');
      req(docDone(ctx, 'OBRAZAC_3'), 'Obrazac 3 je finalizovan');
      break;
  }
  return R;
}

async function caseView(db, caseId) {
  const ctx = await caseContext(db, caseId);
  const steps = [];
  for (const s of ctx.steps) steps.push({ ...s, ...DIRECT_STEPS.find(d => d.key === s.step_key), requirements: await requirements(db, ctx, s.step_key) });
  ctx.steps = steps;
  ctx.procedureCheck = await checkProcedure(db, ctx.item.id, { value: ctx.case.estimated_value, procedure: 'DIREKTNI' });
  return ctx;
}

function assertOpen(ctx) {
  if (['ZAKLJUCEN', 'PONISTEN'].includes(ctx.case.status)) throw new AppError(400, `Predmet je ${ctx.case.status.toLowerCase()}`);
}
function assertStep(ctx, key) {
  const s = ctx.steps.find(x => x.step_key === key);
  if (!s) throw new AppError(400, 'Nepoznat korak');
  const prev = ctx.steps.filter(x => x.ord < s.ord && x.status !== 'ZATVOREN');
  if (prev.length) throw new AppError(400, `Prvo zatvorite korak: ${DIRECT_STEPS.find(d => d.key === prev[0].step_key).title}`);
  return s;
}

async function closeStep(db, user, caseId, key, note) {
  return await db.tx(async () => {
    const ctx = await caseContext(db, caseId);
    assertOpen(ctx);
    const s = assertStep(ctx, key);
    if (s.status === 'ZATVOREN') throw new AppError(400, 'Korak je već zatvoren');
    const unmet = (await requirements(db, ctx, key)).filter(r => !r.ok);
    if (unmet.length) throw new AppError(400, 'Korak se ne može zatvoriti – nedostaje:', unmet.map(r => r.text));
    await db.update('case_steps', s.id, { status: 'ZATVOREN', closed_by: user.id, closed_at: now(), note: note ?? null });
    const idx = DIRECT_STEPS.findIndex(d => d.key === key);
    const next = DIRECT_STEPS[idx + 1];
    const patch = { current_step: next ? next.key : null };
    if (key === 'PRIJEM') await completeDeadlines(db, user, caseId, 'DS_PRIJEM_PONUDA');
    if (key === 'OBJAVA') { patch.status = 'ZAKLJUCEN'; patch.closed_at = now(); }
    await db.update('cases', caseId, patch);
    await audit(db, user, 'KORAK_ZATVOREN', 'cases', caseId, undefined, { step: key, note });
    return { closed: key, next: patch.current_step };
  });
}

// ----- Radnje u pojedinim koracima -----
async function confirmSpec(db, user, caseId, spec) {
  if (!spec || spec.trim().length < 10) throw new AppError(400, 'Specifikacija je prekratka');
  const ctx = await caseContext(db, caseId); assertOpen(ctx);
  if (ctx.steps.find(s => s.step_key === 'PRIPREMA').status === 'ZATVOREN') throw new AppError(400, 'Priprema je zatvorena; specifikacija je zaključana');
  await db.update('cases', caseId, { subject_spec: spec.trim(), spec_confirmed_by: user.id, spec_confirmed_at: now() });
  await audit(db, user, 'SPECIFIKACIJA_POTVRDJENA', 'cases', caseId, { spec: ctx.case.subject_spec }, { spec });
}

async function reserve(db, user, caseId, amount) {
  return await db.tx(async () => {
    const ctx = await caseContext(db, caseId); assertOpen(ctx);
    const amt = amount ?? (ctx.case.estimated_value - ctx.caseReserved);
    if (amt <= 0) throw new AppError(400, 'Sredstva su već rezervisana');
    if (amt > ctx.finance.free) throw new AppError(400, `Nema dovoljno slobodnih sredstava na stavci (slobodno ${fmtKM(ctx.finance.free)})`);
    if (!ctx.account) throw new AppError(400, 'Stavka nije povezana s kontom finansijskog plana');
    if (!ctx.account.confirmed) throw new AppError(400, 'Računovodstvo nije potvrdilo raspoloživost na kontu');
    if (amt > ctx.account.available) throw new AppError(400, `Na kontu ${ctx.account.code} raspoloživo je ${fmtKM(ctx.account.available)}`);
    return await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: caseId, entry_type: 'REZERVACIJA', amount: amt, note: `Rezervacija za ${ctx.case.case_no}` });
  });
}

async function addResearch(db, user, caseId, r) {
  const ctx = await caseContext(db, caseId); assertOpen(ctx);
  if (!r.research_date) throw new AppError(400, 'Datum je obavezan');
  if (!r.attachment_id && !r.source_ref) throw new AppError(400, 'Potreban je dokaz: prilog ili link/opis izvora');
  const row = { id: uuid(), case_id: caseId, supplier_id: r.supplier_id || null, source_type: r.source_type || 'EMAIL',
    source_ref: r.source_ref || null, price_net: r.price_net ?? null, research_date: r.research_date,
    attachment_id: r.attachment_id || null, note: r.note || null, created_by: user.id, created_at: now() };
  await db.insert('market_research', row);
  await audit(db, user, 'TRZISTE_DODANO', 'market_research', row.id, undefined, row);
  return row;
}

async function addOffer(db, user, caseId, o) {
  return await db.tx(async () => {
    const ctx = await caseContext(db, caseId); assertOpen(ctx);
    assertStep(ctx, 'PRIJEM');
    if (!o.supplier_id || !o.received_at || o.price_net == null) throw new AppError(400, 'Ponuđač, datum/vrijeme prijema i cijena su obavezni');
    const sup = await db.get('SELECT * FROM suppliers WHERE id = ?', o.supplier_id);
    if (!sup) throw new AppError(400, 'Ponuđač ne postoji');
    const dl = ctx.deadlines.find(d => d.rule_code === 'DS_PRIJEM_PONUDA' && d.status !== 'OTKAZAN');
    const timely = dl ? (o.received_at.slice(0, 10) <= dl.due_date ? 1 : 0) : 1;
    const vat = o.vat ?? (sup.vat_payer ? Math.round(o.price_net * 0.17) : 0);
    const row = { id: uuid(), case_id: caseId, supplier_id: o.supplier_id, received_at: o.received_at, protocol_id: o.protocol_id || null,
      round: ctx.case.invitation_round, timely, price_net: o.price_net, vat, price_gross: o.price_net + vat, acceptable: null, assessment: null,
      attachment_id: o.attachment_id || null, created_by: user.id, created_at: now() };
    await db.insert('offers', row);
    await audit(db, user, 'PONUDA_EVIDENTIRANA', 'offers', row.id, undefined, row);
    return row;
  });
}

async function assessOffer(db, user, offerId, { acceptable, assessment }) {
  const o = await db.get('SELECT * FROM offers WHERE id = ?', offerId);
  if (!o) throw new AppError(404, 'Ponuda ne postoji');
  const ctx = await caseContext(db, o.case_id); assertOpen(ctx);
  if (ctx.steps.find(s => s.step_key === 'PRIHVATANJE').status === 'ZATVOREN') throw new AppError(400, 'Prihvatanje je zatvoreno');
  if (!assessment || assessment.trim().length < 3) throw new AppError(400, 'Obrazloženje ocjene je obavezno');
  if (acceptable && !o.timely) throw new AppError(400, 'Zakašnjela ponuda ne može biti prihvatljiva');
  await db.update('offers', offerId, { acceptable: acceptable ? 1 : 0, assessment });
  if (!acceptable && ctx.case.selected_offer_id === offerId) await db.update('cases', o.case_id, { selected_offer_id: null });
  await audit(db, user, 'PONUDA_OCIJENJENA', 'offers', offerId, { acceptable: o.acceptable, assessment: o.assessment }, { acceptable, assessment });
}

async function selectOffer(db, user, caseId, { offer_id, value_for_money }) {
  const ctx = await caseContext(db, caseId); assertOpen(ctx);
  assertStep(ctx, 'PRIHVATANJE');
  const o = ctx.offers.find(x => x.id === offer_id);
  if (!o) throw new AppError(404, 'Ponuda ne pripada predmetu');
  if (o.acceptable !== 1) throw new AppError(400, 'Može se izabrati samo ponuda koja odgovara pozivu');
  await db.update('cases', caseId, { selected_offer_id: offer_id, value_for_money: value_for_money ?? ctx.case.value_for_money });
  await audit(db, user, 'PONUDA_IZABRANA', 'cases', caseId, { selected_offer_id: ctx.case.selected_offer_id }, { selected_offer_id: offer_id, value_for_money });
}

// Nema (prihvatljivih) ponuda: dokumentovati ishod i ponovo otvoriti poziv. Postupak se NE označava dodijeljenim.
async function repeatInvitation(db, user, caseId, reason) {
  if (!reason) throw new AppError(400, 'Razlog je obavezan');
  return await db.tx(async () => {
    const ctx = await caseContext(db, caseId); assertOpen(ctx);
    if (ctx.contracts.length) throw new AppError(400, 'Ugovor je već evidentiran');
    for (const s of ctx.steps.filter(s => ['POZIV', 'PRIJEM', 'PRIHVATANJE'].includes(s.step_key)))
      await db.update('case_steps', s.id, { status: 'OTVOREN', closed_by: null, closed_at: null });
    for (const d of ctx.documents.filter(d => ['OBRAZAC_5', 'ZABILJESKA_PONUDE'].includes(d.code) && d.status !== 'ZAMIJENJEN'))
      await db.update('documents', d.id, { status: 'ZAMIJENJEN', reason: `Ponovljeni poziv: ${reason}` });
    for (const d of ctx.deadlines.filter(d => d.rule_code === 'DS_PRIJEM_PONUDA' && d.status === 'OTVOREN'))
      await db.update('deadlines', d.id, { status: 'OTKAZAN' });
    // Ponude iz prethodnog kruga ostaju evidentirane u spisu; novi krug počinje bez njih.
    await db.update('cases', caseId, { current_step: 'POZIV', status: 'U_TOKU', selected_offer_id: null, invitation_round: ctx.case.invitation_round + 1 });
    await audit(db, user, 'POZIV_PONOVLJEN', 'cases', caseId, undefined, undefined, reason);
  });
}

async function addContract(db, user, caseId, k) {
  return await db.tx(async () => {
    const ctx = await caseContext(db, caseId); assertOpen(ctx);
    assertStep(ctx, 'ZAKLJUCENJE');
    if (ctx.contracts.length) throw new AppError(400, 'Ugovor je već evidentiran (izmjene preko aneksa)');
    const offer = ctx.offers.find(o => o.id === ctx.case.selected_offer_id);
    if (!offer) throw new AppError(400, 'Nema izabrane ponude');
    if (!k.signed_date || k.amount_net == null || !k.kind) throw new AppError(400, 'Vrsta, datum i iznos su obavezni');
    if (!k.attachment_id) throw new AppError(400, 'Priložite potpisani ugovor / narudžbenicu / račun');
    if (k.amount_net > offer.price_net) throw new AppError(400, `Iznos ugovora (${fmtKM(k.amount_net)}) je veći od izabrane ponude (${fmtKM(offer.price_net)})`);
    const vat = k.vat ?? offer.vat;
    const row = { id: uuid(), case_id: caseId, supplier_id: offer.supplier_id, offer_id: offer.id, kind: k.kind, contract_no: k.contract_no || null,
      signed_date: k.signed_date, valid_from: k.valid_from || null, valid_to: k.valid_to || null, amount_net: k.amount_net, vat,
      amount_gross: k.amount_net + vat, status: 'AKTIVAN', attachment_id: k.attachment_id, created_by: user.id, created_at: now() };
    await db.insert('contracts', row);
    // Oslobodi cijelu rezervaciju predmeta, knjiži ugovorenu obavezu (neto)
    if (ctx.caseReserved > 0) await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: caseId, contract_id: row.id, entry_type: 'OSLOBADJANJE', amount: ctx.caseReserved, note: 'Oslobađanje rezervacije po zaključenju' });
    await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: caseId, contract_id: row.id, entry_type: 'UGOVOR', amount: row.amount_net, entry_date: row.signed_date, note: `${row.kind} ${row.contract_no || ''}` });
    await db.update('cases', caseId, { status: 'DODIJELJEN' });
    await db.update('plan_items', ctx.item.id, { status: 'UGOVORENO', updated_at: now() });
    await createDeadline(db, user, caseId, 'DS_IZVJESTAJ', row.signed_date);
    if (['UGOVOR', 'OKVIRNI'].includes(row.kind)) await createDeadline(db, user, caseId, 'OSNOVNI_ELEMENTI', row.signed_date);
    await audit(db, user, 'UGOVOR_EVIDENTIRAN', 'contracts', row.id, undefined, row);
    return row;
  });
}

async function addAmendment(db, user, contractId, { amount_net, date, reason, attachment_id }) {
  return await db.tx(async () => {
    const k = await db.get('SELECT * FROM contracts WHERE id = ?', contractId);
    if (!k) throw new AppError(404, 'Ugovor ne postoji');
    if (!reason || !attachment_id) throw new AppError(400, 'Za aneks su obavezni razlog i priloženi potpisani aneks');
    const ctx = await caseContext(db, k.case_id);
    if (amount_net > ctx.finance.free) throw new AppError(400, `Aneks prelazi slobodna sredstva stavke (${fmtKM(ctx.finance.free)})`);
    const pc = await checkProcedure(db, ctx.item.id, { value: k.amount_net + amount_net, procedure: 'DIREKTNI' });
    if (!pc.ok) throw new AppError(400, 'Aneks bi prešao prag direktnog sporazuma: ' + pc.blocking.join(' '));
    const e = await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: k.case_id, contract_id: k.id, entry_type: 'ANEKS', amount: amount_net, entry_date: date, note: reason });
    await createDeadline(db, user, k.case_id, 'OSNOVNI_ELEMENTI', date, 'Objava izmjene ugovora');
    await audit(db, user, 'ANEKS', 'contracts', k.id, undefined, { amount_net, date, attachment_id }, reason);
    return e;
  });
}

async function addInvoice(db, user, contractId, inv) {
  return await db.tx(async () => {
    const k = await db.get('SELECT * FROM contracts WHERE id = ?', contractId);
    if (!k) throw new AppError(404, 'Ugovor ne postoji');
    if (!inv.invoice_no || !inv.invoice_date || inv.amount_net == null) throw new AppError(400, 'Broj, datum i iznos računa su obavezni');
    const ctx = await caseContext(db, k.case_id);
    const kContracted = k.amount_net + (await db.get(`SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE contract_id = ? AND entry_type='ANEKS'`, k.id)).s;
    const kRealized = (await db.get(`SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE contract_id = ? AND entry_type IN ('REALIZACIJA','KOREKCIJA_REALIZACIJE')`, k.id)).s;
    if (kRealized + inv.amount_net > kContracted)
      throw new AppError(400, `Realizacija bi prešla ugovoreni iznos (preostalo ${fmtKM(kContracted - kRealized)}). Potreban je zakonit aneks.`);
    const vat = inv.vat ?? (k.amount_net ? Math.round(inv.amount_net * k.vat / k.amount_net) : 0);
    const row = { id: uuid(), contract_id: k.id, invoice_no: inv.invoice_no, invoice_date: inv.invoice_date, delivery_date: inv.delivery_date || null,
      amount_net: inv.amount_net, vat, amount_gross: inv.amount_net + vat, attachment_id: inv.attachment_id || null, note: inv.note || null,
      created_by: user.id, created_at: now() };
    await db.insert('invoices', row);
    await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: k.case_id, contract_id: k.id, invoice_id: row.id, entry_type: 'REALIZACIJA', amount: row.amount_net, entry_date: row.delivery_date || row.invoice_date });
    if (kRealized + inv.amount_net === kContracted) {
      await db.update('contracts', k.id, { status: 'ZAVRSEN' });
      await db.update('plan_items', ctx.item.id, { status: 'REALIZOVANO', updated_at: now() });
    }
    return row;
  });
}

async function correctInvoice(db, user, invoiceId, { amount_net, reason }) {
  return await db.tx(async () => {
    const inv = await db.get('SELECT i.*, k.case_id FROM invoices i JOIN contracts k ON k.id = i.contract_id WHERE i.id = ?', invoiceId);
    if (!inv) throw new AppError(404, 'Račun ne postoji');
    if (!reason) throw new AppError(400, 'Razlog korekcije je obavezan');
    const ctx = await caseContext(db, inv.case_id);
    const e = await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: inv.case_id, contract_id: inv.contract_id, invoice_id: inv.id, entry_type: 'KOREKCIJA_REALIZACIJE', amount: amount_net, note: reason });
    await db.update('contracts', inv.contract_id, { status: 'AKTIVAN' });
    return e;
  });
}

async function addPayment(db, user, invoiceId, p) {
  return await db.tx(async () => {
    const inv = await db.get('SELECT i.*, k.case_id FROM invoices i JOIN contracts k ON k.id = i.contract_id WHERE i.id = ?', invoiceId);
    if (!inv) throw new AppError(404, 'Račun ne postoji');
    const paid = (await db.get('SELECT COALESCE(SUM(amount_gross),0) s FROM payments WHERE invoice_id = ?', invoiceId)).s;
    if (!p.paid_date || !p.amount_gross) throw new AppError(400, 'Datum i iznos plaćanja su obavezni');
    if (paid + p.amount_gross > inv.amount_gross) throw new AppError(400, `Plaćanje prelazi iznos računa (neplaćeno ${fmtKM(inv.amount_gross - paid)})`);
    const row = { id: uuid(), invoice_id: invoiceId, paid_date: p.paid_date, amount_gross: p.amount_gross, reference: p.reference || null, created_by: user.id, created_at: now() };
    await db.insert('payments', row);
    const ctx = await caseContext(db, inv.case_id);
    await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: inv.case_id, contract_id: inv.contract_id, invoice_id: invoiceId, entry_type: 'PLACANJE', amount: p.amount_gross, entry_date: p.paid_date });
    return row;
  });
}

async function addPortalEvent(db, user, caseId, e) {
  const ctx = await caseContext(db, caseId);
  if (!e.portal_no || !e.event_date) throw new AppError(400, 'Stvarni broj objave i datum su obavezni');
  if (!e.attachment_id && !e.confirmation) throw new AppError(400, 'Potreban je dokaz objave (prilog ili potvrda s portala)');
  if (e.kind === 'IZVJESTAJ_DS' && !ctx.contracts.length) throw new AppError(400, 'Izvještaj o DS se objavljuje nakon zaključenja');
  const row = { id: uuid(), case_id: caseId, kind: e.kind, portal_no: e.portal_no, event_date: e.event_date, confirmation: e.confirmation || null,
    attachment_id: e.attachment_id || null, created_by: user.id, created_at: now() };
  await db.insert('portal_events', row);
  if (e.kind === 'IZVJESTAJ_DS') await completeDeadlines(db, user, caseId, 'DS_IZVJESTAJ');
  if (e.kind === 'OSNOVNI_ELEMENTI') await completeDeadlines(db, user, caseId, 'OSNOVNI_ELEMENTI');
  await audit(db, user, 'PORTAL_OBJAVA', 'portal_events', row.id, undefined, row);
  return row;
}

async function cancelCase(db, user, caseId, reason) {
  if (!reason) throw new AppError(400, 'Razlog poništenja je obavezan');
  return await db.tx(async () => {
    const ctx = await caseContext(db, caseId); assertOpen(ctx);
    if (ctx.contracts.length) throw new AppError(400, 'Predmet ima ugovor; koristite raskid/storno ugovora');
    if (ctx.caseReserved > 0) await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: caseId, entry_type: 'OSLOBADJANJE', amount: ctx.caseReserved, note: `Poništenje: ${reason}` });
    await db.run(`UPDATE deadlines SET status='OTKAZAN' WHERE case_id = ? AND status='OTVOREN'`, caseId);
    await db.update('cases', caseId, { status: 'PONISTEN', closed_at: now() });
    const other = (await db.get(`SELECT COUNT(*) n FROM cases WHERE plan_item_id = ? AND status NOT IN ('PONISTEN') AND id <> ?`, ctx.item.id, caseId)).n;
    if (!other) await db.update('plan_items', ctx.item.id, { status: 'PLANIRANO', updated_at: now() });
    await audit(db, user, 'PREDMET_PONISTEN', 'cases', caseId, undefined, undefined, reason);
  });
}

async function terminateContract(db, user, contractId, reason) {
  if (!reason) throw new AppError(400, 'Razlog raskida je obavezan');
  return await db.tx(async () => {
    const k = await db.get('SELECT * FROM contracts WHERE id = ?', contractId);
    if (!k || k.status === 'RASKINUT') throw new AppError(400, 'Ugovor ne postoji ili je već raskinut');
    const ctx = await caseContext(db, k.case_id);
    const contracted = (await db.get(`SELECT COALESCE(SUM(CASE WHEN entry_type IN ('UGOVOR','ANEKS') THEN amount WHEN entry_type='STORNO_UGOVORA' THEN -amount END),0) s FROM ledger WHERE contract_id = ?`, k.id)).s;
    const realized = (await db.get(`SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE contract_id = ? AND entry_type IN ('REALIZACIJA','KOREKCIJA_REALIZACIJE')`, k.id)).s;
    // Neiskorišteni dio ugovora se oslobađa; realizovani dio ostaje obaveza
    if (contracted - realized > 0) await ledgerEntry(db, user, { plan_item_id: ctx.item.id, case_id: k.case_id, contract_id: k.id, entry_type: 'STORNO_UGOVORA', amount: contracted - realized, note: `Raskid: ${reason}` });
    await db.update('contracts', k.id, { status: 'RASKINUT' });
    await audit(db, user, 'UGOVOR_RASKINUT', 'contracts', k.id, undefined, undefined, reason);
  });
}

module.exports = { DIRECT_STEPS, createCase, caseContext, caseView, requirements, closeStep, confirmSpec, reserve, addResearch, addOffer,
  assessOffer, selectOffer, repeatInvitation, addContract, addAmendment, addInvoice, correctInvoice, addPayment, addPortalEvent,
  cancelCase, terminateContract, planLabel, CAT_LABEL };
